'use strict';
// Listener rules (config v7, user decisions 2026-12-28): slices, antennas, several radios, OFF before ON, radio out of
// service, validation, migration, filter and overlap hints of the rule list.
const test = require('node:test');
const assert = require('node:assert');
const FlexRules = require('../src/core/shared/FlexRules');
const { flexMembership } = require('../src/core/flex/FrequencyRuleEngine');
const { RadioService } = require('../src/core/flex/RadioService');
const { ConfigValidator } = require('../src/core/model/ConfigValidator');
const { configMigrations } = require('../src/core/model/Migrations');
const { validConfig, flush } = require('./fixtures');
const { dev, bankStep, btn, appHarness } = require('./harness');
const { radioCfg, rule, txSlice, flexHarness } = require('./flex-harness');

const M20 = [14000000, 14350000];
const M40 = [7000000, 7200000];
const rx = (index, hz, extra = {}) => txSlice(hz, { index, letter: 'ABCDEFGH'[index], tx: false, ...extra });
const quiet = dev('ant', { txSource: 'none', holdMs: 0 });

/** One device; ON 20 = bank value 1, ON 40 = 2, OFF 20 = 8, OFF 40 = 9. */
const station = (rules, extra = {}) => flexHarness({
  devices: [quiet], rules,
  buttons: [btn('on20', [bankStep('ant', 0, 1)]), btn('on40', [bankStep('ant', 0, 2)]),
    btn('off20', [bankStep('ant', 0, 8, 300)]), btn('off40', [bankStep('ant', 0, 9)])],
  ...extra,
});
const withOff = () => station([rule('r20', ...M20, 'on20', { offButtonId: 'off20' }), rule('r40', ...M40, 'on40', { offButtonId: 'off40' })]);

test('slice rules: any chosen slice fires, also one that never transmits; other slices do not', async () => {
  const h = station([rule('r20', ...M20, 'on20', { slices: ['B', 'C'] })]);
  const f = h.rconns.flex;
  f.connect();
  f.setSlices([txSlice(14100000), rx(1, 3600000)]);
  await h.timer.advance(1000);
  assert.deepStrictEqual(h.fired(), [], 'slice A is not chosen');
  f.setSlices([txSlice(14100000), rx(1, 14200000)]);
  await h.timer.advance(500);
  assert.deepStrictEqual(h.fired(), ['on20']);
  assert.deepStrictEqual(h.rules.current('flex').slices[1], { active: 'r20', pending: null });
  f.setSlices([txSlice(14100000), rx(1, 14200000), rx(2, 14250000)]);
  await h.timer.advance(1000);
  assert.deepStrictEqual(h.fired(), ['on20'], 'a second slice in the rule that is on fires nothing');
  f.setSlices([txSlice(14100000)]);
  f.setSlices([txSlice(14100000), rx(1, 14200000)]);
  await h.timer.advance(1000);
  assert.deepStrictEqual(h.fired(), ['on20', 'on20'], 'closed and opened again: enters anew');
});

test('slice without a reported letter: derived from its index', async () => {
  const h = station([rule('r20', ...M20, 'on20', { slices: ['B'] })]);
  h.rconns.flex.connect();
  h.rconns.flex.setSlices([rx(1, 14200000, { letter: null })]);
  await h.timer.advance(500);
  assert.deepStrictEqual(h.fired(), ['on20']);
});

test('antennas: the rule needs its RX and TX antenna; changing only the antenna switches', async () => {
  const h = station([rule('r1', ...M20, 'on20', { txAnt: 'ANT1' }), rule('r2', ...M20, 'on40', { txAnt: 'ANT2', rxAnt: 'RX_A' })]);
  const f = h.rconns.flex;
  f.connect();
  f.setSlices([txSlice(14100000)]);
  await h.timer.advance(500);
  f.setSlices([txSlice(14100000, { txAnt: 'ANT2' })]);
  await h.timer.advance(1000);
  assert.deepStrictEqual(h.fired(), ['on20'], 'RX antenna does not fit yet');
  f.setSlices([txSlice(14100000, { txAnt: 'ANT2', rxAnt: 'RX_A' })]);
  await h.timer.advance(500);
  assert.deepStrictEqual(h.fired(), ['on20', 'on40']);
});

test('two slices on different bands: the one moved last wins; the other one resting fires nothing', async () => {
  const h = station([rule('r20', ...M20, 'on20', { slices: ['A', 'B'] }), rule('r40', ...M40, 'on40', { slices: ['A', 'B'] })]);
  const f = h.rconns.flex;
  f.connect();
  f.setSlices([rx(0, 14100000)]);
  await h.timer.advance(500);
  f.setSlices([rx(0, 14100000), rx(1, 7100000)]);
  await h.timer.advance(500);
  f.setSlices([rx(0, 14150000), rx(1, 7100000)]); // tuned inside its rule
  await h.timer.advance(2000);
  assert.deepStrictEqual(h.fired(), ['on20', 'on40']);
  f.setSlices([rx(0, 7050000), rx(1, 7100000)]);
  await h.timer.advance(2000);
  assert.deepStrictEqual(h.fired(), ['on20', 'on40'], '40 m is on already');
});

test('list order decides between a TX-slice rule and a letter rule on the transmitting slice', async () => {
  const tx = rule('rtx', ...M20, 'on20');
  const a = rule('ra', ...M20, 'on40', { slices: ['A'] });
  for (const [rules, want] of [[[tx, a], 'on20'], [[a, tx], 'on40']]) {
    const h = station(rules);
    h.rconns.flex.connect();
    h.rconns.flex.setSlices([txSlice(14100000)]);
    await h.timer.advance(2000);
    assert.deepStrictEqual(h.fired(), [want]);
  }
});

test('TX moves to a slice on another band: its rule fires; the slice left behind fires nothing', async () => {
  const h = station([rule('r20', ...M20, 'on20', { slices: ['A', 'B'] }), rule('r40', ...M40, 'on40')]);
  const f = h.rconns.flex;
  f.connect();
  f.setSlices([txSlice(14100000), rx(1, 7100000)]);
  await h.timer.advance(1000);
  f.setSlices([rx(0, 14100000), rx(1, 7100000, { tx: true })]);
  await h.timer.advance(2000);
  assert.deepStrictEqual(h.fired(), ['on20', 'on40']);
});

test('one rule for several or all radios: every radio is watched on its own', async () => {
  const radios = ['f1', 'f2', 'f3'].map((id) => radioCfg({ id, name: id }));
  const h = station([rule('all', ...M20, 'on20'), rule('two', ...M40, 'on40', { radioIds: ['f1', 'f2'] })], { radios });
  for (const id of ['f1', 'f2', 'f3']) h.rconns[id].connect();
  h.rconns.f3.setTx(7100000);
  await h.timer.advance(1000);
  assert.deepStrictEqual(h.fired(), [], 'f3 is not in the 40 m rule');
  h.rconns.f1.setTx(14100000);
  await h.timer.advance(1000);
  h.rconns.f2.setTx(14100000);
  await h.timer.advance(1000);
  assert.deepStrictEqual(h.fired(), ['on20', 'on20']);
  assert.deepStrictEqual(h.guard.sources().ant.flex.sort(), ['f1', 'f2', 'f3']);
});

test('band change: OFF of the old rule ends before the ON of the new one, on the same device', async () => {
  const h = withOff();
  const f = h.rconns.flex;
  f.connect();
  f.setTx(14100000);
  await h.timer.advance(1000);
  f.setTx(7100000);
  await h.timer.advance(600);
  assert.deepStrictEqual(h.fired(), ['on20', 'off20'], 'OFF still runs');
  await h.timer.advance(1000);
  assert.deepStrictEqual(h.fired(), ['on20', 'off20', 'on40']);
  assert.deepStrictEqual(h.conns.ant.sent, ['S/0/1', 'S/0/8', 'S/0/2']);
  assert.ok([...h.finished.values()].every((r) => r.state === 'done'), 'nothing was replaced or rolled back');
  assert.deepStrictEqual(h.rules.history().map((x) => [x.rule, x.action, x.result, x.slice]),
    [['r40', 'on', 'done', 'TX'], ['r20', 'off', 'done', 'TX'], ['r20', 'on', 'done', 'TX']]);
});

test('leaving all rules runs no OFF; coming back to the same rule fires only its ON', async () => {
  const h = withOff();
  const f = h.rconns.flex;
  f.connect();
  f.setTx(14100000);
  await h.timer.advance(1000);
  f.setTx(10100000);
  await h.timer.advance(1000);
  assert.strictEqual(h.rules.current('flex').fired, null);
  f.setTx(14100000);
  await h.timer.advance(1000);
  assert.deepStrictEqual(h.fired(), ['on20', 'on20']);
});

test('OFF fails: ON is not fired, warning and log; the next change tries again', async () => {
  const h = withOff();
  const warnings = [];
  h.engine.on('warning', (w) => warnings.push(w));
  const f = h.rconns.flex;
  f.connect();
  f.setTx(14100000);
  await h.timer.advance(1000);
  h.conns.ant.failWith = 'no answer';
  f.setTx(7100000);
  await h.timer.advance(2000);
  assert.deepStrictEqual(h.fired(), ['on20', 'off20']);
  assert.ok(warnings.some((w) => /rule "r40" not switched on, switching off "r20" did not work \(failed\)/.test(w)));
  assert.ok(h.log.some((e) => e.event === 'flex-rule-skipped' && e.rule === 'r40'));
  h.conns.ant.failWith = null;
  f.setTx(3600000);
  f.setTx(7100000);
  await h.timer.advance(2000);
  assert.deepStrictEqual(h.fired(), ['on20', 'off20', 'off20', 'on40']);
});

test('band changes while OFF waits for the end of TX: only the newest rule is switched on', async () => {
  const h = station([rule('r20', ...M20, 'on20', { offButtonId: 'off20' }), rule('r40', ...M40, 'on40'), rule('r80', 3500000, 3800000, 'off40')]);
  const f = h.rconns.flex;
  f.connect();
  f.setTx(14100000);
  await h.timer.advance(1000);
  f.setState('TRANSMITTING');
  f.setTx(7100000);
  await h.timer.advance(1000);
  f.setTx(3600000);
  await h.timer.advance(1000);
  assert.deepStrictEqual(h.conns.ant.sent, ['S/0/1'], 'nothing is switched during TX');
  f.setState('READY');
  await h.timer.advance(2000);
  assert.deepStrictEqual(h.conns.ant.sent, ['S/0/1', 'S/0/8', 'S/0/9'], '40 m was skipped');
});

test('rules switched off, radio lost or server stop while OFF runs: the ON does not follow', async () => {
  for (const stop of [
    (h) => h.rules.setEnabled('flex', false, { user: 'op' }), (h) => h.rconns.flex.drop(), (h) => h.rules.close(),
    (h) => h.config.save({ ...h.cfg, rules: h.cfg.rules.filter((r) => r.id !== 'r40') }),
  ]) {
    const h = withOff();
    const f = h.rconns.flex;
    f.connect();
    f.setTx(14100000);
    await h.timer.advance(1000);
    f.setTx(7100000);
    await h.timer.advance(600);
    await stop(h);
    await h.timer.advance(3000);
    assert.deepStrictEqual(h.fired(), ['on20', 'off20']);
  }
});

test('OFF ends when no slice is in the wanted rule any more: no ON; coming back fires it', async () => {
  const M80 = [3500000, 3800000];
  const leave = {
    gap: (h) => h.rconns.flex.setTx(9000000),
    closed: (h) => h.rconns.flex.setSlices([]),
    otherRadio: (h) => h.config.save({ ...h.config.get(), rules: h.cfg.rules.map((r) => (r.id === 'r40' ? { ...r, radioIds: ['f2'] } : r)) }),
    nextRule: (h) => h.rconns.flex.setTx(3600000),
  };
  for (const [name, fn] of Object.entries(leave)) {
    const h = station([rule('r20', ...M20, 'on20', { offButtonId: 'off20' }), rule('r40', ...M40, 'on40'), rule('r80', ...M80, 'off40')],
      { radios: [radioCfg(), radioCfg({ id: 'f2', name: 'F2', enabled: false })] });
    const f = h.rconns.flex;
    f.connect();
    f.setTx(14100000);
    await h.timer.advance(1000);
    f.setTx(7100000);
    await h.timer.advance(600); // OFF runs (300 ms)
    assert.deepStrictEqual(h.fired(), ['on20', 'off20'], name);
    fn(h);
    await h.timer.advance(300);
    assert.deepStrictEqual(h.fired(), ['on20', 'off20'], `${name}: no ON`);
    if (name === 'nextRule') f.setTx(7100000); // back before the quiet time of 80 m has ended
    if (name === 'gap' || name === 'closed') f.setTx(7100000);
    await h.timer.advance(1000);
    assert.deepStrictEqual(h.fired(), ['on20', 'off20', ...(name === 'otherRadio' ? [] : ['on40'])], `${name}: entered again`);
  }
});

test('connect and rules on with slices in several rules: one ON; the rule that is on, else TX slice, else lowest slice', async () => {
  const rules = () => [rule('r20', ...M20, 'on20', { slices: ['A', 'B', 'C'], offButtonId: 'off20' }), rule('r40', ...M40, 'on40', { slices: ['A', 'B', 'C'], offButtonId: 'off40' })];
  const h = station(rules());
  const f = h.rconns.flex;
  f.connect();
  f.setSlices([rx(0, 14100000)]); // the slices of a new link arrive one by one
  await h.timer.advance(100);
  f.setSlices([rx(0, 14100000), rx(1, 7100000)]);
  await h.timer.advance(2000);
  assert.deepStrictEqual(h.fired(), ['on20'], 'lowest slice');
  f.setSlices([rx(0, 3600000), rx(1, 7100000)]);
  f.setSlices([rx(0, 3600000), rx(1, 7100000), rx(2, 7150000)]);
  await h.timer.advance(2000);
  assert.deepStrictEqual(h.fired(), ['on20', 'off20', 'on40']);
  f.drop();
  f.slices = [rx(0, 14100000), rx(1, 7100000)];
  f.connect();
  await h.timer.advance(2000);
  assert.deepStrictEqual(h.fired(), ['on20', 'off20', 'on40', 'on40'], 'reconnect: 40 m is on and slice B still there');
  await h.rules.setEnabled('flex', false, { user: 'op' });
  f.setSlices([rx(0, 14100000), txSlice(7100000, { index: 1, letter: 'B' })]);
  await h.rules.setEnabled('flex', true, { user: 'op' });
  await h.timer.advance(2000);
  assert.deepStrictEqual(h.fired().slice(4), ['on40'], 'rules on: the TX slice decides');
});

test('multiFLEX: every program switches on its own; OFF is left out while the other is in the rule; one program chosen', async () => {
  const h = station([rule('r20', ...M20, 'on20', { offButtonId: 'off20' }), rule('r40', ...M40, 'on40', { offButtonId: 'off40' })]);
  const f = h.rconns.flex;
  const own = (index, owner, hz) => txSlice(hz, { index, owner, station: owner });
  const at = async (a, b, ms = 2000) => { f.setSlices([own(0, 'pa', a), own(1, 'pb', b)]); await h.timer.advance(ms); return h.fired().splice(seen).map((x) => { seen += 1; return x; }); };
  let seen = 0;
  f.programs = [{ clientId: 'pa', name: 'pa' }, { clientId: 'pb', name: 'pb' }];
  f.connect();
  assert.deepStrictEqual((await at(14100000, 7100000)).sort(), ['on20', 'on40'], 'both slices "A" with tx=1 fire');
  assert.strictEqual(h.rules.history()[0].slice, 'TX (pb)');
  assert.deepStrictEqual(h.rules.current('flex').slices, { 0: { active: 'r20', pending: null }, 1: { active: 'r40', pending: null } });
  assert.deepStrictEqual(await at(14100000, 14200000), ['off40', 'on20'], 'B moves: only what B switched on goes off');
  assert.deepStrictEqual(await at(7100000, 14200000), ['on40'], 'A leaves 20 m, B is still there: no OFF');
  // rules follow B only: A is ignored, also while B is away
  await h.config.save({ ...h.config.get(), flexRadios: [radioCfg({ program: { clientId: 'pb', name: 'pb' } })] });
  assert.deepStrictEqual(await at(14100000, 14200000), ['on20'], 'the station goes to the band of the chosen program');
  assert.deepStrictEqual(await at(7100000, 7050000), ['off20', 'on40']);
  f.programs = [{ clientId: 'pa', name: 'pa' }];
  f.setSlices([own(0, 'pa', 14100000)]);
  await h.timer.advance(2000);
  assert.strictEqual(h.fired().length, seen);
  f.programs.push({ clientId: 'pb', name: 'pb' });
  assert.deepStrictEqual(await at(14100000, 7050000), ['on40'], 'the program is back: enters anew');
});

/** Two programs, pa on slice 0 and pb on slice 1. */
function twoPrograms(rules, extra) {
  const h = station(rules, extra);
  const f = h.rconns.flex;
  f.programs = ['pa', 'pb'].map((id) => ({ clientId: id, name: id }));
  const warnings = [];
  h.engine.on('warning', (w) => warnings.push(w));
  return { h, f, warnings, set: (a, b) => f.setSlices([txSlice(a, { index: 0, owner: 'pa' }), txSlice(b, { index: 1, owner: 'pb' })]) };
}

test('multiFLEX: the OFF run of one program is not replaced by the other one; its ON still comes', async () => {
  const M15 = [21000000, 21450000];
  const rules = [rule('r20', ...M20, 'on20', { offButtonId: 'off20' }), rule('r40', ...M40, 'on40'), rule('r15', ...M15, 'on15'), rule('r10', 28e6, 29e6, 'other')];
  const buttons = [btn('on20', [bankStep('ant', 0, 1)]), btn('on40', [bankStep('ant', 0, 2)]), btn('off20', [bankStep('ant', 0, 8, 300)]),
    btn('on15', [bankStep('ant', 0, 3)]), btn('other', [bankStep('amp', 0, 1)])];
  const devices = [quiet, dev('amp', { txSource: 'none', holdMs: 0 })];
  const { h, f, set, warnings } = twoPrograms(rules, { buttons, devices });
  f.connect();
  set(14100000, 3600000);
  await h.timer.advance(2000);
  f.setState('TRANSMITTING');
  set(7100000, 3600000);
  await h.timer.advance(600); // off20 waits for the end of TX
  set(7100000, 21100000);
  await h.timer.advance(1000);
  assert.deepStrictEqual(h.fired(), ['on20', 'off20'], 'pb waits: same device');
  f.setState('READY');
  await h.timer.advance(3000);
  assert.deepStrictEqual(h.fired().slice(2).sort(), ['on15', 'on40']);
  assert.ok(!warnings.some((w) => /did not work/.test(w)), warnings.join());
  // a rule without a shared device does not wait
  const g = twoPrograms(rules, { buttons, devices });
  g.f.connect();
  g.set(14100000, 3600000);
  await g.h.timer.advance(2000);
  g.set(7100000, 28100000);
  await g.h.timer.advance(550);
  assert.deepStrictEqual(g.h.fired(), ['on20', 'off20', 'other']);
});

test('multiFLEX: both leave a rule together: one OFF; a short hop of the other program keeps the rule', async () => {
  const { h, f, set, warnings } = twoPrograms([rule('r20', ...M20, 'on20', { offButtonId: 'off20' }), rule('r40', ...M40, 'on40')]);
  f.connect();
  set(14100000, 14200000);
  await h.timer.advance(2000);
  const start = h.fired().length;
  set(7100000, 14200000);
  await h.timer.advance(300);
  set(7100000, 7050000); // pa settles while pb is on the way
  await h.timer.advance(3000);
  assert.strictEqual(h.fired().slice(start).filter((x) => x === 'off20').length, 1);
  assert.strictEqual(h.fired().at(-1), 'on40');
  assert.deepStrictEqual(warnings.filter((w) => /did not work/.test(w)), []);
  const g = twoPrograms([rule('r20', ...M20, 'on20', { offButtonId: 'off20' }), rule('r40', ...M40, 'on40')]);
  g.f.connect();
  g.set(14100000, 14200000);
  await g.h.timer.advance(2000);
  g.set(7100000, 14200000);
  await g.h.timer.advance(300);
  g.set(7100000, 7050000);
  await g.h.timer.advance(250);
  g.set(7100000, 14200000);
  await g.h.timer.advance(2000);
  assert.ok(!g.h.fired().includes('off20'));
});

test('multiFLEX: a TX frequency check in a rule button reads the program that fired it', async () => {
  const check = { type: 'sub', checks: [{ source: { kind: 'flex', radioId: 'flex' }, mode: 'once', timeoutMs: 1000, intervalMs: 500, delayMs: 0,
    conditions: [{ kind: 'txFreq', minHz: M20[0], maxHz: M20[1] }] }], delayMs: 0 };
  const buttons = [btn('on20', [bankStep('ant', 0, 1, 500), check]), btn('manual', [check])];
  const { h, f, set } = twoPrograms([rule('r20', ...M20, 'on20')], { buttons });
  f.connect();
  set(7100000, 14200000); // the first TX slice is the one of pa
  await h.timer.advance(3000);
  assert.strictEqual(h.rules.history()[0].result, 'done');
  h.engine.fire('manual', { user: 'op' });
  await h.timer.advance(2000);
  assert.strictEqual([...h.finished.values()].at(-1).state, 'failed', 'a hand-pressed button reads the TX slice of the radio');
});

test('rules off or out of service: a run that still waits is cancelled, one that is switching ends', async () => {
  const off = {
    rules: (h) => h.rules.setEnabled('flex', false, { user: 'op' }),
    service: (h) => h.config.save({ ...h.config.get(), flexRadios: [radioCfg({ enabled: false })] }),
  };
  for (const [name, fn] of Object.entries(off)) {
    const h = withOff();
    const f = h.rconns.flex;
    f.connect('TRANSMITTING');
    f.setTx(14100000);
    await h.timer.advance(600);
    assert.strictEqual(h.engine.queued, 1, name);
    f.drop(); // now it waits for a radio in an unknown state
    await fn(h);
    f.connect();
    await h.timer.advance(3000);
    assert.deepStrictEqual(h.conns.ant.sent, [], `${name}: nothing is switched`);
    assert.strictEqual(h.rules.history()[0].result, 'cancelled');
  }
  const h = station([rule('r20', ...M20, 'long')], { buttons: [btn('long', [bankStep('ant', 0, 1, 300), bankStep('ant', 0, 2)])] });
  h.rconns.flex.connect();
  h.rconns.flex.setTx(14100000);
  await h.timer.advance(600);
  await off.rules(h);
  await h.timer.advance(1000);
  assert.deepStrictEqual(h.conns.ant.sent, ['S/0/1', 'S/0/2']);
});

test('after a reconnect on another band the OFF of the old rule still comes first; rules off + on forgets it', async () => {
  const h = withOff();
  const f = h.rconns.flex;
  f.connect();
  f.setTx(14100000);
  await h.timer.advance(1000);
  f.drop();
  f.slices = [txSlice(7100000)];
  f.connect();
  await h.timer.advance(2000);
  assert.deepStrictEqual(h.fired(), ['on20', 'off20', 'on40']);
  await h.rules.setEnabled('flex', false, { user: 'op' });
  f.setTx(14100000);
  await h.rules.setEnabled('flex', true, { user: 'op' });
  await h.timer.advance(2000);
  assert.deepStrictEqual(h.fired(), ['on20', 'off20', 'on40', 'on20']);
});

test('a rule switched off never fires, but its devices keep the radio as TX source', async () => {
  const h = station([rule('r20', ...M20, 'on20', { enabled: false })]);
  h.rconns.flex.connect();
  h.rconns.flex.setTx(14100000);
  await h.timer.advance(2000);
  assert.deepStrictEqual(h.fired(), []);
  assert.deepStrictEqual(h.guard.sources().ant.flex, ['flex']);
});

test('a refused button (deleted, maintenance) is reported in the history and does not stop the listener', async () => {
  const h = withOff();
  const f = h.rconns.flex;
  f.connect();
  h.engine.maint = 'restore';
  f.setTx(14100000);
  await h.timer.advance(1000);
  assert.strictEqual(h.rules.history()[0].result, 'refused');
  h.engine.maint = null;
  f.setTx(7100000);
  await h.timer.advance(2000);
  assert.strictEqual(h.fired().at(-1), 'on40');
});

test('flexMembership: ON and OFF devices of every radio in service', () => {
  const cfg = {
    buttons: [btn('on', [bankStep('x', 0, 1)]), btn('off', [bankStep('y', 0, 1)])],
    flexRadios: [radioCfg(), radioCfg({ id: 'f2', enabled: false }), radioCfg({ id: 'f3' })],
    rules: [rule('r', 1, 2, 'on', { offButtonId: 'off' })],
  };
  assert.deepStrictEqual([...flexMembership(cfg)].map(([d, s]) => [d, [...s]]), [['x', ['flex', 'f3']], ['y', ['flex', 'f3']]]);
  cfg.rules[0].radioIds = ['f2'];
  assert.strictEqual(flexMembership(cfg).size, 0);
});

test('radio out of service: no connection, no block; lost unexpectedly: still blocks; refused during TX and switching', async () => {
  const h = station([rule('r20', ...M20, 'on20')], { radios: [radioCfg(), radioCfg({ id: 'f2', name: 'F2' })] });
  const service = new RadioService({ config: h.config, radios: h.radioReg, interlocks: h.interlocks, clock: h.clock, log: { append: async (e) => { h.log.push(e); } } });
  h.rconns.flex.connect();
  const f2 = h.rconns.f2;
  assert.strictEqual(h.guard.state('ant'), 'unknown', 'F2 is not connected');
  f2.connect('TRANSMITTING');
  await assert.rejects(service.setInService('f2', false, { user: 'op' }), /F2 transmits/);
  f2.setState('READY');
  const session = h.interlocks.session();
  await session.acquire(['f2']);
  await assert.rejects(service.setInService('f2', false, { user: 'op' }), /is switching for F2/);
  session.release();
  await assert.rejects(service.setInService('f2', false, { user: 'op' }), /is switching for F2/, 'settle time still runs');
  await h.timer.advance(1000);
  assert.deepStrictEqual(await service.setInService('f2', false, { user: 'op' }), { id: 'f2', enabled: false });
  assert.ok(f2.closed);
  assert.strictEqual(h.guard.state('ant'), 'idle');
  assert.deepStrictEqual([h.radioReg.info('f2').online, h.radioReg.info('f2').enabled], [false, false]);
  await assert.rejects(h.radioReg.command('f2', 'x'), /out of service/);
  await assert.rejects(h.radioReg.setInterlockReady('f2', true), /out of service/);
  await service.setInService('f2', false, { user: 'op' }); // no change, no log
  assert.strictEqual(h.log.filter((e) => e.event === 'flex-service').length, 1);
  await assert.rejects(service.setInService('nope', false, { user: 'op' }), /does not exist/);
  await service.setInService('f2', true, { user: 'op' });
  assert.notStrictEqual(h.rconns.f2, f2, 'a new connection');
  assert.strictEqual(h.guard.state('ant'), 'unknown');
  await service.setInService('f2', false, { user: 'op' });
  h.radioReg.configure([]);
  await h.radioReg.close();
  await flush();
});

test('out of service while a run takes the interlock: the connection closes after the settle time', async () => {
  const h = station([rule('r20', ...M20, 'on20')]);
  const f = h.rconns.flex;
  f.connect();
  const off = () => h.config.save({ ...h.config.get(), flexRadios: [radioCfg({ enabled: false })] });
  const session = h.interlocks.session();
  await session.acquire(['flex']);
  await off();
  assert.ok(!f.closed, 'held');
  await h.config.save({ ...h.config.get(), flexRadios: [radioCfg()] });
  assert.strictEqual(h.rconns.flex, f, 'back in service meanwhile: same connection');
  await off();
  session.release();
  await h.timer.advance(100);
  assert.ok(!f.closed, 'settle time');
  await h.timer.advance(200);
  assert.ok(f.closed);
  assert.strictEqual(h.radioReg.info('flex').online, false);
});

test('validation: 8 radios are fine, 9 are not; rule fields and references', () => {
  const v = new ConfigValidator();
  const paths = (c) => v.validate(c).map((i) => i.path).sort();
  const c = validConfig();
  const base = c.flexRadios[0];
  c.flexRadios = Array.from({ length: 8 }, (_, i) => ({ ...base, id: i ? `f${i}` : 'flex' }));
  assert.deepStrictEqual(paths(c), []);
  c.flexRadios.push({ ...base, id: 'f9' });
  assert.deepStrictEqual(paths(c), ['flexRadios']);
  const d = validConfig();
  const ok = d.rules[0];
  d.rules = [
    { ...ok, slices: ['A', 'H'], radioIds: null, rxAnt: 'RX_A', offButtonId: 'b20' },
    { ...ok, id: 'b', slices: [], radioIds: [], rxAnt: 'A B', offButtonId: 'x' },
    { ...ok, id: 'c', slices: ['A', 'A', 'I'], radioIds: ['flex', 'flex', 'no'], enabled: 1 },
    { ...ok, id: 'c' },
  ];
  delete d.flexRadios[0].enabled;
  d.flexRadios[0].rules = [];
  assert.deepStrictEqual(paths(d), ['flexRadios[0].enabled', 'flexRadios[0].rules', 'rules[1].offButtonId', 'rules[1].radioIds',
    'rules[1].rxAnt', 'rules[1].slices', 'rules[2].enabled', 'rules[2].radioIds', 'rules[2].radioIds[2]', 'rules[2].slices',
    'rules[2].slices[2]', 'rules[3].id']);
});

test('migration 6 -> 7: rules of all radios in one list, ids unique, order kept, input untouched', () => {
  const old = validConfig();
  old.schemaVersion = 6;
  delete old.rules;
  const { enabled: _e, ...radio } = old.flexRadios[0];
  const r = (id, name) => ({ id, name, minHz: 1, maxHz: 2, buttonId: 'b20' });
  old.flexRadios = [{ ...radio, rules: [r('r20', '20'), r('r40', '40')] }, { ...radio, id: 'f2', rulesEnabled: false, rules: [r('r20', '20 b')] }];
  const before = structuredClone(old);
  const { doc } = configMigrations.run(old);
  assert.deepStrictEqual(old, before);
  assert.deepStrictEqual(doc.rules.map((x) => [x.id, x.name, x.radioIds, x.slices, x.onButtonId]),
    [['r20', '20', ['flex'], 'tx', 'b20'], ['r40', '40', ['flex'], 'tx', 'b20'], ['r20-2', '20 b', ['f2'], 'tx', 'b20']]);
  assert.deepStrictEqual(doc.flexRadios.map((x) => [x.enabled, x.rulesEnabled, x.rules]), [[true, true, undefined], [true, false, undefined]]);
  assert.deepStrictEqual(new ConfigValidator().validate(doc), []);
});

test('validation + migration: program of a radio', () => {
  const v = new ConfigValidator();
  const c = validConfig();
  c.flexRadios[0].program = { clientId: 'x', name: 'Shack' };
  assert.deepStrictEqual(v.validate(c), []);
  for (const bad of [undefined, 'x', { clientId: '', name: 'a' }, { clientId: 'x' }]) {
    c.flexRadios[0].program = bad;
    assert.ok(v.validate(c).some((i) => i.path.startsWith('flexRadios[0].program')), JSON.stringify(bad));
  }
  const old = { ...validConfig(), schemaVersion: 7 };
  delete old.flexRadios[0].program;
  assert.strictEqual(configMigrations.run(old).doc.flexRadios[0].program, null);
});

test('filter: radio, frequency range, slice, button, text, state', () => {
  const rules = [
    rule('20', ...M20, 'a', { radioIds: ['f1'], offButtonId: 'b' }), rule('40', ...M40, 'b', { slices: ['A', 'B'] }),
    rule('80', 3500000, 3800000, 'a', { radioIds: ['f2'], enabled: false }),
  ];
  const ctx = { activeIds: new Set(['40']), buttonTitle: (id) => ({ a: 'Yagi', b: 'Dipole' }[id]), radioName: (id) => id.toUpperCase() };
  const ids = (f) => FlexRules.filter(rules, f, ctx).map((r) => r.id);
  assert.deepStrictEqual(ids({}), ['20', '40', '80']);
  assert.deepStrictEqual(ids({ radioId: 'flex:f1' }), ['20', '40'], 'rules for all radios belong to every radio');
  assert.deepStrictEqual(ids({ minHz: 7200000 }), ['20', '40'], 'the range touches the filter');
  assert.deepStrictEqual(ids({ maxHz: 7000000 }), ['40', '80']);
  assert.deepStrictEqual(ids({ minHz: 7000000, maxHz: 7300000 }), ['40']);
  assert.deepStrictEqual([ids({ slice: 'tx' }), ids({ slice: 'B' }), ids({ slice: 'C' })], [['20', '80'], ['40'], []]);
  assert.deepStrictEqual([ids({ buttonId: 'b' }), ids({ text: 'yagi' }), ids({ text: 'f2' }), ids({ text: ' DIPOLE ' })], [['20', '40'], ['20', '80'], ['80'], ['20', '40']]);
  assert.deepStrictEqual([ids({ state: 'active' }), ids({ state: 'on' }), ids({ state: 'off' })], [['40'], ['20', '40'], ['80']]);
});

test('overlap hints name the rule above; radios, slices, antennas and switched-off rules keep rules apart', () => {
  const s = (rules) => Object.fromEntries(FlexRules.shadowedBy(rules));
  const a = rule('a', 1, 10, 'x');
  assert.deepStrictEqual(s([a, rule('b', 5, 20, 'x'), rule('c', 21, 30, 'x')]), { b: ['a'] });
  assert.deepStrictEqual(s([rule('b', 5, 20, 'x'), a]), { a: ['b'] });
  assert.deepStrictEqual(s([{ ...a, radioIds: ['1'] }, rule('b', 5, 20, 'x', { radioIds: ['2'] })]), {});
  assert.deepStrictEqual(s([{ ...a, slices: ['A'] }, rule('b', 5, 20, 'x', { slices: ['B'] })]), {});
  assert.deepStrictEqual(s([{ ...a, slices: ['A'] }, rule('b', 5, 20, 'x')]), { b: ['a'] }, 'the TX slice may be A');
  assert.deepStrictEqual(s([{ ...a, rxAnt: 'ANT1' }, rule('b', 5, 20, 'x', { rxAnt: 'ANT2' })]), {});
  assert.deepStrictEqual(s([{ ...a, enabled: false }, rule('b', 5, 20, 'x')]), {});
});

test('withoutRadio: taken out of shared rules, own rules go, rules for all radios stay', () => {
  const { rules, removed } = FlexRules.withoutRadio([rule('all', 1, 2, 'x'), rule('own', 1, 2, 'x', { radioIds: ['a'] }), rule('two', 1, 2, 'x', { radioIds: ['a', 'b'] })], 'a');
  assert.deepStrictEqual(rules.map((r) => [r.id, r.radioIds]), [['all', null], ['two', ['b']]]);
  assert.deepStrictEqual(removed.map((r) => r.id), ['own']);
});

test('API: 6000 rules (more than 1 MiB) are saved; in service on/off; fires; import maps radios and drops nothing twice', async (t) => {
  const { app, admin } = await appHarness(t);
  const cfg = validConfig();
  Object.assign(cfg.flexRadios[0], { host: '127.0.0.1', port: 9 });
  cfg.rules = Array.from({ length: 6000 }, (_, i) => rule(`r${i}`, 1000 + i * 10, 1009 + i * 10, 'b20', { name: `Rule number ${i} of a very long list` }));
  assert.ok(JSON.stringify(cfg).length > 1024 * 1024);
  let r = await admin.call('PUT', '/api/config', { revision: 1, config: cfg });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  cfg.rules = [rule('own', ...M20, 'b20', { name: 'Own', radioIds: ['flex'], offButtonId: 'b20' }), rule('all', ...M40, 'b20', { name: 'All' })];
  await admin.call('PUT', '/api/config', { revision: r.data.revision, config: cfg });
  assert.strictEqual(app.guard.state('remotius'), 'unknown');
  assert.strictEqual((await admin.call('PUT', '/api/flex/flex/enabled', { enabled: 'x' })).status, 400);
  assert.strictEqual((await admin.call('PUT', '/api/flex/nope/enabled', { enabled: false })).status, 404);
  assert.strictEqual((await admin.call('PUT', '/api/flex/flex/enabled', { enabled: false })).status, 200);
  r = (await admin.call('GET', '/api/flex')).data;
  assert.deepStrictEqual([r.radios[0].enabled, r.radios[0].slices, r.fires], [false, [], []]);

  const file = (await admin.call('GET', '/api/export/devices')).data;
  assert.strictEqual(file.rules.length, 2);
  assert.strictEqual((await admin.call('POST', '/api/import/preview', { file: { ...file, rules: {} } })).status, 400);
  assert.strictEqual((await admin.call('POST', '/api/import/preview', { file: { ...file, rules: [null] } })).status, 400);
  const decisions = { 'device:remotius': 'rename', 'device:wt32': 'rename', 'radio:flex-6600': 'rename', 'logger:contest pc': 'rename' };
  r = await admin.call('POST', '/api/import', { file, decisions });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.deepStrictEqual(app.config.get().rules.map((x) => [x.id, x.radioIds]),
    [['own', ['flex']], ['all', null], ['own-2', ['flex-6600-2']]], 'the copy listens to the new radio, "all" is not doubled');
  r = await admin.call('POST', '/api/import', { file, decisions: { ...decisions, 'device:remotius': 'replace', 'device:wt32': 'replace', 'radio:flex-6600': 'replace' } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.deepStrictEqual(app.config.get().rules.map((x) => x.name), ['Own', 'All', 'Own'], 'a rule that is the same in the file keeps its place');
  file.rules[0].maxHz -= 1000;
  r = await admin.call('POST', '/api/import', { file, decisions: { ...decisions, 'device:remotius': 'replace', 'device:wt32': 'replace', 'radio:flex-6600': 'replace' } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.deepStrictEqual(app.config.get().rules.map((x) => [x.id, x.maxHz]), [['own', M20[1] - 1000], ['all', M40[1]], ['own-2', M20[1]]], 'a changed rule too');
});
