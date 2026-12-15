'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** A complete, valid configuration that uses every step, check and condition type once. */
function validConfig() {
  return {
    schemaVersion: 1,
    devices: [
      { id: 'remotius', name: 'REMOTIUS', kind: 'dc3', host: '127.0.0.1', port: 5901, transport: 'ws', banks: 5, txSource: 'ptt', holdMs: 1000 },
      { id: 'wt32', name: 'WT32', kind: 'dc3', host: 'wt32.local', port: 5904, transport: 'http', banks: 2, txSource: 'none', holdMs: 0 },
    ],
    flexRadios: [
      {
        id: 'flex', name: 'FLEX-6600', host: '192.168.0.50', port: 4992, settleMs: 200, quietMs: 500,
        rules: [{ id: 'r20', name: '20 m', minHz: 14000000, maxHz: 14350000, buttonId: 'b20' }],
      },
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
    groups: [{ id: 'bands', name: 'Bänder', collapsed: false, buttonIds: ['b20'] }],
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

module.exports = { validConfig, tempDir, fakeHasher, fakeClock };
