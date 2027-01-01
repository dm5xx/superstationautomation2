'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { ConfigValidator } = require('../src/core/model/ConfigValidator');
const { SnapshotValidator } = require('../src/core/model/SnapshotValidator');
const { Migrations, configMigrations, emptyConfig, DEVICE_LINK_DEFAULTS } = require('../src/core/model/Migrations');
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
  c.rules[0].onButtonId = 'missing';
  c.devices[1].id = 'remotius';
  assert.deepStrictEqual(paths(c).sort(), [
    'buttons[0].steps[0].deviceId', 'buttons[0].steps[2].radioId', 'devices[1].id',
    'groups[0].buttonIds[1]', 'rules[0].onButtonId',
  ]);
});

test('a button belongs to one group at most', () => {
  const c = validConfig();
  c.groups.push({ id: 'g2', name: 'Other', dashboardId: 'main', collapsed: false, buttonIds: [c.groups[0].buttonIds[0]] });
  const issues = new ConfigValidator().validate(c);
  assert.deepStrictEqual(issues.map((i) => i.path), ['groups[1].buttonIds[0]']);
  assert.match(issues[0].message, /already in group/);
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
  c.rules[0].maxHz = 14000000;
  c.buttons[0].style.accent = 'red';
  assert.deepStrictEqual(paths(c), ['buttons[0].style.accent', 'rules[0].maxHz']);
});

test('the host of a DC3 device must be one the URL parser takes: its connection builds ws:// and http:// addresses from it', () => {
  for (const host of ['192.168.1.300', '1.2.3.4.5', 'wt32.1', '4294967296']) {
    assert.throws(() => new URL(`ws://${host}:5901/xxws`), /Invalid URL/, host);
    const c = validConfig();
    c.devices[0].host = host; // DC3
    // Antenna Genius and Flex radio use plain TCP: such a host is merely offline there and must not stop the station
    Object.assign(c.devices[1], { kind: 'ag', transport: 'tcp', banks: 1, agPort: 1, host });
    c.flexRadios[0].host = host;
    const issues = v.validate(c);
    assert.deepStrictEqual(issues.map((i) => i.path), ['devices[0].host'], host);
    assert.match(issues[0].message, /host name or an IPv4 address/);
  }
  for (const host of ['192.168.1.30', 'wt32', 'wt32.local', 'shack-pc.fritz.box']) {
    const c = validConfig();
    c.devices[0].host = host;
    c.flexRadios[0].host = host;
    assert.deepStrictEqual(paths(c), [], host);
  }
  const c = validConfig();
  c.devices[1].host = 'a b';
  c.flexRadios[0].host = 'flex/1';
  assert.deepStrictEqual(paths(c), ['devices[1].host', 'flexRadios[0].host'], 'the plain pattern still counts everywhere');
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

const switches = (b, id) => [...b.steps, ...b.errorSteps].some((st) => st.type === 'dc3' && st.deviceId === id);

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
  assert.strictEqual(configMigrations.current, 11);
});

test('config migration 1 -> 11 adds rulesEnabled (off), settings, simulated (false) + simulator page port, keeps the rest', () => {
  const v1 = validConfig();
  v1.schemaVersion = 1;
  delete v1.flexRadios[0].rulesEnabled;
  delete v1.settings;
  for (const x of [...v1.devices, ...v1.flexRadios]) { delete x.simulated; delete x.pos; }
  for (const d of v1.devices) for (const k of Object.keys(DEVICE_LINK_DEFAULTS)) delete d[k];
  const { doc } = configMigrations.run(v1);
  assert.strictEqual(doc.schemaVersion, 11);
  assert.ok([...doc.devices, ...doc.flexRadios].every((x) => x.pos === null));
  assert.strictEqual(doc.flexRadios[0].rulesEnabled, false);
  assert.deepStrictEqual(doc.settings, { updateCheck: true, locator: '', stationRules: '', logger: { enabled: false, port: 12060 }, simulator: { controlPort: 15900 }, notifications: { webhooks: [] } });
  assert.ok([...doc.devices, ...doc.flexRadios].every((x) => x.simulated === false));
  assert.deepStrictEqual(new ConfigValidator().validate(doc), []);
  assert.deepStrictEqual(configMigrations.run({ schemaVersion: 1, devices: [], buttons: [], groups: [] }).doc.flexRadios, []);
});

test('config migration 3 -> 5 keeps network settings and an existing simulated flag', () => {
  const v3 = validConfig();
  v3.schemaVersion = 3;
  v3.settings = { updateCheck: false, network: { lan: true, port: 8080 } };
  delete v3.devices[1].simulated;
  const { doc } = configMigrations.run(v3);
  assert.deepStrictEqual(doc.settings, { updateCheck: false, locator: '', stationRules: '', network: { lan: true, port: 8080 }, logger: { enabled: false, port: 12060 }, simulator: { controlPort: 15900 }, notifications: { webhooks: [] } });
  assert.strictEqual(doc.devices[0].simulated, false);
  assert.strictEqual(doc.devices[1].simulated, false);
});

test('config migration 4 -> 5 adds the link watch defaults per device and an empty webhook list', () => {
  const v4 = validConfig();
  v4.schemaVersion = 4;
  delete v4.settings.notifications;
  for (const d of v4.devices) for (const k of Object.keys(DEVICE_LINK_DEFAULTS)) delete d[k];
  v4.devices[1].heartbeatMs = 2000; // a value that is already there stays
  const { doc } = configMigrations.run(v4);
  assert.deepStrictEqual(doc.devices[0], { ...v4.devices[0], ...DEVICE_LINK_DEFAULTS });
  assert.strictEqual(doc.devices[1].heartbeatMs, 2000);
  assert.deepStrictEqual(doc.settings.notifications, { webhooks: [] });
  assert.deepStrictEqual(new ConfigValidator().validate(doc), []);
});

test('config migration 5 -> 6 adds pos null (automatic place in the Overview); positions are validated', () => {
  const v5 = validConfig();
  v5.schemaVersion = 5;
  for (const x of [...v5.devices, ...v5.flexRadios]) delete x.pos;
  v5.devices[1].pos = { x: 0.5, y: 0.25 }; // an existing value stays
  const { doc } = configMigrations.run(v5);
  assert.strictEqual(doc.devices[0].pos, null);
  assert.deepStrictEqual(doc.devices[1].pos, { x: 0.5, y: 0.25 });
  assert.strictEqual(doc.flexRadios[0].pos, null);
  assert.deepStrictEqual(new ConfigValidator().validate(doc), []);
  const bad = validConfig();
  bad.devices[0].pos = { x: 1.5, y: 'a', z: 1 };
  bad.devices[1].pos = [0, 0];
  delete bad.flexRadios[0].pos;
  assert.deepStrictEqual(new ConfigValidator().validate(bad).map((i) => i.path).sort(),
    ['devices[0].pos', 'devices[0].pos.x', 'devices[0].pos.y', 'devices[1].pos', 'flexRadios[0].pos']);
});

test('link watch, offline/online chains and webhooks are validated', () => {
  const cfg = validConfig();
  Object.assign(cfg.devices[0], { heartbeatMs: 500, failLimit: 0, offlineAfterMs: -1, offlineButtonId: 'nope', onlineButtonId: 7 });
  Object.assign(cfg.devices[1], { offlineButtonId: cfg.buttons[0].id, onlineButtonId: cfg.buttons[0].id });
  cfg.settings.notifications.webhooks = [
    { id: 'w1', name: 'Chat', url: 'https://chat.example/hook', enabled: true, events: ['device-offline', 'run-failed'] },
    { id: 'w1', name: 'x'.repeat(61), url: 'ftp://x', enabled: 'yes', events: ['boom', 'restore', 'restore'] },
  ];
  const paths = new ConfigValidator().validate(cfg).map((i) => i.path).sort();
  assert.deepStrictEqual(paths, [
    'devices[0].failLimit', 'devices[0].heartbeatMs', 'devices[0].offlineAfterMs', 'devices[0].offlineButtonId',
    'devices[0].onlineButtonId',
    ...(switches(cfg.buttons[0], 'wt32') ? ['devices[1].offlineButtonId'] : []),
    'settings.notifications.webhooks[1].enabled', 'settings.notifications.webhooks[1].id', 'settings.notifications.webhooks[1].events',
    'settings.notifications.webhooks[1].events[0]', 'settings.notifications.webhooks[1].name', 'settings.notifications.webhooks[1].url',
  ].sort());
});

test('the offline chain of a device must not switch that device', () => {
  const cfg = validConfig();
  const b = cfg.buttons[0];
  const own = b.steps.find((st) => st.type === 'dc3');
  const d = cfg.devices.findIndex((x) => x.id === own.deviceId);
  cfg.devices[d].offlineButtonId = b.id;
  cfg.devices[d].onlineButtonId = b.id; // the online chain may switch it
  const issues = new ConfigValidator().validate(cfg);
  assert.deepStrictEqual(issues.map((i) => i.path), [`devices[${d}].offlineButtonId`]);
  assert.match(issues[0].message, /offline when the chain runs/);
});

test('simulated devices/radios: host 127.0.0.1, at most 16 banks, unique ports apart from the simulator page', () => {
  const cfg = validConfig();
  Object.assign(cfg.devices[0], { simulated: true, host: '127.0.0.1', port: 15901, banks: 5 });
  Object.assign(cfg.devices[1], { simulated: true, host: '127.0.0.1', port: 15902, banks: 2 });
  Object.assign(cfg.flexRadios[0], { simulated: true, host: '127.0.0.1', port: 15903 });
  assert.deepStrictEqual(new ConfigValidator().validate(cfg), []);
  cfg.devices[0].banks = 17;
  cfg.devices[1].host = 'wt32.local';
  cfg.flexRadios[0].port = 15902;
  cfg.devices[0].port = 15900;
  cfg.flexRadios[0].host = '10.0.0.1';
  const paths = new ConfigValidator().validate(cfg).map((i) => `${i.path}: ${i.message}`);
  assert.deepStrictEqual(paths.sort(), [
    'devices[0].banks: a simulated device has at most 16 banks',
    'devices[0].port: port 15900 is used by the simulator page',
    'devices[1].host: a simulated device runs on 127.0.0.1',
    'flexRadios[0].host: a simulated radio runs on 127.0.0.1',
    'flexRadios[0].port: port 15902 is already used by simulated "WT32"',
  ]);
  cfg.devices[0].simulated = 'yes';
  delete cfg.settings.simulator;
  const more = new ConfigValidator().validate(cfg).map((i) => i.path);
  assert.ok(more.includes('devices[0].simulated') && more.includes('settings.simulator'));
});
