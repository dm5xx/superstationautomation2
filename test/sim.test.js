'use strict';
// Phase 8: built-in simulator (station-sim as a child process), simulated devices, demo setup.
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { simSpec, nextSimPort } = require('../src/core/sim/SimSpec');
const { SimulatorService } = require('../src/core/sim/SimulatorService');
const { demoConfig, isEmptyStation } = require('../src/core/sim/DemoSetup');
const { SimProcess } = require('../src/adapters/SimProcess');
const { ConfigValidator } = require('../src/core/model/ConfigValidator');
const { emptyConfig } = require('../src/core/model/Migrations');
const { createApp } = require('../src/app/App');
const { validConfig, tempDir, fakeClock, fakeTimer, flush, client } = require('./fixtures');

function freePorts(n) {
  const net = require('node:net');
  return Promise.all(Array.from({ length: n }, () => new Promise((resolve) => {
    const srv = net.createServer().listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  })));
}

/** First port of `n` consecutive free ports (the demo uses controlPort .. controlPort + 4). */
async function freeRange(n) {
  const net = require('node:net');
  const free = (port) => new Promise((resolve) => {
    const srv = net.createServer().once('error', () => resolve(false)).listen(port, '127.0.0.1', () => srv.close(() => resolve(true)));
  });
  for (let base = 20000 + Math.floor(Math.random() * 20000); ; base += n) {
    let ok = true;
    for (let i = 0; i < n && ok; i++) ok = await free(base + i);
    if (ok) return base;
  }
}

async function waitFor(fn, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`waitFor timed out: ${fn.toString().slice(0, 120)}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

function simulated(cfg) {
  Object.assign(cfg.devices[0], { simulated: true, host: '127.0.0.1', port: 15901 });
  Object.assign(cfg.flexRadios[0], { simulated: true, host: '127.0.0.1', port: 15902 });
  return cfg;
}

test('simSpec: only simulated entries, ids as names, PTT for txSource ptt, no Flex discovery; null without any', () => {
  assert.strictEqual(simSpec(validConfig()), null);
  const spec = simSpec(simulated(validConfig()));
  assert.deepStrictEqual(spec.dc3, [{ name: 'remotius', kind: 'caesar', port: 15901, settings: { banks: 5, ptts: [{ gpio: 39, bank: 0 }] } }]);
  assert.strictEqual(spec.flex.radios.length, 1);
  assert.deepStrictEqual({ ...spec.flex.radios[0], slices: undefined }, { id: 1, port: 15902, name: 'FLEX-6600', slices: undefined });
  assert.strictEqual(spec.flex.discovery.enabled, false);
  assert.deepStrictEqual(spec.control, { port: 15900 });
  assert.strictEqual(spec.host, '127.0.0.1');
});

test('nextSimPort: lowest free port above the simulator page', () => {
  const cfg = validConfig();
  assert.strictEqual(nextSimPort(cfg), 15901, 'real devices do not count');
  simulated(cfg);
  assert.strictEqual(nextSimPort(cfg), 15903);
  cfg.devices[0].port = 15905;
  assert.strictEqual(nextSimPort(cfg), 15901);
});

test('demo setup is valid, fully simulated, and only for an empty station', () => {
  const cfg = { ...emptyConfig(), ...demoConfig(15900) };
  assert.deepStrictEqual(new ConfigValidator().validate(cfg), []);
  assert.ok([...cfg.devices, ...cfg.flexRadios].every((x) => x.simulated && x.host === '127.0.0.1'));
  assert.deepStrictEqual([...cfg.devices, ...cfg.flexRadios].map((x) => x.port), [15901, 15902, 15903, 15904]);
  assert.strictEqual(isEmptyStation(emptyConfig()), true);
  assert.strictEqual(isEmptyStation(cfg), false);
  assert.strictEqual(isEmptyStation({ ...emptyConfig(), groups: [{ id: 'g' }] }), false);
});

/** ISimProcess double: start resolves or rejects as told, exit() simulates a crash. */
function fakeProcesses() {
  const made = [];
  const create = () => {
    const p = new EventEmitter();
    Object.assign(p, {
      spec: null, stopped: false, fail: made.failNext || null, gate: made.gateNext || null,
      async start(spec) {
        p.spec = spec;
        if (p.gate) await p.gate;
        if (p.fail) throw new Error(p.fail);
        return { control: `http://127.0.0.1:${spec.control.port}` };
      },
      async stop() { p.stopped = true; },
      crash(code = 1) { p.emit('exit', code); },
    });
    made.failNext = null;
    made.gateNext = null;
    made.push(p);
    return p;
  };
  return { made, create };
}

test('SimulatorService: starts with simulated entries, restarts only on a simulated change, stops without them', async () => {
  const { made, create } = fakeProcesses();
  const timer = fakeTimer(fakeClock());
  const states = [];
  const sim = new SimulatorService({ createProcess: create, timer });
  sim.on('state', (s) => states.push(s.status));
  await sim.configure(validConfig());
  assert.strictEqual(made.length, 0);
  assert.strictEqual(sim.state().status, 'off');

  const cfg = simulated(validConfig());
  await sim.configure(cfg);
  assert.strictEqual(made.length, 1);
  assert.deepStrictEqual(sim.state(), { status: 'running', controlUrl: 'http://127.0.0.1:15900', error: null, devices: 1, radios: 1 });

  await sim.configure({ ...cfg, buttons: [] }); // not simulator related
  assert.strictEqual(made.length, 1);
  const moved = structuredClone(cfg);
  moved.devices[0].banks = 3;
  await sim.configure(moved);
  assert.strictEqual(made.length, 2);
  assert.strictEqual(made[0].stopped, true);
  assert.strictEqual(made[1].spec.dc3[0].settings.banks, 3);

  await sim.configure(validConfig());
  assert.strictEqual(made[1].stopped, true);
  assert.strictEqual(sim.state().status, 'off');
  assert.deepStrictEqual(states, ['starting', 'running', 'starting', 'running', 'off']);
});

test('SimulatorService: a failed start or a crash is reported and retried with backoff; close stops everything', async () => {
  const { made, create } = fakeProcesses();
  const clock = fakeClock();
  const timer = fakeTimer(clock);
  const logs = [];
  const sim = new SimulatorService({ createProcess: create, timer, log: (m) => logs.push(m), backoffMs: [1000, 5000] });
  made.failNext = 'listen EADDRINUSE 127.0.0.1:15901';
  await sim.configure(simulated(validConfig()));
  assert.strictEqual(sim.state().status, 'error');
  assert.match(sim.state().error, /EADDRINUSE/);
  await timer.advance(999);
  assert.strictEqual(made.length, 1);
  await timer.advance(1);
  await sim.chain;
  assert.strictEqual(made.length, 2);
  assert.strictEqual(sim.state().status, 'running');

  made[1].crash(3);
  assert.strictEqual(sim.state().status, 'error');
  assert.match(sim.state().error, /exit code 3/);
  await timer.advance(1000);
  await sim.chain;
  assert.strictEqual(made.length, 3, 'restarted after the crash (failure count was reset by the good start)');
  assert.strictEqual(sim.state().status, 'running');

  made.failNext = 'boom';
  made[2].crash(1);
  await timer.advance(1000);
  await sim.chain;
  assert.strictEqual(made.length, 4);
  await sim.close();
  assert.strictEqual(timer.pending.length, 0, 'the pending retry was cancelled');
  assert.strictEqual(sim.state().status, 'off');
  await timer.advance(60000);
  assert.strictEqual(made.length, 4);
  assert.ok(logs.some((m) => /could not start: boom/.test(m)));
});

test('SimulatorService: a config change while the process starts ends with the newest spec running', async () => {
  const { made, create } = fakeProcesses();
  const sim = new SimulatorService({ createProcess: create, timer: fakeTimer(fakeClock()) });
  let open;
  made.gateNext = new Promise((r) => { open = r; });
  const first = simulated(validConfig());
  const p1 = sim.configure(first);
  await flush();
  const second = structuredClone(first);
  second.devices[0].banks = 2;
  const p2 = sim.configure(second);
  open();
  await p1;
  await p2;
  assert.strictEqual(made.length, 2);
  assert.strictEqual(made[0].stopped, true);
  assert.strictEqual(made[1].spec.dc3[0].settings.banks, 2);
  assert.strictEqual(sim.state().status, 'running');
});

test('SimProcess: forks station-sim, the device answers, stop ends the child; a busy port rejects', async (t) => {
  const [control, port] = await freePorts(2);
  const proc = new SimProcess({ dir: tempDir(t) });
  const spec = simSpec({
    ...emptyConfig(),
    settings: { updateCheck: false, locator: '', stationRules: '', logger: { enabled: false, port: 12060 }, simulator: { controlPort: control }, notifications: { webhooks: [] } },
    devices: [{ id: 'd1', name: 'D1', kind: 'dc3', host: '127.0.0.1', port, transport: 'ws', banks: 2, txSource: 'ptt', holdMs: 0, simulated: true, heartbeatMs: 5000, failLimit: 3, offlineAfterMs: 30000, offlineButtonId: null, onlineButtonId: null, pos: null }],
  });
  const ready = await proc.start(spec);
  assert.strictEqual(ready.control, `http://127.0.0.1:${control}`);
  const res = await fetch(`http://127.0.0.1:${port}/Get/`);
  assert.strictEqual(res.status, 200);
  const exits = [];
  proc.on('exit', (c) => exits.push(c));
  await proc.stop();
  await assert.rejects(fetch(`http://127.0.0.1:${port}/Get/`));
  assert.deepStrictEqual(exits, [], 'a stop on purpose is no crash');

  const busy = new SimProcess({ dir: tempDir(t) });
  const blocker = require('node:net').createServer();
  await new Promise((r) => blocker.listen(port, '127.0.0.1', r));
  try {
    await assert.rejects(busy.start(spec), /EADDRINUSE/);
  } finally {
    blocker.close();
  }
});

test('demo API: empty station gets the demo, devices come online on the simulator, a button switches; then 409', async (t) => {
  const app = await createApp({ dataDir: tempDir(t), log: () => {} });
  t.after(() => app.close());
  const port = await app.listen(0);
  const control = await freeRange(5);
  await app.config.save({ ...app.config.get(), settings: { updateCheck: false, locator: '', stationRules: '', logger: { enabled: false, port: 12060 }, simulator: { controlPort: control }, notifications: { webhooks: [] } } }, app.config.revision);
  const admin = client(`http://127.0.0.1:${port}`);
  await admin.call('POST', '/api/auth/setup', { name: 'admin', password: 'geheim123' });
  await admin.call('POST', '/api/auth/login', { name: 'admin', password: 'geheim123' });
  assert.strictEqual((await admin.call('GET', '/api/simulator')).data.nextPort, control + 1);

  assert.strictEqual((await admin.call('POST', '/api/simulator/demo')).status, 200);
  await waitFor(async () => (await admin.call('GET', '/api/simulator')).data.status === 'running');
  const state = (await admin.call('GET', '/api/simulator')).data;
  assert.deepStrictEqual([state.devices, state.radios, state.controlUrl], [3, 1, `http://127.0.0.1:${control}`]);
  await waitFor(async () => (await admin.call('GET', '/api/devices')).data.every((d) => d.online));

  const antValue = async () => {
    const ant = (await admin.call('GET', '/api/devices')).data.find((d) => d.id === 'demo-ant');
    return ant.status ? ant.status.values[0] : null;
  };
  // the simulated radio starts on 20 m with the rules on: the "20 m band" rule fires after its quiet time
  await waitFor(async () => (await antValue()) === 1);
  await waitFor(async () => (await admin.call('GET', '/api/runs')).data.runs.every((r) => r.state !== 'running'));
  const fired = await admin.call('POST', '/api/buttons/demo-40m/fire');
  assert.strictEqual(fired.status, 200);
  await waitFor(async () => (await antValue()) === 2);

  const again = await admin.call('POST', '/api/simulator/demo');
  assert.strictEqual(again.status, 409);
  assert.strictEqual(again.data.code, 'not_empty');
});
