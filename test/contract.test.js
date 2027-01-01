'use strict';
// Phase 13: DeviceClass3 API contract (copy of DeviceClass3 contract/dc3-api.json in test/contract, updated only by
// tools/sync-dc3-contract.js) against SSA²'s own parser/commands and the built-in simulator (station-sim); API
// version handling (exec/Dc3ApiVersion, Dc3Connection /ESPStatus, DeviceWatch warning).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { startStation, loadConfig } = require('station-sim');
const { Dc3Device } = require('station-sim/src/dc3/Dc3Device');
const { API_VERSION: SIM_API_VERSION } = require('station-sim/src/dc3/Dc3Protocol');
const { parseStatus, pinCommand, bankCommand, buttonCommand, codeCommand, applied } = require('../src/core/exec/CommandBuilder');
const { apiVersionOf, apiVerdict, KNOWN_MAJORS } = require('../src/core/exec/Dc3ApiVersion');
const { Dc3Connection } = require('../src/adapters/Dc3Connection');
const { DeviceWatch } = require('../src/core/exec/DeviceWatch');
const { dev, engineHarness } = require('./harness');

const dir = path.join(__dirname, 'contract');
const bytes = fs.readFileSync(path.join(dir, 'dc3-api.json'));
const contract = JSON.parse(bytes.toString('utf8'));
const source = JSON.parse(fs.readFileSync(path.join(dir, 'dc3-api.source.json'), 'utf8'));
const statusBodies = [...contract.http.map((s) => s.body), ...contract.ws.flatMap((s) => s.replies)]
  .filter((b) => b && b.startsWith('{"B0"'));

const until = async (fn, ms = 3000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`condition not reached: ${fn}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};

test('contract copy: unedited, version known to SSA² and to the bundled simulator', () => {
  const lf = bytes.toString('utf8').replace(/\r\n/g, '\n'); // as tools/sync-dc3-contract.js: line ends do not count
  assert.strictEqual(crypto.createHash('sha256').update(lf).digest('hex'), source.sha256, 'copy edited: run tools/sync-dc3-contract.js');
  assert.strictEqual(source.apiVersion, contract.apiVersion);
  assert.strictEqual(apiVerdict(contract.apiVersion).state, 'ok');
  assert.strictEqual(SIM_API_VERSION, contract.apiVersion, 'station-sim speaks another API version: update the dependency');
});

test('contract: every status text parses, lock flag included; other answers are no status', () => {
  assert.ok(statusBodies.length > 10);
  for (const body of statusBodies) {
    const st = parseStatus(JSON.parse(body));
    assert.ok(st, body);
    assert.strictEqual(st.values.length, contract.device.banks, body);
    assert.strictEqual(st.locked, body.includes('"LockStatus":true'), body);
  }
  for (const body of ['{"Status": "Rejected"}', '{"Status": "OK"}', '{"Lockingstatus": 1}']) {
    assert.ok(contract.http.some((s) => s.body === body) || contract.ws.some((s) => s.replies.includes(body)), body);
    assert.strictEqual(parseStatus(JSON.parse(body)), null, body);
  }
});

test('contract: the commands SSA² sends are the contract texts, and their status proves them', () => {
  const http = new Map(contract.http.map((s) => [s.path, s]));
  const ws = new Map(contract.ws.map((s) => [s.send, s]));
  const cases = [[bankCommand(1, 5), '/Set1/5'], [pinCommand(0, 3, true), '/set0/3/1'], [pinCommand(0, 3, false), '/set0/3/0']];
  for (const [cmd, p] of cases) {
    assert.strictEqual(cmd.http, p);
    const st = parseStatus(JSON.parse(http.get(p).body));
    assert.strictEqual(st.values[cmd.expect.bank] & cmd.expect.mask, cmd.expect.value, p);
  }
  for (const [cmd, text] of [[bankCommand(0, 3), 'S/0/3'], [pinCommand(1, 4, true), 's/1/4/1']]) {
    assert.strictEqual(cmd.ws, text);
    const st = parseStatus(JSON.parse(ws.get(text).replies[0]));
    assert.strictEqual(st.values[cmd.expect.bank] & cmd.expect.mask, cmd.expect.value, text);
  }
  assert.ok(ws.get('G').replies.length === 1, 'heartbeat G is answered with the status');
  assert.strictEqual(http.get('/Lock').body, '{"Lockingstatus": 1}');
  assert.strictEqual(http.get('/Set0/1').status, 404, 'locked: HTTP switching answers 404 (Dc3Connection: "is locked")');
});

test('contract keys (API 1.1): virtual button and BCD commands are the contract texts, and their status proves them', () => {
  const steps = new Map(contract.keys.http.map((s) => [s.path, s]));
  for (const [cmd, p] of [[codeCommand(0, 0, 5, true), '/set0/37/1'], [buttonCommand(0, 0, true), '/set0/16/1'], [buttonCommand(0, 0, false), '/set0/16/0']]) {
    assert.strictEqual(cmd.http, p);
    assert.ok(applied(parseStatus(JSON.parse(steps.get(p).body)), cmd.expect), p);
  }
  const last = contract.keys.ws.find((s) => s.send === buttonCommand(0, 0, true).ws);
  assert.deepStrictEqual(parseStatus(JSON.parse(last.replies[0])).buttons, [1, null]);
});

test('contract inputs (API 1.2): I and Auto do not disturb the status SSA² reads', () => {
  const bodies = [...contract.inputs.http.map((s) => s.body), ...contract.inputs.ws.flatMap((s) => s.replies)].filter((b) => b && b.startsWith('{"B0"'));
  assert.ok(bodies.length > 5);
  for (const body of bodies) {
    assert.deepStrictEqual(parseStatus(JSON.parse(body)), { values: [0, 0], locked: body.includes('"LockStatus":true') }, body);
  }
});

test('contract against the built-in simulator: HTTP over the network, WebSocket replies exactly', async (t) => {
  const d = new Dc3Device({ name: 'C', kind: 'caesar', port: 0, settings: { banks: contract.device.banks } });
  d.protocol.restart = () => {}; // /Reset: no restart after the test
  await d.start();
  t.after(() => d.stop());
  for (const step of contract.http) {
    const r = await fetch(`http://127.0.0.1:${d.port}${step.path}`);
    const body = await r.text();
    assert.strictEqual(r.status, step.status, step.path);
    if (step.body !== undefined) assert.strictEqual(body, step.body, step.path);
    for (const part of step.contains || []) assert.ok(body.includes(part), `${step.path}: ${part}`);
    if (step.path === '/ESPStatus') assert.strictEqual(apiVersionOf(JSON.parse(body)), contract.apiVersion);
  }
  const ws = new Dc3Device({ name: 'W', kind: 'caesar', port: 0, settings: { banks: contract.device.banks } });
  const sent = [];
  ws.protocol.broadcast = (text) => sent.push(text);
  for (const step of contract.ws) {
    const before = sent.length;
    ws.protocol.handleWs(step.send);
    assert.deepStrictEqual(sent.slice(before), step.replies, step.send);
  }
});

test('Dc3ApiVersion: ESPStatus reading and verdicts', () => {
  assert.deepStrictEqual(KNOWN_MAJORS, [1]);
  assert.strictEqual(apiVersionOf({ Dev: 'Impero', ApiVersion: '1.0' }), '1.0');
  assert.strictEqual(apiVersionOf({ Dev: 'Impero', ApiVersion: 2 }), '2');
  assert.strictEqual(apiVersionOf({ Dev: 'Impero', BaseIPPort: 'x' }), null);
  for (const no of [null, [], 'x', { B0: 1 }]) assert.strictEqual(apiVersionOf(no), undefined);
  assert.strictEqual(apiVerdict(undefined), null);
  assert.deepStrictEqual(apiVerdict(null), { version: null, state: 'before-1.0', text: 'API before 1.0 (older firmware)' });
  assert.deepStrictEqual(apiVerdict('1.7'), { version: '1.7', state: 'ok', text: 'API 1.7' }, 'a newer minor is fine');
  assert.strictEqual(apiVerdict('2.0').state, 'unknown-major');
  assert.strictEqual(apiVerdict('2.0').text, 'unknown API version 2.0 (SSA² knows 1.x)');
  for (const odd of ['1', 'x.y', '1.0.0', '']) assert.strictEqual(apiVerdict(odd).state, 'unknown-major', odd);
});

async function station(t) {
  const cfg = loadConfig();
  cfg.dc3.forEach((d) => { d.port = 0; });
  cfg.flex.radios.forEach((r) => { r.port = 0; });
  cfg.web.port = 0;
  delete cfg.control;
  const s = await startStation(cfg, { holdMs: 100, control: false });
  t.after(() => s.stop());
  return s;
}

function connect(t, s, name) {
  const c = new Dc3Connection({
    id: name.toLowerCase(), name, kind: 'dc3', host: '127.0.0.1', port: s.dc3(name).port, transport: 'ws',
    banks: s.dc3(name).model.banks, heartbeatMs: 200, failLimit: 3,
  }, { confirmMs: 300, backoffMs: [50] });
  c.start();
  t.after(() => c.close());
  return c;
}

const espAsks = (s, name) => s.dc3(name).received.filter((r) => r.text === '/ESPStatus').length;

test('Dc3Connection asks /ESPStatus once per link; caesar 1.2, porcellus before 1.0', async (t) => {
  const s = await station(t);
  const c = connect(t, s, 'REMOTIUS');
  await until(() => c.apiVersion !== undefined);
  assert.strictEqual(c.apiVersion, '1.2');
  const p = connect(t, s, 'K9AY');
  await until(() => p.apiVersion !== undefined);
  assert.strictEqual(p.apiVersion, null);
  await new Promise((r) => setTimeout(r, 500)); // several heartbeats
  assert.strictEqual(espAsks(s, 'REMOTIUS'), 1, 'once, not on every status');
  // a restart (firmware update) drops the link: SSA² asks again and sees the new version
  s.dc3('REMOTIUS').apiVersion = '2.0';
  await s.dc3('REMOTIUS').setOnline(false);
  await until(() => !c.linked);
  await s.dc3('REMOTIUS').setOnline(true);
  await until(() => c.apiVersion === '2.0');
  assert.strictEqual(espAsks(s, 'REMOTIUS'), 2);
});

test('Dc3Connection never asks /ESPStatus while the device is locked (old firmware would unlock it)', async (t) => {
  const s = await station(t);
  const dev3 = s.dc3('OLI16'); // porcellus: /ESPStatus unlocks, as v1
  dev3.protocol.handleHttp('/Lock');
  const c = connect(t, s, 'OLI16');
  await until(() => c.status);
  await new Promise((r) => setTimeout(r, 500));
  assert.strictEqual(espAsks(s, 'OLI16'), 0);
  assert.strictEqual(dev3.model.deviceLocked, true, 'still locked');
  assert.strictEqual(c.apiVersion, undefined);
  dev3.protocol.handleHttp('/UnLock'); // the next heartbeat shows LockStatus false
  await until(() => c.apiVersion === null);
  assert.strictEqual(espAsks(s, 'OLI16'), 1);
});

test('Dc3Connection: after a link loss it asks again; no /ESPStatus answer keeps the last version', async (t) => {
  const s = await station(t);
  const c = connect(t, s, 'WT32');
  await until(() => c.apiVersion === '1.2');
  // simulate other firmware: /ESPStatus answers 404
  const orig = s.dc3('WT32').protocol.handleHttp.bind(s.dc3('WT32').protocol);
  s.dc3('WT32').protocol.handleHttp = (p) => (p === '/ESPStatus' ? { status: 404, contentType: 'text/plain', body: '' } : orig(p));
  await s.dc3('WT32').setOnline(false);
  await until(() => !c.linked);
  await s.dc3('WT32').setOnline(true);
  await until(() => espAsks(s, 'WT32') === 2);
  assert.strictEqual(c.apiVersion, '1.2', 'no answer: the last known version stays');
});

test('registry info and DeviceWatch: unknown major -> log + warning once per version', async () => {
  const h = engineHarness([dev('a', { txSource: 'none' })], []);
  const watch = new DeviceWatch({ devices: h.registry, config: { get: () => h.cfg }, engine: h.engine, timer: h.timer, clock: h.clock, log: { append: async (e) => { h.log.push(e); } } });
  const warnings = [];
  watch.on('warning', (w) => warnings.push(w));
  assert.strictEqual(h.registry.info('a').api, null, 'not known yet');
  h.conns.a.setApi('1.0');
  assert.deepStrictEqual(h.registry.info('a').api, { version: '1.0', state: 'ok', text: 'API 1.0' });
  h.conns.a.setApi(null);
  h.conns.a.setApi('2.0');
  h.conns.a.setApi('2.0');
  h.conns.a.emit('health');
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(warnings, ['A: unknown API version 2.0 (SSA² knows 1.x); switching may not work as expected, check the firmware']);
  assert.deepStrictEqual(h.log.filter((e) => e.event === 'device-api').map((e) => [e.device, e.version]), [['a', '2.0']]);
  h.conns.a.setApi('3.1');
  assert.strictEqual(warnings.length, 2, 'a different unknown version warns again');
});
