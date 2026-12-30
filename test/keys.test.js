'use strict';
// Virtual buttons and BCD codes (DeviceClass3 API 1.1): commands, steps, forecast, rollback, snapshots, bank view. The
// switching rules are those of the firmware: the devices are station-sim boards behind real connections.
const test = require('node:test');
const assert = require('node:assert');
const { Dc3Device } = require('station-sim/src/dc3/Dc3Device');
const { Dc3Connection } = require('../src/adapters/Dc3Connection');
const { buttonCommand, codeCommand, bankCommand, pinCommand, applied, parseStatus, restoreCommands, restoreBank, buttonsOf } = require('../src/core/exec/CommandBuilder');
const { ChainForecast } = require('../src/core/exec/ChainForecast');
const StepText = require('../src/core/shared/StepText');
const { ConfigValidator } = require('../src/core/model/ConfigValidator');
const { SnapshotValidator } = require('../src/core/model/SnapshotValidator');
const { dev, pin, bankStep, btn, guardHarness, appHarness } = require('./harness');
const { validConfig } = require('./fixtures');

// bank 0: BCD group 0 (relays 0-3) with codes 1, 2, 5; button 0 = relays 8+10, button 1 = 10+11, button 2 = 12;
// relays 8 and 9 are an exclusive group, relays 11 and 13 an inner lock. Bank 1: plain relays.
const SETTINGS = {
  banks: 2,
  groups: [[0x300]],
  innerBankLock: true,
  innerLocks: [[0, 11, 13]],
  bcd: [[{ group: 0, title: 'Antenna', codes: [[1, 'Yagi', '20m'], [2, 'Dipole', ''], [5, 'Vertical', '']] }]],
  virtual: [[{ label: ['Yagi', '+ Preamp'], pins: 0x500 }, { label: ['Beverage', ''], pins: 0xc00 }, { label: ['Amp', ''], pins: 0x1000 }]],
};
const button = (b, on, bank = 0) => ({ type: 'dc3', deviceId: 'k', action: 'button', bank, button: b, on, delayMs: 0 });
const code = (c, on, group = 0) => ({ type: 'dc3', deviceId: 'k', action: 'code', bank: 0, group, code: c, on, delayMs: 0 });

const until = async (fn, ms = 3000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`condition not reached: ${fn}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};

/** A simulated board and a connection to it. */
async function board(t, { settings = SETTINGS, apiVersion } = {}) {
  const sim = new Dc3Device({ name: 'K', kind: 'caesar', port: 0, settings, ...(apiVersion !== undefined ? { apiVersion } : {}) });
  await sim.start();
  t.after(() => sim.stop());
  const connect = (device) => new Dc3Connection({ ...device, port: sim.port }, { confirmMs: 300, backoffMs: [50] });
  const device = dev('k', { host: '127.0.0.1', port: sim.port, txSource: 'none' });
  return { sim, connect, device };
}

/** SSA² with that board as its only device; returns an admin client. */
async function app(t, opts) {
  const b = await board(t, opts);
  const h = await appHarness(t, { createConnection: b.connect });
  const { data } = await h.admin.call('GET', '/api/config');
  const saveButtons = async (buttons) => {
    const now = (await h.admin.call('GET', '/api/config')).data;
    const r = await h.admin.call('PUT', '/api/config', { revision: now.revision, config: { ...now.config, buttons } });
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  };
  const put = await h.admin.call('PUT', '/api/config', { revision: data.revision, config: { ...data.config, devices: [b.device] } });
  assert.strictEqual(put.status, 200, JSON.stringify(put.data));
  const info = async () => (await h.admin.call('GET', '/api/devices')).data.find((d) => d.id === 'k');
  const ready = Date.now() + 3000;
  while (!((await info()) || {}).api) assert.ok(Date.now() < ready, 'device not ready');
  const run = async (id) => {
    const r = await h.admin.call('POST', `/api/buttons/${id}/fire`, {});
    assert.ok(r.status < 300, JSON.stringify(r.data));
    return finished(r.data);
  };
  const finished = async (started) => {
    const id = (started.run || started).id;
    for (const end = Date.now() + 5000; Date.now() < end;) {
      const { data: list } = await h.admin.call('GET', '/api/runs');
      const hit = (list.runs || list).find((x) => x.id === id);
      if (hit && hit.final) return hit;
      await new Promise((res) => setTimeout(res, 20));
    }
    throw new Error('run did not end');
  };
  return { ...b, ...h, saveButtons, run, finished };
}

test('commands: key numbers, and the status that proves them', () => {
  assert.deepStrictEqual(buttonCommand(1, 3, true), { ws: 's/1/19/1', http: '/set1/19/1', expect: { bank: 1, mask: 8, value: 8, buttons: true } });
  assert.strictEqual(codeCommand(0, 3, 15, true).ws, 's/0/95/1');
  const st = parseStatus({ B0: 0x52, B1: 0, V0: 2, LockStatus: false, Interlock: false });
  assert.deepStrictEqual(st, { values: [0x52, 0], buttons: [2, null], locked: false });
  assert.deepStrictEqual([buttonsOf(st, 0), buttonsOf(st, 1), buttonsOf({ values: [0] }, 0), buttonsOf(null, 0)], [2, null, null, null]);
  assert.ok(applied(st, buttonCommand(0, 1, true).expect));
  assert.ok(applied(st, buttonCommand(0, 0, false).expect));
  assert.ok(!applied(st, buttonCommand(1, 0, false).expect), 'a bank without buttons proves nothing');
  assert.ok(applied(st, codeCommand(0, 1, 5, true).expect));
  assert.ok(!applied(st, codeCommand(0, 1, 5, false).expect));
  assert.ok(applied(st, codeCommand(0, 1, 4, false).expect), 'another code is on: 4 is off');
  assert.ok(applied({ values: [0] }, codeCommand(0, 1, 0, false).expect), 'code 0 off changes nothing on the board: any status proves it');
  assert.ok(applied(st, codeCommand(0, 1, 0, false).expect));
  assert.ok(!applied(st, codeCommand(9, 1, 0, false).expect));
  assert.ok(!applied(st, codeCommand(9, 1, 4, false).expect), 'an unknown bank proves nothing');
});

test('restoreCommands: buttons first, then the value; everything off first only when a button has to come back', () => {
  const ws = (status, target) => restoreCommands(0, status, target).map((c) => c.ws);
  const st = (value, buttons) => ({ values: [value], buttons: [buttons] });
  assert.deepStrictEqual(ws({ values: [5] }, { value: 3, buttons: 1 }), ['S/0/3'], 'no virtual buttons on the device');
  assert.deepStrictEqual(ws(null, { value: 3 }), ['S/0/3']);
  assert.deepStrictEqual(ws(st(0x500, 1), { value: 0, buttons: 0 }), ['S/0/0']);
  assert.deepStrictEqual(ws(st(0x500, 1), { value: 4 }), ['s/0/16/0', 'S/0/4'], 'old snapshot without buttons');
  assert.deepStrictEqual(ws(st(0, 0), { value: 0x500, buttons: 1 }), ['s/0/16/1', 'S/0/1280']);
  assert.deepStrictEqual(ws(st(0x1000, 4), { value: 0x500, buttons: 1 }), ['S/0/0', 's/0/16/1', 'S/0/1280']);
});

/** Status after a command on a board whose virtual buttons switch `pins`. */
function play(st, cmd, pins) {
  const [kind, , a, b] = cmd.ws.split('/');
  if (kind === 'S') {
    st.values[0] = Number(a);
    if (Number(a) === 0) st.buttons[0] = 0;
  } else {
    const n = Number(a) - 16;
    st.buttons[0] = b === '1' ? st.buttons[0] | (1 << n) : st.buttons[0] & ~(1 << n);
    st.values[0] = b === '1' ? st.values[0] | pins[n] : st.values[0] & ~pins[n];
  }
}

test('restoreBank: each command is chosen when it is sent, from the status of that moment', async () => {
  const st = { values: [0x500], buttons: [1] };
  const sent = [];
  let wait = () => { Object.assign(st, { values: [0x500], buttons: [0] }); }; // restart while the command waits for the end of TX
  const send = async (next) => {
    wait();
    wait = () => {};
    const cmd = next();
    sent.push(cmd.ws);
    play(st, cmd, [0x500]);
    return 'answer';
  };
  assert.strictEqual(await restoreBank(send, () => st, 0, { value: 0x500, buttons: 1 }), 'answer');
  assert.deepStrictEqual(sent, ['s/0/16/1', 'S/0/1280']);
  assert.deepStrictEqual(st, { values: [0x500], buttons: [1] });
});

test('restoreBank: gives up when the button switches other relays than stored, instead of clearing again and again', async () => {
  const st = { values: [0x1000], buttons: [0] };
  const sent = [];
  const send = async (next) => {
    const cmd = next();
    sent.push(cmd.ws);
    play(st, cmd, [0x2000, 0x400]); // set up differently since the snapshot
  };
  await assert.rejects(restoreBank(send, () => st, 0, { value: 0x500, buttons: 3 }), /virtual buttons .*other relays/);
  assert.deepStrictEqual(sent, ['S/0/0', 's/0/16/1']);
});

test('StepText: free text and plain words for virtual buttons and BCD codes', () => {
  assert.deepStrictEqual(StepText.parseCommand('s/3/16/1'), { ok: true, action: 'button', bank: 3, button: 0, on: true });
  assert.deepStrictEqual(StepText.parseCommand('/set0/53/0'), { ok: true, action: 'code', bank: 0, group: 1, code: 5, on: false });
  assert.strictEqual(StepText.parseCommand('s/0/96/1').error, 'pin 96 is above 95');
  assert.strictEqual(StepText.commandOf(button(2, true)), 's/0/18/1');
  assert.strictEqual(StepText.commandOf(code(5, false, 1)), 's/0/53/0');
  const names = { device: () => 'Remote', bankTitle: () => 'Shack', buttonLabel: () => 'Yagi + Preamp', codeLabel: () => 'Vertical' };
  assert.strictEqual(StepText.summarize(button(0, true), names), 'Bank 0 of Remote: virtual button 0 (Yagi + Preamp) on');
  assert.strictEqual(StepText.summarize({ ...code(5, true), delayMs: 100 }), 'Bank 0 of k: BCD group 0 code 5 on, then wait 100 ms');
  assert.strictEqual(StepText.describe(code(5, true), names), 'Shack: Vertical → on');
  assert.strictEqual(StepText.describe(button(1, false), { bankTitle: () => 'Shack' }), 'Shack: virtual button 1 → off');
  assert.strictEqual(StepText.describe(button(1, false)), '');
});

test('validators: limits of the new steps, buttons of a snapshot', () => {
  const cfg = validConfig();
  const deviceId = cfg.devices[0].id;
  const issues = (step) => {
    cfg.buttons[0].steps = [{ ...step, deviceId }];
    return new ConfigValidator().validate(cfg).map((i) => i.path.replace(/^buttons\[0\]\.steps\[0\]\./, ''));
  };
  assert.deepStrictEqual(issues(button(15, true)), []);
  assert.deepStrictEqual(issues(code(15, false, 3)), []);
  assert.deepStrictEqual(issues({ ...button(16, true), on: 1 }), ['button', 'on']);
  assert.deepStrictEqual(issues(code(16, undefined, 4)), ['group', 'code', 'on']);
  assert.deepStrictEqual(issues({ type: 'dc3', action: 'bank', bank: 0, value: 1, buttons: 'x', delayMs: 0 }), ['buttons'], 'only a snapshot restores buttons');
  const snap = (buttons) => new SnapshotValidator().validate({ schemaVersion: 1, name: 'a', createdAt: '2026-12-30', devices: [{ deviceId: 'k', banks: [1, 2], buttons }] }).map((i) => i.path);
  assert.deepStrictEqual(snap([3, null]), []);
  assert.deepStrictEqual(snap([3]), ['devices[0].buttons']);
  assert.deepStrictEqual(snap([-1, null]), ['devices[0].buttons[0]']);
});

test('chain: button and code steps switch the board; a failed step brings relays and buttons back', async (t) => {
  const s = await app(t);
  await s.saveButtons([
    btn('go', [button(0, true), code(5, true)]),
    btn('fail', [button(1, true), pin('k', 0, 9, true), code(7, true)]),
    btn('old', [button(0, true, 1)]),
  ]);
  assert.strictEqual((await s.run('go')).state, 'done');
  assert.deepStrictEqual([s.sim.model.values[0], s.sim.model.active[0]], [0x505, 1]);
  // relay 9 displaces relay 8 and with it button 0; code 7 is not set up: rejected -> rollback
  const r = await s.run('fail');
  assert.strictEqual(r.state, 'failed');
  assert.match(r.reason, /did not apply s\/0\/39\/1 .*virtual buttons on: 1/);
  assert.deepStrictEqual([s.sim.model.values[0], s.sim.model.active[0]], [0x505, 1], 'as before the chain');
  assert.deepStrictEqual(r.warnings.filter((w) => /rollback/.test(w)), []);
  assert.match((await s.run('old')).reason, /K has no virtual buttons on bank 1/);
  assert.strictEqual(s.sim.received.some((x) => x.text === 's/1/16/1'), false, 'nothing sent');
});

test('snapshot: stores the virtual buttons and restores them; an old one without them still loads', async (t) => {
  const s = await app(t);
  const { model } = s.sim;
  s.sim.setKey(0, 16, true);
  s.sim.setKey(0, 34, true);
  s.sim.setBank(1, 6);
  const values = async () => (await s.admin.call('GET', '/api/devices')).data[0].status;
  for (const end = Date.now() + 3000; (await values()).values[1] !== 6;) assert.ok(Date.now() < end);
  assert.strictEqual((await s.admin.call('POST', '/api/snapshots', { name: 'a', devices: ['k'] })).status < 300, true);
  const doc = (await s.admin.call('GET', '/api/snapshots/a')).data;
  assert.deepStrictEqual(doc.devices[0].buttons, [1, null]);
  // another button with a relay that must go: buttons and value come back
  s.sim.setKey(0, 16, false);
  s.sim.setKey(0, 18, true);
  for (const end = Date.now() + 3000; (await values()).buttons[0] !== 4;) assert.ok(Date.now() < end);
  const { data: preview } = await s.admin.call('GET', '/api/snapshots/a/preview');
  assert.deepStrictEqual(preview.devices[0].banks[0], { bank: 0, stored: 0x502, now: 0x1002, buttons: 1, buttonsNow: 4, changed: true });
  assert.strictEqual((await s.finished((await s.admin.call('POST', '/api/snapshots/a/load', {})).data)).state, 'done');
  assert.deepStrictEqual([model.values, model.active], [[0x502, 6], [1, 0]]);
  // saved by an older SSA²: same relays, no virtual buttons
  const { buttons: _b, ...bare } = { ...doc.devices[0], banks: [0x102, 6] };
  const file = { ...doc, devices: [bare] };
  const old = await s.admin.call('POST', '/api/snapshot-file/load', { file });
  assert.strictEqual((await s.finished(old.data)).state, 'done');
  assert.deepStrictEqual([model.values[0], model.active[0]], [0x102, 0]);
});

test('bank view: button and code clicks, checked limits, names of the keys', async (t) => {
  const s = await app(t);
  const click = (body) => s.admin.call('POST', '/api/devices/k/switch', body);
  assert.deepStrictEqual((await click({ bank: 0, button: 1, on: true })).data.status.buttons, [2, null]);
  assert.strictEqual((await click({ bank: 0, group: 0, code: 2, on: true })).data.status.values[0], 0xc02);
  assert.strictEqual((await click({ bank: 0, group: 0, code: 2, on: false })).data.status.values[0], 0xc00);
  const held = await click({ bank: 0, pin: 10, on: false });
  assert.deepStrictEqual([held.status, held.data.code], [409, 'not-applied']);
  assert.match(held.data.error, /virtual buttons on: 1/, 'the reason, not "internal error"');
  assert.strictEqual((await click({ bank: 0, button: 16, on: true })).status, 400);
  assert.strictEqual((await click({ bank: 0, code: 2, on: true })).status, 400, 'group is missing');
  assert.strictEqual((await click({ bank: 0, button: 1 })).status, 400);
  const exec = async (query) => (await fetch(`${s.base}/execute?device=k&bank=0&${query}`)).status;
  assert.strictEqual(await exec('button=2&on=1'), 200);
  assert.strictEqual(await exec('group=0&code=5&on=1'), 200);
  assert.deepStrictEqual([s.sim.model.values[0], s.sim.model.active[0]], [0x1c05, 6]);
  assert.strictEqual(await exec('code=5&on=1'), 400);
  const { labels } = (await s.admin.call('GET', '/api/devices/k/labels')).data;
  assert.deepStrictEqual([labels.virtual[0][1].label[0], labels.bcd[0][0].codes[2]], ['Beverage', [5, 'Vertical', '']]);
});

test('test run: virtual button on a bank without any, BCD code on firmware before API 1.1', async (t) => {
  const s = await app(t, { apiVersion: '1.0' });
  await s.saveButtons([btn('c', [code(5, true)]), btn('v', [button(0, true, 1)])]);
  const dry = async (id) => JSON.stringify((await s.finished((await s.admin.call('POST', `/api/buttons/${id}/test`, {})).data)).steps);
  assert.match(await dry('c'), /K does not know BCD codes \(API 1\.0, needs 1\.1\)/);
  assert.match(await dry('v'), /K has no virtual buttons on bank 1/);
  // bank view and /execute: refused before anything is sent; "off" would look confirmed because the code is not on
  for (const body of [{ bank: 0, group: 0, code: 5, on: false }, { bank: 1, button: 0, on: true }]) {
    const r = await s.admin.call('POST', '/api/devices/k/switch', body);
    assert.strictEqual(r.status, 409, JSON.stringify(r.data));
    assert.match(r.data.error, /does not know BCD codes|has no virtual buttons/);
  }
  assert.deepStrictEqual(s.sim.received.filter((x) => /^s\/|^\/set/.test(x.text || '')), []);
});

test('forecast: lit and gray with virtual buttons and BCD codes', () => {
  const h = guardHarness([dev('k', { txSource: 'none' })]);
  const f = new ChainForecast({ devices: h.registry, guard: h.guard });
  const set = (value, buttons, api = '1.1') => {
    h.conns.k.status = { values: [value, 0], locked: false, ...(buttons === null ? {} : { buttons: [buttons, null] }) };
    h.conns.k.apiVersion = api;
  };
  set(0x505, 1);
  assert.strictEqual(f.active([button(0, true), code(5, true)]), true);
  assert.strictEqual(f.active([button(1, true)]), false);
  assert.strictEqual(f.active([button(1, false)]), true);
  assert.strictEqual(f.active([code(5, false)]), false);
  assert.strictEqual(f.active([code(1, false)]), true, 'another code is on');
  assert.strictEqual(f.active([button(0, true), bankStep('k', 0, 0)]), false);
  assert.strictEqual(f.active([{ ...button(1, true), ignoreState: true }, code(5, true)]), true);
  set(0x500, 1);
  assert.strictEqual(f.active([bankStep('k', 0, 0), button(0, true)]), true, 'the button sets relays after the bank step');
  set(0, 0);
  assert.strictEqual(f.active([button(0, true), bankStep('k', 0, 0)]), true, 'bank value 0 switches the buttons off');
  assert.strictEqual(f.active([button(0, true, 1)]), false, 'no buttons on bank 1');

  const check = (p, on) => ({ type: 'sub', delayMs: 0, checks: [{ source: { kind: 'dc3', deviceId: 'k', bank: 0 }, mode: 'once', timeoutMs: 100, conditions: [{ kind: 'pin', pin: p, on }] }] });
  assert.match(f.blocker([check(2, true)]).text, /pin 2 is off/);
  assert.strictEqual(f.blocker([code(5, true), check(2, true)]), null);
  assert.match(f.blocker([code(5, true), check(1, true)]).text, /pin 1 is off/, 'the code is known relay by relay');
  assert.match(f.blocker([code(5, true), check(6, true)]).text, /pin 6 is off/, 'other relays do not change');
  assert.strictEqual(f.blocker([button(0, true), check(6, true)]), null, 'which relays a button switches is not known here');
  assert.match(f.blocker([button(0, false), check(6, true)]).text, /pin 6 is off/, 'switching off never sets a relay');
  assert.match(f.blocker([button(0, true, 1)]).text, /no virtual buttons on bank 1/);
  set(0, 0, '1.0');
  assert.match(f.blocker([code(5, true)]).text, /does not know BCD codes/);
  set(0, 0, null);
  assert.match(f.blocker([code(5, true)]).text, /API before 1\.0/);
});

test('a relay that a virtual button holds: the refusal names the button', async (t) => {
  const b = await board(t);
  const c = b.connect(b.device);
  c.start();
  t.after(() => c.close());
  await until(() => c.linked && c.status);
  await c.switch(buttonCommand(0, 0, true));
  await assert.rejects(c.switch(pinCommand(0, 8, false)), /bank 0 is 1280\); virtual buttons on: 0, their relays cannot go off alone/);
  await assert.rejects(c.switch(bankCommand(0, 1)), /virtual buttons on: 0/);
});
