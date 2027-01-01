'use strict';
const BankLabels = require('../core/shared/BankLabels');
const { EventEmitter } = require('node:events');
const WebSocket = require('ws');
const { progress, parseStatus, buttonsOf } = require('../core/exec/CommandBuilder');
const StepText = require('../core/shared/StepText');
const { apiVersionOf } = require('../core/exec/Dc3ApiVersion');

const WS_PATH = '/xxws';
const WS_PROTOCOL = 'cors'; // DeviceClass3 echoes the requested subprotocol (Mongoose mg_ws_upgrade)
const BACKOFF_MS = [0, 1000, 2000, 4000, 8000, 15000, 30000]; // phase 9: reconnect at once, then back off
const STABLE_MS = 10000; // a link that lasted this long starts the backoff from the beginning again
const REQUEST_TIMEOUT_MS = 3000;
const WAIT_POLL_MS = 500; // status over HTTP while the device holds a relay back
const CONFIRM_MS = 3000; // decision 2026-12-15: a command counts only when a status shows it within 3 s

/**
 * IDeviceConnection for a DC3 / qro.cz controller (protocol: ~/knowledge/proto/qro-cz-devices.md, texts from
 * DeviceClass3 DeviceApi.cpp / PttMonitor.cpp, simulated by station-sim).
 * - WebSocket ws://host:port/xxws (subprotocol "cors") always: status broadcasts and PTT pushes; reconnect at
 *   once, then with backoff 1 s .. 30 s.
 * - Heartbeat (phase 9, user decisions 2026-12-15): "G" every device.heartbeatMs over the open WebSocket; the
 *   status answer gives the latency. device.failLimit beats in a row without any message = link lost (the socket
 *   is dropped and reconnected).
 * - While the WebSocket is down, HTTP Get/ every heartbeatMs keeps status, latency and the online flag. The device
 *   is offline when the WebSocket is down and failLimit Get/ in a row failed (after a heartbeat loss the WebSocket
 *   misses count, so one failed Get/ decides). Before the first verdict the device is "connecting" (checked false).
 * - Commands per WebSocket (s/, S/) or HTTP (/set, /Set) as the device's transport says; transport ws with the
 *   WebSocket down goes over HTTP ("http-fallback").
 * - Answers carry no request id: a command is done when a status (WS broadcast or HTTP reply) shows its expected
 *   pin/value, recognised by content; otherwise it fails after CONFIRM_MS. HTTP "Rejected" and 404 (locked)
 *   fail at once, so does a status with LockStatus true.
 * - Relays that the device switches on later (API 1.2 "W<bank>", up to 10 min and a transmission): the command waits as
 *   long as the device reports them (user decision 2027-01-01), until `signal` ends it, the link is lost or the device
 *   dropped the relay. HTTP: the status is polled every WAIT_POLL_MS meanwhile, unless the WebSocket is up and pushes it.
 * - API version (phase 13): GET /ESPStatus once per online period, at the first status with LockStatus false
 *   (firmware before API 1.0 unlocks the device on /ESPStatus). apiVersion: undefined = not known yet, null = before
 *   1.0, else "<major>.<minor>". A failed request is tried again at the next status; a link loss or offline verdict
 *   asks again (restart after a firmware update).
 */
class Dc3Connection extends EventEmitter {
  constructor(device, { log = () => {}, confirmMs = CONFIRM_MS, backoffMs = BACKOFF_MS, now = Date.now } = {}) {
    super();
    this.device = device;
    this.base = `http://${device.host}:${device.port}`;
    this.log = log;
    this.confirmMs = confirmMs;
    this.backoffMs = backoffMs;
    this.now = now;
    this.beatMs = device.heartbeatMs;
    this.failLimit = device.failLimit;
    this.ws = null;
    this.linked = false;
    this.httpAlive = false;
    this.httpMisses = 0;
    this.checked = false;
    this.latencyMs = null;
    this.beatSentAt = null;
    this.beatMisses = 0;
    this.status = null;
    this.waiters = new Set();
    this.attempt = 0;
    this.orders = 0; // counts sent and answered HTTP commands: a poll they overtook is out of date
    this.closed = false;
    this.timer = null;
    this.pollTimer = null;
    this.beatTimer = null;
    this.labelCache = null;
    this.apiVersion = undefined;
    this.apiAsked = false;
  }

  get online() {
    return this.linked || this.httpAlive;
  }

  get via() {
    if (this.device.transport === 'http') return this.online ? 'http' : null;
    if (this.linked) return 'ws';
    return this.httpAlive ? 'http-fallback' : null;
  }

  start() {
    this.closed = false;
    this.#connect();
    this.#schedulePoll(0);
  }

  async close() {
    this.closed = true;
    clearTimeout(this.timer);
    clearTimeout(this.pollTimer);
    clearTimeout(this.beatTimer);
    if (this.ws) this.ws.terminate();
    this.ws = null;
    this.#failWaiters('connection closed');
  }

  #connect() {
    if (this.closed) return;
    let ws;
    try {
      ws = new WebSocket(`ws://${this.device.host}:${this.device.port}${WS_PATH}`, WS_PROTOCOL, { handshakeTimeout: REQUEST_TIMEOUT_MS });
    } catch (e) {
      // an address the URL parser refuses (ConfigValidator refuses it too): never a WebSocket, and no retry. The
      // HTTP poll fails on the same address and gives the offline verdict after failLimit attempts.
      this.log(`${this.device.name}: address ${this.device.host}:${this.device.port} cannot be used (${e.message})`);
      return;
    }
    this.ws = ws;
    let lostByBeat = false;
    let openedAt = null;
    ws.on('open', () => {
      openedAt = this.now();
      this.beatMisses = 0;
      this.#setLinked(true);
      this.#beat(ws, () => { lostByBeat = true; });
    });
    ws.on('message', (data) => this.#message(data.toString()));
    ws.on('error', () => {}); // 'close' follows
    ws.on('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      clearTimeout(this.beatTimer);
      this.beatSentAt = null;
      const wasLinked = this.linked;
      if (wasLinked) {
        // the device was alive a moment ago: online until HTTP misses too (after a heartbeat loss one miss decides)
        this.httpAlive = true;
        this.httpMisses = lostByBeat ? this.failLimit - 1 : 0;
      }
      this.#setLinked(false);
      // one sent over HTTP goes on with the poll, so does one the device has confirmed as waiting
      for (const w of [...this.waiters]) if (w.via === 'ws' && !w.waited) w.finish(new Error(`${this.device.name}: connection lost`));
      if (this.closed) return;
      // a device that accepts and drops at once must not be reconnected in a tight loop (log/toast storm)
      if (openedAt !== null && this.now() - openedAt >= STABLE_MS) this.attempt = 0;
      const wait = this.backoffMs[Math.min(this.attempt, this.backoffMs.length - 1)];
      this.attempt += 1;
      this.timer = setTimeout(() => this.#connect(), wait);
      if (wasLinked) this.#schedulePoll(0); // a failed reconnect attempt does not count as an extra miss
    });
  }

  /** Sends "G" now and every beatMs; failLimit beats without any message in between drop the socket. */
  #beat(ws, onLost) {
    if (this.closed || this.ws !== ws) return;
    if (this.beatSentAt !== null) {
      this.beatMisses += 1;
      if (this.beatMisses >= this.failLimit) {
        this.log(`${this.device.name}: no answer to ${this.beatMisses} heartbeats, reconnecting`);
        onLost();
        ws.terminate();
        return;
      }
    }
    this.beatSentAt = this.now();
    ws.send('G');
    this.beatTimer = setTimeout(() => this.#beat(ws, onLost), this.beatMs);
  }

  #setLinked(on) {
    if (this.linked === on) return;
    const wasOnline = this.online;
    this.linked = on;
    if (on) this.checked = true;
    this.labelCache = on ? this.labelCache : null;
    if (!on) this.apiAsked = false; // a restart (firmware update) drops the link: ask again
    this.emit('link', on);
    if (wasOnline !== this.online) this.emit('online', this.online);
  }

  #message(text) {
    this.beatMisses = 0; // any message shows the device is alive
    let obj;
    try {
      obj = JSON.parse(text);
    } catch {
      return; // not JSON: nothing SSA² needs
    }
    if (obj && Object.prototype.hasOwnProperty.call(obj, 'IsPTT')) {
      if (Number.isInteger(obj.B)) this.emit('ptt', { bank: obj.B, on: obj.IsPTT === 1 });
      return;
    }
    const st = parseStatus(obj);
    if (!st) return;
    if (this.beatSentAt !== null) {
      this.#setLatency(this.now() - this.beatSentAt);
      this.beatSentAt = null;
    }
    this.#status(st);
  }

  #setLatency(ms) {
    this.latencyMs = ms;
    this.emit('health');
  }

  #status(st) {
    this.status = st;
    if (!st.locked && !this.apiAsked) this.#askApi();
    this.emit('status', st);
    for (const w of [...this.waiters]) w.see(st);
  }

  async #askApi() {
    this.apiAsked = true;
    try {
      const res = await this.#get('/ESPStatus', REQUEST_TIMEOUT_MS);
      if (this.closed) return;
      let version;
      try {
        version = res.status === 200 ? apiVersionOf(JSON.parse(res.text)) : undefined;
      } catch {
        version = undefined;
      }
      if (version === undefined || version === this.apiVersion) return; // no ESPStatus: version stays unknown
      this.apiVersion = version;
      this.emit('health');
    } catch {
      if (!this.closed) this.apiAsked = false; // unreachable: try again at the next status
    }
  }

  /** @param {import('../core/ports').Dc3Command} cmd */
  async switch(cmd, options = {}) {
    if (this.device.transport === 'http') return { ...await this.#httpSwitch(cmd, options), via: 'http' };
    if (this.ws && this.linked) return { ...await this.#wsSwitch(cmd, options), via: 'ws' };
    return { ...await this.#httpSwitch(cmd, options), via: 'http-fallback' };
  }

  /** Resolves when a status shows the command as applied. `see(status)` is called for every status. */
  #confirmation(cmd, via, { signal, acceptWaiting = false, onWaiting = () => {} }) {
    let w;
    const { buttons, bank, mask } = cmd.expect;
    const pins = () => (buttons ? BankLabels.buttonPins(this.labelCache, bank, 31 - Math.clz32(mask)) : undefined);
    const promise = new Promise((resolve, reject) => {
      const arm = (text) => {
        clearTimeout(w.timer);
        w.timer = setTimeout(() => w.finish(new Error(text())), this.confirmMs);
      };
      const stop = () => w.finish(new Error(`${this.device.name}: stopped while the device held ${cmd.ws} back`));
      w = {
        cmd, via, waiting: false, waited: false, timer: null,
        finish: (err, status) => {
          clearTimeout(w.timer);
          this.waiters.delete(w);
          if (signal) signal.removeEventListener('abort', stop);
          if (err) reject(err);
          else resolve({ status, ...(w.waited ? { waited: true } : {}) });
        },
        see: (st) => {
          const now = progress(st, cmd.expect, pins());
          if (now === 'done') w.finish(null, st);
          else if (now === 'waiting') this.#held(w, st, { signal, stop, acceptWaiting, onWaiting });
          else if (st.locked) w.finish(new Error(`${this.device.name} is locked, ${cmd.ws} not applied`));
          else if (w.waiting) { // dropped; but a status from before the command may still arrive, so the next ones decide
            w.waiting = false;
            arm(() => `${this.device.name} took ${cmd.ws}, held it back (pause or delay set in the device) and then dropped it: it was switched off there, by its emergency stop or a restart. Switch again`);
          }
        },
      };
      arm(() => this.#notApplied(cmd));
      this.waiters.add(w);
    });
    return { promise, see: w.see };
  }

  /** The device took the command and switches a relay on later. */
  #held(w, st, { signal, stop, acceptWaiting, onWaiting }) {
    clearTimeout(w.timer);
    w.waiting = true;
    if (w.waited) return;
    w.waited = true;
    if (acceptWaiting) w.finish(null, st);
    else if (signal && signal.aborted) stop();
    else {
      if (signal) signal.addEventListener('abort', stop, { once: true });
      if (!this.linked) this.#schedulePoll(WAIT_POLL_MS);
      onWaiting();
      // other relays of the bank may wait too: only the board knows which ones belong to the button
      if (w.cmd.expect.buttons && !this.labelCache) this.labels().then(() => { if (this.waiters.has(w) && this.status) w.see(this.status); });
    }
  }

  #wsSwitch(cmd, options) {
    const { promise } = this.#confirmation(cmd, 'ws', options);
    this.ws.send(cmd.ws);
    return promise;
  }

  async #httpSwitch(cmd, options) {
    let res;
    this.orders += 1;
    try {
      res = await this.#get(cmd.http, this.confirmMs);
    } catch (e) {
      throw new Error(`${this.device.name} not reachable (${e.message})`);
    } finally {
      this.orders += 1;
    }
    if (this.closed) throw new Error(`${this.device.name}: connection closed`); // a wait would never end: nobody polls any more
    if (res.status === 404) throw new Error(`${this.device.name} is locked (HTTP 404 for ${cmd.http})`);
    let obj = null;
    try {
      obj = JSON.parse(res.text);
    } catch { /* handled below */ }
    if (obj && obj.Status === 'Rejected') throw new Error(`${this.device.name} rejected ${cmd.http}`);
    const st = parseStatus(obj);
    if (!st) throw new Error(`${this.device.name} sent no status for ${cmd.http} (HTTP ${res.status})`);
    this.#httpAnswered();
    this.#status(st);
    const now = progress(st, cmd.expect);
    if (now === 'no') throw new Error(this.#notApplied(cmd));
    if (now === 'done') return { status: st };
    const { promise, see } = this.#confirmation(cmd, 'http', options);
    see(st);
    return promise;
  }

  #notApplied(cmd) {
    const v = this.status ? this.status.values[cmd.expect.bank] : undefined;
    const now = Number.isInteger(v) ? ` (bank ${cmd.expect.bank} is ${v})` : '';
    const on = StepText.pinsOf(buttonsOf(this.status, cmd.expect.bank) || 0);
    const held = on.length ? `; virtual buttons on: ${on.join(', ')}, their relays cannot go off alone` : '';
    return `${this.device.name} did not apply ${cmd.ws} within ${this.confirmMs} ms${now}${held}`;
  }

  #failWaiters(reason) {
    for (const w of [...this.waiters]) w.finish(new Error(`${this.device.name}: ${reason}`));
  }

  #schedulePoll(ms) {
    clearTimeout(this.pollTimer);
    if (this.closed) return;
    this.pollTimer = setTimeout(() => this.#poll(), ms);
  }

  /** HTTP Get/ while the WebSocket is down (the WebSocket heartbeat covers the other case). */
  async #poll() {
    if (this.closed || this.linked) return;
    const t0 = this.now();
    let answered = false;
    const { orders } = this;
    try {
      const res = await this.#get('/Get/', Math.min(REQUEST_TIMEOUT_MS, this.beatMs));
      const st = parseStatus(JSON.parse(res.text));
      if (!st) throw new Error('no DC3 status');
      if (this.closed || this.linked) return;
      this.#setLatency(this.now() - t0);
      this.#httpAnswered();
      answered = true;
      if (orders === this.orders) this.#status(st);
    } catch {
      if (this.closed || this.linked) return;
      this.#httpMissed();
    }
    const held = answered && [...this.waiters].some((w) => w.waited); // after a miss at the usual pace: failLimit counts beats
    this.#schedulePoll(held ? Math.min(WAIT_POLL_MS, this.beatMs) : this.beatMs);
  }

  #httpAnswered() {
    const was = this.online;
    this.httpMisses = 0;
    this.httpAlive = true;
    this.checked = true;
    if (was !== this.online) this.emit('online', this.online);
  }

  #httpMissed() {
    const was = this.online;
    const wasChecked = this.checked;
    this.httpMisses += 1;
    if (this.httpMisses >= this.failLimit) {
      this.httpAlive = false;
      this.checked = true;
      this.latencyMs = null;
      this.apiAsked = false;
      this.#failWaiters('not reachable any more');
    }
    if (was !== this.online || wasChecked !== this.checked) this.emit('online', this.online);
  }

  /** caesar GET /api/settings (titles, labels, virtual buttons, BCD codes); null for devices without it (porcellus). Cached per link. */
  async labels() {
    if (this.labelCache) return this.labelCache;
    try {
      const res = await this.#get('/api/settings', REQUEST_TIMEOUT_MS);
      if (res.status !== 200) return null;
      this.labelCache = BankLabels.checked(JSON.parse(res.text));
      return this.labelCache;
    } catch {
      return null;
    }
  }

  async #get(path, timeoutMs) {
    const res = await fetch(this.base + path, { signal: AbortSignal.timeout(timeoutMs) });
    return { status: res.status, text: await res.text() };
  }
}

module.exports = { Dc3Connection, CONFIRM_MS };
