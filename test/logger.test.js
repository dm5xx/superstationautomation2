'use strict';
// Contest loggers as a source of the listener rules (user decisions 2026-12-28): packets of N1MM, DXLog and OpsLog,
// station names, radio 1 / radio 2 / TX, run and role, the UDP port, API, import. Frequencies in packets: units of 10 Hz.
const test = require('node:test');
const assert = require('node:assert');
const dgram = require('node:dgram');
const FlexRules = require('../src/core/shared/FlexRules');
const { parseRadioInfo } = require('../src/core/logger/RadioInfo');
const { LoggerUdpReceiver } = require('../src/adapters/LoggerUdpReceiver');
const { ConfigValidator } = require('../src/core/model/ConfigValidator');
const { configMigrations } = require('../src/core/model/Migrations');
const { validConfig, listenerRule } = require('./fixtures');
const { dev, bankStep, btn, appHarness } = require('./harness');
const { flexHarness, radioCfg, txSlice } = require('./flex-harness');

const M20 = [14000000, 14350000];
const M15 = [21000000, 21450000];
const M40 = [7000000, 7200000];
const lrule = (id, range, on, extra = {}) => listenerRule(id, ...range, on, { source: 'logger', ...extra });
const logger = (extra = {}) => ({ id: 'pc', name: 'PC', station: 'PC1', quietMs: 500, rulesEnabled: true, ...extra });

/** RadioInfo as N1MM (default), DXLog or OpsLog sends it. */
function packet({ app = 'N1MM', station = 'PC1', nr = 1, active = 1, hz = 14025000, run = false, role = '', antenna = 1, mode = 'CW' } = {}) {
  const f = Math.round(hz / 10);
  const name = app === 'DXLog' ? 'Station' : 'StationName';
  return Buffer.from(`<?xml version="1.0" encoding="utf-8"?>\r\n<RadioInfo>\r\n${app === 'OpsLog' ? '' : `  <app>${app}</app>\r\n`}`
    + `${station ? `  <${name}>${station}</${name}>\r\n` : ''}  <RadioNr>${nr}</RadioNr>\r\n  <Freq>${f}</Freq>\r\n  <TXFreq>${f}</TXFreq>\r\n`
    + `  <Mode>${mode}</Mode>\r\n  <IsRunning>${run ? 'True' : 'False'}</IsRunning>\r\n  <Antenna>${antenna}</Antenna>\r\n`
    + `${active === null ? '' : `  <ActiveRadioNr>${active}</ActiveRadioNr>\r\n`}${role ? `  <StationType>${role}</StationType>\r\n` : ''}</RadioInfo>`);
}

const quiet = dev('ant', { txSource: 'none', holdMs: 0 });
const names = ['on20', 'off20', 'on15', 'off15', 'on40'];
function station(rules, extra = {}) {
  const h = flexHarness({
    devices: [quiet, dev('ant2', { txSource: 'none', holdMs: 0 })], radios: [], loggers: [logger()], rules,
    buttons: names.map((n, i) => btn(n, [bankStep(/15/.test(n) ? 'ant2' : 'ant', 0, i + 1)])), ...extra,
  });
  h.hear = (p = {}, address = '10.0.0.5') => h.receiver.emit('datagram', packet(p), address);
  return h;
}

test('listening for the "New logger" form: stations are heard while the input is off, nothing else happens, it ends', async () => {
  const h = station([lrule('r', M20, 'on20')], {});
  h.cfg.settings.logger = { enabled: false, port: 12060 };
  h.loggerReg.configure(h.cfg.loggers, h.cfg.settings.logger);
  h.hear();
  assert.deepStrictEqual(h.loggerReg.state().heard, [], 'off: nothing is read');
  h.loggerReg.listenFor(40);
  assert.deepStrictEqual(h.receiver.calls.at(-1), { enabled: true, port: 12060 });
  h.hear({ app: 'DXLog', station: 'NEW' }, '10.0.0.9');
  assert.deepStrictEqual(h.loggerReg.state().heard.map((x) => [x.station, x.app, x.address]), [['NEW', 'DXLog', '10.0.0.9']]);
  h.hear();
  assert.strictEqual(h.loggerReg.info('pc').online, false, 'a configured logger stays off');
  assert.deepStrictEqual(h.fired(), []);
  await new Promise((r) => { setTimeout(r, 80); });
  assert.deepStrictEqual(h.receiver.calls.at(-1), { enabled: false, port: 12060 });
  assert.deepStrictEqual(h.loggerReg.state().heard, []);
  // switched on meanwhile: the end of the trial does not close the port
  h.loggerReg.listenFor(20);
  h.loggerReg.configure(h.cfg.loggers, { enabled: true, port: 12060 });
  await new Promise((r) => { setTimeout(r, 50); });
  assert.deepStrictEqual(h.receiver.calls.at(-1), { enabled: true, port: 12060 });
});

test('packets: N1MM, DXLog and OpsLog; entities, 0 = no reading, other messages and broken ones', () => {
  assert.deepStrictEqual(parseRadioInfo(packet({ nr: 2, active: 2, run: true })), {
    app: 'N1MM', station: 'PC1', radio: 2, activeRadio: 2, hz: 14025000, mode: 'CW', run: 'run', role: '', antenna: '1',
  });
  const dx = parseRadioInfo(packet({ app: 'DXLog', station: 'A&amp;B', role: 'R+' }));
  assert.deepStrictEqual([dx.app, dx.station, dx.role, dx.run], ['DXLog', 'A&B', 'R+', 'sp']);
  const ops = parseRadioInfo(packet({ app: 'OpsLog', station: 'N0CALL', active: null, antenna: 64 }));
  assert.deepStrictEqual([ops.app, ops.station, ops.activeRadio, ops.antenna], ['', 'N0CALL', null, '']);
  const raw = (body) => parseRadioInfo(Buffer.from(`<RadioInfo>${body}</RadioInfo>`));
  assert.strictEqual(raw('<RadioNr>1</RadioNr><TXFreq>0</TXFreq><Freq>702500</Freq>').hz, 7025000, 'no TX frequency: Freq');
  assert.strictEqual(raw('<RadioNr>1</RadioNr><Freq></Freq>').hz, null);
  assert.strictEqual(raw('<RadioNr>1</RadioNr><Freq>99999999999</Freq>').hz, null);
  assert.strictEqual(raw('<RadioNr>1</RadioNr>').run, null);
  assert.strictEqual(raw('<RadioNr>0</RadioNr>'), null);
  assert.strictEqual(raw('<Freq>1</Freq>'), null);
  assert.strictEqual(parseRadioInfo(Buffer.from('<contactinfo><RadioNr>1</RadioNr></contactinfo>')), null);
  assert.strictEqual(parseRadioInfo(packet().subarray(0, 200)), null, 'cut off');
  assert.strictEqual(parseRadioInfo(Buffer.concat([packet(), Buffer.alloc(9000)])), null, 'too large');
});

test('TX rule follows the active radio, also back to a band it was on before; staying fires once', async () => {
  const h = station([lrule('r20', M20, 'on20'), lrule('r15', M15, 'on15')]);
  h.hear({ nr: 1, active: 1, hz: 14025000 });
  h.hear({ nr: 2, active: 1, hz: 21025000 });
  await h.timer.advance(400);
  assert.deepStrictEqual(h.fired(), [], 'quiet time');
  await h.timer.advance(1000);
  assert.deepStrictEqual(h.fired(), ['on20']);
  h.hear({ nr: 1, active: 1, hz: 14030000 });
  await h.timer.advance(1000);
  assert.deepStrictEqual(h.fired(), ['on20'], 'tuned inside the rule');
  h.hear({ nr: 2, active: 2, hz: 21025000 });
  await h.timer.advance(1000);
  h.hear({ nr: 1, active: 1, hz: 14030000 });
  await h.timer.advance(1000);
  assert.deepStrictEqual(h.fired(), ['on20', 'on15', 'on20']);
  assert.strictEqual(h.log.filter((e) => e.event === 'logger-rule').length, 3);
  assert.strictEqual(h.loggerRules.history()[0].slice, 'TX');
  assert.deepStrictEqual(h.rules.history(), [], 'the FlexRadio rules saw nothing');
});

test('SO2R: radio 1 and radio 2 switch on their own; the OFF button runs only for a change of the same radio', async () => {
  const h = station([lrule('r20', M20, 'on20', { slices: ['R1'], offButtonId: 'off20' }), lrule('r15', M15, 'on15', { slices: ['R2'], offButtonId: 'off15' }),
    lrule('r40', M40, 'on40', { slices: ['R1', 'R2'] })]);
  h.hear({ nr: 1, hz: 14025000 });
  await h.timer.advance(1000);
  h.hear({ nr: 2, hz: 21025000 });
  await h.timer.advance(1000);
  assert.deepStrictEqual(h.fired(), ['on20', 'on15'], 'radio 2 does not switch radio 1 off');
  h.hear({ nr: 2, active: 2, hz: 21025000 });
  await h.timer.advance(1000);
  assert.strictEqual(h.fired().length, 2, 'changing the TX radio is nothing for these rules');
  h.hear({ nr: 1, active: 2, hz: 7010000 });
  await h.timer.advance(2000);
  assert.deepStrictEqual(h.fired(), ['on20', 'on15', 'off20', 'on40']);
  assert.deepStrictEqual(h.loggerRules.current('pc').slices[1], { active: 'r15', pending: null });
});

test('run / S&P, DXLog role and antenna number are conditions; not reported = no match', async () => {
  const h = station([lrule('run', M20, 'on20', { run: 'run' }), lrule('mult', M20, 'on15', { role: 'M', rxAnt: '3' }), lrule('sp', M20, 'on40', { run: 'sp' })]);
  h.hear({ run: true });
  await h.timer.advance(1000);
  h.hear({ run: false });
  await h.timer.advance(1000);
  h.hear({ app: 'DXLog', role: 'M', antenna: 3 });
  await h.timer.advance(1000);
  assert.deepStrictEqual(h.fired(), ['on20', 'on40', 'on15']);
  const g = station([lrule('run', M20, 'on20', { run: 'run' }), lrule('sp', M20, 'on40', { run: 'sp' })]);
  g.receiver.emit('datagram', Buffer.from('<RadioInfo><StationName>PC1</StationName><RadioNr>1</RadioNr><Freq>1402500</Freq></RadioInfo>'), '10.0.0.5');
  await g.timer.advance(1000);
  assert.deepStrictEqual(g.fired(), []);
});

test('silence switches nothing; a radio number above 2 and a packet without a frequency are harmless', async () => {
  const h = station([lrule('r20', M20, 'on20')]);
  h.hear();
  await h.timer.advance(3600000);
  h.hear();
  await h.timer.advance(1000);
  h.hear({ nr: 3, active: 1, hz: 7010000 });
  h.hear({ hz: 0 });
  h.hear();
  await h.timer.advance(1000);
  assert.deepStrictEqual(h.fired(), ['on20']);
  assert.strictEqual(h.loggerReg.info('pc').online, true);
  h.hear({ nr: 1, active: 3 });
  assert.ok(!h.loggerReg.info('pc').slices.some((s) => s.tx), 'transmits on a radio SSA² does not know');
});

test('stations: unknown ones are listed, "ip" name, second address refused for 30 s, list limited', async () => {
  const h = station([lrule('r20', M20, 'on20')]);
  h.hear({ station: 'OTHER' });
  h.hear({ station: '' }, '10.0.0.9');
  assert.deepStrictEqual(h.loggerReg.state().heard.map((x) => [x.station, x.address, x.refused]), [['OTHER', '10.0.0.5', false], ['ip 10.0.0.9', '10.0.0.9', false]]);
  await h.timer.advance(1000);
  assert.deepStrictEqual(h.fired(), []);
  h.hear();
  h.hear({ hz: 7010000 }, '10.0.0.7');
  assert.strictEqual(h.loggerReg.info('pc').slices[0].hz, 14025000);
  assert.strictEqual(h.loggerReg.state().heard.find((x) => x.address === '10.0.0.7').refused, true);
  await h.timer.advance(30000);
  h.hear({ hz: 7010000 }, '10.0.0.7');
  assert.strictEqual(h.loggerReg.info('pc').address, '10.0.0.7', 'the PC got a new address');
  for (let i = 0; i < 50; i++) h.hear({ station: `X${i}` });
  assert.ok(h.loggerReg.state().heard.length <= 8);
  // an added logger takes the station out of the list
  await h.config.update((c) => { c.loggers.push(logger({ id: 'x', name: 'X', station: 'X49' })); });
  assert.ok(!h.loggerReg.state().heard.some((x) => x.station === 'X49'));
});

test('rules off, listening off, another station, deleted: a waiting rule never fires; on again counts as entering', async () => {
  const h = station([lrule('r20', M20, 'on20')]);
  h.hear();
  await h.loggerRules.setEnabled('pc', false, { user: 'op' });
  await h.timer.advance(1000);
  assert.deepStrictEqual(h.fired(), []);
  assert.ok(h.log.some((e) => e.event === 'logger-rules' && e.enabled === false && e.user === 'op'));
  await h.loggerRules.setEnabled('pc', true, { user: 'op' });
  await h.timer.advance(1000);
  assert.deepStrictEqual(h.fired(), ['on20']);
  await h.config.update((c) => { c.settings.logger.enabled = false; });
  assert.strictEqual(h.loggerReg.info('pc').online, false);
  h.hear();
  assert.strictEqual(h.loggerReg.info('pc').online, false, 'late datagram');
  await h.config.update((c) => { c.settings.logger.enabled = true; });
  h.hear();
  await h.config.update((c) => { c.loggers[0].station = 'PC2'; });
  await h.timer.advance(1000);
  assert.deepStrictEqual(h.fired(), ['on20']);
  h.hear({ station: 'PC2' });
  await h.config.update((c) => { c.loggers = []; c.rules = []; });
  await h.timer.advance(1000);
  assert.deepStrictEqual(h.fired(), ['on20']);
  await assert.rejects(h.loggerRules.setEnabled('pc', true, { user: 'op' }), /Logger "pc" does not exist/);
});

test('TX safety stays: a logger rule waits while the FlexRadio of the same device transmits; the logger is no TX source', async () => {
  const h = station([listenerRule('f40', ...M40, 'on40'), lrule('r20', M20, 'on20')], { radios: [radioCfg()] });
  h.rconns.flex.connect('TRANSMITTING');
  h.rconns.flex.setSlices([txSlice(3600000)]);
  h.hear();
  await h.timer.advance(2000);
  assert.deepStrictEqual(h.conns.ant.sent, []);
  h.rconns.flex.setState('READY');
  await h.timer.advance(2000);
  assert.strictEqual(h.conns.ant.sent.length, 1);
  assert.deepStrictEqual(h.guard.sources().ant2.flex, []);
});

test('rules without TX protection are found: no PTT and no FlexRadio in service that shares the device', () => {
  const c = validConfig();
  assert.deepStrictEqual([...FlexRules.unguarded(c)], [], 'REMOTIUS has a PTT input');
  c.devices[0].txSource = 'none';
  assert.deepStrictEqual([...FlexRules.unguarded(c)], [], 'a FlexRadio rule switches it too');
  c.flexRadios[0].enabled = false;
  assert.deepStrictEqual([...FlexRules.unguarded(c)], [['l20', ['REMOTIUS']]]);
});

test('rule list: overlap, filter and removal know the source', () => {
  const a = lrule('a', M20, 'x');
  const over = (x, y) => FlexRules.overlap(x, y);
  assert.strictEqual(over(a, listenerRule('f', ...M20, 'x')), false, 'other source');
  assert.strictEqual(over(a, { ...a, slices: ['R1'] }), false, 'TX and radio 1 switch on their own');
  assert.strictEqual(over({ ...a, slices: ['R1'] }, { ...a, slices: ['R2'] }), false);
  assert.strictEqual(over({ ...a, run: 'run' }, { ...a, run: 'sp' }), false);
  assert.strictEqual(over({ ...a, role: 'R' }, { ...a, role: 'M' }), false);
  assert.strictEqual(over(a, { ...a, run: 'run', role: 'M' }), true);
  const { rules } = validConfig();
  const ctx = { activeIds: new Set(), buttonTitle: (x) => x, radioName: (id, source) => `${source} ${id}` };
  const ids = (f) => FlexRules.filter(rules, f, ctx).map((r) => r.id);
  assert.deepStrictEqual(ids({ radioId: 'logger:pc1' }), ['l20']);
  assert.deepStrictEqual(ids({ radioId: 'flex:flex' }), ['r20']);
  assert.deepStrictEqual(ids({ text: 'logger pc' }), ['l20']);
  assert.deepStrictEqual(FlexRules.withoutRadio(rules, 'pc1', 'logger').rules.map((r) => r.id), ['r20']);
  assert.strictEqual(FlexRules.withoutRadio(rules, 'pc1').removed.length, 0);
});

test('validation and migration v8 -> v9', () => {
  const paths = (fn) => { const c = validConfig(); fn(c); return new ConfigValidator().validate(c).map((i) => i.path); };
  assert.deepStrictEqual(paths(() => {}), []);
  assert.deepStrictEqual(paths((c) => Object.assign(c.rules[1], { slices: ['A'], run: 'x', role: 5, txAnt: '1' })),
    ['rules[1].slices[0]', 'rules[1].run', 'rules[1].role', 'rules[1].txAnt']);
  assert.deepStrictEqual(paths((c) => { c.rules[1].radioIds = ['flex']; }), ['rules[1].radioIds[0]'], 'a FlexRadio is no logger');
  assert.deepStrictEqual(paths((c) => Object.assign(c.rules[0], { run: 'run', role: 'M' })), ['rules[0].run', 'rules[0].role']);
  assert.deepStrictEqual(paths((c) => { c.rules[0].source = 'cat'; }), ['rules[0].source']);
  assert.deepStrictEqual(paths((c) => { c.loggers.push({ ...c.loggers[0], id: 'b' }); }), ['loggers[1].station']);
  assert.deepStrictEqual(paths((c) => { c.settings.logger = { enabled: 1, port: 0 }; }), ['settings.logger.enabled', 'settings.logger.port']);
  assert.deepStrictEqual(paths((c) => { c.loggers = Array.from({ length: 9 }, (_, i) => logger({ id: `l${i}`, station: `S${i}` })); c.rules.pop(); }), ['loggers']);
  const { doc } = configMigrations.run({ schemaVersion: 8, rules: [{ id: 'r' }], settings: { updateCheck: true } });
  assert.deepStrictEqual(doc.rules, [{ source: 'flex', run: '', role: '', id: 'r' }]);
  assert.deepStrictEqual([doc.loggers, doc.settings.logger], [[], { enabled: false, port: 12060 }]);
});

const slowBtn = (id, bank, value) => btn(id, [bankStep('ant', bank, value, 500)]);

test('radio 1, radio 2 and other loggers on one controller: different banks do not disturb each other', async () => {
  const h = station([lrule('r20', M20, 'a', { slices: ['R1'] }), lrule('r15', M15, 'b', { slices: ['R2'] })],
    { buttons: [slowBtn('a', 0, 1), slowBtn('b', 1, 2)] });
  h.hear({ nr: 1, hz: 14025000 });
  h.hear({ nr: 2, hz: 21025000 });
  await h.timer.advance(5000);
  assert.deepStrictEqual(h.loggerRules.history().map((f) => [f.rule, f.result]), [['r15', 'done'], ['r20', 'done']]);
  assert.deepStrictEqual(h.conns.ant.status.values, [1, 2]);
  const g = station([lrule('r20', M20, 'a', { radioIds: ['pc'] }), lrule('r15', M15, 'b', { radioIds: ['pc2'] })],
    { buttons: [slowBtn('a', 0, 1), slowBtn('b', 1, 2)], loggers: [logger(), logger({ id: 'pc2', name: 'PC2', station: 'PC2' })] });
  g.hear();
  g.hear({ station: 'PC2', hz: 21025000 });
  await g.timer.advance(5000);
  assert.deepStrictEqual(g.conns.ant.status.values, [1, 2]);
});

test('same bank: the radio moved last wins; the same radio replaces its own run on any bank of the device', async () => {
  const h = station([lrule('r20', M20, 'a', { slices: ['R1'] }), lrule('r15', M15, 'b', { slices: ['R2'] }), lrule('r40', M40, 'c', { slices: ['R1', 'R2'] })],
    { buttons: [btn('a', [bankStep('ant', 0, 1, 5000)]), slowBtn('b', 1, 2), slowBtn('c', 1, 4)] });
  h.hear({ nr: 1 });
  await h.timer.advance(600);
  h.hear({ nr: 2, hz: 21025000 });
  await h.timer.advance(1000);
  h.hear({ nr: 2, hz: 7010000 });
  await h.timer.advance(10000);
  assert.deepStrictEqual(h.fired(), ['a', 'b', 'c']);
  assert.deepStrictEqual(h.loggerRules.history().map((f) => f.result), ['done', 'done', 'done']);
  const g = station([lrule('r20', M20, 'a', { slices: ['R1'] }), lrule('r15', M15, 'b', { slices: ['R1', 'R2'] })],
    { buttons: [btn('a', [bankStep('ant', 0, 1, 5000)]), btn('b', [bankStep('ant', 1, 2, 5000)]), btn('hand', [bankStep('ant', 0, 7)])] });
  g.hear({ nr: 1 });
  await g.timer.advance(600);
  g.hear({ nr: 1, hz: 21025000 });
  await g.timer.advance(600);
  assert.deepStrictEqual(g.loggerRules.history().map((f) => f.result), ['running', 'replaced']);
  g.engine.fire('hand', { user: 'op' });
  await g.timer.advance(10000);
  assert.deepStrictEqual(g.loggerRules.history().map((f) => f.result), ['replaced', 'replaced'], 'a button pressed by hand: per device as before');
  const k = station([lrule('r20', M20, 'a', { slices: ['R1'] }), lrule('r15', M15, 'b', { slices: ['R2'] })],
    { buttons: [btn('a', [bankStep('ant', 0, 1, 5000)]), btn('b', [bankStep('ant', 0, 2)])] });
  k.hear({ nr: 1 });
  await k.timer.advance(600);
  k.hear({ nr: 2, hz: 21025000 });
  await k.timer.advance(10000);
  assert.deepStrictEqual(k.loggerRules.history().map((f) => f.result), ['done', 'replaced']);
  assert.strictEqual(k.conns.ant.status.values[0], 2);
});

test('two FlexRadios on different banks of one controller do not disturb each other', async () => {
  const h = station([listenerRule('f20', ...M20, 'a', { radioIds: ['f1'] }), listenerRule('f15', ...M15, 'b', { radioIds: ['f2'] })],
    { radios: [radioCfg({ id: 'f1', name: 'F1' }), radioCfg({ id: 'f2', name: 'F2' })], buttons: [slowBtn('a', 0, 1), slowBtn('b', 1, 2)] });
  for (const id of ['f1', 'f2']) h.rconns[id].connect('READY');
  h.rconns.f1.setSlices([txSlice(14025000)]);
  h.rconns.f2.setSlices([txSlice(21025000)]);
  await h.timer.advance(5000);
  assert.deepStrictEqual(h.rules.history().map((f) => f.result), ['done', 'done']);
  assert.deepStrictEqual(h.conns.ant.status.values, [1, 2]);
});

test('the whole logger was silent for minutes: nothing is switched again when it comes back', async () => {
  const h = station([lrule('r20', M20, 'on20', { slices: ['R1'] }), lrule('r15', M15, 'on15', { slices: ['R2'] })]);
  const both = async () => {
    h.hear({ nr: 1 });
    h.hear({ nr: 2, hz: 21025000 });
    await h.timer.advance(1000);
  };
  await both();
  await h.timer.advance(120000);
  await both();
  assert.deepStrictEqual(h.fired(), ['on20', 'on15']);
});

test('an OFF button of radio 1 does not disturb the running ON button of radio 2 on another bank', async () => {
  const h = station([lrule('r20', M20, 'a', { slices: ['R1'], offButtonId: 'aoff' }), lrule('r40', M40, 'a40', { slices: ['R1'] }), lrule('r15', M15, 'b', { slices: ['R2'] })],
    { buttons: [slowBtn('a', 0, 1), slowBtn('aoff', 0, 0), slowBtn('a40', 0, 4), btn('b', [bankStep('ant', 1, 2, 3000)])] });
  h.hear({ nr: 1 });
  await h.timer.advance(3000);
  h.hear({ nr: 2, hz: 21025000 });
  await h.timer.advance(600);
  h.hear({ nr: 1, hz: 7010000 });
  await h.timer.advance(10000);
  assert.deepStrictEqual(h.fired(), ['a', 'b', 'aoff', 'a40']);
  assert.ok(h.loggerRules.history().every((f) => f.result === 'done'));
  assert.deepStrictEqual(h.conns.ant.status.values, [4, 2]);
});

test('a running OFF button of the FlexRadio rules is never replaced by a logger rule', async () => {
  const h = station([listenerRule('f20', ...M20, 'on20', { offButtonId: 'off20' }), listenerRule('f40', ...M40, 'on40'), lrule('l40', M40, 'on40')], { radios: [radioCfg()] });
  const f = h.rconns.flex;
  f.connect('READY');
  f.setSlices([txSlice(14025000)]);
  await h.timer.advance(3000);
  f.setState('TRANSMITTING');
  f.setSlices([txSlice(7025000)]);
  await h.timer.advance(2000);
  h.hear({ hz: 7025000 });
  await h.timer.advance(2000);
  f.setState('READY');
  await h.timer.advance(5000);
  assert.deepStrictEqual(h.rules.history().filter((x) => x.action === 'off').map((x) => x.result), ['done']);
  assert.ok(h.rules.history().some((x) => x.rule === 'f40'));
  assert.strictEqual(h.loggerRules.history()[0].rule, 'l40');
});

test('ActiveRadioNr 0 (nobody transmits) keeps the TX radio', async () => {
  const h = station([lrule('r20', M20, 'on20'), lrule('r15', M15, 'on15')]);
  h.hear({ nr: 1, active: 0 });
  h.hear({ nr: 2, active: 0, hz: 21025000 });
  await h.timer.advance(1000);
  h.hear({ nr: 2, active: 0, hz: 21025000 });
  await h.timer.advance(1000);
  assert.deepStrictEqual(h.fired(), ['on20']);
});

test('N1MM changed from two radios to one: radio 2 is forgotten after 60 s; loggers without a known heartbeat keep it', async () => {
  for (const [app, left] of [['N1MM', 1], ['DXLog', 2], ['OpsLog', 2]]) {
    const h = station([]);
    h.hear({ app, nr: 2, hz: 7010000 });
    for (let i = 0; i < 7; i++) {
      h.hear({ app, nr: 1 });
      await h.timer.advance(10000);
    }
    h.hear({ app, nr: 1 });
    assert.strictEqual(h.loggerReg.info('pc').slices.filter((s) => !s.tx).length, left, app);
  }
});

const M10 = [28000000, 29700000];

test('same bank: a radio that waited for an OFF button does not overwrite the radio that moved after it, whose rule goes last', async () => {
  const h = station([lrule('r20', M20, 'on20', { slices: ['R1'], offButtonId: 'off20' }), lrule('r40', M40, 'on40', { slices: ['R1'] }),
    lrule('r10', M10, 'on10', { slices: ['R1'] }), lrule('r15', M15, 'on15', { slices: ['R2'] })],
  { buttons: [btn('on20', [bankStep('ant', 0, 1)]), btn('off20', [bankStep('ant', 0, 0, 5000)]), btn('on40', [bankStep('ant', 0, 4)]), slowBtn('on10', 0, 8), btn('on15', [bankStep('ant', 0, 2)])] });
  h.hear({ nr: 1 });
  await h.timer.advance(1000);
  h.hear({ nr: 1, hz: 7025000 });
  await h.timer.advance(1000);
  h.hear({ nr: 2, hz: 21025000 });
  await h.timer.advance(1000);
  h.hear({ nr: 1, hz: 28025000 });
  await h.timer.advance(15000);
  assert.strictEqual(h.conns.ant.status.values[0], 8);
  assert.deepStrictEqual(h.fired(), ['on20', 'off20', 'on15', 'on10']);
  h.hear({ nr: 2, hz: 21026000 });
  await h.timer.advance(5000);
  assert.strictEqual(h.fired().length, 4, 'staying in the rule does not fire later');
  h.hear({ nr: 2, hz: 7010000 });
  await h.timer.advance(1000);
  h.hear({ nr: 2, hz: 21025000 });
  await h.timer.advance(5000);
  assert.strictEqual(h.conns.ant.status.values[0], 2, 'moved again: now it is the last one');
});

test('waiting for each other: no OFF button is left out, a rule left meanwhile and rules switched off free the others', async () => {
  // radio 1 waits for the OFF button of radio 2 on ant2, logger 2 moves later onto bank 0 of ant that radio 1 still switches off
  const both = (id, a, b, ms) => btn(id, [bankStep('ant', 0, a, ms), bankStep('ant', 1, b)]);
  const make = () => station([lrule('r20', M20, 'on20', { radioIds: ['pc'], slices: ['R1'], offButtonId: 'off20' }), lrule('r40', M40, 'on40', { radioIds: ['pc'], slices: ['R1'] }),
    lrule('r15', M15, 'on15', { radioIds: ['pc'], slices: ['R2'], offButtonId: 'off15' }), lrule('r10', M10, 'on10', { radioIds: ['pc2'], slices: ['R1'] })],
  { loggers: [logger(), logger({ id: 'pc2', name: 'PC2', station: 'PC2' })], buttons: [both('on20', 1, 1), both('off20', 0, 0), btn('on40', [bankStep('ant2', 0, 4)]),
    btn('on15', [bankStep('ant2', 0, 2)]), btn('off15', [bankStep('ant2', 0, 0, 5000)]), btn('on10', [bankStep('ant', 0, 8)]), btn('on1540', [bankStep('ant2', 1, 1)])] });
  const start = async (h) => {
    await h.config.update((c) => { c.rules.push(lrule('r2x', M20, 'on1540', { radioIds: ['pc'], slices: ['R2'] })); });
    h.hear({ nr: 1 });
    h.hear({ nr: 2, hz: 21025000 });
    await h.timer.advance(1000);
    h.hear({ nr: 2, hz: 14025000 });
    await h.timer.advance(1000);
    h.hear({ nr: 1, hz: 7025000 });
    await h.timer.advance(1000);
    h.hear({ station: 'PC2', nr: 1, hz: 28025000 });
    await h.timer.advance(1000);
    assert.ok(!h.fired().includes('off20') && !h.fired().includes('on10'), 'both wait');
  };
  const h = make();
  await start(h);
  await h.timer.advance(15000);
  assert.deepStrictEqual(h.fired().filter((b) => /20$|40$|10$/.test(b) && b !== 'on1540'), ['on20', 'off20', 'on40', 'on10']);
  assert.deepStrictEqual(h.conns.ant.status.values.slice(0, 2), [8, 0]);
  assert.strictEqual(h.conns.ant2.status.values[0], 4);
  const g = make();
  await start(g);
  await g.loggerRules.setEnabled('pc', false, { user: 'op' });
  await g.timer.advance(1000);
  assert.strictEqual(g.fired().at(-1), 'on10', 'the request in front is given up: the next one goes at once');
});

test('a radio that waits and moves on to a free bank switches at once', async () => {
  const h = station([lrule('r20', M20, 'on20', { slices: ['R1'], offButtonId: 'off20' }), lrule('r40', M40, 'on40', { slices: ['R1'] }),
    lrule('r15', M15, 'on15', { slices: ['R2'] }), lrule('r10', M10, 'on10', { slices: ['R2'] })],
  { buttons: [btn('on20', [bankStep('ant', 0, 1)]), btn('off20', [bankStep('ant', 0, 0, 60000)]), btn('on40', [bankStep('ant', 0, 4)]), btn('on15', [bankStep('ant', 0, 2)]), btn('on10', [bankStep('ant2', 1, 7)])] });
  h.hear({ nr: 1 });
  await h.timer.advance(1000);
  h.hear({ nr: 1, hz: 7025000 });
  await h.timer.advance(1000);
  h.hear({ nr: 2, hz: 21025000 });
  await h.timer.advance(1000);
  h.hear({ nr: 2, hz: 28025000 });
  await h.timer.advance(2000);
  assert.deepStrictEqual(h.fired(), ['on20', 'off20', 'on10']);
  assert.strictEqual(h.conns.ant2.status.values[1], 7);
});

test('ON button changed during the OFF run: the new button is checked too, the OFF button of radio 2 is not replaced', async () => {
  const h = station([lrule('r20', M20, 'on20', { slices: ['R1'], offButtonId: 'off20' }), lrule('r40', M40, 'on40', { slices: ['R1'] }),
    lrule('r15', M15, 'on15', { slices: ['R2'], offButtonId: 'off15' }), lrule('r10', M10, 'on10', { slices: ['R2'] })],
  { buttons: [btn('on20', [bankStep('ant', 0, 1)]), btn('off20', [bankStep('ant', 0, 0, 3000)]), btn('on40', [bankStep('ant', 0, 4)]), btn('new40', [bankStep('ant', 1, 4)]),
    btn('on15', [bankStep('ant', 1, 2)]), btn('off15', [bankStep('ant', 1, 0, 9000)]), btn('on10', [bankStep('ant', 1, 8)])] });
  h.hear({ nr: 1 });
  h.hear({ nr: 2, hz: 21025000 });
  await h.timer.advance(1000);
  h.hear({ nr: 1, hz: 7025000 });
  h.hear({ nr: 2, hz: 28025000 });
  await h.timer.advance(1000);
  await h.config.update((c) => { c.rules.find((r) => r.id === 'r40').onButtonId = 'new40'; });
  await h.timer.advance(20000);
  assert.deepStrictEqual(h.loggerRules.history().filter((f) => f.action === 'off').map((f) => f.result), ['done', 'done']);
  assert.strictEqual(h.conns.ant.status.values[1], 8, 'radio 2 moved last');
});

test('N1MM: the TX radio that is gone does not stay the TX radio', async () => {
  const h = station([]);
  h.hear({ nr: 2, active: 2, hz: 7010000 });
  for (let i = 0; i < 8; i++) {
    h.hear({ nr: 1, active: 0 });
    await h.timer.advance(10000);
  }
  assert.deepStrictEqual(h.loggerReg.info('pc').slices.map((s) => s.letter), ['R1', 'TX']);
});

const until = async (what, fn) => {
  for (let i = 0; i < 300; i++) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.fail(`timeout: ${what}`);
};
const freePort = () => new Promise((resolve) => {
  const s = dgram.createSocket('udp4');
  s.bind(0, () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
async function sender(t) {
  const s = dgram.createSocket('udp4');
  t.after(() => s.close());
  return (buf, port) => s.send(buf, port, '127.0.0.1');
}

test('UDP port: receives, moves, retries after an error, closes', async (t) => {
  const send = await sender(t);
  const r = new LoggerUdpReceiver({ retryMs: 50 });
  t.after(() => r.close());
  const states = [];
  const got = [];
  r.on('state', (s) => states.push(s));
  r.on('datagram', (b, from) => got.push(`${from} ${b}`));
  const [a, b] = [await freePort(), await freePort()];
  r.configure({ enabled: true, port: a });
  await until('listening', () => states.at(-1)?.listening);
  send('one', a);
  await until('datagram', () => got.length === 1);
  assert.strictEqual(got[0], '127.0.0.1 one');
  r.configure({ enabled: true, port: b });
  await until('moved', () => states.length === 2);
  r.socket.emit('error', Object.assign(new Error('x'), { code: 'EACCES' }));
  assert.deepStrictEqual(states.at(-1), { listening: false, error: 'EACCES' });
  await until('open again', () => states.at(-1).listening);
  send('two', b);
  await until('datagram after the retry', () => got.length === 2);
  r.configure({ enabled: false, port: b });
  assert.deepStrictEqual(states.at(-1), { listening: false, error: null });
  assert.strictEqual(r.socket, null);
});

test('whole app: a UDP packet fires the button; API with roles; export and import of loggers', async (t) => {
  const { app, admin } = await appHarness(t);
  const send = await sender(t);
  const port = await freePort();
  const c = app.config.get();
  c.devices = [dev('ant', { txSource: 'none', holdMs: 0 })];
  c.buttons = [btn('on20', [bankStep('ant', 0, 1)])];
  c.loggers = [logger({ quietMs: 0 })];
  c.rules = [lrule('r20', M20, 'on20', { radioIds: ['pc'] })];
  c.settings.logger = { enabled: true, port };
  await app.config.save(c, app.config.revision);
  await until('listening', async () => (await admin.call('GET', '/api/loggers')).data.listening);
  send(packet(), port);
  await until('fired', async () => (await admin.call('GET', '/api/loggers')).data.fires[0]?.result === 'done');
  const { data } = await admin.call('GET', '/api/loggers');
  assert.deepStrictEqual([data.loggers[0].app, data.loggers[0].rule.fired, data.port], ['N1MM', 'r20', port]);
  assert.strictEqual((await admin.call('PUT', '/api/loggers/pc/rules', {})).status, 400);
  assert.strictEqual((await admin.call('PUT', '/api/loggers/no/rules', { enabled: true })).status, 404);
  assert.deepStrictEqual((await admin.call('PUT', '/api/loggers/pc/rules', { enabled: false })).data, { id: 'pc', rulesEnabled: false });

  const file = await app.transfer.export('devices', {});
  assert.deepStrictEqual(file.loggers.map((l) => l.station), ['PC1']);
  // the same station under another name here: kept, the rule of the file goes to it
  await app.config.update((x) => { x.loggers = [logger({ id: 'mine', name: 'Mine' })]; x.rules = []; });
  const res = await app.transfer.import(file, { decisions: { 'device:ant': 'replace' } });
  assert.match(res.dropped.join(), /Logger "PC": "Mine" here listens to the same station/);
  assert.deepStrictEqual(app.config.get().loggers.map((l) => l.id), ['mine']);
  assert.deepStrictEqual(app.config.get().rules.map((r) => r.radioIds), [['mine']]);
  // replace by name: the rules only for this logger come from the file
  const other = structuredClone(file);
  other.loggers[0].name = 'Mine';
  other.loggers[0].station = 'PC9';
  other.rules[0].maxHz = 14100000;
  await app.transfer.import(other, { decisions: { 'logger:mine': 'replace', 'device:ant': 'replace' } });
  assert.deepStrictEqual(app.config.get().loggers.map((l) => [l.id, l.station]), [['mine', 'PC9']]);
  assert.deepStrictEqual(app.config.get().rules.map((r) => r.maxHz), [14100000]);
  // new here
  await app.config.update((x) => { x.loggers = []; x.rules = []; });
  await app.transfer.import(file, { decisions: { 'device:ant': 'replace' } });
  assert.deepStrictEqual(app.config.get().rules.map((r) => r.radioIds), [['pc']]);
  await app.reset.reset('devices', { user: 'admin' });
  assert.deepStrictEqual([app.config.get().loggers, app.config.get().settings.logger.enabled], [[], false]);
});
