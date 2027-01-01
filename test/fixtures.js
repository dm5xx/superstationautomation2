'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** Listener rule for the TX slice of all radios; `extra` overrides any field. */
const listenerRule = (id, minHz, maxHz, onButtonId, extra = {}) => ({
  id, name: id, enabled: true, source: 'flex', run: '', role: '', radioIds: null, slices: 'tx', rxAnt: '', txAnt: '', minHz, maxHz, onButtonId, offButtonId: null, ...extra,
});

/** A complete, valid configuration that uses every step, check and condition type once. */
function validConfig() {
  return {
    schemaVersion: 11, schedules: [],
    dashboards: [{ id: 'main', name: 'Main' }],
    devices: [
      { id: 'remotius', name: 'REMOTIUS', kind: 'dc3', host: '127.0.0.1', port: 5901, transport: 'ws', banks: 5, txSource: 'ptt', holdMs: 1000, simulated: false, heartbeatMs: 5000, failLimit: 3, offlineAfterMs: 30000, offlineButtonId: null, onlineButtonId: null, pos: null },
      { id: 'wt32', name: 'WT32', kind: 'dc3', host: 'wt32.local', port: 5904, transport: 'http', banks: 2, txSource: 'none', holdMs: 0, simulated: false, heartbeatMs: 5000, failLimit: 3, offlineAfterMs: 30000, offlineButtonId: null, onlineButtonId: null, pos: null },
    ],
    flexRadios: [
      {
        id: 'flex', name: 'FLEX-6600', host: '192.168.0.50', port: 4992, settleMs: 200, quietMs: 500, enabled: true, rulesEnabled: true, program: null, simulated: false, pos: null,
      },
    ],
    loggers: [{ id: 'pc1', name: 'Contest PC', station: 'CONTEST-PC1', quietMs: 500, rulesEnabled: true }],
    rules: [
      listenerRule('r20', 14000000, 14350000, 'b20', { name: '20 m', radioIds: ['flex'] }),
      listenerRule('l20', 14000000, 14350000, 'b20', { name: '20 m run', source: 'logger', radioIds: ['pc1'], slices: ['R2'], run: 'run', role: 'M', rxAnt: '3' }),
    ],
    buttons: [
      {
        id: 'b20', title: '20 m', alt: 'Yagi + BPF 20', style: { accent: '#32cd32', bg: '#24272d', fg: '#ffffff' },
        steps: [
          { type: 'dc3', deviceId: 'remotius', action: 'pin', bank: 0, pin: 2, on: true, delayMs: 100 },
          { type: 'dc3', deviceId: 'remotius', action: 'bank', bank: 2, value: 8, delayMs: 100 },
          { type: 'flex', radioId: 'flex', command: 'slice tune 0 14.200', delayMs: 0 },
          { type: 'http', url: 'http://127.0.0.1:5910/ok', delayMs: 0 },
          {
            type: 'sub', delayMs: 200, checks: [
              {
                source: { kind: 'get', url: 'http://127.0.0.1:5910/ok' }, mode: 'repeat', intervalMs: 500, timeoutMs: 5000,
                fireAndForget: false, skipInTest: false, delayMs: 0,
                conditions: [
                  { kind: 'status', op: '2xx' },
                  { kind: 'json', path: 'state', op: 'eq', value: 'ready' },
                  { kind: 'json', path: '$.temp', op: 'lt', value: 60 },
                ],
              },
              {
                source: { kind: 'post', url: 'https://amp.local/api', body: '{"q":1}', headers: { 'Content-Type': 'application/json' } },
                mode: 'once', timeoutMs: 2000, fireAndForget: false, skipInTest: true, delayMs: 0,
                conditions: [{ kind: 'text', op: 'regex', value: '^AMP (READY|OK)$' }, { kind: 'status', op: 'eq', value: 200 }],
              },
              {
                source: { kind: 'get', url: 'http://node-red.local/notify' }, fireAndForget: true, skipInTest: false, delayMs: 0, conditions: [],
              },
              {
                source: { kind: 'dc3', deviceId: 'remotius', bank: 0 }, mode: 'once', timeoutMs: 1000, fireAndForget: false,
                skipInTest: false, delayMs: 0,
                conditions: [{ kind: 'pin', pin: 2, on: true }, { kind: 'bankValue', op: 'ge', value: 4 }],
              },
              {
                source: { kind: 'flex', radioId: 'flex' }, mode: 'once', timeoutMs: 1000, fireAndForget: false, skipInTest: false,
                delayMs: 0,
                conditions: [{ kind: 'txFreq', minHz: 14000000, maxHz: 14350000 }, { kind: 'mode', value: 'USB' }, { kind: 'txOff' }],
              },
            ],
          },
        ],
        errorSteps: [{ type: 'dc3', deviceId: 'remotius', action: 'bank', bank: 0, value: 0, delayMs: 0 }],
      },
    ],
    groups: [{ id: 'bands', name: 'Bänder', dashboardId: 'main', collapsed: false, buttonIds: ['b20'] }],
    settings: { updateCheck: true, locator: '', stationRules: '', logger: { enabled: false, port: 12060 }, simulator: { controlPort: 15900 }, notifications: { webhooks: [] } },
  };
}

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssa2-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Fast IPasswordHasher for unit tests (the real ScryptHasher is tested on its own). */
const fakeHasher = {
  hash: async (p) => `fake$${p}`,
  verify: async (p, stored) => stored === `fake$${p}`,
};

function fakeClock(start = 1_700_000_000_000) {
  return { t: start, now() { return this.t; }, advance(ms) { this.t += ms; } };
}

const flush = async (n = 5) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

/** ITimer on a fakeClock: sleeps resolve only when advance() moves the clock past them (in time order). */
function fakeTimer(clock) {
  const pending = [];
  return {
    pending,
    sleep(ms, signal) {
      return new Promise((resolve, reject) => {
        if (signal && signal.aborted) return reject(signal.reason);
        const t = { at: clock.now() + ms, resolve };
        pending.push(t);
        if (signal) {
          signal.addEventListener('abort', () => {
            const i = pending.indexOf(t);
            if (i >= 0) pending.splice(i, 1);
            reject(signal.reason);
          }, { once: true });
        }
        return undefined;
      });
    },
    async advance(ms) {
      const end = clock.now() + ms;
      for (;;) {
        await flush();
        pending.sort((a, b) => a.at - b.at);
        if (!pending.length || pending[0].at > end) break;
        const t = pending.shift();
        clock.t = Math.max(clock.t, t.at);
        t.resolve();
      }
      clock.t = end;
      await flush();
    },
  };
}

/**
 * IDeviceConnection double: applies commands to its own bank values (or not, with `apply = false`), records
 * them in `sent`, and lets a test push PTT and link changes.
 */
function fakeConnection(device, { banks = device.banks || 2 } = {}) {
  const { EventEmitter } = require('node:events');
  const { applied } = require('../src/core/exec/CommandBuilder');
  const c = new EventEmitter();
  Object.assign(c, {
    device, online: true, checked: true, linked: true, via: 'ws', latencyMs: 3, status: { values: new Array(banks).fill(0), locked: false },
    sent: [], apply: true, failWith: null,
    later: 0, // relays that go on only with turnOn() (DC3 API 1.2 "W<bank>")
    start() {}, async close() {},
    async switch(cmd, { signal, acceptWaiting, onWaiting } = {}) {
      c.sent.push(cmd.ws);
      if (c.failWith) throw new Error(c.failWith);
      if (c.apply) {
        const { bank, mask, value } = cmd.expect;
        const was = c.status.waiting || c.status.values.map(() => 0);
        const added = value & ~c.status.values[bank] & c.later;
        const waiting = was.map((v, b) => (b === bank ? (v & ~mask) | added : v));
        const { waiting: _old, ...rest } = c.status;
        c.status = { ...rest, values: c.status.values.map((v, b) => (b === bank ? (v & ~mask) | (value & ~added) : v)), ...(waiting.some(Boolean) ? { waiting } : {}) };
        c.emit('status', c.status);
        if (added && acceptWaiting) return { status: c.status, via: c.via, waited: true };
        if (added) {
          if (onWaiting) onWaiting();
          await new Promise((resolve, reject) => {
            const see = () => { if (!c.status.waiting) { c.off('status', see); resolve(); } };
            c.on('status', see);
            if (signal) signal.addEventListener('abort', () => { c.off('status', see); reject(new Error(`${device.name}: stopped while waiting`)); }, { once: true });
          });
        }
      }
      if (!applied(c.status, cmd.expect)) throw new Error(`${device.name} did not apply ${cmd.ws}`);
      return { status: c.status, via: c.via };
    },
    async labels() { return null; },
    /** The relays that wait go on (or, with false, the device drops them). */
    turnOn(on = true) {
      const { waiting = [], ...rest } = c.status;
      c.status = { ...rest, values: rest.values.map((v, b) => (on ? v | (waiting[b] || 0) : v)) };
      c.emit('status', c.status);
    },
    setLink(on) { c.linked = on; c.online = on; c.via = on ? 'ws' : null; c.emit('link', on); c.emit('online', on); },
    /** WebSocket down, HTTP still answers: commands take the HTTP fallback. */
    setFallback() { c.linked = false; c.online = true; c.via = 'http-fallback'; c.emit('link', false); c.emit('online', true); },
    ptt(bank, on) { c.emit('ptt', { bank, on }); },
    /** DC3 API version from /ESPStatus: "1.0", null (before 1.0) or undefined (not known). */
    setApi(v) { c.apiVersion = v; c.emit('health'); },
  });
  return c;
}

/** Tiny client that keeps the session cookie like a browser. */
function client(base) {
  let cookie = '';
  const call = async (method, path, body, headers = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0].endsWith('=') ? '' : set.split(';')[0];
    const text = await res.text();
    return { status: res.status, headers: res.headers, data: text ? JSON.parse(text) : null, setCookie: set };
  };
  return { call, get cookie() { return cookie; } };
}

module.exports = { validConfig, listenerRule, tempDir, fakeHasher, fakeClock, fakeTimer, fakeConnection, flush, client };
