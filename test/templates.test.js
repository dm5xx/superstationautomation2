'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { ConfigValidator } = require('../src/core/model/ConfigValidator');
const T = require('../src/core/shared/ChainTemplates');
const { validConfig } = require('./fixtures');

const validator = new ConfigValidator();
/** The example config plus `buttons`: the validator must accept it. */
function assertValidWith(buttons) {
  const c = validConfig();
  c.buttons.push(...buttons);
  const issues = validator.validate(c);
  assert.deepStrictEqual(issues, [], JSON.stringify(issues));
}

test('every chain template has a builder or is "empty", and every check template a builder', () => {
  for (const c of T.CHAINS) {
    if (c.key === 'empty') continue;
    assert.throws(() => T.buildChain(c.key, {}, []), Error, c.key); // missing parameters are reported, not filled in
  }
  for (const c of T.CHECKS) assert.throws(() => T.buildCheck(c.key, {}), Error, c.key);
  assert.throws(() => T.buildChain('nope', {}), /Unknown template/);
  assert.throws(() => T.buildCheck('nope', {}), /Unknown check template/);
});

test('band switch: one bank step per device bank (exact value), optional Flex tune at the end', () => {
  const [b] = T.buildChain('bandSwitch', {
    title: '20 m', alt: 'Yagi', switches: [{ deviceId: 'remotius', bank: 0, pins: [2, 5] }, { deviceId: 'wt32', bank: 1, pins: [] }],
    flex: { radioId: 'flex', mhz: 14.2 },
  }, ['b20']);
  assert.strictEqual(b.id, '20-m');
  assert.deepStrictEqual(b.steps.map((s) => [s.type, s.value, s.command, s.delayMs]), [
    ['dc3', 36, undefined, 100], ['dc3', 0, undefined, 100], ['flex', undefined, 'slice tune 0 14.2', 0]]);
  const [noFlex] = T.buildChain('bandSwitch', { title: '40 m', switches: [{ deviceId: 'remotius', bank: 1, pins: [0] }], flex: null });
  assert.strictEqual(noFlex.steps.at(-1).delayMs, 0);
  assertValidWith([b, noFlex]);
  assert.throws(() => T.buildChain('bandSwitch', { title: 'x', switches: [] }), /at least one/);
  assert.throws(() => T.buildChain('bandSwitch', { title: 'x', switches: [{ deviceId: 'remotius', bank: 0, pins: [16] }] }), /0-15/);
  assert.throws(() => T.buildChain('bandSwitch', { title: 'x', switches: [{ deviceId: 'remotius', bank: 0, pins: [1] }], flex: { radioId: 'flex', mhz: 0 } }), /Frequency/);
  assert.throws(() => T.buildChain('bandSwitch', { title: '  ', switches: [{ deviceId: 'remotius', bank: 0, pins: [1] }] }), /Title/);
});

test('antenna select: exactly one relay of the bank on', () => {
  const [b] = T.buildChain('antennaSelect', { title: 'Yagi', deviceId: 'remotius', bank: 3, pin: 4 });
  assert.deepStrictEqual(b.steps, [{ type: 'dc3', deviceId: 'remotius', action: 'bank', bank: 3, value: 16, delayMs: 0 }]);
  assertValidWith([b]);
});

test('amp on/off: precondition check, warm-up before operate, reverse order when off; ids unique', () => {
  const taken = ['amp-on'];
  const [on, off] = T.buildChain('ampOnOff', {
    name: 'Amp', power: { deviceId: 'remotius', bank: 1, pin: 0 }, operate: { deviceId: 'remotius', bank: 1, pin: 1 }, warmupMs: 3000,
    needs: { deviceId: 'remotius', bank: 0, pin: 2 },
  }, taken);
  assert.deepStrictEqual([on.id, off.id, on.title, off.title], ['amp-on-2', 'amp-off', 'Amp on', 'Amp off']);
  assert.deepStrictEqual(on.steps.map((s) => s.type), ['sub', 'dc3', 'dc3']);
  assert.deepStrictEqual(on.steps[0].checks[0].conditions, [{ kind: 'pin', pin: 2, on: true }]);
  assert.deepStrictEqual(on.steps.slice(1).map((s) => [s.pin, s.on, s.delayMs]), [[0, true, 3000], [1, true, 0]]);
  assert.deepStrictEqual(off.steps.map((s) => [s.pin, s.on, s.delayMs]), [[1, false, 1000], [0, false, 0]]);
  const [on2, off2] = T.buildChain('ampOnOff', { name: 'PA', power: { deviceId: 'wt32', bank: 0, pin: 3 }, operate: null, needs: null });
  assert.deepStrictEqual([on2.steps.length, off2.steps.length, on2.steps[0].delayMs], [1, 1, 0]);
  assertValidWith([on, off, on2, off2]);
});

test('all off: value 0 on every bank of every chosen device', () => {
  const [b] = T.buildChain('allOff', { title: 'All off', devices: [{ deviceId: 'remotius', banks: 5 }, { deviceId: 'wt32', banks: 2 }] });
  assert.strictEqual(b.steps.length, 7);
  assert.ok(b.steps.every((s) => s.action === 'bank' && s.value === 0));
  assert.strictEqual(b.steps.at(-1).delayMs, 0);
  assertValidWith([b]);
  assert.throws(() => T.buildChain('allOff', { title: 'x', devices: [] }), /at least one device/);
});

test('check templates build valid checks: once without wait, repeat with wait; JSON values typed', () => {
  const checks = [
    T.buildCheck('relay', { deviceId: 'remotius', bank: 0, pin: 2, on: false, waitMs: 0 }),
    T.buildCheck('httpOk', { url: 'http://amp.local/', waitMs: 10000 }),
    T.buildCheck('jsonValue', { url: 'http://amp.local/api', path: 'temp', op: 'lt', value: '60', waitMs: 0 }),
    T.buildCheck('jsonValue', { url: 'http://amp.local/api', path: '$.state', op: 'eq', value: 'ready', waitMs: 500 }),
    T.buildCheck('flexTxOff', { radioId: 'flex', waitMs: 5000 }),
    T.buildCheck('flexBand', { radioId: 'flex', minHz: 14000000, maxHz: 14350000 }),
    T.buildCheck('notify', { url: 'http://node-red.local/hook' }),
  ];
  assert.deepStrictEqual(checks.map((c) => c.mode), ['once', 'repeat', 'once', 'repeat', 'repeat', 'once', undefined]);
  assert.deepStrictEqual([checks[1].intervalMs, checks[1].timeoutMs, checks[3].timeoutMs], [500, 10000, 1000]);
  assert.strictEqual(checks[0].conditions[0].on, false);
  assert.strictEqual(checks[2].conditions[0].value, 60);
  assert.strictEqual(checks[3].conditions[0].value, 'ready');
  assert.strictEqual(checks[6].fireAndForget, true);
  const b = { id: 'checked', title: 'Checked', alt: '', style: { ...T.STYLE }, steps: [{ type: 'sub', delayMs: 0, checks }], errorSteps: [] };
  assertValidWith([b]);
  assert.throws(() => T.buildCheck('jsonValue', { url: 'http://x/', path: 'a', op: 'gt', value: 'warm' }), /number/);
  assert.throws(() => T.buildCheck('flexBand', { radioId: 'flex', minHz: 2, maxHz: 1 }), /above/);
});

test('band presets are ordered, non-overlapping ranges that the Flex rule validator accepts', () => {
  const c = validConfig();
  c.flexRadios[0].rules = T.BANDS.map((b, i) => ({ id: `r${i}`, name: b.name, minHz: b.minHz, maxHz: b.maxHz, buttonId: 'b20' }));
  assert.deepStrictEqual(validator.validate(c), []);
  for (let i = 1; i < T.BANDS.length; i++) assert.ok(T.BANDS[i].minHz > T.BANDS[i - 1].maxHz);
  assert.strictEqual(T.tuneCommand('7.0745'), 'slice tune 0 7.0745');
  assert.strictEqual(T.valueOf([0, 15]), 0x8001);
});
