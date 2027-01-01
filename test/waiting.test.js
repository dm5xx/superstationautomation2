'use strict';
// Relays that the device switches on later (DC3 API 1.2 "W<bank>", settings outputRules pause / delay). User decision
// 2027-01-01: a command counts only when the relay is on, however long the device says that it waits.
const test = require('node:test');
const assert = require('node:assert');
const { startStation, loadConfig } = require('station-sim');
const { Dc3Connection } = require('../src/adapters/Dc3Connection');
const { ExecutionEngine } = require('../src/core/exec/ExecutionEngine');
const { BankSwitcher } = require('../src/core/exec/BankSwitcher');
const { TxGuard } = require('../src/core/exec/TxGuard');
const { StepExecutor } = require('../src/core/exec/StepExecutor');
const { DeviceRegistry } = require('../src/core/exec/DeviceRegistry');
const { DeckPages } = require('../src/core/deck/DeckPages');
const C = require('../src/core/exec/CommandBuilder');
const BankLabels = require('../src/core/shared/BankLabels');
const { ChainForecast } = require('../src/core/exec/ChainForecast');
const { ConditionEvaluator } = require('../src/core/exec/ConditionEvaluator');
const { flexHarness, rule, radioCfg } = require('./flex-harness');

const until = async (fn, ms = 3000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`condition not reached: ${fn}`);
    await new Promise((r) => setTimeout(r, 5));
  }
};
const status = (text) => C.parseStatus(JSON.parse(text));

test('parseStatus and progress: done, waiting, no; a relay that waits is not off', () => {
  const st = status('{"B0":1,"B1":0,"V0":1,"W0":6,"LockStatus":false,"Interlock":false}');
  assert.deepStrictEqual(st.waiting, [6, 0]);
  assert.strictEqual(status('{"B0":1,"W0":0,"LockStatus":false,"Interlock":false}').waiting, undefined);
  const p = (cmd) => C.progress(st, cmd.expect);
  assert.strictEqual(p(C.pinCommand(0, 0, true)), 'done');
  assert.strictEqual(p(C.pinCommand(0, 1, true)), 'waiting');
  assert.strictEqual(p(C.pinCommand(0, 1, false)), 'no', 'it would go on by itself');
  assert.strictEqual(p(C.pinCommand(0, 3, true)), 'no');
  assert.strictEqual(p(C.bankCommand(0, 7)), 'waiting');
  assert.strictEqual(p(C.bankCommand(0, 1)), 'no');
  assert.strictEqual(p(C.bankCommand(0, 0)), 'no');
  assert.strictEqual(p(C.bankCommand(1, 0)), 'done');
  assert.strictEqual(p(C.codeCommand(0, 0, 7, true)), 'waiting');
  assert.strictEqual(p(C.codeCommand(0, 0, 7, false)), 'no', 'the code is coming');
  assert.strictEqual(p(C.codeCommand(0, 0, 5, false)), 'done');
  assert.strictEqual(p(C.buttonCommand(0, 0, true)), 'waiting', 'a virtual button waits for its relays');
  assert.strictEqual(p(C.buttonCommand(0, 1, false)), 'done');
  assert.deepStrictEqual([C.orderedOf(st, 0), C.orderedOf(st, 5), C.orderedOf(null, 0)], [7, null, null]);
});

/** One simulated device: relay 1 comes `ms` after the command, relays 2 and 3 share a pause. */
async function device(t, { ms = 600, transport = 'ws', confirmMs = 400, heartbeatMs = 2000, failLimit = 3 } = {}) {
  const cfg = loadConfig();
  cfg.dc3 = [{
    name: 'AMP', kind: 'caesar', port: 0,
    settings: {
      banks: 1, groups: [[0b1100]], virtual: [[{ label: ['Both', ''], pins: 0b10010 }]],
      outputRules: [{ do: 'delay', bank: 0, pins: 0b10, ms }, { do: 'pause', bank: 0, pins: 0b1100, ms: 30 }],
    },
  }];
  cfg.flex = { radios: [] };
  cfg.web.port = 0;
  delete cfg.control;
  const s = await startStation(cfg, { control: false });
  t.after(() => s.stop());
  const sim = s.dc3('AMP');
  const dev = { id: 'amp', name: 'AMP', kind: 'dc3', host: '127.0.0.1', port: sim.port, transport, banks: 1, txSource: 'none', holdMs: 0, heartbeatMs, failLimit };
  return { sim, dev, options: { confirmMs, backoffMs: [5000] } };
}

async function connect(t, d) {
  const c = new Dc3Connection(d.dev, d.options);
  c.start();
  t.after(() => c.close());
  await until(() => c.status && (c.linked || d.noSocket));
  return c;
}

for (const transport of ['ws', 'http']) {
  test(`${transport}: the command waits for the relay, longer than the confirm time`, async (t) => {
    const d = await device(t, { transport });
    const c = await connect(t, d);
    let waits = 0;
    const r = await c.switch(C.pinCommand(0, 1, true), { onWaiting: () => { waits += 1; } });
    assert.deepStrictEqual([r.via, r.waited, r.status.values[0], waits], [transport, true, 2, 1]);
    assert.strictEqual((await c.switch(C.pinCommand(0, 0, true))).waited, undefined, 'a relay without a rule is on at once');
    const taken = await c.switch(C.pinCommand(0, 1, false)).then(() => c.switch(C.pinCommand(0, 1, true), { acceptWaiting: true }));
    assert.deepStrictEqual([taken.waited, taken.status.values[0], taken.status.waiting], [true, 1, [2]], 'acceptWaiting: the order is enough');
    await c.switch(C.pinCommand(0, 1, false));
    assert.strictEqual(d.sim.model.waiting[0], 0, 'off takes the order back');
  });
}

test('pause between two antennas: the change is confirmed when the new one is on', async (t) => {
  const c = await connect(t, await device(t));
  await c.switch(C.pinCommand(0, 2, true));
  const r = await c.switch(C.pinCommand(0, 3, true));
  assert.deepStrictEqual([r.status.values[0], r.waited], [0b1000, true]);
});

test('HTTP without a WebSocket: the status is polled until the relay is on', async (t) => {
  const d = await device(t, { transport: 'http', heartbeatMs: 60000 });
  const c = await connect(t, d);
  for (const s of d.sim.sockets) s.terminate();
  d.sim.wss.handleUpgrade = (_req, socket) => socket.destroy();
  await until(() => !c.linked);
  const r = await c.switch(C.pinCommand(0, 1, true));
  assert.deepStrictEqual([r.status.values[0], c.linked], [2, false]);
});

test('a relay the device drops fails the command; a stop ends the wait; so does a lost device', async (t) => {
  const d = await device(t, { ms: 60000, heartbeatMs: 100, failLimit: 2 });
  const c = await connect(t, d);
  const waiting = (options = {}) => new Promise((resolve) => {
    const done = c.switch(C.pinCommand(0, 1, true), { ...options, onWaiting: () => resolve({ done }) });
    done.catch(() => {});
  });
  const a = await waiting();
  d.sim.setBank(0, 0); // as an emergency stop or somebody at the device
  await assert.rejects(a.done, /AMP took s\/0\/1\/1, held it back .* and then dropped it/);
  const stop = new AbortController();
  const b = await waiting({ signal: stop.signal });
  stop.abort(new Error('chain reason'));
  await assert.rejects(b.done, /stopped while the device held s\/0\/1\/1 back/);
  const e = await waiting();
  await d.sim.stop();
  await assert.rejects(e.done, /not reachable any more/);
});

/** Engine over the real connection, without the app. */
async function engine(t, d, errorSteps = []) {
  const clock = { now: () => Date.now() };
  const timer = { sleep: (ms, signal) => new Promise((ok, no) => {
    const x = setTimeout(ok, ms);
    if (signal) signal.addEventListener('abort', () => { clearTimeout(x); no(signal.reason); }, { once: true });
  }) };
  const on = { type: 'dc3', deviceId: 'amp', action: 'pin', bank: 0, on: true, delayMs: 0 };
  const cfg = { devices: [d.dev], buttons: [{ id: 'b', title: 'Amp', steps: [{ ...on, pin: 0 }, { ...on, pin: 1 }, { ...on, pin: 5 }], errorSteps }], flexRadios: [], rules: [] };
  const devices = new DeviceRegistry({ createConnection: (x) => new Dc3Connection(x, d.options) });
  const guard = new TxGuard({ clock, timer, devices });
  const log = [];
  const config = { get: () => cfg };
  const runLog = { append: async (e) => { log.push(e); } };
  const eng = new ExecutionEngine({ config, timer, clock, guard, log: runLog, executor: new StepExecutor({ guard, devices, http: null }) });
  devices.configure(cfg.devices);
  guard.configure(cfg.devices);
  t.after(async () => { await eng.close(); await devices.close(); });
  await until(() => devices.info('amp').linked && devices.info('amp').status);
  return { eng, devices, log, switcher: new BankSwitcher({ config, devices, guard, engine: eng, log: runLog, clock }) };
}

test('chain: the next step comes only when the relay is on, and the card says what it waits for', async (t) => {
  const d = await device(t, { ms: 300 });
  const { eng } = await engine(t, d);
  const run = eng.fire('b', { user: 'test' });
  const steps = () => eng.runs().find((r) => r.id === run.id).steps;
  await until(() => steps()['2'] && steps()['2'].detail);
  assert.deepStrictEqual([steps()['2'].state, steps()['3']], ['active', undefined]);
  assert.match(steps()['2'].detail, /switches it on later/);
  assert.strictEqual(d.sim.model.outputValue(0), 1, 'relay 5 did not go first');
  assert.strictEqual(await eng.whenDone(run.id), 'done');
  assert.match(steps()['2'].detail, /switched on later by the device/);
  assert.strictEqual(d.sim.model.outputValue(0), 0b100011);
});

test('STOP while the device holds a relay back: rolled back, the relay never goes on', async (t) => {
  const d = await device(t, { ms: 400 });
  const { eng } = await engine(t, d);
  const run = eng.fire('b', { user: 'test' });
  await until(() => d.sim.model.waiting[0] === 2);
  await until(() => eng.runs()[0].steps['2'].detail);
  eng.stopAll({ user: 'test' });
  assert.strictEqual(await eng.whenDone(run.id), 'cancelled');
  await new Promise((r) => setTimeout(r, 500));
  assert.deepStrictEqual([d.sim.model.values[0], d.sim.model.waiting[0]], [0, 0]);
});

test('an "off" step takes back relays that still wait', async (t) => {
  const d = await device(t, { ms: 300 });
  const { eng, switcher } = await engine(t, d);
  await switcher.switch('amp', { bank: 0, pin: 1, on: true }, { user: 'test' });
  const run = eng.runAdHoc({ id: 'x', title: 'off', steps: [{ type: 'dc3', deviceId: 'amp', action: 'off', bank: 0, pins: [0, 1], delayMs: 0 }], errorSteps: [] }, { source: 'test' });
  assert.strictEqual(await eng.whenDone(run.id), 'done');
  assert.deepStrictEqual([d.sim.model.values[0], d.sim.model.waiting[0]], [0, 0]);
});

test('bank view: a click returns at once and the log says that the relay comes later', async (t) => {
  const d = await device(t, { ms: 60000 });
  const { switcher, log } = await engine(t, d);
  const info = await switcher.switch('amp', { bank: 0, pin: 1, on: true }, { user: 'test' });
  assert.deepStrictEqual([info.status.values[0], info.status.waiting], [0, [2]]);
  assert.match(log.at(-1).detail, /later/);
});

test('StreamDeck: a relay that waits is marked, a press takes the order back', () => {
  const info = { id: 'a', name: 'A', online: true, status: { values: [1], waiting: [2], locked: false } };
  const pages = new DeckPages({
    cfg: { devices: [{ id: 'a', name: 'A', banks: 1, kind: 'dc3' }], buttons: [], groups: [], dashboards: [], flexRadios: [], rules: [] },
    buttons: { blocked: {}, active: [] }, runs: [], devices: { info: () => info }, labels: () => null, tx: () => 'idle', refusal: () => null, now: 0,
  });
  const keys = pages.keys([{ at: 'device', id: 'a' }], null);
  const [k0, k1] = keys.filter((k) => k.id.startsWith('relay:'));
  assert.deepStrictEqual([k0.face.on, k0.face.mark, k0.act.req.on], [true, null, false]);
  assert.deepStrictEqual([k1.face.on, k1.face.mark, k1.act.req.on], [false, 'later', false]);
});

// ---------- Flex interlock (user decision 2027-01-01: no TX until the relay is on, at most 10 minutes)
const pin = (n, on, more = {}) => ({ type: 'dc3', deviceId: 'ant', action: 'pin', bank: 0, pin: n, on, delayMs: 0, ...more });
async function flex(t, steps = [pin(0, true)], radios = undefined) {
  const dev = { id: 'ant', name: 'ANT', kind: 'dc3', host: 'h', port: 80, transport: 'ws', banks: 1, txSource: 'none', holdMs: 0, heartbeatMs: 2000, failLimit: 3, simulated: false };
  const h = flexHarness({ ...(radios ? { radios } : {}), devices: [dev], rules: radios ? radios.map((r) => rule(`r-${r.id}`, 14000000, 14350000, 'b', { radioIds: [r.id] })) : [rule('r', 14000000, 14350000, 'b')], buttons: [{ id: 'b', title: 'b', steps, errorSteps: [], lock: 'devices' }] });
  h.rconns.flex.connect();
  await h.timer.advance(0);
  h.conns.ant.later = 0b10;
  const radio = () => h.events.filter((e) => e.startsWith('interlock')).at(-1);
  const click = (n, on) => h.guard.switch('ant', C.pinCommand(0, n, on), { acceptWaiting: true });
  /** The fake radio does not report its state back: mirror it, as the real one does. */
  const real = h.rconns.flex.setInterlockReady.bind(h.rconns.flex);
  h.rconns.flex.setInterlockReady = async (ready) => { await real(ready); h.rconns.flex.setState(ready ? 'READY' : 'NOT_READY'); };
  return { h, radio, click, dev };
}

test('Flex: after a click the radio stays locked until the relay is on', async (t) => {
  const { h, radio, click } = await flex(t);
  const r = await click(1, true);
  assert.strictEqual(r.waited, true);
  await h.timer.advance(60000);
  assert.strictEqual(radio(), 'interlock not_ready', 'the relay still waits');
  h.conns.ant.turnOn();
  await h.timer.advance(199);
  assert.strictEqual(radio(), 'interlock not_ready', 'settle time');
  await h.timer.advance(2);
  assert.strictEqual(radio(), 'interlock ready');
  assert.strictEqual(h.interlocks.holders('flex'), 0);
});

test('Flex: taken back or dropped by the device = free; a click on another relay does not free it', async (t) => {
  const { h, radio, click } = await flex(t);
  await click(1, true);
  await click(0, true);
  await h.timer.advance(1000);
  assert.strictEqual(radio(), 'interlock not_ready');
  await click(1, false);
  await h.timer.advance(201);
  assert.strictEqual(radio(), 'interlock ready');
  await click(1, true);
  await h.timer.advance(1000);
  assert.strictEqual(radio(), 'interlock not_ready');
  h.conns.ant.turnOn(false);
  await h.timer.advance(201);
  assert.strictEqual(radio(), 'interlock ready');
  assert.strictEqual(h.interlocks.holders('flex'), 0);
});

test('Flex: locked for 10 minutes at most, a new order starts them again; a removed device frees the radio', async (t) => {
  const { h, radio, click } = await flex(t);
  await click(1, true);
  await h.timer.advance(9 * 60000);
  await click(1, false).then(() => click(1, true));
  await h.timer.advance(9 * 60000);
  assert.strictEqual(radio(), 'interlock not_ready');
  await h.timer.advance(2 * 60000);
  assert.strictEqual(radio(), 'interlock ready', 'the board never said that the relay is on');
  await click(1, false);
  await click(1, true);
  h.cfg.devices.length = 0;
  h.registry.configure([]);
  await h.timer.advance(201);
  assert.strictEqual(h.interlocks.holders('flex'), 0);
});

test('Flex: a rollback that only orders keeps the radio locked after the run', async (t) => {
  const { h, radio } = await flex(t, [pin(1, false), { type: 'http', url: 'http://x/', delayMs: 0 }]);
  h.conns.ant.status = { values: [0b10], locked: false };
  const run = h.engine.fire('b');
  await h.timer.advance(1000);
  assert.strictEqual(h.finished.get(run.id).state, 'failed');
  assert.deepStrictEqual(h.conns.ant.status.waiting, [0b10], 'the old state is ordered');
  assert.strictEqual(radio(), 'interlock not_ready');
  h.conns.ant.turnOn();
  await h.timer.advance(201);
  assert.strictEqual(radio(), 'interlock ready');
});

test('Flex: the answer got lost, a later status shows the waiting relay = locked then; other orders do not lock', async (t) => {
  const { h, radio, click } = await flex(t);
  const c = h.conns.ant;
  const show = (st) => { c.status = { locked: false, ...st }; c.emit('status', c.status); };
  show({ values: [0], waiting: [2] }); // ordered at the board itself
  await h.timer.advance(300);
  assert.strictEqual(h.interlocks.holders('flex'), 0);
  show({ values: [0] });
  c.failWith = 'connection lost';
  await assert.rejects(click(1, true), /connection lost/);
  await h.timer.advance(300);
  c.emit('health'); // the old status again: says nothing
  show({ values: [0], waiting: [2] });
  await h.timer.advance(300);
  assert.deepStrictEqual([radio(), h.interlocks.holders('flex')], ['interlock not_ready', 1]);
  show({ values: [2] });
  await h.timer.advance(201);
  assert.deepStrictEqual([radio(), h.interlocks.holders('flex')], ['interlock ready', 0]);
});

test('Flex: a new connection to the device (changed settings) does not free the radio before its first status', async (t) => {
  const { h, radio, click, dev } = await flex(t);
  await click(1, true);
  const make = h.registry.createConnection;
  h.registry.createConnection = (d) => Object.assign(make(d), { status: null });
  h.registry.configure([{ ...dev, heartbeatMs: 3000 }]);
  await h.timer.advance(300);
  assert.strictEqual(radio(), 'interlock not_ready');
  h.conns.ant.status = { values: [2], locked: false };
  h.conns.ant.emit('status', h.conns.ant.status);
  await h.timer.advance(201);
  assert.strictEqual(radio(), 'interlock ready');
});

test('Flex: the radio is lost while the command is on its way: locked again when it is back', async (t) => {
  const { h, radio, click } = await flex(t);
  const send = h.conns.ant.switch;
  h.conns.ant.switch = (...a) => { h.rconns.flex.drop(); return send(...a); };
  await click(1, true);
  h.rconns.flex.connect();
  await h.timer.advance(300);
  assert.deepStrictEqual([radio(), h.interlocks.holders('flex')], ['interlock not_ready', 1]);
});

test('Flex: every radio of the device is locked, also one that connects or is added during the wait', async (t) => {
  const two = [radioCfg(), radioCfg({ id: 'f2', name: 'F2' })];
  const { h } = await flex(t, undefined, two); // f2 is not connected
  await h.guard.switch('ant', C.pinCommand(0, 1, true), { acceptWaiting: true, mayOverride: () => true });
  h.rconns.f2.connect();
  await h.timer.advance(300);
  assert.deepStrictEqual(['flex', 'f2'].map((r) => h.interlocks.holders(r)), [1, 1]);
  const f3 = radioCfg({ id: 'f3', name: 'F3' });
  await h.config.save({ ...h.config.get(), flexRadios: [...two, f3], rules: [...h.cfg.rules, rule('r3', 14000000, 14350000, 'b', { radioIds: ['f3'] })] });
  h.rconns.f3.connect();
  await h.timer.advance(300);
  assert.strictEqual(h.interlocks.holders('f3'), 1);
  h.conns.ant.turnOn();
  await h.timer.advance(201);
  assert.deepStrictEqual(['flex', 'f2', 'f3'].map((r) => h.interlocks.holders(r)), [0, 0, 0]);
});

/** Holds the next command back until `go()`; `go(error)` fails it after the device got it. */
function slow(c) {
  const send = c.switch;
  let go;
  const gate = new Promise((ok, no) => { go = (err) => (err ? no(err) : ok()); });
  c.switch = async (...a) => { c.switch = send; await gate; return send(...a); };
  return go;
}

test('Flex: the board dies during a second command: free after 10 minutes at the latest', async (t) => {
  const { h, click } = await flex(t);
  const c = h.conns.ant;
  await click(1, true);
  const go = slow(c);
  const second = assert.rejects(click(0, true), /gone/);
  await h.timer.advance(10);
  c.turnOn();
  go(new Error('gone'));
  await second;
  await h.timer.advance(5 * 60000);
  assert.strictEqual(h.interlocks.holders('flex'), 1, 'nobody knows what became of the order');
  await h.timer.advance(6 * 60000);
  assert.strictEqual(h.interlocks.holders('flex'), 0);
});

test('Flex: the time limit of an older order does not end during a command', async (t) => {
  const { h, click, radio } = await flex(t);
  await click(1, true);
  await h.timer.advance(9.9 * 60000);
  const go = slow(h.conns.ant);
  const second = click(0, true);
  await h.timer.advance(60000);
  go();
  await second;
  await h.timer.advance(300);
  assert.deepStrictEqual([radio(), h.interlocks.holders('flex')], ['interlock not_ready', 1]);
});

test('Flex: a radio that connects while a command waits for its relay is locked', async (t) => {
  const { h } = await flex(t, undefined, [radioCfg(), radioCfg({ id: 'f2', name: 'F2' })]);
  const done = h.guard.switch('ant', C.pinCommand(0, 1, true), { mayOverride: () => true });
  await h.timer.advance(100);
  h.rconns.f2.connect();
  await h.timer.advance(11 * 60000);
  assert.strictEqual(h.interlocks.holders('f2'), 1, 'as long as the command waits');
  h.conns.ant.turnOn();
  await done;
  await h.timer.advance(300);
  assert.deepStrictEqual(['flex', 'f2'].map((r) => h.interlocks.holders(r)), [0, 0]);
});

test('Flex: an old status right after an HTTP answer does not free the radio', async (t) => {
  const { h, click } = await flex(t);
  const c = h.conns.ant;
  c.via = 'http';
  await click(1, true);
  const now = c.status;
  c.emit('status', c.status = { values: [0], locked: false }); // sent before the command
  await h.timer.advance(300);
  c.emit('status', c.status = now);
  await h.timer.advance(1000);
  assert.strictEqual(h.interlocks.holders('flex'), 1);
  await click(1, false).then(() => click(1, true));
  c.turnOn(); // really on, within the grace time
  await h.timer.advance(1000);
  assert.strictEqual(h.interlocks.holders('flex'), 0);
});

test('HTTP: a poll that a command overtook does not hide the waiting relay', async (t) => {
  const dev = { id: 'amp', name: 'AMP', kind: 'dc3', host: '127.0.0.1', port: 9, transport: 'http', banks: 1, heartbeatMs: 50, failLimit: 99 };
  const answer = (obj) => ({ status: 200, text: async () => JSON.stringify(obj) });
  const old = [];
  let hold = false;
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.includes('/set')) return answer({ B0: 0, W0: 2, LockStatus: false });
    if (!url.includes('/Get/')) return { status: 404, text: async () => '' };
    return hold ? new Promise((r) => { old.push(() => r(answer({ B0: 0, W0: 0, LockStatus: false }))); }) : answer({ B0: 0, W0: 0, LockStatus: false });
  });
  const c = new Dc3Connection(dev, { confirmMs: 400, backoffMs: [60000] });
  c.start();
  t.after(() => c.close());
  await until(() => c.status);
  hold = true;
  await until(() => old.length === 1);
  await c.switch(C.pinCommand(0, 1, true), { acceptWaiting: true });
  old[0]();
  await until(() => old.length === 2);
  assert.deepStrictEqual(c.status.waiting, [2]);
});

// ---------- conditions: a relay that waits is neither on nor off
test('conditions: a relay that waits is neither on nor off, and the bank value is not reached', () => {
  const e = new ConditionEvaluator();
  const ok = (c, sample) => e.evaluate([c], sample);
  const waits = { value: 1, waiting: 2 };
  assert.strictEqual(ok({ kind: 'pin', pin: 1, on: true }, waits).ok, false);
  assert.match(ok({ kind: 'pin', pin: 1, on: false }, waits).reason, /pin 1 goes on later/);
  assert.strictEqual(ok({ kind: 'pin', pin: 0, on: true }, waits).ok, true);
  assert.strictEqual(ok({ kind: 'pin', pin: 2, on: false }, waits).ok, true);
  for (const [op, value] of [['eq', 1], ['eq', 3], ['ne', 7]]) assert.match(ok({ kind: 'bankValue', op, value }, waits).reason, /relay 1 goes on later/);
  assert.strictEqual(ok({ kind: 'bankValue', op: 'eq', value: 1 }, { value: 1, waiting: 0 }).ok, true);
});

test('onlyIf "off" does not hold while the relay waits; a check sees it too', async (t) => {
  const { h, click } = await flex(t, [pin(0, true, { onlyIf: [{ bank: 0, pin: 1, on: false }] })]);
  await click(1, true);
  const run = h.engine.fire('b');
  await h.timer.advance(100);
  assert.strictEqual(h.finished.get(run.id).state, 'done');
  assert.strictEqual(h.conns.ant.status.values[0], 0, 'step skipped');
  assert.deepStrictEqual(await new StepExecutor({ guard: h.guard, devices: h.registry, http: null }).sample({ kind: 'dc3', deviceId: 'ant', bank: 0 }, {}), { value: 0, waiting: 2 });
});

test('a chain button is lit only when nothing of it waits', () => {
  let status;
  const f = new ChainForecast({ devices: { info: () => ({ id: 'ant', name: 'ANT', online: true, status }) }, guard: { state: () => 'idle' } });
  const at = (steps, st) => { status = { locked: false, ...st }; return f.active(steps); };
  const off = [{ type: 'dc3', deviceId: 'ant', action: 'off', bank: 0, pins: [1], delayMs: 0 }];
  assert.strictEqual(at(off, { values: [1] }), true);
  assert.strictEqual(at(off, { values: [1], waiting: [2] }), false, 'the relay goes on by itself');
  assert.strictEqual(at(off, { values: [1], waiting: [4] }), true, 'another relay');
  const code = [{ type: 'dc3', deviceId: 'ant', action: 'code', bank: 0, group: 0, code: 1, on: true, delayMs: 0 }];
  assert.strictEqual(at(code, { values: [1], waiting: [2] }), false, 'code 3 is coming');
  const button = [{ type: 'dc3', deviceId: 'ant', action: 'button', bank: 0, button: 0, on: true, delayMs: 0 }];
  assert.strictEqual(at(button, { values: [1], buttons: [1] }), true);
  assert.strictEqual(at(button, { values: [1], buttons: [1], waiting: [2] }), false);
  const only = [pin(0, true, { onlyIf: [{ bank: 0, pin: 1, on: false }] }), pin(3, true)];
  assert.strictEqual(at(only, { values: [0b1001] }), true);
  assert.strictEqual(at(only, { values: [0b1000], waiting: [2] }), true, 'the first step would be skipped');
});

test('a closed connection does not wait for a relay (HTTP answer after close)', async (t) => {
  const d = await device(t, { transport: 'http', ms: 60000 });
  const c = await connect(t, d);
  const done = c.switch(C.pinCommand(0, 1, true));
  await c.close();
  await assert.rejects(done, /AMP: connection closed/);
});

test('a virtual button waits only for its own relays', async (t) => {
  const d = await device(t, { ms: 60000 });
  const c = await connect(t, d);
  d.sim.model.timing.rules[1].ms = 60000; // the pause of relays 2 and 3
  await c.switch(C.pinCommand(0, 2, true));
  await c.switch(C.pinCommand(0, 3, true), { acceptWaiting: true });
  d.sim.model.timing.rules[0].ms = 0;
  const r = await c.switch(C.buttonCommand(0, 0, true));
  assert.deepStrictEqual([r.status.values[0], r.status.waiting], [0b10010, [0b1000]]);
});

test('a short loss of the WebSocket does not end the wait', async (t) => {
  const d = await device(t, { ms: 400, heartbeatMs: 100 });
  const c = await connect(t, d);
  const done = c.switch(C.pinCommand(0, 1, true), { onWaiting: () => { for (const s of d.sim.sockets) s.terminate(); } });
  assert.deepStrictEqual((await done).status.values, [2]);
});

test('BankLabels: state of a virtual button and a BCD code while relays wait', () => {
  const labels = { virtual: [[{ label: ['A'], pins: 0b11 }, { label: ['B'], pins: 0b100 }]] };
  const button = (i, on, waits) => BankLabels.buttonState(labels, 0, i, { on, waits });
  assert.deepStrictEqual([button(0, 3, 0b10), button(1, 3, 0b10), button(0, 2, 0b10), button(0, 1, 0)], ['later', 'on', 'off', 'on']);
  assert.strictEqual(BankLabels.buttonState(null, 0, 0, { on: 1, waits: 8 }), 'later', 'relays not known');
  const code = (c, value, waits) => BankLabels.codeState(value, waits, 0, c);
  assert.deepStrictEqual([code(1, 1, 2), code(3, 1, 2), code(3, 3, 0), code(0, 0, 0), code(0, 0, 3)], ['off', 'later', 'on', 'on', 'off']);
});

test('a rollback the device refuses warns that the relay still goes on', async (t) => {
  const d = await device(t, { ms: 60000 });
  const { eng } = await engine(t, d);
  const run = eng.fire('b', { user: 'test' });
  await until(() => eng.runs()[0].steps['2'] && eng.runs()[0].steps['2'].detail);
  d.sim.reject = true;
  eng.stopAll({ user: 'test' });
  await eng.whenDone(run.id);
  assert.match(JSON.stringify(eng.runs().find((r) => r.id === run.id).warnings), /relay 1 of bank 0 of AMP still goes on later: switch it off/);
});
