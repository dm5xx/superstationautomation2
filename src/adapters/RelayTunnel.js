'use strict';
const http = require('node:http');
const os = require('node:os');
const { WebSocket } = require('ws');
const { TUNNEL_HEADERS } = require('../core/relay/RelayService');

const CHUNK = 8 * 1024; // the portal takes frames up to 16 KB
const WINDOW = 256 * 1024; // bytes of one answer on the way to the browser: a film must not hold up the live data on a slow line
const MAX_WS_WAITING = 4 * 1024 * 1024; // the line does not take the live data any more
const CLOSE_REJECTED = 4003;
const CLOSE_REPLACED = 4001;
const TIMES = Object.freeze({
  connect: 15000, // TCP + TLS + upgrade + "ready"
  silence: 45000, // the portal pings every 20 s
  retryMin: 1000,
  retryMax: 60000,
  pairing: 30000, // key refused, but the owner may just be entering it in the portal ...
  rejected: 600000, // ... after PAIRING_TRIES ask rarely
  stable: 60000, // connected this long: the next loss starts with a short retry again
});
const PAIRING_TRIES = 20;
const URL_PATH = /^\/[\x21-\x7e]*$/;
// Both lists are in caesar/relay/tunnel.js too. "range" and "content-range" belong together (jumping inside a film).
// "x-ssa-active": the page's mark that somebody uses it (HttpServer: only use keeps a login alive).
const FORWARD = ['content-type', 'authorization', 'accept', 'cookie', 'if-none-match', 'range', 'if-range', 'x-ssa-active'];
const RETURN = ['content-type', 'content-disposition', 'content-security-policy', 'cache-control', 'retry-after', 'etag',
  'last-modified', 'allow', 'access-control-allow-origin', 'set-cookie', 'content-range', 'accept-ranges'];

/**
 * IRelayTunnel: outbound WebSocket to the Caesar Portal (caesar/relay/tunnel.js holds the frame contract, protocol 2).
 * Requests of the portal become plain HTTP requests to SSA²'s own web server, so login, rights and limits are the ones
 * of the LAN; browser WebSockets become WebSockets to /live. `target()` = {host, port} SSA² listens on.
 */
class RelayTunnel {
  /** @param {{target:() => {host:string, port:number}, key:string, log?:(m:string)=>void, times?:object, hostname?:string}} deps */
  constructor({ target, key, log = () => {}, times = {}, hostname = os.hostname() }) {
    Object.assign(this, { target, key, log, hostname });
    this.times = { ...TIMES, ...times };
    this.cfg = { enabled: false };
    this.ws = null;
    this.status = 'off'; // off | waiting | connecting | connected
    this.error = null;
    this.retryMs = 0;
    this.rejections = 0;
    this.requests = new Map();
    this.sockets = new Map();
  }

  state() {
    return { state: this.status, error: this.error };
  }

  configure(cfg) {
    this.cfg = cfg;
    this.#drop();
    this.error = null;
    this.retryMs = 0;
    this.rejections = 0;
    if (cfg.enabled) this.#connect();
    else this.status = 'off';
  }

  async close() {
    this.cfg = { enabled: false };
    this.#drop();
    this.status = 'off';
  }

  /** Ends the current connection without a retry. */
  #drop() {
    clearTimeout(this.retryTimer);
    clearTimeout(this.silenceTimer);
    const ws = this.ws;
    this.ws = null;
    this.#abortAll();
    if (!ws) return;
    ws.close(1000);
    setTimeout(() => ws.terminate(), 1000).unref();
  }

  #connect() {
    this.status = 'connecting';
    const ws = new WebSocket(this.cfg.url, { handshakeTimeout: this.times.connect, maxPayload: 64 * 1024, perMessageDeflate: false });
    this.ws = ws;
    this.readyAt = 0;
    const mine = (fn) => (...args) => { if (this.ws === ws) fn(...args); };
    ws.on('open', mine(() => {
      this.#alive(this.times.connect, 'the portal did not answer');
      ws.send(JSON.stringify({ t: 'hello', id: this.cfg.id, token: this.cfg.token, dev: 'SSA2', hostname: this.hostname.slice(0, 64), v: 2 }));
    }));
    ws.on('ping', mine(() => { if (this.readyAt) this.#alive(); }));
    ws.on('message', mine((data) => {
      let m;
      try { m = JSON.parse(data.toString()); } catch { return; }
      if (!m || typeof m !== 'object') return;
      if (this.readyAt) {
        this.#alive();
        this.#frame(m);
      } else if (m.t === 'ready') this.#ready(m, ws);
    }));
    ws.on('error', mine((e) => { this.error = RelayTunnel.#reason(e); }));
    ws.on('close', mine((code) => this.#closed(code)));
  }

  #ready(m, ws) {
    if (m.v !== 2) {
      this.error = 'this portal is too old for SSA² (it needs version 1.4.0 or newer)';
      this.tooOld = true;
      ws.close(1000);
      return;
    }
    this.readyAt = Date.now();
    this.status = 'connected';
    this.error = null;
    this.rejections = 0;
    this.log('remote access: connected to the portal');
    this.#alive();
  }

  #alive(ms = this.times.silence, why = 'the connection to the portal went silent') {
    clearTimeout(this.silenceTimer);
    this.silenceTimer = setTimeout(() => {
      this.error = why;
      if (this.ws) this.ws.terminate();
    }, ms);
  }

  #closed(code) {
    clearTimeout(this.silenceTimer);
    this.ws = null;
    this.#abortAll();
    const wasReady = this.readyAt;
    let wait;
    if (code === CLOSE_REJECTED) {
      this.rejections += 1;
      this.error = 'the portal does not know this id and key yet (or refused them)';
      wait = this.rejections <= PAIRING_TRIES ? this.times.pairing : this.times.rejected;
    } else if (code === CLOSE_REPLACED) {
      this.error = 'another SSA² uses the same id and key';
      wait = this.times.retryMax;
    } else if (this.tooOld) {
      this.tooOld = false;
      wait = this.times.rejected;
    } else {
      if (wasReady && Date.now() - wasReady >= this.times.stable) this.retryMs = 0;
      this.retryMs = Math.min(this.times.retryMax, Math.max(this.times.retryMin, this.retryMs * 2));
      wait = this.retryMs * (0.75 + Math.random() / 2);
      if (!this.error) this.error = 'the portal closed the connection';
    }
    if (wasReady) this.log(`remote access: ${this.error}`);
    this.status = 'waiting';
    this.retryTimer = setTimeout(() => this.#connect(), wait);
  }

  static #reason(e) {
    if (e.code === 'ENOTFOUND' || e.code === 'EAI_AGAIN') return 'the name of the portal cannot be found (DNS)';
    if (e.code === 'ECONNREFUSED') return 'the portal refused the connection';
    if (e.code === 'ETIMEDOUT' || /timed out|timeout/i.test(e.message)) return 'the portal does not answer';
    return `connection to the portal failed: ${e.message}`;
  }

  // ---------- frames of the portal
  #send(frame, done) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(frame), done);
  }

  #frame(m) {
    if (m.t === 'req') return this.#request(m);
    if (m.t === 'ws') return this.#socket(m);
    if (m.t === 'wm' || m.t === 'wx') {
      const s = this.sockets.get(m.c);
      if (!s) return undefined;
      if (m.t === 'wx') {
        this.sockets.delete(m.c);
        s.terminate();
      } else if (s.readyState === WebSocket.OPEN) s.send(Buffer.from(String(m.b || ''), 'base64').toString('utf8'));
      return undefined;
    }
    const r = this.requests.get(m.i);
    if (!r) return undefined;
    if (m.t === 'b') {
      const buf = Buffer.from(String(m.b || ''), 'base64');
      if (buf.length && r.hasBody) r.req.write(buf, () => { if (this.requests.get(m.i) === r) this.#send({ t: 'ack', i: m.i, n: buf.length }); });
      if (m.e === 1) r.req.end();
    } else if (m.t === 'ack') {
      if (Number.isInteger(m.n)) r.onWay = Math.max(0, r.onWay - m.n);
      if (r.onWay < WINDOW && r.res) r.res.resume();
    } else if (m.t === 'x') {
      this.requests.delete(m.i);
      r.req.destroy();
    }
    return undefined;
  }

  /** Where SSA² listens, and the headers that mark a request as "came through the portal". */
  #local(m) {
    const { host, port } = this.target();
    const address = !host || host === '0.0.0.0' ? '127.0.0.1' : host === '::' ? '::1' : host;
    const h = m.h && typeof m.h === 'object' ? m.h : {};
    const headers = {};
    for (const k of FORWARD) if (typeof h[k] === 'string') headers[k] = h[k];
    headers[TUNNEL_HEADERS.key] = this.key;
    headers[TUNNEL_HEADERS.ip] = String(m.ip || '').replace(/[^0-9a-fA-F.:]/g, '').slice(0, 45);
    headers[TUNNEL_HEADERS.user] = String(m.user || '').replace(/[^\w.-]/g, '').slice(0, 32);
    return { address, port, headers };
  }

  #request(m) {
    const { i } = m;
    const giveUp = () => { if (this.requests.delete(i)) this.#send({ t: 'x', i }); };
    if (typeof m.u !== 'string' || !URL_PATH.test(m.u) || typeof m.m !== 'string') return this.#send({ t: 'x', i });
    const { address, port, headers } = this.#local(m);
    // Node frames a body by itself only for POST and PUT; a DELETE body without it would run into the next request
    const hasBody = m.m !== 'GET' && m.m !== 'HEAD';
    if (hasBody) headers['transfer-encoding'] = 'chunked';
    let req;
    try {
      req = http.request({ host: address, port, method: m.m, path: m.u, headers });
    } catch {
      return this.#send({ t: 'x', i }); // a method or header Node refuses
    }
    const r = { req, res: null, onWay: 0, hasBody };
    this.requests.set(i, r);
    req.on('error', giveUp);
    req.on('response', (res) => {
      r.res = res;
      const h = {};
      for (const k of RETURN) if (res.headers[k] !== undefined) h[k] = res.headers[k];
      this.#send({ t: 'res', i, s: res.statusCode, h });
      res.on('data', (d) => {
        if (this.requests.get(i) !== r) return;
        for (let o = 0; o < d.length; o += CHUNK) this.#send({ t: 'b', i, b: d.subarray(o, o + CHUNK).toString('base64'), e: 0 });
        r.onWay += d.length;
        if (r.onWay >= WINDOW) res.pause();
      });
      res.on('end', () => {
        if (res.complete && this.requests.delete(i)) this.#send({ t: 'b', i, b: '', e: 1 });
      });
      res.on('error', giveUp);
      res.on('close', giveUp); // cut off in the middle
    });
    return undefined;
  }

  #socket(m) {
    const { c } = m;
    if (typeof m.u !== 'string' || !URL_PATH.test(m.u)) return this.#send({ t: 'wx', c, code: 1011, why: '' });
    const { address, port, headers } = this.#local(m);
    const s = new WebSocket(`ws://${address.includes(':') ? `[${address}]` : address}:${port}${m.u}`, { headers, perMessageDeflate: false });
    this.sockets.set(c, s);
    s.on('message', (data) => {
      if (this.sockets.get(c) !== s || !this.ws) return;
      if (this.ws.bufferedAmount > MAX_WS_WAITING) { // too slow for live data: the page connects again
        s.terminate();
        return;
      }
      for (let o = 0; o < data.length; o += CHUNK) this.#send({ t: 'wm', c, b: data.subarray(o, o + CHUNK).toString('base64'), e: o + CHUNK >= data.length ? 1 : 0 });
    });
    s.on('error', () => {}); // refused upgrade (no login): 'close' follows
    s.on('close', (code, why) => {
      if (this.sockets.get(c) !== s) return;
      this.sockets.delete(c);
      this.#send({ t: 'wx', c, code, why: why.toString() });
    });
    return undefined;
  }

  #abortAll() {
    const requests = [...this.requests.values()];
    const sockets = [...this.sockets.values()];
    this.requests.clear();
    this.sockets.clear();
    for (const r of requests) r.req.destroy();
    for (const s of sockets) s.terminate();
  }
}

module.exports = { RelayTunnel };
