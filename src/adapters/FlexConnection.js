'use strict';
const net = require('node:net');
const { EventEmitter } = require('node:events');

const BACKOFF_MS = [1000, 2000, 4000, 8000, 15000, 30000];
const PING_MS = 1000; // TCPIP-keepalive: the radio expects a ping about once per second, drops after 15 s
const COMMAND_TIMEOUT_MS = 5000;
// Above the 15 s after which the radio drops a client that does not ping: until then the radio still holds this
// client and its interlock, and a reconnect would replace a blocking (not_ready) interlock by a new one that starts
// READY. So only a link the radio has given up as well is dropped here.
const PING_TIMEOUT_MS = 20000;
const CONNECT_TIMEOUT_MS = 5000;
const INTERLOCK_NAME = 'SSA2';

/**
 * IRadioConnection for a FlexRadio (SmartSDR TCP API, port 4992; facts: ~/knowledge/proto/flexradio-smartsdr-api.md,
 * wiki TCPIP-interlock.md; simulated by station-sim).
 * - Connect, wait for V<version> and H<handle>, then `sub client all`, `sub slice all`, `sub radio all` (interlock status),
 *   `keepalive enable` + `ping` every second, then the own interlock: `interlock create type=ANT name=SSA2
 *   serial=<radio id>`. An interlock of an earlier connection is removed first (interlocks survive a disconnect;
 *   a forgotten not_ready one would block TX for good).
 * - Commands `C<seq>|<text>`, answer `R<seq>|<hex>|<message>`; hex 0 = success.
 * - Slice status is partial: kept per slice; the TX slice is the one with tx=1.
 * - multiFLEX (seen on a FLEX radio 2026-12-28): every operating program has its own slice letters (two slices "A") and
 *   its own tx=1 slice. client_handle names the owner, only in a full slice status; the client status maps the handle to
 *   the lasting client_id. `tx` = the TX slice moved last, of radio.program only when one is chosen.
 * - A ping that stays unanswered for 20 s drops the connection (dead link without FIN/RST). Not earlier: a
 *   reconnect swaps the interlock for a fresh READY one (see PING_TIMEOUT_MS), a stall alone must not cause that.
 * - Reconnect with backoff 1 s .. 30 s. close() removes the interlock before it disconnects.
 */
class FlexConnection extends EventEmitter {
  constructor(radio, { log = () => {}, backoffMs = BACKOFF_MS, pingMs = PING_MS, commandTimeoutMs = COMMAND_TIMEOUT_MS,
    pingTimeoutMs = PING_TIMEOUT_MS } = {}) {
    super();
    this.radio = radio;
    this.log = log;
    this.backoffMs = backoffMs;
    this.pingMs = pingMs;
    this.commandTimeoutMs = commandTimeoutMs;
    this.pingTimeoutMs = pingTimeoutMs;
    this.socket = null;
    this.online = false;
    this.interlock = null; // last interlock state of the radio (READY, PTT_REQUESTED, TRANSMITTING, ...)
    this.interlockId = null; // own interlock on this connection
    this.slices = new Map(); // index -> {hz, mode, tx, letter, rxAnt, txAnt, handle, moved}
    this.clients = new Map(); // handle -> {clientId, program, station}
    this.moves = 0; // counts slice moves: which TX slice moved last
    this.seq = 0;
    this.pending = new Map(); // seq -> {resolve, reject, timer}
    this.attempt = 0;
    this.closed = false;
    this.timer = null;
    this.pingTimer = null;
    this.lastInterlockId = null; // to remove after a reconnect
  }

  /** @returns {{index:number, letter:string|null, hz:number|null, mode:string|null}|null} */
  get tx() {
    const chosen = this.radio.program;
    let last = null;
    for (const [index, s] of this.slices) {
      if (s.tx && (!chosen || this.#owner(s) === chosen.clientId) && (!last || s.moved > last.s.moved)) last = { index, s };
    }
    if (!last) return null;
    const { index, s } = last;
    return { index, letter: s.letter || null, hz: Number.isInteger(s.hz) ? s.hz : null, mode: s.mode || null };
  }

  /** Every open slice, by index; owner = client_id of its program ('' = not reported). @returns {{index, letter, hz, mode, tx, rxAnt, txAnt, owner, station}[]} */
  get sliceList() {
    return [...this.slices].sort((a, b) => a[0] - b[0]).map(([index, { handle, moved: _moved, ...s }]) => {
      const c = this.clients.get(handle);
      return { index, ...s, owner: this.#owner({ handle }), station: c ? c.station || c.program : null };
    });
  }

  /** Operating programs connected to the radio. @returns {{clientId:string, name:string}[]} */
  get programs() {
    return [...this.clients.values()].filter((c) => c.clientId && c.program).map((c) => ({ clientId: c.clientId, name: c.station || c.program }));
  }

  #owner({ handle }) {
    if (!handle) return '';
    const c = this.clients.get(handle);
    return (c && c.clientId) || `handle ${handle}`;
  }

  start() {
    this.closed = false;
    this.#connect();
  }

  async close() {
    this.closed = true;
    clearTimeout(this.timer);
    if (this.online && this.interlockId !== null) {
      await this.command(`interlock remove ${this.interlockId}`, { timeoutMs: 1000 }).catch(() => {});
    }
    if (this.socket) this.socket.destroy();
  }

  /** @returns {Promise<{code:number, hex:string, message:string}>} rejects when offline or without answer */
  command(text, { timeoutMs = this.commandTimeoutMs } = {}) {
    if (!this.socket || !this.online) return Promise.reject(new Error(`${this.radio.name} is not connected`));
    const seq = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(seq);
        reject(new Error(`${this.radio.name} did not answer "${text}" within ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(seq, { resolve, reject, timer });
      this.socket.write(`C${seq}|${text}\n`);
    });
  }

  /** Sets the own ANT interlock ready / not_ready; rejects when it does not exist or the radio refuses. */
  async setInterlockReady(ready) {
    if (this.interlockId === null) throw new Error(`${this.radio.name}: SSA² interlock does not exist (not connected)`);
    const r = await this.command(`interlock ${ready ? 'ready' : 'not_ready'} ${this.interlockId}`);
    if (r.code !== 0) throw new Error(`${this.radio.name} refused interlock ${ready ? 'ready' : 'not_ready'}: ${r.hex}`);
  }

  #connect() {
    if (this.closed) return;
    const socket = net.connect({ host: this.radio.host, port: this.radio.port });
    this.socket = socket;
    socket.setNoDelay(true);
    socket.setTimeout(CONNECT_TIMEOUT_MS, () => { if (!this.online) socket.destroy(); });
    let buf = '';
    let greeted = { v: false, h: false };
    socket.on('data', (data) => {
      buf += data.toString('latin1');
      let i;
      while ((i = buf.search(/[\r\n]/)) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        if (!this.online && (line[0] === 'V' || line[0] === 'H')) {
          greeted = { ...greeted, [line[0].toLowerCase()]: true };
          if (greeted.v && greeted.h) this.#greeted(socket);
        } else {
          this.#line(line);
        }
      }
      if (buf.length > 65536) buf = '';
    });
    socket.on('error', () => {}); // 'close' follows
    socket.on('close', () => {
      if (this.socket !== socket) return;
      this.socket = null;
      clearInterval(this.pingTimer);
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error(`${this.radio.name}: connection lost`)); }
      this.pending.clear();
      if (this.interlockId !== null) this.lastInterlockId = this.interlockId;
      this.interlockId = null;
      this.interlock = null;
      this.slices.clear();
      this.clients.clear();
      if (this.online) {
        this.online = false;
        this.emit('online', false);
      }
      if (this.closed) return;
      const wait = this.backoffMs[Math.min(this.attempt, this.backoffMs.length - 1)];
      this.attempt += 1;
      this.timer = setTimeout(() => this.#connect(), wait);
    });
  }

  async #greeted(socket) {
    socket.setTimeout(0);
    this.online = true;
    this.emit('online', true);
    try {
      await this.command('sub client all'); // first: the owners are known when the slices arrive
      await this.command('sub slice all');
      await this.command('sub radio all');
      await this.command('keepalive enable');
      this.pingTimer = setInterval(() => this.#ping(socket), this.pingMs);
      if (this.lastInterlockId !== null) {
        await this.command(`interlock remove ${this.lastInterlockId}`).catch(() => {}); // 5000008D = already gone
        this.lastInterlockId = null;
      }
      const r = await this.command(`interlock create type=ANT name=${INTERLOCK_NAME} serial=${this.radio.id}`);
      const id = Number(r.message);
      if (r.code !== 0 || !Number.isInteger(id)) throw new Error(`interlock create refused: ${r.hex} ${r.message}`);
      this.interlockId = id;
      this.attempt = 0; // fully usable: a radio that refuses the interlock keeps backing off
      this.emit('interlock', id); // ANT interlocks start READY
    } catch (e) {
      if (this.socket === socket) {
        this.log(`flex ${this.radio.name}: ${e.message}`);
        socket.destroy();
      }
    }
  }

  /**
   * Keep-alive for the radio and link check for SSA²: a ping without an answer within the ping timeout means the
   * radio is gone although the TCP connection still stands (cable pulled, radio hung); the socket is dropped and
   * reconnected instead of staying "online" with an old TX state until the TCP stack gives up (minutes on Linux).
   */
  #ping(socket) {
    this.command('ping', { timeoutMs: this.pingTimeoutMs }).catch(() => {
      if (this.socket !== socket || socket.destroyed) return; // lost already: 'close' handles it
      this.log(`flex ${this.radio.name}: no answer to ping within ${this.pingTimeoutMs} ms, reconnecting`);
      socket.destroy();
    });
  }

  #line(line) {
    const kind = line[0];
    if (kind === 'R') {
      const m = /^R(\d+)\|([0-9A-Fa-f]+)\|?([^|]*)/.exec(line);
      if (!m) return;
      const p = this.pending.get(Number(m[1]));
      if (!p) return;
      this.pending.delete(Number(m[1]));
      clearTimeout(p.timer);
      p.resolve({ code: parseInt(m[2], 16), hex: m[2], message: m[3] || '' });
    } else if (kind === 'S') {
      const bar = line.indexOf('|');
      if (bar > 0) this.#status(line.slice(bar + 1));
    }
  }

  #status(text) {
    const words = text.trim().split(/\s+/);
    const kv = (from) => Object.fromEntries(words.slice(from).map((w) => {
      const eq = w.indexOf('=');
      return eq < 0 ? [w, ''] : [w.slice(0, eq), w.slice(eq + 1)];
    }));
    if (words[0] === 'slice' && /^\d+$/.test(words[1] || '')) {
      const index = Number(words[1]);
      const f = kv(2);
      if (f.in_use === '0') {
        if (this.slices.delete(index)) this.emit('state');
        return;
      }
      const s = this.slices.get(index) || { hz: null, mode: null, tx: false, letter: null, rxAnt: null, txAnt: null, handle: null, moved: 0 };
      const before = `${s.hz} ${s.tx}`;
      if (f.client_handle !== undefined) s.handle = Number(f.client_handle) || null;
      if (f.RF_frequency !== undefined) {
        const mhz = Number(f.RF_frequency); // decimal separator is always "." (SmartSDR-TCPIP-API.md)
        if (Number.isFinite(mhz)) s.hz = Math.round(mhz * 1e6);
      }
      if (f.mode !== undefined) s.mode = f.mode;
      if (f.tx !== undefined) s.tx = f.tx === '1';
      if (f.rxant !== undefined) s.rxAnt = f.rxant || null;
      if (f.txant !== undefined) s.txAnt = f.txant || null;
      if (f.index_letter !== undefined) s.letter = f.index_letter;
      if (`${s.hz} ${s.tx}` !== before) s.moved = ++this.moves;
      this.slices.set(index, s);
      this.emit('state');
    } else if (words[0] === 'client' && Number(words[1])) {
      const handle = Number(words[1]);
      if (words[2] === 'disconnected') {
        if (this.clients.delete(handle)) this.emit('state');
        return;
      }
      const f = kv(2);
      const text = (v) => v.replace(/\x7f/g, ' ').trim().slice(0, 60); // SmartSDR sends spaces as 0x7F
      const c = this.clients.get(handle) || { clientId: null, program: null, station: null };
      if (f.client_id) c.clientId = f.client_id.slice(0, 80);
      if (f.program) c.program = text(f.program);
      if (f.station) c.station = text(f.station);
      this.clients.set(handle, c);
      this.emit('state');
    } else if (words[0] === 'interlock') {
      const f = kv(1);
      if (f.state && f.state !== this.interlock) {
        this.interlock = f.state;
        this.emit('state');
      }
    }
  }
}

module.exports = { FlexConnection, INTERLOCK_NAME };
