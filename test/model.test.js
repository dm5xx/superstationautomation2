'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { ConfigValidator } = require('../src/core/model/ConfigValidator');
const { SnapshotValidator } = require('../src/core/model/SnapshotValidator');
const { Migrations, configMigrations, emptyConfig } = require('../src/core/model/Migrations');
const { validConfig } = require('./fixtures');

const v = new ConfigValidator();
const paths = (cfg) => v.validate(cfg).map((i) => i.path);

test('the full example config and the empty config are valid', () => {
  assert.deepStrictEqual(v.validate(validConfig()), []);
  assert.deepStrictEqual(v.validate(emptyConfig()), []);
});

test('missing required values are reported, never filled in', () => {
  const c = validConfig();
  delete c.devices[0].holdMs;
  delete c.buttons[0].steps[0].delayMs;
  delete c.buttons[0].style.fg;
  const before = JSON.stringify(c);
  assert.deepStrictEqual(paths(c), ['devices[0].holdMs', 'buttons[0].style.fg', 'buttons[0].steps[0].delayMs']);
  assert.strictEqual(JSON.stringify(c), before, 'validation must not change the data');
});

test('bank and pin must be inside the device limits', () => {
  const c = validConfig();
  c.buttons[0].steps[0].bank = 5; // remotius has banks 0-4
  c.buttons[0].steps[0].pin = 16;
  c.buttons[0].steps[1].value = 65536;
  const issues = v.validate(c);
  assert.deepStrictEqual(issues.map((i) => i.path), ['buttons[0].steps[0].bank', 'buttons[0].steps[0].pin', 'buttons[0].steps[1].value']);
  assert.match(issues[0].message, /banks 0-4/);
});

test('cross references: unknown device, radio, button; duplicate ids', () => {
  const c = validConfig();
  c.buttons[0].steps[0].deviceId = 'nope';
  c.buttons[0].steps[2].radioId = 'nope';
  c.groups[0].buttonIds.push('missing');
  c.flexRadios[0].rules[0].buttonId = 'missing';
  c.devices[1].id = 'remotius';
  assert.deepStrictEqual(paths(c).sort(), [
    'buttons[0].steps[0].deviceId', 'buttons[0].steps[2].radioId', 'devices[1].id',
    'flexRadios[0].rules[0].buttonId', 'groups[0].buttonIds[1]',
  ]);
});

test('checks: timeout > interval, valid regex and JSON path, condition kind fits the source', () => {
  const c = validConfig();
  const [get, post, ff, dc3] = c.buttons[0].steps[4].checks;
  get.timeoutMs = 500; // == interval
  get.conditions[1].path = 'a..b';
  post.conditions[0].value = '([unclosed';
  dc3.conditions.push({ kind: 'status', op: '2xx' });
  ff.conditions = [{ kind: 'status', op: '2xx' }];
  assert.deepStrictEqual(paths(c), [
    'buttons[0].steps[4].checks[0].timeoutMs',
    'buttons[0].steps[4].checks[0].conditions[1].path',
    'buttons[0].steps[4].checks[1].conditions[0].value',
    'buttons[0].steps[4].checks[2].conditions',
    'buttons[0].steps[4].checks[3].conditions[2].kind',
  ]);
});

test('numeric comparison needs a number; fire-and-forget only for HTTP', () => {
  const c = validConfig();
  const checks = c.buttons[0].steps[4].checks;
  checks[0].conditions[2].value = '60';
  checks[4].fireAndForget = true;
  assert.deepStrictEqual(paths(c), [
    'buttons[0].steps[4].checks[0].conditions[2].value',
    'buttons[0].steps[4].checks[4].fireAndForget',
    'buttons[0].steps[4].checks[4].conditions',
  ]);
});

test('sub-chains and error chains cannot be empty or nested wrongly', () => {
  const c = validConfig();
  c.buttons[0].steps = [];
  c.buttons[0].errorSteps.push({ type: 'sub', delayMs: 0, checks: [] });
  assert.deepStrictEqual(paths(c), ['buttons[0].steps', 'buttons[0].errorSteps[1].checks']);
});

test('frequency rule range and colors', () => {
  const c = validConfig();
  c.flexRadios[0].rules[0].maxHz = 14000000;
  c.buttons[0].style.accent = 'red';
  assert.deepStrictEqual(paths(c), ['flexRadios[0].rules[0].maxHz', 'buttons[0].style.accent']);
});

test('assertValid throws a ValidationError listing the issues', () => {
  const c = validConfig();
  c.devices[0].port = 0;
  assert.throws(() => v.assertValid(c), (e) => e.name === 'ValidationError' && e.issues[0].path === 'devices[0].port');
});

test('snapshot validation', () => {
  const s = new SnapshotValidator();
  const ok = { schemaVersion: 1, name: 'cqww2025cw', createdAt: '2026-12-15T10:00:00.000Z', devices: [{ deviceId: 'remotius', banks: [1, 0, 8, 0, 0] }] };
  assert.deepStrictEqual(s.validate(ok), []);
  const bad = { ...ok, name: '../x', devices: [{ deviceId: 'a', banks: [70000] }, { deviceId: 'a', banks: [0] }] };
  assert.deepStrictEqual(s.validate(bad).map((i) => i.path), ['name', 'devices[0].banks[0]', 'devices[1].deviceId']);
});

test('migrations run step by step and refuse newer or unversioned documents', () => {
  const m = new Migrations('demo', 3, { 1: (d) => ({ ...d, b: 1 }), 2: (d) => ({ ...d, c: d.b + 1 }) });
  const input = { schemaVersion: 1, a: 0 };
  const { doc, migrated, from } = m.run(input);
  assert.deepStrictEqual(doc, { schemaVersion: 3, a: 0, b: 1, c: 2 });
  assert.strictEqual(migrated, true);
  assert.strictEqual(from, 1);
  assert.deepStrictEqual(input, { schemaVersion: 1, a: 0 }, 'input is not mutated');
  assert.strictEqual(m.run({ schemaVersion: 3 }).migrated, false);
  assert.throws(() => m.run({ schemaVersion: 4 }), /newer than this software/);
  assert.throws(() => m.run({}), /schemaVersion missing/);
  assert.throws(() => new Migrations('gap', 3, { 1: (d) => d }).run({ schemaVersion: 1 }), /no migration from schemaVersion 2/);
  assert.strictEqual(configMigrations.current, 3);
});

test('config migration 1 -> 2 -> 3 adds rulesEnabled (off) to every Flex radio, settings, and keeps the rest', () => {
  const v1 = validConfig();
  v1.schemaVersion = 1;
  delete v1.flexRadios[0].rulesEnabled;
  delete v1.settings;
  const { doc } = configMigrations.run(v1);
  assert.strictEqual(doc.schemaVersion, 3);
  assert.strictEqual(doc.flexRadios[0].rulesEnabled, false);
  assert.deepStrictEqual(doc.settings, { updateCheck: true });
  assert.deepStrictEqual(new ConfigValidator().validate(doc), []);
  assert.deepStrictEqual(configMigrations.run({ schemaVersion: 1, devices: [], buttons: [], groups: [] }).doc.flexRadios, []);
});
