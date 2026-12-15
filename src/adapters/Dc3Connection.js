'use strict';
const { EventEmitter } = require('node:events');
const WebSocket = require('ws');
const { applied, parseStatus } = require('../core/exec/CommandBuilder');

const WS_PATH = '/xxws';
const WS_PROTOCOL = 'cors'; // DeviceClass3 echoes the requested subprotocol (Mongoose mg_ws_upgrade)
const BACKOFF_MS = [1000, 2000, 4000, 8000, 15000, 30000];
const POLL_MS = 5000; // HTTP Get/ while the WebSocket is down
const REQUEST_TIMEOUT_MS = 3000;
const CONFIRM_MS = 3000; // decision 2026-12-15: a command counts only when a status shows it within 3 s

/**
 * IDeviceConnection for a DC3 / qro.cz controller (protocol: ~/knowledge/proto/qro-cz-devices.md, texts from
 * DeviceClass3 DeviceApi.cpp / PttMonitor.cpp, simulated by station-sim).
 * - WebSocket ws://host:port/xxws (subprotocol "cors") always: status broadcasts and PTT pushes; "G" after
 *   connecting; reconnect with backoff 1 s .. 30 s.
 * - Commands per WebSocket (s/, S/) or HTTP (/set, /Set) as the device's transport says.
 * - Answers carry no request id: a command is done when a status (WS broadcast or HTTP reply) shows its expected
 *   pin/value, recognised by content; otherwise it fails after CONFIRM_MS. HTTP "Rejected" and 404 (locked)
 *   fail at once, so does a status with LockStatus true.
 * - While the WebSocket is down, HTTP Get/ polling keeps the status and online flag up to date.
 */
class Dc3Connection extends EventEmitter {
  constructor(device, { log = () => {}, confirmMs = CONFIRM_MS, backoffMs = BACKOFF_MS, pollMs = POLL_MS } = {}) {
    super();
    this.device = device;
    this.base = `http://${device.host}:${device.port}`;
    this.log = log;
    this.confirmMs = confirmMs;
    this.backoffMs = backoffMs;
    this.pollMs = pollMs;
    this.ws = null;
    this.linked = false;
    this.httpOk = false;
    this.status = null;
    this.waiters = new Set();
    this.attempt = 0;
    this.closed = false;
    this.timer = null;
    this.pollTimer = null;
    this.labelCache = null;
  }

  get online() {
    return this.linked || this.httpOk;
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
    if (this.ws) this.ws.terminate();
    this.ws = null;
    this.#failWaiters('connection closed');
  }

  #connect() {
    if (this.closed) return;
    const ws = new WebSocket(`ws://${this.device.host}:${this.device.port}${WS_PATH}`, WS_PROTOCOL, { handshakeTimeout: REQUEST_TIMEOUT_MS });
    this.ws = ws;
    ws.on('open', () => {
      this.attempt = 0;
      this.#setLinked(true);
      ws.send('G');
    });
    ws.on('message', (data) => this.#message(data.toString()));
    ws.on('error', () => {}); // 'close' follows
    ws.on('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.#setLinked(false);
      this.#failWaiters('connection lost');
      if (this.closed) return;
      const wait = this.backoffMs[Math.min(this.attempt, this.backoffMs.length - 1)];
      this.attempt += 1;
      this.timer = setTimeout(() => this.#connect(), wait);
      this.#schedulePoll(0);
    });
  }

  #setLinked(on) {
    if (this.linked === on) return;
    const wasOnline = this.online;
    this.linked = on;
    this.labelCache = on ? this.labelCache : null;
    this.emit('link', on);
    if (wasOnline !== this.online) this.emit('online', this.online);
  }

  #message(text) {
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
    if (st) this.#status(st);
  }

  #status(st) {
    this.status = st;
    this.emit('status', st);
    for (const w of [...this.waiters]) {
      if (applied(st, w.cmd.expect)) w.finish(null, st);
      else if (st.locked) w.finish(new Error(`${this.device.name} is locked, ${w.cmd.ws} not applied`));
    }
  }

  /** @param {import('../core/ports').Dc3Command} cmd */
  switch(cmd) {
    return this.device.transport === 'http' ? this.#httpSwitch(cmd) : this.#wsSwitch(cmd);
  }

  #wsSwitch(cmd) {
    if (!this.ws || !this.linked) return Promise.reject(new Error(`${this.device.name} is not connected`));
    return new Promise((resolve, reject) => {
      const w = {
        cmd,
        finish: (err, st) => {
          clearTimeout(w.t);
          this.waiters.delete(w);
          if (err) reject(err);
          else resolve(st);
        },
      };
      w.t = setTimeout(() => w.finish(new Error(this.#notApplied(cmd))), this.confirmMs);
      this.waiters.add(w);
      this.ws.send(cmd.ws);
    });
  }

  async #httpSwitch(cmd) {
    let res;
    try {
      res = await this.#get(cmd.http, this.confirmMs);
    } catch (e) {
      throw new Error(`${this.device.name} not reachable (${e.message})`);
    }
    if (res.status === 404) throw new Error(`${this.device.name} is locked (HTTP 404 for ${cmd.http})`);
    let obj = null;
    try {
      obj = JSON.parse(res.text);
    } catch { /* handled below */ }
    if (obj && obj.Status === 'Rejected') throw new Error(`${this.device.name} rejected ${cmd.http}`);
    const st = parseStatus(obj);
    if (!st) throw new Error(`${this.device.name} sent no status for ${cmd.http} (HTTP ${res.status})`);
    this.httpOk = true;
    this.#status(st);
    if (!applied(st, cmd.expect)) throw new Error(this.#notApplied(cmd));
    return st;
  }

  #notApplied(cmd) {
    const v = this.status ? this.status.values[cmd.expect.bank] : undefined;
    const now = Number.isInteger(v) ? ` (bank ${cmd.expect.bank} is ${v})` : '';
    return `${this.device.name} did not apply ${cmd.ws} within ${this.confirmMs} ms${now}`;
  }

  #failWaiters(reason) {
    for (const w of [...this.waiters]) w.finish(new Error(`${this.device.name}: ${reason}`));
  }

  #schedulePoll(ms) {
    clearTimeout(this.pollTimer);
    if (this.closed) return;
    this.pollTimer = setTimeout(() => this.#poll(), ms);
  }

  async #poll() {
    if (this.closed) return;
    if (this.linked) {
      this.httpOk = false; // the WebSocket carries the status; polling pauses
      return;
    }
    const was = this.online;
    try {
      const res = await this.#get('/Get/', REQUEST_TIMEOUT_MS);
      const st = parseStatus(JSON.parse(res.text));
      this.httpOk = Boolean(st);
      if (st && !this.closed) this.#status(st);
    } catch {
      this.httpOk = false;
    }
    if (this.closed) return;
    if (was !== this.online) this.emit('online', this.online);
    this.#schedulePoll(this.pollMs);
  }

  /** caesar GET /api/settings (titles, labels); null for devices without it (porcellus). Cached per link. */
  async labels() {
    if (this.labelCache) return this.labelCache;
    try {
      const res = await this.#get('/api/settings', REQUEST_TIMEOUT_MS);
      if (res.status !== 200) return null;
      const s = JSON.parse(res.text);
      if (!Array.isArray(s.titles) || !Array.isArray(s.labels)) return null;
      this.labelCache = { titles: s.titles, labels: s.labels };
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
