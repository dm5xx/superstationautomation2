'use strict';
const net = require('node:net');
const { EventEmitter } = require('node:events');
const StepText = require('../core/shared/StepText');
const { V4Session, NEEDS_CODE } = require('./antennaGenius/V4Session');
const { V3Session } = require('./antennaGenius/V3Session');

const BACKOFF_MS = [0, 1000, 2000, 4000, 8000, 15000, 30000];
const STABLE_MS = 10000; // a link that lasted this long starts the backoff from the beginning again
const CONNECT_MS = 3000;
const CONFIRM_MS = 3000; // like a DC3 device: a command counts only when the status shows it
const GREETING_MS = 1500; // firmware 4 greets with "V<version> AG"; the old firmware says nothing
const MAX_GREETING = 200;
const LABEL_WAIT_MS = 4000;
const PORT_NAMES = { 1: 'A', 2: 'B' };
const MAX_ANTENNA = StepText.PINS - 1;

/**
 * IDeviceConnection for one port (A or B) of a 4O3A Antenna Genius, TCP 9007 (~/knowledge/proto/antenna-genius.md). The port looks
 * like a device with one bank: relay n = antenna n (1-15), at most one is on, all off = no antenna. So chains, rules, the bank
 * view, snapshots and StreamDecks need nothing of their own, and each port has its own TX state (SO2R).
 * - Firmware 4 (V4Session) is recognised by its greeting. Without a greeting a question of firmware 4 is sent first, then the
 *   protocol of firmware 3 (V3Session) is tried.
 * - linked only when the state of the own port is known. 'ptt' follows "tx" of the own port; it stays off when no PTT is wired to
 *   the Antenna Genius.
 * - An antenna that the other port uses is refused here, before and after switching (both ports may ask at the same moment): what
 *   the device does then is not documented.
 * - The command leaves only if the status read just before says: not transmitting (txSource 'ptt'), antenna free.
 */
class AntennaGeniusConnection extends EventEmitter {
  constructor(device, { log = () => {}, confirmMs = CONFIRM_MS, backoffMs = BACKOFF_MS, greetingMs = GREETING_MS, now = Date.now } = {}) {
    super();
    Object.assign(this, { device, log, confirmMs, backoffMs, greetingMs, now });
    this.port = device.agPort;
    this.socket = null;
    this.session = null;
    this.linked = false;
    this.checked = false;
    this.latencyMs = null;
    this.status = null;
    this.api = null; // {version, state, text} like Dc3ApiVersion.apiVerdict
    this.antennas = [];
    this.ports = new Map(); // number -> {rx, tx, sending}
    this.waiters = new Set();
    this.misses = 0;
    this.attempt = 0;
    this.error = null;
    this.closed = false;
  }

  get online() {
    return this.linked;
  }

  get via() {
    return this.linked ? 'tcp' : null;
  }

  /** What the other port uses: such an antenna is refused. @returns {{port:string, antennas:number[]}|null} */
  get taken() {
    const o = this.linked && this.ports.get(3 - this.port);
    return o ? { port: PORT_NAMES[3 - this.port], antennas: [...new Set([o.rx, o.tx])].filter(Boolean) } : null;
  }

  start() {
    this.closed = false;
    this.#connect();
  }

  async close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.#drop('connection closed');
  }

  #connect() {
    if (this.closed) return;
    const socket = net.connect({ host: this.device.host, port: this.device.port });
    this.socket = socket;
    socket.setNoDelay(true);
    const since = this.now();
    let greeting = '';
    const mine = () => this.socket === socket;
    const giveUp = setTimeout(() => this.#lost(socket, 'does not answer', since), CONNECT_MS);
    socket.on('error', (e) => this.#lost(socket, e.code || e.message, since));
    socket.on('close', () => this.#lost(socket, 'connection ended', since));
    socket.on('connect', () => {
      clearTimeout(giveUp);
      this.greet = setTimeout(() => this.#silent(socket, since), this.greetingMs);
    });
    socket.on('data', (chunk) => {
      if (!mine()) return;
      if (this.session) {
        this.session.data(chunk);
        return;
      }
      greeting += chunk.toString('latin1');
      const m = /(?:^|\n)V(\d+)\.[\w.]* AG([^\n]*)\n/.exec(greeting);
      if (m) {
        clearTimeout(this.greet);
        const rest = greeting.slice(m.index + m[0].length);
        if (/\bAUTH\b/.test(m[2])) this.#lost(socket, NEEDS_CODE, since);
        else {
          this.#begin(socket, V4Session, since).catch((e) => this.#lost(socket, e.message, since));
          if (rest) this.session.data(Buffer.from(rest, 'latin1'));
        }
      } else if (greeting.length > MAX_GREETING) this.#lost(socket, 'is not an Antenna Genius', since);
    });
  }

  /** No greeting: firmware 4 that waits for a first command, or the old firmware. */
  async #silent(socket, since) {
    try {
      await this.#begin(socket, V4Session, since);
    } catch (e) {
      if (this.socket !== socket) return;
      if (this.session.answered) {
        this.#lost(socket, e.message, since);
        return;
      }
      this.session.close();
      await this.#begin(socket, V3Session, since).catch((e) => this.#lost(socket, e.message, since));
    }
  }

  #begin(socket, Session, since) {
    const session = new Session({
      write: (text) => { if (!socket.destroyed) socket.write(text, 'latin1'); },
      beatMs: this.device.heartbeatMs,
      on: {
        port: (n, p) => { if (this.session === session) this.#portStatus(n, p, () => this.#lost(socket, `gives no usable status of port ${PORT_NAMES[n]}`, since)); },
        antennas: (list) => { if (this.session === session) this.antennas = list; },
        lost: (why) => this.#lost(socket, why, since),
      },
    });
    this.session = session;
    const t0 = this.now();
    return session.start().then(() => {
      if (this.session !== session) return;
      if (!this.ports.has(this.port)) throw new Error(`gives no usable status of port ${PORT_NAMES[this.port]}`);
      this.latencyMs = this.now() - t0;
      this.api = { version: session.firmware, state: 'ok', text: `Antenna Genius, firmware ${session.firmware || 'unknown'}` };
      this.misses = 0;
      this.error = null;
      this.checked = true;
      this.linked = true;
      this.emit('ptt', { bank: 0, on: this.#sending }); // before the link: a transmission must not look idle for a moment
      this.emit('status', this.status);
      this.emit('link', true);
      this.emit('online', true);
    });
  }

  get #sending() {
    return this.ports.get(this.port).sending === true;
  }

  #portStatus(n, p, unusable) {
    const before = this.ports.get(n);
    if (n === this.port && (!p || (p.sending === null && this.device.txSource === 'ptt'))) { // not known is not "idle"
      if (this.linked) unusable();
      return;
    }
    if (p) this.ports.set(n, p); else this.ports.delete(n);
    if (n !== this.port) {
      if (this.linked && (!before || !p || before.rx !== p.rx || before.tx !== p.tx)) this.emit('health'); // `taken`
      return;
    }
    this.status = { values: [valueOf(p.rx)], locked: false };
    for (const w of [...this.waiters]) if (this.#isOn(w.antenna)) w.finish();
    if (!this.linked) return;
    if (!before || before.sending !== p.sending) this.emit('ptt', { bank: 0, on: this.#sending });
    if (!before || before.rx !== p.rx) this.emit('status', this.status);
  }

  #drop(why) {
    clearTimeout(this.greet);
    const { socket, session } = this;
    this.socket = null;
    this.session = null;
    this.ports.clear();
    if (session) session.close();
    if (socket) socket.destroy();
    for (const w of [...this.waiters]) w.finish(new Error(`${this.device.name}: ${why}`));
  }

  #lost(socket, why, since) {
    if (this.socket !== socket) return;
    this.#drop(why);
    if (this.closed) return;
    if (why !== this.error) this.log(`${this.device.name}: ${why}`);
    this.error = why;
    if (this.linked) {
      this.linked = false;
      this.latencyMs = null;
      this.emit('link', false);
      this.emit('online', false);
    }
    this.misses += 1;
    if (!this.checked && this.misses >= this.device.failLimit) {
      this.checked = true;
      this.emit('online', false);
    }
    if (this.now() - since >= STABLE_MS) this.attempt = 0;
    const wait = this.backoffMs[Math.min(this.attempt, this.backoffMs.length - 1)];
    this.attempt += 1;
    this.timer = setTimeout(() => this.#connect(), wait);
  }

  /** Antenna that a command asks for; null = nothing to do. */
  #wanted(cmd) {
    const c = StepText.parseCommand(cmd.ws);
    const now = this.ports.get(this.port).rx;
    if (!c.ok || (c.action !== 'pin' && c.action !== 'bank')) throw new Error(`${this.device.name} is an Antenna Genius: it has antennas only, no virtual buttons and no BCD codes`);
    if (c.action === 'pin') {
      if (!c.on) return c.pin === now && now !== 0 ? 0 : null;
      if (c.pin === 0) throw new Error(`${this.device.name}: antenna numbers start with 1`);
      return c.pin;
    }
    const pins = StepText.pinsOf(c.value);
    if (pins.length > 1) throw new Error(`${this.device.name}: a port has one antenna at a time, not ${pins.join(' and ')}`);
    if (pins[0] === 0) throw new Error(`${this.device.name}: antenna numbers start with 1`);
    return pins.length ? pins[0] : 0;
  }

  /** RX and TX on this antenna; an antenna for receiving only leaves the TX antenna as it is. */
  #isOn(antenna) {
    const { rx, tx } = this.ports.get(this.port);
    return rx === antenna && (tx === antenna || this.antennas.some((a) => a.index === antenna && a.rxOnly));
  }

  #assertFree(antenna) {
    const other = this.ports.get(3 - this.port);
    if (antenna && other && (other.rx === antenna || other.tx === antenna)) throw new Error(`${this.device.name}: ${this.#nameOf(antenna)} is in use on port ${PORT_NAMES[3 - this.port]}`);
  }

  #assertSwitchable(antenna) {
    if (this.device.txSource === 'ptt' && this.#sending) throw new Error(`${this.device.name}: port ${PORT_NAMES[this.port]} transmits, not switched`);
    this.#assertFree(antenna);
  }

  /** @param {import('../core/ports').Dc3Command} cmd */
  async switch(cmd) {
    if (!this.linked) throw new Error(`${this.device.name} is not connected`);
    const antenna = this.#wanted(cmd);
    const done = () => ({ status: this.status, via: 'tcp' });
    if (antenna === null || this.#isOn(antenna)) return done();
    if (antenna && this.antennas.length && !this.antennas.some((a) => a.index === antenna)) throw new Error(`${this.device.name} has no antenna ${antenna}`);
    this.#assertSwitchable(antenna);
    const shown = this.#shown(antenna);
    shown.catch(() => {}); // the refusal below comes first
    let refusal = null;
    const mayWrite = () => {
      try {
        this.#assertSwitchable(antenna);
      } catch (e) {
        refusal = e;
        throw e;
      }
    };
    try {
      await this.session.select(this.port, antenna, mayWrite);
    } catch (e) {
      if (refusal) throw refusal;
      throw new Error(`${this.device.name}: ${antenna ? this.#nameOf(antenna) : 'no antenna'} ${e.message}`, { cause: e });
    }
    await shown;
    this.#assertFree(antenna);
    return done();
  }

  #shown(antenna) {
    return new Promise((resolve, reject) => {
      const w = {
        antenna,
        finish: (err) => {
          clearTimeout(w.timer);
          this.waiters.delete(w);
          if (err) reject(err); else resolve();
        },
      };
      const text = `${this.device.name} did not switch to ${antenna ? this.#nameOf(antenna) : 'no antenna'} within ${this.confirmMs} ms; is it allowed for the band of the port?`;
      w.timer = setTimeout(() => w.finish(new Error(text)), this.confirmMs);
      this.waiters.add(w);
    });
  }

  #nameOf(antenna) {
    const a = this.antennas.find((x) => x.index === antenna);
    return a && a.name ? `antenna ${antenna} (${a.name})` : `antenna ${antenna}`;
  }

  /** Names of the antennas as relay labels; `pins`: the antennas that exist and are set up. */
  async labels() {
    if (!this.linked && !this.checked) await new Promise((r) => { const t = setTimeout(r, LABEL_WAIT_MS); this.once('online', () => { clearTimeout(t); r(); }); }); // just added
    if (!this.antennas.length) return null;
    const row = Array.from({ length: StepText.PINS }, () => []);
    const list = this.antennas.filter((a) => a.index >= 1 && a.index <= MAX_ANTENNA);
    for (const a of list) row[a.index] = [a.name];
    const used = list.filter((a) => a.used);
    return { titles: [`Port ${PORT_NAMES[this.port]}`], labels: [row], pins: (used.length ? used : list).map((a) => a.index) };
  }

  /** "Test connection": what answers at this address? @returns {Promise<{version:string|null, antennas:number}>} */
  static probe({ host, port }, { timeoutMs = 9000, ...options } = {}) {
    return new Promise((resolve, reject) => {
      const c = new AntennaGeniusConnection({ name: 'The device', host, port, agPort: 1, heartbeatMs: 5000, failLimit: 1 }, { ...options, backoffMs: [timeoutMs * 2] });
      const end = (fn, v) => { clearTimeout(timer); c.close(); fn(v); };
      const timer = setTimeout(() => end(reject, new Error(c.error || 'no answer')), timeoutMs);
      c.on('link', () => end(resolve, { version: c.api.version, antennas: c.antennas.length }));
      c.on('online', (on) => { if (!on) end(reject, new Error(c.error || 'no answer')); });
      c.start();
    });
  }
}

/** null = not known: an antenna that a bank cannot show must not look like "no antenna" (a snapshot would switch it off). */
const valueOf = (antenna) => (antenna > MAX_ANTENNA ? null : antenna ? 1 << antenna : 0);

module.exports = { AntennaGeniusConnection };
