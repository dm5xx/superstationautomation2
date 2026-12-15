'use strict';
const test = require('node:test');
const assert = require('node:assert');
const StepText = require('../src/core/shared/StepText');
const { pinCommand, bankCommand, applied, parseStatus } = require('../src/core/exec/CommandBuilder');
const { ConditionEvaluator, jsonPath } = require('../src/core/exec/ConditionEvaluator');
const { ChainPlanner } = require('../src/core/exec/ChainPlanner');
const { ChainRunner, ChainAbort } = require('../src/core/exec/ChainRunner');
const { DeviceRegistry } = require('../src/core/exec/DeviceRegistry');
const { TxGuard } = require('../src/core/exec/TxGuard');
const { StepExecutor } = require('../src/core/exec/StepExecutor');
const { ExecutionEngine } = require('../src/core/exec/ExecutionEngine');
const { validConfig, fakeClock, fakeTimer, fakeConnection, flush } = require('./fixtures');

const dev = (id, extra = {}) => ({ id, name: id.toUpperCase(), kind: 'dc3', host: 'h', port: 1, transport: 'ws', banks: 2, txSource: 'ptt', holdMs: 1000, ...extra });
const pin = (deviceId, bank, p, on, delayMs = 0) => ({ type: 'dc3', deviceId, action: 'pin', bank, pin: p, on, delayMs });
const bankStep = (deviceId, bank, value, delayMs = 0) => ({ type: 'dc3', deviceId, action: 'bank', bank, value, delayMs });
const btn = (id, steps, errorSteps = []) => ({ id, title: id, alt: '', style: { accent: '#32cd32', bg: '#24272d', fg: '#ffffff' }, steps, errorSteps });

// ---- commands and texts ----

test('CommandBuilder: WS and HTTP texts of the DC3 v1 API, expected status', () => {
  assert.deepStrictEqual(pinCommand(3, 2, true), { ws: 's/3/2/1', http: '/set3/2/1', expect: { bank: 3, mask: 4, value: 4 } });
  assert.deepStrictEqual(bankCommand(1, 5), { ws: 'S/1/5', http: '/Set1/5', expect: { bank: 1, mask: 0xffff, value: 5 } });
  const st = parseStatus({ B0: 4, B1: 5, LockStatus: false, Interlock: false });
  assert.deepStrictEqual(st, { values: [4, 5], locked: false });
  assert.ok(applied(st, pinCommand(0, 2, true).expect));
  assert.ok(!applied(st, pinCommand(0, 2, false).expect));
  assert.ok(applied(st, bankCommand(1, 5).expect));
  assert.ok(!applied(st, bankCommand(2, 0).expect), 'unknown bank never counts as applied');
  assert.strictEqual(parseStatus({ IsPTT: 1, B: 0 }), null);
});

test('StepText: free-text parser and plain summaries', () => {
  assert.deepStrictEqual(StepText.parseCommand('s/3/2/1'), { ok: true, action: 'pin', bank: 3, pin: 2, on: true });
  assert.deepStrictEqual(StepText.parseCommand('/set1/15/0'), { ok: true, action: 'pin', bank: 1, pin: 15, on: false });
  assert.deepStrictEqual(StepText.parseCommand('S/2/8'), { ok: true, action: 'bank', bank: 2, value: 8 });
  assert.deepStrictEqual(StepText.parseCommand('Set0/65535'), { ok: true, action: 'bank', bank: 0, value: 65535 });
  for (const bad of ['s/3/16/1', 'S/1/70000', 'x/1/2', 'S/3/2/1', '', 's/1/2/2']) assert.strictEqual(StepText.parseCommand(bad).ok, false, bad);
  assert.strictEqual(StepText.commandOf({ action: 'pin', bank: 3, pin: 2, on: true }), 's/3/2/1');
  const names = { device: () => 'Remotius', pinLabel: () => 'Yagi 20m' };
  assert.strictEqual(StepText.summarize(pin('r', 2, 3, true, 200), names), 'Bank 2 of Remotius: pin 3 (Yagi 20m) on, then wait 200 ms');
  assert.strictEqual(StepText.summarize(bankStep('r', 1, 5), names), 'Bank 1 of Remotius: value 5 (pins 0, 2 on)');
  const sub = validConfig().buttons[0].steps[4];
  assert.match(StepText.summarizeCheck(sub.checks[0]), /^Check GET .*: status 2xx and state = "ready" and \$\.temp < 60, every 500 ms up to 5000 ms$/);
  assert.match(StepText.summarizeCheck(sub.checks[2]), /fire and forget/);
});

test('ConditionEvaluator: status, JSON path, text, regex, bank and AND with the first failing reason', () => {
  const ev = new ConditionEvaluator();
  const http = { status: 200, text: JSON.stringify({ state: 'ready', temp: 42, list: [{ v: '7' }] }) };
  assert.strictEqual(jsonPath({ a: { b: [1, { c: 2 }] } }, '$.a.b[1].c'), 2);
  assert.deepStrictEqual(ev.evaluate([{ kind: 'status', op: '2xx' }, { kind: 'json', path: 'state', op: 'eq', value: 'ready' },
    { kind: 'json', path: '$.temp', op: 'lt', value: 60 }, { kind: 'json', path: 'list[0].v', op: 'eq', value: 7 }], http), { ok: true, reason: '' });
  assert.strictEqual(ev.evaluate([{ kind: 'json', path: 'temp', op: 'gt', value: 50 }], http).reason, 'temp = 42, expected > 50');
  assert.strictEqual(ev.evaluate([{ kind: 'json', path: 'nope', op: 'eq', value: 1 }], http).reason, 'nope is missing in the answer');
  assert.strictEqual(ev.evaluate([{ kind: 'json', path: 'state', op: 'lt', value: 'x' }], http).ok, false, 'lt needs numbers');
  assert.strictEqual(ev.evaluate([{ kind: 'json', path: 'a', op: 'eq', value: 1 }], { status: 200, text: 'AMP' }).reason, 'answer is not JSON');
  assert.strictEqual(ev.evaluate([{ kind: 'status', op: 'eq', value: 200 }, { kind: 'text', op: 'regex', value: '^AMP (READY|OK)$' }],
    { status: 200, text: 'AMP OK' }).ok, true);
  assert.strictEqual(ev.evaluate([{ kind: 'status', op: '2xx' }, { kind: 'text', op: 'contains', value: 'X' }], { status: 500, text: 'X' }).reason, 'status 500 is not 2xx');
  assert.strictEqual(ev.evaluate([{ kind: 'pin', pin: 2, on: true }, { kind: 'bankValue', op: 'ge', value: 4 }], { value: 4 }).ok, true);
  assert.strictEqual(ev.evaluate([{ kind: 'pin', pin: 0, on: true }], { value: 4 }).reason, 'pin 0 is off');
  assert.strictEqual(ev.evaluate([{ kind: 'pin', pin: 0, on: true }], { value: null }).reason, 'bank status is not known');
});

test('ChainPlanner keeps the button order across devices (old fire() grouped per device) and numbers sub-chain checks', () => {
  const cfg = validConfig();
  cfg.buttons[0].steps.unshift(pin('wt32', 0, 1, true));
  const plan = new ChainPlanner().plan(cfg.buttons[0], cfg);
  assert.deepStrictEqual(plan.steps.map((s) => s.path), ['1', '2', '3', '4', '5', '6']);
  assert.match(plan.steps[0].summary, /^Bank 0 of WT32/);
  assert.match(plan.steps[1].summary, /^Bank 0 of REMOTIUS: pin 2 on, then wait 100 ms$/);
  assert.match(plan.steps[3].summary, /^FLEX-6600: "slice tune 0 14.200"$/);
  assert.deepStrictEqual(plan.steps[5].checks.map((c) => c.path), ['6.1', '6.2', '6.3', '6.4', '6.5']);
  assert.deepStrictEqual(plan.errorSteps.map((s) => s.path), ['E1']);
  assert.deepStrictEqual(plan.devices.sort(), ['remotius', 'wt32']);
});

// ---- ChainRunner ----

function runnerHarness({ samples = [] } = {}) {
  const clock = fakeClock();
  const timer = fakeTimer(clock);
  const executor = {
    done: [], fired: [], sampled: [],
    async step(s) {
      this.done.push([clock.now(), s.name]);
      if (s.fail) throw new Error(`${s.name} failed`);
      return undefined;
    },
    async sample(src) {
      this.sampled.push(clock.now());
      const next = samples.length > 1 ? samples.shift() : samples[0];
      if (next instanceof Error) throw next;
      return next;
    },
    fireAndForget(src) { this.fired.push(src.url); },
  };
  const runner = new ChainRunner({ executor, timer, clock });
  return { clock, timer, executor, runner };
}
const httpStep = (name, delayMs = 0, extra = {}) => ({ type: 'http', url: `http://x/${name}`, delayMs, name, ...extra });
const check = (extra) => ({ source: { kind: 'get', url: 'http://x/c' }, mode: 'repeat', intervalMs: 100, timeoutMs: 1000, fireAndForget: false,
  skipInTest: false, delayMs: 0, conditions: [{ kind: 'status', op: '2xx' }], ...extra });

test('ChainRunner: strictly sequential, first step at once, delay AFTER each step', async () => {
  const h = runnerHarness();
  const events = [];
  const p = h.runner.run([httpStep('a', 100), httpStep('b', 0), httpStep('c', 50), httpStep('d')], { signal: new AbortController().signal, onStep: (e) => events.push(`${e.path}:${e.state}`) });
  await h.timer.advance(1000);
  await p;
  const t0 = 1_700_000_000_000;
  assert.deepStrictEqual(h.executor.done, [[t0, 'a'], [t0 + 100, 'b'], [t0 + 100, 'c'], [t0 + 150, 'd']]);
  assert.deepStrictEqual(events, ['1:active', '1:done', '2:active', '2:done', '3:active', '3:done', '4:active', '4:done']);
});

test('ChainRunner: sub-chain waits for every check (retry every interval) and its own delay', async () => {
  const h = runnerHarness({ samples: [{ status: 503, text: '' }, { status: 503, text: '' }, { status: 200, text: '' }] });
  const sub = { type: 'sub', delayMs: 300, checks: [check({ delayMs: 20 }), check({ fireAndForget: true, conditions: [], source: { kind: 'get', url: 'http://x/ff' } })] };
  const p = h.runner.run([sub, httpStep('after')], { signal: new AbortController().signal });
  await h.timer.advance(2000);
  await p;
  const t0 = 1_700_000_000_000;
  assert.deepStrictEqual(h.executor.sampled, [t0, t0 + 100, t0 + 200]);
  assert.deepStrictEqual(h.executor.fired, ['http://x/ff'], 'fire and forget is sent');
  assert.deepStrictEqual(h.executor.done, [[t0 + 200 + 20 + 300, 'after']]);
});

test('ChainRunner: a check that never holds aborts the chain after its timeout; unreachable once fails at once', async () => {
  const h = runnerHarness({ samples: [{ status: 500, text: '' }] });
  const p = h.runner.run([{ type: 'sub', delayMs: 0, checks: [check({ timeoutMs: 350 })] }, httpStep('never')], { signal: new AbortController().signal });
  const caught = p.catch((e) => e);
  await h.timer.advance(1000);
  const e = await caught;
  assert.ok(e instanceof ChainAbort);
  assert.strictEqual(e.kind, 'failed');
  assert.strictEqual(e.path, '1');
  assert.match(e.message, /check 1\.1: not met within 350 ms \(last: status 500 is not 2xx\)/);
  assert.strictEqual(h.executor.sampled.length, 4, 'samples at 0, 100, 200, 300; the next one would pass the timeout');
  assert.deepStrictEqual(h.executor.done, []);

  const h2 = runnerHarness({ samples: [new Error('http://x/c not reachable')] });
  const e2 = await h2.runner.run([{ type: 'sub', delayMs: 0, checks: [check({ mode: 'once' })] }], { signal: new AbortController().signal }).catch((x) => x);
  assert.match(e2.message, /not reachable/);
});

test('ChainRunner: dry run skips delays, fire-and-forget and "skip in test", and goes on after a failure', async () => {
  const h = runnerHarness({ samples: [{ status: 200, text: '' }] });
  const states = {};
  const sub = { type: 'sub', delayMs: 5000, checks: [check(), check({ skipInTest: true }), check({ fireAndForget: true, conditions: [] })] };
  const result = await h.runner.run([httpStep('a', 9000, { fail: true }), sub, httpStep('b', 9000)],
    { dryRun: true, signal: new AbortController().signal, onStep: (e) => { states[e.path] = e.state; } });
  assert.deepStrictEqual(result, { ok: false, failed: 1 });
  assert.deepStrictEqual(states, { 1: 'failed', 2: 'done', '2.1': 'done', '2.2': 'skipped', '2.3': 'skipped', 3: 'done' });
  assert.deepStrictEqual(h.executor.fired, []);
  assert.strictEqual(h.timer.pending.length, 0, 'no delay was waited for');
});

// ---- TxGuard ----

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

test('TxGuard: tx blocks the whole device, hold after the last PTT, unknown without link, none is always idle', async () => {
  const h = guardHarness([dev('a', { holdMs: 1000 }), dev('n', { txSource: 'none' })]);
  const changes = [];
  h.guard.on('change', (id, s) => changes.push(`${id}:${s}`));
  assert.strictEqual(h.guard.state('a'), 'idle');
  h.conns.a.ptt(1, true);
  h.conns.a.ptt(0, true);
  assert.strictEqual(h.guard.state('a'), 'tx');
  h.conns.a.ptt(1, false);
  assert.strictEqual(h.guard.state('a'), 'tx', 'bank 0 still transmits: whole device blocked');
  h.conns.a.ptt(0, false);
  assert.strictEqual(h.guard.state('a'), 'hold');
  await h.timer.advance(999);
  assert.strictEqual(h.guard.state('a'), 'hold');
  await h.timer.advance(1);
  assert.strictEqual(h.guard.state('a'), 'idle');
  h.conns.a.setLink(false);
  assert.strictEqual(h.guard.state('a'), 'unknown');
  h.conns.n.setLink(false);
  h.conns.n.ptt(0, true);
  assert.strictEqual(h.guard.state('n'), 'idle');
  assert.deepStrictEqual(changes, ['a:tx', 'a:hold', 'a:idle', 'a:unknown']);
});

test('TxGuard: no command reaches the device during tx, hold or unknown; it is sent once idle', async () => {
  const h = guardHarness([dev('a', { holdMs: 500 })]);
  h.conns.a.ptt(0, true);
  const queued = [];
  const p = h.guard.switch('a', pinCommand(0, 1, true), { onQueued: (s) => queued.push(s) });
  await flush();
  h.conns.a.setLink(false);
  await flush();
  h.conns.a.setLink(true);
  h.conns.a.ptt(0, true);
  h.conns.a.ptt(0, false);
  await h.timer.advance(499);
  assert.deepStrictEqual(h.conns.a.sent, [], 'nothing sent while tx/unknown/hold');
  await h.timer.advance(1);
  await p;
  assert.deepStrictEqual(h.conns.a.sent, ['s/0/1/1']);
  assert.deepStrictEqual(queued, ['tx', 'unknown', 'hold'], 'PTT on+off in one tick: the waiter sees hold');
});

// ---- ExecutionEngine ----

function engineHarness(devices, buttons) {
  const h = guardHarness(devices);
  const cfg = { schemaVersion: 1, devices, flexRadios: [], buttons, groups: [] };
  const http = {
    calls: [], answers: {},
    async request(r) {
      this.calls.push(`${r.method} ${r.url}`);
      const a = this.answers[r.url];
      if (!a) throw new Error(`${r.url} not reachable`);
      return { ms: 1, text: '', ...a };
    },
  };
  const executor = new StepExecutor({ guard: h.guard, devices: h.registry, http });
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
  return { ...h, cfg, http, engine, log, warnings, result };
}

test('engine: a failing step aborts, rolls back the touched banks to their old values, then runs the error chain', async () => {
  const h = engineHarness([dev('a'), dev('b')], [btn('x', [
    pin('a', 0, 1, true, 100), bankStep('b', 1, 7, 100), pin('a', 0, 2, true), { type: 'http', url: 'http://amp/ready', delayMs: 0 }, pin('b', 0, 0, true),
  ], [bankStep('b', 0, 9)])]);
  h.conns.a.status.values = [8, 0];
  h.conns.b.status.values = [0, 3];
  const run = h.engine.fire('x', { user: 'op' });
  const r = await h.result(run.id);
  assert.strictEqual(r.state, 'failed');
  assert.strictEqual(r.failedPath, '4');
  assert.match(r.reason, /step 4: http:\/\/amp\/ready not reachable/);
  // rollback in reverse order of first touch: b bank 1 -> 3, then a bank 0 -> 8 (pins 1 and 2 were set)
  assert.deepStrictEqual(h.conns.a.sent, ['s/0/1/1', 's/0/2/1', 'S/0/8']);
  assert.deepStrictEqual(h.conns.b.sent, ['S/1/7', 'S/1/3', 'S/0/9'], 'rollback, then error chain');
  assert.deepStrictEqual(h.conns.b.status.values, [9, 3]);
  assert.strictEqual(r.steps.E1.state, 'done');
  assert.ok(h.warnings.some((w) => /aborted: step 4/.test(w)));
  const events = h.log.filter((e) => e.run === run.id).map((e) => e.event);
  assert.deepStrictEqual(events.filter((e) => e !== 'step' && e !== 'warning'), ['start', 'abort', 'rollback', 'rollback', 'error-chain', 'error-chain-done', 'end']);
});

test('engine: a new chain on a shared device replaces the running one (rollback + warning); others run in parallel', async () => {
  const h = engineHarness([dev('a'), dev('b'), dev('c')], [
    btn('A', [pin('a', 0, 0, true, 500), pin('b', 0, 0, true, 500), pin('a', 0, 3, true)]),
    btn('B', [pin('b', 0, 5, true)]),
    btn('C', [pin('c', 1, 1, true, 200)]),
  ]);
  const a = h.engine.fire('A');
  const c = h.engine.fire('C');
  await h.timer.advance(600); // A: a done, b done, waiting 500 ms
  assert.deepStrictEqual(h.conns.b.sent, ['s/0/0/1']);
  const b = h.engine.fire('B');
  const ra = await h.result(a.id, 0);
  const rb = await h.result(b.id, 0);
  assert.strictEqual(ra.state, 'replaced');
  assert.match(ra.reason, /replaced by "B"/);
  assert.deepStrictEqual(h.conns.a.sent, ['s/0/0/1', 'S/0/0'], 'A rolled back, its last step never ran');
  assert.deepStrictEqual(h.conns.b.sent, ['s/0/0/1', 'S/0/0', 's/0/5/1'], 'B starts after the rollback of A');
  assert.strictEqual(rb.state, 'done');
  assert.ok(h.warnings.some((w) => /"A" was replaced by "B"/.test(w)));
  assert.strictEqual((await h.result(c.id, 0)).state, 'done', 'C (other device) was not touched');
  assert.deepStrictEqual(h.conns.c.sent, ['s/1/1/1']);
});

test('engine: TX mid-chain holds the chain at the next step on that device (queued), it goes on after hold', async () => {
  const h = engineHarness([dev('a', { holdMs: 1000 }), dev('n', { txSource: 'none' })], [btn('x', [pin('n', 0, 0, true, 100), pin('a', 0, 1, true)])]);
  const seen = [];
  h.engine.on('run', (r) => { if (r.waiting) seen.push(r.waiting.txState); });
  const run = h.engine.fire('x');
  await flush();
  h.conns.a.ptt(0, true);
  await h.timer.advance(5000);
  assert.deepStrictEqual(h.conns.a.sent, []);
  assert.strictEqual(h.engine.queued, 1);
  assert.ok(h.warnings.some((w) => /"x" waits: A is transmitting/.test(w)));
  h.conns.a.ptt(0, false);
  await h.timer.advance(999);
  assert.deepStrictEqual(h.conns.a.sent, []);
  const r = await h.result(run.id, 1);
  assert.strictEqual(r.state, 'done');
  assert.deepStrictEqual(h.conns.a.sent, ['s/0/1/1']);
  assert.deepStrictEqual([...new Set(seen)], ['tx', 'hold']);
  assert.strictEqual(h.engine.queued, 0);
});

test('engine: user cancel rolls back without error chain; a dry run switches nothing', async () => {
  const h = engineHarness([dev('a')], [btn('x', [pin('a', 1, 4, true, 1000), pin('a', 1, 5, true)], [bankStep('a', 0, 1)])]);
  const run = h.engine.fire('x', { user: 'op' });
  await h.timer.advance(10);
  h.engine.cancel(run.id, { user: 'op' });
  const r = await h.result(run.id, 0);
  assert.strictEqual(r.state, 'cancelled');
  assert.deepStrictEqual(h.conns.a.sent, ['s/1/4/1', 'S/1/0']);

  const t = h.engine.fire('x', { dryRun: true });
  const rt = await h.result(t.id, 0);
  assert.strictEqual(rt.state, 'done');
  assert.deepStrictEqual(rt.steps['1'], { state: 'done', reason: '', ms: 0, detail: 'connected, bank present' });
  assert.deepStrictEqual(h.conns.a.sent, ['s/1/4/1', 'S/1/0'], 'test sent nothing');
});

test('engine: a command the device does not apply aborts the chain', async () => {
  const h = engineHarness([dev('a')], [btn('x', [pin('a', 0, 0, true), pin('a', 0, 1, true)])]);
  h.conns.a.apply = false;
  const run = h.engine.fire('x');
  const r = await h.result(run.id, 0);
  assert.strictEqual(r.state, 'failed');
  assert.match(r.reason, /step 1: A did not apply s\/0\/0\/1/);
  assert.deepStrictEqual(h.conns.a.sent, ['s/0/0/1', 'S/0/0'], 'step 2 never ran; rollback tried');
});
