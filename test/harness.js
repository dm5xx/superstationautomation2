'use strict';
// Shared test harness for the execution core: fake devices (fixtures.fakeConnection), guard, engine.
const { DeviceRegistry } = require('../src/core/exec/DeviceRegistry');
const { TxGuard } = require('../src/core/exec/TxGuard');
const { StepExecutor } = require('../src/core/exec/StepExecutor');
const { ExecutionEngine } = require('../src/core/exec/ExecutionEngine');
const { fakeClock, fakeTimer, fakeConnection, tempDir, client } = require('./fixtures');

const dev = (id, extra = {}) => ({ id, name: id.toUpperCase(), kind: 'dc3', host: 'h', port: 1, transport: 'ws', banks: 2, txSource: 'ptt', holdMs: 1000, simulated: false, heartbeatMs: 5000, failLimit: 3, offlineAfterMs: 30000, offlineButtonId: null, onlineButtonId: null, pos: null, ...extra });
const pin = (deviceId, bank, p, on, delayMs = 0) => ({ type: 'dc3', deviceId, action: 'pin', bank, pin: p, on, delayMs });
const bankStep = (deviceId, bank, value, delayMs = 0) => ({ type: 'dc3', deviceId, action: 'bank', bank, value, delayMs });
const btn = (id, steps, errorSteps = []) => ({ id, title: id, alt: '', style: { accent: '#32cd32', bg: '#24272d', fg: '#ffffff' }, steps, errorSteps });

function guardHarness(devices) {
  const clock = fakeClock();
  const timer = fakeTimer(clock);
  const conns = {};
  const registry = new DeviceRegistry({ createConnection: (d) => { conns[d.id] = fakeConnection(d); return conns[d.id]; } });
  const guard = new TxGuard({ clock, timer, devices: registry });
  guard.configure(devices);
  registry.configure(devices);
  return { clock, timer, conns, registry, guard };
}

function engineHarness(devices, buttons) {
  const h = guardHarness(devices);
  const cfg = { schemaVersion: 11, schedules: [], dashboards: [{ id: 'main', name: 'Main' }], devices, flexRadios: [], loggers: [], rules: [], buttons, groups: [], settings: { updateCheck: false, locator: '', stationRules: '', logger: { enabled: false, port: 12060 }, simulator: { controlPort: 15900 }, notifications: { webhooks: [] } } };
  const http = {
    calls: [], answers: {},
    async request(r) {
      this.calls.push(`${r.method} ${r.url}`);
      const a = this.answers[r.url];
      if (!a) throw new Error(`${r.url} not reachable`);
      return { ms: 1, text: '', ...a };
    },
  };
  const ping = { up: new Set(), async ping(host) { return { reply: this.up.has(host) }; } };
  const executor = new StepExecutor({ guard: h.guard, devices: h.registry, http, ping });
  const log = [];
  const engine = new ExecutionEngine({ config: { get: () => structuredClone(cfg) }, executor, timer: h.timer, clock: h.clock, guard: h.guard, log: { append: async (e) => { log.push(e); } } });
  const warnings = [];
  engine.on('warning', (w) => warnings.push(w));
  const finished = new Map();
  engine.on('run', (r) => { if (r.final) finished.set(r.id, r); });
  const result = async (id, ms = 10000) => {
    await h.timer.advance(ms);
    return finished.get(id);
  };
  return { ...h, cfg, http, ping, engine, log, warnings, result };
}

/**
 * A whole SSA² (createApp) on a free port with fake devices; `setup` creates the first admin (admin / geheim123).
 * opts go to createApp. @returns {{app, port, base, admin, conns}}
 */
async function appHarness(t, { setup = true, ...opts } = {}) {
  const { createApp } = require('../src/app/App');
  const conns = {};
  const app = await createApp({
    dataDir: tempDir(t), log: () => {}, createConnection: (d) => { conns[d.id] = fakeConnection(d); return conns[d.id]; }, ...opts,
  });
  t.after(() => app.close());
  const port = await app.listen(0);
  const base = `http://127.0.0.1:${port}`;
  const admin = client(base);
  if (setup) await admin.call('POST', '/api/auth/setup', { name: 'admin', password: 'geheim123' });
  return { app, port, base, admin, conns };
}

module.exports = { dev, pin, bankStep, btn, guardHarness, engineHarness, appHarness };
