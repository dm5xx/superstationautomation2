'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { startStation, loadConfig } = require('station-sim');
const { Dc3Connection } = require('../src/adapters/Dc3Connection');
const { pinCommand, bankCommand } = require('../src/core/exec/CommandBuilder');
const { createApp } = require('../src/app/App');
const { tempDir } = require('./fixtures');

/** Simulator on free ports, no control page. */
async function station(t, { holdMs = 100 } = {}) {
  const cfg = loadConfig();
  cfg.dc3.forEach((d) => { d.port = 0; });
  cfg.flex.radios.forEach((r) => { r.port = 0; });
  cfg.web.port = 0;
  delete cfg.control;
  const s = await startStation(cfg, { holdMs, control: false });
  t.after(() => s.stop());
  return s;
}

const until = async (fn, ms = 3000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`condition not reached: ${fn}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};

const deviceOf = (s, name, extra = {}) => ({
  id: name.toLowerCase(), name, kind: 'dc3', host: '127.0.0.1', port: s.dc3(name).port, transport: 'ws',
  banks: s.dc3(name).model.banks, txSource: 'ptt', holdMs: 200, simulated: false, heartbeatMs: 5000, failLimit: 3, offlineAfterMs: 30000, offlineButtonId: null, onlineButtonId: null, pos: null, ...extra,
});

function connect(t, device, opts = {}) {
  const c = new Dc3Connection(device, { confirmMs: 300, backoffMs: [50], pollMs: 100, ...opts });
  c.start();
  t.after(() => c.close());
  return c;
}

test('Dc3Connection (WS): status after connect, switch confirmed by content, refused switch fails', async (t) => {
  const s = await station(t);
  const c = connect(t, deviceOf(s, 'REMOTIUS'));
  await until(() => c.linked && c.status);
  assert.strictEqual(c.status.values.length, 5);
  await until(() => s.dc3('REMOTIUS').received.some((r) => r.via === 'ws' && r.text === 'G')); // G after connecting
  const r = await c.switch(pinCommand(0, 2, true));
  assert.deepStrictEqual([r.via, r.status.values[0]], ['ws', 4]);
  await c.switch(bankCommand(2, 8));
  assert.strictEqual(s.dc3('REMOTIUS').model.values[2], 8);
  s.dc3('REMOTIUS').reject = true;
  await assert.rejects(c.switch(pinCommand(1, 0, true)), /REMOTIUS did not apply s\/1\/0\/1 within 300 ms \(bank 1 is 0\)/);
  const labels = await c.labels();
  assert.deepStrictEqual(labels.titles.slice(0, 2), ['TX Antenna', 'RX Antenna']);
});

test('Dc3Connection (HTTP transport): /set and /Set, Rejected fails at once', async (t) => {
  const s = await station(t);
  const c = connect(t, deviceOf(s, 'WT32', { transport: 'http', txSource: 'none' }));
  await until(() => c.online && c.status);
  await c.switch(pinCommand(1, 3, true));
  assert.strictEqual(s.dc3('WT32').model.values[1], 8);
  assert.ok(s.dc3('WT32').received.some((r) => r.via === 'http' && r.text === '/set1/3/1'));
  s.dc3('WT32').reject = true;
  await assert.rejects(c.switch(bankCommand(0, 1)), /WT32 rejected \/Set0\/1/);
  assert.strictEqual(await connect(t, deviceOf(s, 'K9AY')).labels(), null, 'porcellus has no /api/settings');
});

test('Dc3Connection: PTT pushes, link loss and reconnect', async (t) => {
  const s = await station(t, { holdMs: 50 });
  const c = connect(t, deviceOf(s, 'LOCKBOX', { heartbeatMs: 200 }));
  await until(() => c.linked);
  const ptt = [];
  c.on('ptt', (e) => ptt.push(`${e.bank}:${e.on}`));
  s.dc3('LOCKBOX').setPtt(1, true);
  s.dc3('LOCKBOX').setPtt(1, false);
  await until(() => ptt.length === 2);
  assert.deepStrictEqual(ptt, ['1:true', '1:false']);
  await s.dc3('LOCKBOX').setOnline(false);
  await until(() => !c.linked && !c.online);
  await s.dc3('LOCKBOX').setOnline(true);
  await until(() => c.linked, 5000);
});

test('end to end: a chain over two simulated devices; PTT holds it in the queue, nothing switches hot', async (t) => {
  const s = await station(t, { holdMs: 50 });
  const remotius = deviceOf(s, 'REMOTIUS', { holdMs: 300 });
  const k9ay = deviceOf(s, 'K9AY', { txSource: 'none' });
  const app = await createApp({ dataDir: tempDir(t), log: () => {} });
  t.after(() => app.close());
  const style = { accent: '#32cd32', bg: '#24272d', fg: '#ffffff' };
  await app.config.save({
    schemaVersion: 11, schedules: [], dashboards: [{ id: 'main', name: 'Main' }], devices: [remotius, k9ay], flexRadios: [], loggers: [], rules: [], groups: [], settings: { updateCheck: false, locator: '', stationRules: '', logger: { enabled: false, port: 12060 }, simulator: { controlPort: 15900 }, notifications: { webhooks: [] } },
    buttons: [{
      id: 'b20', title: '20 m', alt: '', style, errorSteps: [],
      steps: [
        { type: 'dc3', deviceId: 'k9ay', action: 'pin', bank: 0, pin: 3, on: true, delayMs: 300 },
        { type: 'dc3', deviceId: 'remotius', action: 'pin', bank: 0, pin: 2, on: true, delayMs: 0 },
        { type: 'sub', delayMs: 0, checks: [{ source: { kind: 'dc3', deviceId: 'remotius', bank: 0 }, mode: 'repeat', intervalMs: 100, timeoutMs: 1000, fireAndForget: false, skipInTest: false, delayMs: 0, conditions: [{ kind: 'pin', pin: 2, on: true }] }] },
        { type: 'http', url: `http://127.0.0.1:${s.web.port}/ok`, delayMs: 0 },
      ],
    }],
  }, 1);
  await until(() => app.devices.list().every((d) => d.linked && d.status));
  const run = app.engine.fire('20 m', { user: 'test' }); // by title, as /execute will
  await until(() => s.dc3('K9AY').model.values[0] === 8);
  s.dc3('REMOTIUS').setPtt(0, true); // TX starts while the chain waits after step 1
  await until(() => app.guard.state('remotius') === 'tx');
  await new Promise((r) => setTimeout(r, 500));
  assert.strictEqual(app.engine.queued, 1, 'chain waits in the TX queue');
  assert.ok(!s.dc3('REMOTIUS').received.some((r) => r.text.startsWith('s/')), 'no command reached REMOTIUS during TX');
  s.dc3('REMOTIUS').setPtt(0, false);
  await until(() => app.engine.runs().find((r) => r.id === run.id).final, 10000);
  const done = app.engine.runs().find((r) => r.id === run.id);
  assert.strictEqual(done.state, 'done', done.reason);
  assert.strictEqual(s.dc3('REMOTIUS').model.values[0], 4);
  assert.deepStrictEqual(Object.values(done.steps).map((x) => x.state), ['done', 'done', 'done', 'done', 'done']);
  await app.runLog.queue; // appends are serialized; wait for the last one
  const day = (await app.runLog.days())[0];
  const events = (await app.runLog.read(day)).filter((e) => e.run === run.id).map((e) => e.event);
  assert.ok(events.includes('queued') && events.at(-1) === 'end');
});
