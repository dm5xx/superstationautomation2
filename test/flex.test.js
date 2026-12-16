'use strict';
// Phase 4 core: Flex as TX source, interlock around switching, frequency rules, Flex steps and checks.
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { DeviceRegistry } = require('../src/core/exec/DeviceRegistry');
const { TxGuard } = require('../src/core/exec/TxGuard');
const { StepExecutor } = require('../src/core/exec/StepExecutor');
const { ExecutionEngine } = require('../src/core/exec/ExecutionEngine');
const { FlexRegistry } = require('../src/core/flex/FlexRegistry');
const { InterlockCoordinator } = require('../src/core/flex/InterlockCoordinator');
const { FrequencyRuleEngine, flexMembership } = require('../src/core/flex/FrequencyRuleEngine');
const { pinCommand } = require('../src/core/exec/CommandBuilder');
const { fakeClock, fakeTimer, fakeConnection, flush } = require('./fixtures');
const { dev, pin, bankStep, btn } = require('./harness');

/** IRadioConnection double. `events` is shared with the DC3 fakes, so tests can check the order. */
function fakeRadio(radio, events) {
  const c = new EventEmitter();
  Object.assign(c, {
    radio, online: false, interlock: null, tx: null, commands: [], answer: { code: 0, hex: '0', message: '' },
    start() {}, async close() {},
    async command(text) {
      if (!c.online) throw new Error(`${radio.name} is not connected`);
      c.commands.push(text);
      events.push(`flex ${text}`);
      return c.answer;
    },
    async setInterlockReady(ready) {
      if (!c.online) throw new Error('not connected');
      events.push(`interlock ${ready ? 'ready' : 'not_ready'}`);
      if (c.failInterlock) throw new Error('refused');
    },
    connect(state = 'READY') { c.online = true; c.interlock = state; c.emit('online', true); c.emit('interlock', 1); },
    drop() { c.online = false; c.interlock = null; c.tx = null; c.emit('online', false); },
    setState(s) { c.interlock = s; c.emit('state'); },
    setTx(hz, mode = 'USB', index = 0) { c.tx = hz === null ? null : { index, letter: 'A', hz, mode }; c.emit('state'); },
  });
  return c;
}

const radioCfg = (extra = {}) => ({ id: 'flex', name: 'FLEX', host: 'h', port: 4992, settleMs: 200, quietMs: 500, rulesEnabled: true, simulated: false, pos: null, rules: [], ...extra });
const rule = (id, minHz, maxHz, buttonId) => ({ id, name: id, minHz, maxHz, buttonId });

function flexHarness({ devices, radios = [radioCfg()], buttons = [] }) {
  const clock = fakeClock();
  const timer = fakeTimer(clock);
  const events = [];
  const conns = {};
  const rconns = {};
  const registry = new DeviceRegistry({ createConnection: (d) => {
    const c = fakeConnection(d);
    const sw = c.switch;
    c.switch = async (cmd) => { events.push(`${d.id} ${cmd.ws}`); return sw(cmd); };
    conns[d.id] = c;
    return c;
  } });
  const radioReg = new FlexRegistry({ createConnection: (r) => { rconns[r.id] = fakeRadio(r, events); return rconns[r.id]; } });
  const interlocks = new InterlockCoordinator({ radios: radioReg, timer });
  const guard = new TxGuard({ clock, timer, devices: registry, radios: radioReg, interlocks });
  const cfg = { schemaVersion: 6, devices, flexRadios: radios, buttons, groups: [], settings: { updateCheck: false, simulator: { controlPort: 15900 }, notifications: { webhooks: [] } } };
  const config = {
    revision: 1, get: () => structuredClone(cfg),
    async save(next) { Object.assign(cfg, next); this.revision += 1; apply(); return this.revision; },
    async update(fn) { const c = this.get(); return (await fn(c)) === false ? this.revision : this.save(c); },
  };
  const executor = new StepExecutor({ guard, devices: registry, radios: radioReg, http: { request: async () => { throw new Error('no http'); } } });
  const log = [];
  const runLog = { append: async (e) => { log.push(e); } };
  const engine = new ExecutionEngine({ config, executor, timer, clock, guard, log: runLog });
  const finished = new Map();
  engine.on('run', (r) => { if (r.final) finished.set(r.id, r); });
  const rules = new FrequencyRuleEngine({ radios: radioReg, engine, timer, clock, config, log: runLog });
  function apply() {
    interlocks.configure(cfg.flexRadios);
    guard.configure(cfg.devices, flexMembership(cfg));
    registry.configure(cfg.devices);
    radioReg.configure(cfg.flexRadios);
    rules.configure(cfg.flexRadios);
  }
  apply();
  const fired = () => log.filter((e) => e.event === 'start').map((e) => e.button);
  return { clock, timer, events, conns, rconns, registry, radioReg, interlocks, guard, engine, rules, config, cfg, log, finished, fired };
}

// two devices: "ant" is switched by the 20 m rule chain of the Flex, "rx" is not
const station = (extra = {}) => flexHarness({
  devices: [dev('ant', { txSource: 'none', holdMs: 300 }), dev('rx', { txSource: 'none', holdMs: 0, simulated: false })],
  radios: [radioCfg({ rules: [rule('r20', 14000000, 14350000, 'b20'), rule('r40', 7000000, 7200000, 'b40')] })],
  buttons: [btn('b20', [pin('ant', 0, 1, true, 100), pin('ant', 0, 2, true)]), btn('b40', [bankStep('ant', 0, 1)]), btn('brx', [pin('rx', 0, 0, true)])],
  ...extra,
});

test('flexMembership: every device of a rule chain (main and error chain) belongs to that radio', () => {
  const cfg = {
    devices: [], buttons: [btn('a', [pin('x', 0, 0, true)], [pin('y', 0, 0, false)]), btn('b', [pin('z', 0, 0, true)])],
    flexRadios: [radioCfg({ rules: [rule('r', 1, 2, 'a')] }), radioCfg({ id: 'f2', rules: [rule('r', 1, 2, 'a')] })],
  };
  const m = flexMembership(cfg);
  assert.deepStrictEqual([...m.keys()].sort(), ['x', 'y']);
  assert.deepStrictEqual([...m.get('x')].sort(), ['f2', 'flex']);
});

test('TxGuard with Flex: unknown until connected, tx while transmitting, hold after, other devices unaffected', async () => {
  const h = station();
  assert.strictEqual(h.guard.state('ant'), 'unknown', 'Flex not connected');
  assert.strictEqual(h.guard.state('rx'), 'idle', 'not in a rule chain');
  assert.deepStrictEqual(h.guard.sources().ant, { ptt: false, flex: ['flex'] });
  h.rconns.flex.connect();
  assert.strictEqual(h.guard.state('ant'), 'idle');
  h.rconns.flex.setState('PTT_REQUESTED');
  assert.strictEqual(h.guard.state('ant'), 'tx', 'PTT_REQUESTED without our not_ready: RF may follow at once');
  h.rconns.flex.setState('TRANSMITTING');
  assert.strictEqual(h.guard.state('ant'), 'tx');
  h.rconns.flex.setState('READY');
  assert.strictEqual(h.guard.state('ant'), 'hold');
  await h.timer.advance(300);
  assert.strictEqual(h.guard.state('ant'), 'idle');
  h.rconns.flex.drop();
  assert.strictEqual(h.guard.state('ant'), 'unknown');
  assert.strictEqual(h.guard.state('rx'), 'idle');
});

test('interlock: not_ready before the first command of a run, held across steps, ready after the run + settleMs', async () => {
  const h = station();
  h.rconns.flex.connect();
  const run = h.engine.fire('b20');
  await h.timer.advance(100);
  assert.deepStrictEqual(h.events, ['interlock not_ready', 'ant s/0/1/1', 'ant s/0/2/1']);
  await h.timer.advance(199);
  assert.ok(h.finished.get(run.id), 'run done');
  assert.ok(!h.events.includes('interlock ready'), 'still held during settleMs');
  await h.timer.advance(1);
  assert.deepStrictEqual(h.events.slice(-1), ['interlock ready']);
  assert.strictEqual(h.radioReg.info('flex').ssaReady, true);
});

test('interlock: an aborted run rolls back with the interlock held and releases it at the end', async () => {
  const h = station();
  h.rconns.flex.connect();
  h.conns.ant.apply = false;
  h.conns.ant.failWith = 'refused';
  h.engine.fire('b20');
  await h.timer.advance(199);
  assert.deepStrictEqual(h.events, ['interlock not_ready', 'ant s/0/1/1', 'ant S/0/0'], 'rollback while held');
  await h.timer.advance(1);
  assert.deepStrictEqual(h.events, ['interlock not_ready', 'ant s/0/1/1', 'ant S/0/0', 'interlock ready']);
  assert.strictEqual(h.interlocks.holders('flex'), 0);
});

test('interlock: a single command (bank view) holds it for that command; a failed not_ready blocks the command', async () => {
  const h = station();
  h.rconns.flex.connect();
  await h.guard.switch('ant', pinCommand(1, 0, true));
  await h.timer.advance(200);
  assert.deepStrictEqual(h.events, ['interlock not_ready', 'ant s/1/0/1', 'interlock ready']);
  h.rconns.flex.failInterlock = true;
  h.events.length = 0;
  await assert.rejects(h.guard.switch('ant', pinCommand(1, 1, true)), /refused/);
  assert.ok(!h.events.some((e) => e.startsWith('ant')), 'nothing switched without the interlock');
});

test('interlock: PTT while held only reaches PTT_REQUESTED, so the chain goes on; real TX still blocks', async () => {
  const h = station({ buttons: [btn('b20', [pin('ant', 0, 1, true, 500), pin('ant', 0, 2, true)])] });
  h.rconns.flex.connect();
  const run = h.engine.fire('b20');
  await h.timer.advance(100);
  h.rconns.flex.setState('PTT_REQUESTED'); // user keys, our interlock holds RF back
  assert.strictEqual(h.guard.state('ant'), 'idle');
  await h.timer.advance(400);
  assert.deepStrictEqual(h.events.filter((e) => e.startsWith('ant')), ['ant s/0/1/1', 'ant s/0/2/1']);
  await h.timer.advance(200);
  assert.ok(h.finished.get(run.id));
  assert.strictEqual(h.events.at(-1), 'interlock ready');

  h.events.length = 0;
  h.rconns.flex.setState('TRANSMITTING');
  const p = h.guard.switch('ant', pinCommand(0, 3, true));
  await h.timer.advance(1000);
  assert.deepStrictEqual(h.events, [], 'TX: neither interlock nor command');
  h.rconns.flex.setState('READY');
  await h.timer.advance(300); // hold
  await p;
  assert.deepStrictEqual(h.events.slice(0, 2), ['interlock not_ready', 'ant s/0/3/1']);
});

test('interlock: after a reconnect the new interlock is set not_ready again while a run holds it', async () => {
  const h = station({ buttons: [btn('b20', [pin('ant', 0, 1, true, 1000), pin('ant', 0, 2, true)])] });
  h.rconns.flex.connect();
  h.engine.fire('b20');
  await h.timer.advance(100);
  h.rconns.flex.drop();
  h.rconns.flex.connect();
  await flush();
  assert.deepStrictEqual(h.events, ['interlock not_ready', 'ant s/0/1/1', 'interlock not_ready']);
  assert.strictEqual(h.radioReg.info('flex').ssaReady, false);
});

test('interlock: after a reconnect whose not_ready failed, the next step of the holding run does not switch', async () => {
  const h = station({ buttons: [btn('b20', [pin('ant', 0, 1, true, 1000), pin('ant', 0, 2, true)])] });
  h.rconns.flex.connect();
  const run = h.engine.fire('b20');
  await h.timer.advance(100);
  h.rconns.flex.drop();
  h.rconns.flex.failInterlock = true; // the new interlock refuses not_ready
  h.rconns.flex.connect();
  await flush();
  await h.timer.advance(1000);
  assert.ok(!h.events.includes('ant s/0/2/1'), 'no switch while the interlock is ready');
  const fin = h.finished.get(run.id);
  assert.ok(fin && fin.state === 'failed', 'the run aborts on the failed interlock');
});

test('frequency rules: fire on entry after quietMs, never again while inside, again after leaving', async () => {
  const h = station();
  const f = h.rconns.flex;
  f.connect();
  f.setTx(3600000);
  await h.timer.advance(1000);
  assert.deepStrictEqual(h.fired(), [], 'no rule for 80 m');
  f.setTx(14100000);
  await h.timer.advance(499);
  assert.deepStrictEqual(h.fired(), [], 'quiet time not over');
  await h.timer.advance(1);
  assert.deepStrictEqual(h.fired(), ['b20']);
  f.setTx(14200000);
  f.setTx(null); // TX moves to another slice
  f.setTx(14250000, 'CW', 1);
  await h.timer.advance(2000);
  assert.deepStrictEqual(h.fired(), ['b20'], 'same rule: no second run');
  f.setTx(7100000);
  await h.timer.advance(200);
  f.setTx(14200000); // back before the 40 m rule fired
  await h.timer.advance(1000);
  assert.deepStrictEqual(h.fired(), ['b20'], 'sweeping through 40 m fires nothing');
  f.setTx(7100000);
  await h.timer.advance(2000);
  f.setTx(10100000);
  await h.timer.advance(600);
  f.setTx(7050000);
  await h.timer.advance(600);
  assert.deepStrictEqual(h.fired(), ['b20', 'b40', 'b40'], 'left all ranges and came back');
  assert.ok(h.log.some((e) => e.event === 'flex-rule' && e.rule === 'r40'));
});

test('frequency rules: connect inside a range fires (user decision), switched off never fires, switching on fires', async () => {
  const h = station();
  const f = h.rconns.flex;
  f.tx = { index: 0, letter: 'A', hz: 14100000, mode: 'USB' };
  f.connect();
  await h.timer.advance(500);
  assert.deepStrictEqual(h.fired(), ['b20']);
  f.drop();
  f.tx = { index: 0, letter: 'A', hz: 14100000, mode: 'USB' };
  f.connect();
  await h.timer.advance(500);
  assert.deepStrictEqual(h.fired(), ['b20', 'b20'], 'reconnect counts as entering');
  await h.rules.setEnabled('flex', false, { user: 'op' });
  f.setTx(7100000);
  await h.timer.advance(2000);
  assert.deepStrictEqual(h.fired(), ['b20', 'b20']);
  assert.ok(h.log.some((e) => e.event === 'flex-rules' && e.enabled === false && e.user === 'op'));
  await h.rules.setEnabled('flex', true, { user: 'op' });
  await h.timer.advance(500);
  assert.deepStrictEqual(h.fired(), ['b20', 'b20', 'b40']);
  await assert.rejects(h.rules.setEnabled('nope', true, { user: 'op' }), /does not exist/);
});

test('Flex step sends its command and fails on an error code; dry run sends nothing; Flex check reads the TX slice', async () => {
  const check = {
    type: 'sub', delayMs: 0, checks: [{
      source: { kind: 'flex', radioId: 'flex' }, mode: 'once', timeoutMs: 1000, fireAndForget: false, skipInTest: false, delayMs: 0,
      conditions: [{ kind: 'txFreq', minHz: 14000000, maxHz: 14350000 }, { kind: 'mode', value: 'USB' }, { kind: 'txOff' }],
    }],
  };
  const h = flexHarness({
    devices: [dev('ant', { txSource: 'none' })],
    buttons: [btn('tune', [{ type: 'flex', radioId: 'flex', command: 'slice tune 0 14.200', delayMs: 0 }, check])],
  });
  const f = h.rconns.flex;
  const test1 = h.engine.fire('tune', { dryRun: true });
  await h.timer.advance(100);
  assert.strictEqual(h.finished.get(test1.id).state, 'failed', 'radio not connected');
  f.connect();
  f.setTx(14200000);
  const dry = h.engine.fire('tune', { dryRun: true });
  await h.timer.advance(100);
  assert.strictEqual(h.finished.get(dry.id).state, 'done');
  assert.deepStrictEqual(f.commands, [], 'dry run sends no Flex command');
  const live = h.engine.fire('tune');
  await h.timer.advance(100);
  assert.strictEqual(h.finished.get(live.id).state, 'done');
  assert.deepStrictEqual(f.commands, ['slice tune 0 14.200']);
  f.setTx(14200000, 'CW');
  const wrongMode = h.engine.fire('tune');
  await h.timer.advance(2000);
  assert.match(h.finished.get(wrongMode.id).reason, /mode is CW, expected USB/);
  f.answer = { code: 0x50000016, hex: '50000016', message: '' };
  const refused = h.engine.fire('tune');
  await h.timer.advance(100);
  assert.match(h.finished.get(refused.id).reason, /refused "slice tune 0 14.200": 50000016/);
});

test('rename keeps the connections: device PTT state and the Flex interlock held by a run survive', async () => {
  const h = station({ buttons: [btn('b20', [pin('ant', 0, 1, true, 1000), pin('ant', 0, 2, true)])] });
  h.rconns.flex.connect();
  const conn = h.rconns.flex;
  const dconn = h.conns.ant;
  const run = h.engine.fire('b20');
  await h.timer.advance(100);
  h.registry.configure(h.cfg.devices.map((d) => ({ ...d, name: `${d.name} new` })));
  h.radioReg.configure(h.cfg.flexRadios.map((r) => ({ ...r, name: 'Renamed' })));
  assert.strictEqual(h.rconns.flex, conn, 'same radio connection');
  assert.strictEqual(h.conns.ant, dconn, 'same device connection');
  assert.strictEqual(conn.radio.name, 'Renamed');
  assert.strictEqual(dconn.device.name, 'ANT new');
  await h.timer.advance(1000);
  assert.strictEqual(h.finished.get(run.id).state, 'done');
  assert.deepStrictEqual(h.events.filter((e) => e.startsWith('interlock')), ['interlock not_ready']);
});

test('frequency rules: close() drops a pending rule, nothing fires after it', async () => {
  const h = station();
  h.rconns.flex.tx = { index: 0, letter: 'A', hz: 14100000, mode: 'USB' };
  h.rconns.flex.connect();
  h.rules.close();
  h.rconns.flex.setTx(7100000);
  await h.timer.advance(5000);
  assert.deepStrictEqual(h.fired(), []);
});
