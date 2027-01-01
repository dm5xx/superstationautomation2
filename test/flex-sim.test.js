'use strict';
// Contract: FlexConnection against the station-sim FlexRadio (SmartSDR TCP API on a real socket), and the whole
// phase 4 path end to end: frequency rule -> chain -> interlock not_ready while switching -> ready.
const test = require('node:test');
const assert = require('node:assert');
const { startStation, loadConfig } = require('station-sim');
const { FlexConnection, INTERLOCK_NAME } = require('../src/adapters/FlexConnection');
const { createApp } = require('../src/app/App');
const { tempDir, listenerRule } = require('./fixtures');

async function station(t) {
  const cfg = loadConfig();
  cfg.dc3.forEach((d) => { d.port = 0; });
  cfg.flex.radios.forEach((r) => { r.port = 0; });
  cfg.web.port = 0;
  cfg.flex.discovery = { ...(cfg.flex.discovery || {}), enabled: false };
  delete cfg.control;
  const s = await startStation(cfg, { holdMs: 50, control: false });
  t.after(() => s.stop());
  return s;
}

const until = async (fn, ms = 3000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('condition not reached');
    await new Promise((r) => setTimeout(r, 10));
  }
};

const radioOf = (s, extra = {}) => ({
  id: 'flex1', name: 'FLEX-SIM', host: '127.0.0.1', port: s.flex(1).port, settleMs: 100, quietMs: 200, enabled: true, program: null, rulesEnabled: true, simulated: false, pos: null, ...extra,
});

function connect(t, radio) {
  const c = new FlexConnection(radio, { backoffMs: [50] });
  c.start();
  t.after(() => c.close());
  return c;
}

test('FlexConnection: greeting, subscriptions, TX slice, own ANT interlock, commands with result codes', async (t) => {
  const s = await station(t);
  const sim = s.flex(1);
  const c = connect(t, radioOf(s));
  await until(() => c.online && c.interlock && c.interlockId !== null);
  assert.deepStrictEqual(sim.commands.slice(0, 4), ['sub client all', 'sub slice all', 'sub radio all', 'keepalive enable']);
  assert.deepStrictEqual(c.tx, { index: 0, letter: 'A', hz: 14200000, mode: 'USB' });
  assert.strictEqual(c.interlock, 'READY');
  const il = sim.snapshot().interlocks;
  assert.deepStrictEqual(il.map((x) => [x.type, x.name, x.serial, x.ready]), [['ANT', INTERLOCK_NAME, 'flex1', true]]);

  const r = await c.command('slice tune 0 14.074');
  assert.strictEqual(r.code, 0);
  await until(() => c.tx.hz === 14074000);
  sim.setTxSlice(1);
  await until(() => c.tx && c.tx.index === 1);
  assert.deepStrictEqual(c.tx, { index: 1, letter: 'B', hz: 7050000, mode: 'CW' });
  const bad = await c.command('interlock ready 99');
  assert.strictEqual(bad.hex, '5000008D');

  await c.setInterlockReady(false);
  sim.setPtt(true);
  await until(() => c.interlock === 'PTT_REQUESTED');
  await new Promise((res) => setTimeout(res, 250));
  assert.strictEqual(sim.rf, false, 'no RF while SSA² holds the interlock');
  await c.setInterlockReady(true);
  await until(() => c.interlock === 'TRANSMITTING');
  sim.setPtt(false);
  await until(() => c.interlock === 'READY');
});

test('FlexConnection: reconnect removes the interlock of the lost connection; close() removes its own', async (t) => {
  const s = await station(t);
  const sim = s.flex(1);
  const c = new FlexConnection(radioOf(s), { backoffMs: [50] });
  c.start();
  await until(() => c.interlockId !== null);
  await sim.setOnline(false);
  await until(() => !c.online);
  assert.strictEqual(c.interlock, null);
  await sim.setOnline(true);
  await until(() => c.interlockId !== null, 5000);
  assert.strictEqual(sim.snapshot().interlocks.length, 1, 'old interlock removed, new one created');
  await c.close();
  await until(() => sim.snapshot().interlocks.length === 0);
});

test('end to end: tuning the Flex into a rule switches the station with the interlock not_ready meanwhile', async (t) => {
  const s = await station(t);
  const sim = s.flex(1);
  const remotius = {
    id: 'remotius', name: 'REMOTIUS', kind: 'dc3', host: '127.0.0.1', port: s.dc3('REMOTIUS').port, transport: 'ws',
    banks: 5, txSource: 'ptt', holdMs: 100, simulated: false, heartbeatMs: 5000, failLimit: 3, offlineAfterMs: 30000, offlineButtonId: null, onlineButtonId: null, pos: null,
  };
  const app = await createApp({ dataDir: tempDir(t), log: () => {} });
  t.after(() => app.close());
  const style = { accent: '#32cd32', bg: '#24272d', fg: '#ffffff' };
  await app.config.save({
    schemaVersion: 11, schedules: [], dashboards: [{ id: 'main', name: 'Main' }], devices: [remotius], groups: [], settings: { updateCheck: false, locator: '', stationRules: '', logger: { enabled: false, port: 12060 }, simulator: { controlPort: 15900 }, notifications: { webhooks: [] } },
    flexRadios: [radioOf(s)], loggers: [], rules: [listenerRule('r40', 7000000, 7200000, 'b40')],
    buttons: [{
      id: 'b40', title: '40 m', alt: '', style, errorSteps: [],
      steps: [
        { type: 'dc3', deviceId: 'remotius', action: 'pin', bank: 0, pin: 1, on: true, delayMs: 200 },
        { type: 'dc3', deviceId: 'remotius', action: 'pin', bank: 1, pin: 1, on: true, delayMs: 0 },
      ],
    }],
  }, 1);
  await until(() => app.radios.info('flex1').usable && app.devices.info('remotius').linked);
  assert.strictEqual(app.guard.state('remotius'), 'idle');

  const interlockStates = [];
  sim.on('change', (snap) => {
    const own = snap.interlocks.find((x) => x.name === INTERLOCK_NAME);
    if (own && interlockStates.at(-1) !== own.ready) interlockStates.push(own.ready);
  });
  sim.updateSlice(0, { hz: 7050000 }); // TX slice A into the 40 m rule
  await until(() => s.dc3('REMOTIUS').model.values[1] === 2, 5000);
  sim.setPtt(true); // keyed right after the last command: settle time still holds the interlock
  await new Promise((r) => setTimeout(r, 30));
  assert.strictEqual(sim.rf, false);
  await until(() => sim.rf, 2000); // ready after settleMs -> RF
  assert.deepStrictEqual(interlockStates, [true, false, true], 'ready -> not_ready while switching -> ready');
  assert.strictEqual(s.dc3('REMOTIUS').model.values[0] & 2, 2);
  await until(() => app.guard.state('remotius') === 'tx');
  sim.setPtt(false);
  const runs = app.engine.runs();
  assert.strictEqual(runs[0].title, '40 m');
  assert.strictEqual(runs[0].source, 'flex-rule');
  assert.strictEqual(runs[0].state, 'done');
});
