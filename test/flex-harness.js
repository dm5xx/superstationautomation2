'use strict';
// Shared harness of the FlexRadio tests: fake radios + fake devices + guard, engine, listener rules on a fake clock.
const { EventEmitter } = require('node:events');
const { DeviceRegistry } = require('../src/core/exec/DeviceRegistry');
const { TxGuard } = require('../src/core/exec/TxGuard');
const { StepExecutor } = require('../src/core/exec/StepExecutor');
const { ExecutionEngine } = require('../src/core/exec/ExecutionEngine');
const { FlexRegistry } = require('../src/core/flex/FlexRegistry');
const { InterlockCoordinator } = require('../src/core/flex/InterlockCoordinator');
const { LoggerRegistry } = require('../src/core/logger/LoggerRegistry');
const { FrequencyRuleEngine, flexMembership, SOURCES } = require('../src/core/flex/FrequencyRuleEngine');
const { RuleOrder } = require('../src/core/flex/RuleSwitcher');
const { fakeClock, fakeTimer, fakeConnection, listenerRule } = require('./fixtures');

/** IRadioConnection double. `events` is shared with the DC3 fakes, so tests can check the order. */
function fakeRadio(radio, events) {
  const c = new EventEmitter();
  Object.assign(c, {
    radio, online: false, interlock: null, slices: [], commands: [], answer: { code: 0, hex: '0', message: '' },
    start() {}, async close() { c.closed = true; },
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
    programs: [],
    drop() { c.online = false; c.interlock = null; c.slices = []; c.emit('online', false); },
    setState(s) { c.interlock = s; c.emit('state'); },
    /** The TX slice alone (null = the radio has no TX slice at the moment). */
    setTx(hz, mode = 'USB', index = 0) { c.setSlices(hz === null ? [] : [txSlice(hz, { mode, index })]); },
    setSlices(list) { c.slices = list; c.emit('state'); },
  });
  Object.defineProperty(c, 'tx', { get: () => c.slices.find((s) => s.tx) || null });
  Object.defineProperty(c, 'sliceList', { get: () => c.slices });
  return c;
}

const radioCfg = (extra = {}) => ({ id: 'flex', name: 'FLEX', host: 'h', port: 4992, settleMs: 200, quietMs: 500, enabled: true, rulesEnabled: true, program: null, simulated: false, pos: null, ...extra });
const rule = listenerRule;
const txSlice = (hz, extra = {}) => ({ index: 0, letter: 'A', hz, mode: 'USB', tx: true, rxAnt: 'ANT1', txAnt: 'ANT1', ...extra });

function flexHarness({ devices, radios = [radioCfg()], rules: ruleList = [], buttons = [], loggers = [] }) {
  const clock = fakeClock();
  const timer = fakeTimer(clock);
  const events = [];
  const conns = {};
  const rconns = {};
  const registry = new DeviceRegistry({ createConnection: (d) => {
    const c = fakeConnection(d);
    const sw = c.switch;
    c.switch = async (cmd, options) => { events.push(`${d.id} ${cmd.ws}`); return sw(cmd, options); };
    conns[d.id] = c;
    return c;
  } });
  const radioReg = new FlexRegistry({ createConnection: (r) => { rconns[r.id] = fakeRadio(r, events); return rconns[r.id]; } });
  const interlocks = new InterlockCoordinator({ radios: radioReg, timer });
  const guard = new TxGuard({ clock, timer, devices: registry, radios: radioReg, interlocks });
  const cfg = { schemaVersion: 11, schedules: [], dashboards: [{ id: 'main', name: 'Main' }], devices, flexRadios: radios, loggers, rules: ruleList, buttons, groups: [], settings: { updateCheck: false, locator: '', stationRules: '', logger: { enabled: loggers.length > 0, port: 12060 }, simulator: { controlPort: 15900 }, notifications: { webhooks: [] } } };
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
  const order = new RuleOrder();
  const rules = new FrequencyRuleEngine({ radios: radioReg, engine, timer, clock, config, order, log: runLog });
  const receiver = Object.assign(new EventEmitter(), { calls: [], configure(o) { this.calls.push(o); }, async close() { this.closed = true; } });
  const loggerReg = new LoggerRegistry({ receiver, clock });
  const loggerRules = new FrequencyRuleEngine({ radios: loggerReg, engine, timer, clock, config, kind: SOURCES.logger, order, log: runLog });
  function apply() {
    interlocks.configure(cfg.flexRadios);
    guard.configure(cfg.devices, flexMembership(cfg));
    registry.configure(cfg.devices);
    radioReg.configure(cfg.flexRadios);
    rules.configure(cfg.flexRadios, cfg.rules);
    loggerReg.configure(cfg.loggers, cfg.settings.logger);
    loggerRules.configure(cfg.loggers.map((l) => ({ ...l, enabled: cfg.settings.logger.enabled, program: null })), cfg.rules);
  }
  apply();
  const fired = () => log.filter((e) => e.event === 'start').map((e) => e.button);
  return { clock, timer, events, conns, rconns, registry, radioReg, interlocks, guard, engine, rules, receiver, loggerReg, loggerRules, config, cfg, log, finished, fired };
}

module.exports = { fakeRadio, radioCfg, rule, txSlice, flexHarness };
