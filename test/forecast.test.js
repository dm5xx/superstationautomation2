'use strict';
// Gray dashboard buttons: ChainForecast (would the chain fail now?) and ButtonStates / LiveHub (kept up to date).
// The band buttons of two stations are compared with real runs from every state in two-stations.test.js.
const test = require('node:test');
const assert = require('node:assert');
const WebSocket = require('ws');
const { ChainForecast } = require('../src/core/exec/ChainForecast');
const { emptyConfig } = require('../src/core/model/Migrations');
const { dev, pin, bankStep, btn, guardHarness, appHarness } = require('./harness');
const { builder } = require('./fixtures-data/two-stations');

const check = (source, conditions, extra = {}) => ({ source, conditions, mode: 'once', intervalMs: 500, timeoutMs: 1000, fireAndForget: false, skipInTest: false, delayMs: 0, ...extra });
const sub = (...checks) => ({ type: 'sub', delayMs: 0, checks });
const relay = (deviceId, bank, p, on, extra) => sub(check({ kind: 'dc3', deviceId, bank }, [{ kind: 'pin', pin: p, on }], extra));
const off = (deviceId, bank, pins, extra = {}) => ({ type: 'dc3', deviceId, action: 'off', bank, pins, delayMs: 0, ...extra });

function setup(radio = null) {
  const h = guardHarness([dev('a'), dev('n', { txSource: 'none', host: '10.0.0.9' })]);
  const f = new ChainForecast({ devices: h.registry, guard: h.guard, radios: { info: (id) => (id === 'r' ? radio : null) } });
  const values = (id, ...v) => { h.conns[id].status = { ...h.conns[id].status, values: v }; };
  return { ...h, values, why: (...steps) => { const r = f.blocker(steps); return r && r.text; }, f };
}

test('forecast: a relay check that does not hold blocks and names the relay; earlier steps of the chain count', () => {
  const h = setup();
  h.values('a', 0, 8);
  assert.deepStrictEqual(h.f.blocker([relay('a', 1, 3, false)]), { text: 'A: bank 1: pin 3 is on', pin: { deviceId: 'a', bank: 1, pin: 3, on: true } });
  assert.deepStrictEqual(h.f.blocker([relay('a', 0, 2, true)]).pin, { deviceId: 'a', bank: 0, pin: 2, on: false });
  assert.strictEqual(h.why(relay('a', 1, 3, true)), null);
  assert.strictEqual(h.why(off('a', 1, [3]), relay('a', 1, 3, false)), null, 'the chain switches it off itself');
  assert.match(h.why(pin('a', 0, 2, true), relay('a', 0, 2, false)), /pin 2 is on/);
  assert.match(h.why(bankStep('a', 1, 4), relay('a', 1, 3, true)), /pin 3 is off/);
  assert.match(h.why(sub(check({ kind: 'dc3', deviceId: 'a', bank: 1 }, [{ kind: 'bankValue', op: 'eq', value: 9 }]))), /bank value 8/);
});

test('forecast: says nothing where it is not certain', () => {
  const h = setup();
  h.values('a', 0, 8);
  assert.strictEqual(h.why(pin('a', 1, 5, true), relay('a', 1, 3, true)), null, 'the board may clear relay 3 (group)');
  assert.strictEqual(h.why(pin('a', 1, 5, true), relay('a', 1, 3, false)), null);
  assert.match(h.why(pin('a', 1, 5, true), relay('a', 1, 4, true)), /pin 4 is off/, 'but it never switches one on');
  assert.strictEqual(h.why(pin('a', 1, 5, true), sub(check({ kind: 'dc3', deviceId: 'a', bank: 1 }, [{ kind: 'bankValue', op: 'eq', value: 1 }]))), null);
  const maybe = { onlyIf: [{ bank: 1, pin: 3, on: true }] };
  assert.strictEqual(h.why(pin('a', 1, 5, true), { ...pin('a', 0, 1, true), ...maybe }, relay('a', 0, 1, true)), null, 'a step that may be skipped');
  assert.match(h.why(pin('a', 1, 5, true), { ...pin('a', 0, 1, true), ...maybe }, relay('a', 0, 2, true)), /pin 2 is off/);
  assert.strictEqual(h.why(relay('a', 1, 3, false, { mode: 'repeat' }), relay('a', 1, 3, false)), null, 'waits for a change');
  assert.strictEqual(h.why(sub(check({ kind: 'get', url: 'http://x/' }, [{ kind: 'status', op: '2xx' }]))), null);
  h.values('n', 1);
  assert.match(h.why({ type: 'http', url: 'http://10.0.0.7/x', delayMs: 0 }, relay('n', 0, 0, false)), /pin 0 is on/);
  assert.strictEqual(h.why({ type: 'http', url: 'http://10.0.0.9/set0/0/0', delayMs: 0 }, relay('n', 0, 0, false)), null, 'the address switches this board');
});

test('forecast: onlyIf skips a step like the real chain', () => {
  const h = setup();
  h.conns.n.setLink(false);
  const skipped = { ...pin('n', 0, 1, true), onlyIf: [{ deviceId: 'a', bank: 0, pin: 0, on: true }] };
  assert.strictEqual(h.why(skipped), null, 'offline board, but its step is not needed');
  h.values('a', 1, 0);
  assert.match(h.why(skipped), /N is not connected/);
});

test('forecast: offline, locked, missing bank, unknown device', () => {
  const h = setup();
  h.conns.n.setLink(false);
  assert.match(h.why(pin('n', 0, 1, true)), /N is not connected/);
  h.conns.n.checked = false;
  assert.strictEqual(h.why(pin('n', 0, 1, true)), null, 'no verdict yet right after the start');
  h.conns.a.status = { values: [2, 0], locked: true };
  assert.match(h.why(pin('a', 0, 1, true)), /A is locked/);
  assert.strictEqual(h.why(off('a', 0, [3])), null, 'nothing to switch');
  assert.match(h.why(off('a', 0, [1])), /locked/);
  assert.match(h.why(relay('a', 7, 0, false)), /no bank 7/);
  assert.match(h.why(pin('zzz', 0, 0, true)), /not configured/);
  h.conns.a.status = null;
  assert.strictEqual(h.why(pin('a', 0, 1, true)), null, 'no status yet');
});

test('forecast: TX and an unknown TX state do not block, the chain waits', () => {
  const h = setup();
  h.conns.a.ptt(0, true);
  assert.strictEqual(h.guard.state('a'), 'tx');
  assert.strictEqual(h.why(pin('a', 0, 1, true)), null);
  h.conns.a.setLink(false);
  assert.strictEqual(h.guard.state('a'), 'unknown');
  assert.strictEqual(h.why(pin('a', 0, 1, true), relay('a', 0, 5, true)), null);
});

test('forecast: Flex radio offline or its check not met', () => {
  const radio = { name: 'Flex', online: true, usable: true, transmitting: false, tx: { hz: 14e6, mode: 'CW' } };
  const mode = sub(check({ kind: 'flex', radioId: 'r' }, [{ kind: 'mode', value: 'USB' }]));
  const cmd = { type: 'flex', radioId: 'r', command: 'slice set 0 mode=USB', delayMs: 0 };
  const h = setup(radio);
  assert.match(h.why(mode), /Flex: mode is CW, expected USB/);
  assert.strictEqual(h.why(cmd, mode), null, 'the chain sets it first');
  assert.strictEqual(setup({ ...radio, usable: false }).why(mode), null);
  assert.match(setup({ ...radio, online: false }).why(cmd), /Flex is not connected/);
  assert.match(setup(null).why(cmd), /not configured/);
});

test('active: the relays are as the chain leaves them; only the last command per relay counts', () => {
  const h = setup();
  const on = (...steps) => h.f.active(steps);
  h.values('a', 0b0100, 8);
  assert.strictEqual(on(pin('a', 0, 2, true)), true);
  assert.strictEqual(on(pin('a', 0, 2, true), pin('a', 1, 3, false)), false);
  assert.strictEqual(on(pin('a', 0, 2, true), off('a', 1, [0, 1])), true);
  assert.strictEqual(on(bankStep('a', 0, 0), pin('a', 0, 2, true)), true, 'all off first, then this one');
  assert.strictEqual(on(pin('a', 0, 5, true), pin('a', 0, 5, false)), true, 'a pulse');
  assert.strictEqual(on(bankStep('a', 0, 0b0110)), false);
  assert.strictEqual(on(relay('a', 0, 2, false), pin('a', 0, 2, true)), true, 'a check asks for the time before the run');
  assert.strictEqual(on(relay('a', 0, 2, true)), false, 'no relay step: nothing to say');
  const only = (cond) => ({ ...pin('a', 1, 0, true), onlyIf: [cond] });
  assert.strictEqual(on(pin('a', 0, 2, true), only({ bank: 0, pin: 2, on: false })), true, 'the step is left out');
  assert.strictEqual(on(pin('a', 0, 2, true), only({ bank: 0, pin: 2, on: true })), false);
  assert.strictEqual(on(only({ bank: 0, pin: 2, on: false })), false, 'every step left out');
  h.conns.n.setLink(false);
  assert.strictEqual(on(pin('a', 0, 2, true), pin('n', 0, 1, true)), false, 'state of the other board not known');
  assert.strictEqual(on(pin('a', 0, 2, true), only({ deviceId: 'n', bank: 0, pin: 2, on: true })), false);
  assert.strictEqual(on(pin('a', 9, 2, false)), false, 'no such bank');
});

test('active: a step with ignoreState switches but does not count', () => {
  const h = setup();
  const on = (...steps) => h.f.active(steps);
  const quiet = (s) => ({ ...s, ignoreState: true });
  h.values('a', 0b0100, 8);
  assert.strictEqual(on(pin('a', 0, 2, true), pin('a', 1, 1, true)), false);
  assert.strictEqual(on(pin('a', 0, 2, true), quiet(pin('a', 1, 1, true))), true);
  assert.strictEqual(on(pin('a', 0, 5, true), quiet(pin('a', 1, 1, true))), false, 'the other relays still count');
  assert.strictEqual(on(pin('a', 0, 2, true), pin('a', 0, 5, true), quiet(pin('a', 0, 5, true))), true, 'the last command of a relay decides');
  assert.strictEqual(on(quiet(pin('a', 0, 2, true))), false, 'nothing left that counts');
  assert.strictEqual(on(quiet(pin('a', 1, 1, true)), { ...pin('a', 0, 2, true), onlyIf: [{ bank: 1, pin: 1, on: true }] }), true, 'later conditions see it switched');
  h.conns.n.setLink(false);
  assert.strictEqual(on(pin('a', 0, 2, true), quiet(pin('n', 0, 1, true))), true, 'its device may be offline');
});

test('active: two radios, the band button is lit with and without the PTT relay (seen on the station 2026-12-29)', () => {
  const h = setup();
  const steps = builder('a', 'n').band({ a: 2, b: 8, ptt: 1 }, 'b', 'Loop');
  h.values('n', 0, 2);
  h.values('a', 0, 2048, 256, 0);
  assert.strictEqual(h.f.active(steps), true);
  h.values('a', 0, 2048, 256, 2);
  assert.strictEqual(h.f.active(steps), true);
  h.values('n', 0, 1);
  assert.strictEqual(h.f.active(steps), false, 'another antenna');
});

test('button states: pushed to the browsers when a relay changes, only when something changed', async (t) => {
  const { app, port, admin, conns } = await appHarness(t);
  const cfg = { ...emptyConfig(), devices: [dev('a', { txSource: 'none' })], buttons: [btn('x', [relay('a', 1, 3, false), pin('a', 0, 1, true)])] };
  await app.config.replace(cfg);
  const cookie = (await fetch(`http://127.0.0.1:${port}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'admin', password: 'geheim123' }) })).headers.get('set-cookie').split(';')[0];
  const got = [];
  const ws = new WebSocket(`ws://127.0.0.1:${port}/live`, { headers: { Cookie: cookie } });
  t.after(() => ws.terminate());
  ws.on('message', (m) => { const d = JSON.parse(m); if (d.buttons) got.push(d); });
  const until = async (fn, what) => { for (let i = 0; i < 200; i++) { if (fn()) return; await new Promise((r) => { setTimeout(r, 20); }); } assert.fail(what); };
  await until(() => got.length, 'hello');
  assert.deepStrictEqual([got[0].type, got[0].buttons], ['hello', { blocked: {}, active: [] }]);
  const set = (v) => { conns.a.status = { ...conns.a.status, values: v }; conns.a.emit('status', conns.a.status); };
  set([0, 8]);
  await until(() => got.length === 2, 'blocked');
  assert.deepStrictEqual(got[1], { type: 'buttons', buttons: { blocked: { x: { text: 'A: bank 1: pin 3 is on', pin: { deviceId: 'a', bank: 1, pin: 3, on: true } } }, active: [] } });
  set([1, 8]); // another relay: same result, no message
  set([2, 0]);
  await until(() => got.length === 3, 'free again');
  assert.deepStrictEqual(got[2].buttons, { blocked: {}, active: ['x'] });
  assert.ok(admin);
});
