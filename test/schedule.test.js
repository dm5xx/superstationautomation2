'use strict';
// Time control (user decisions 2027-01-01): when a schedule is due, pressing, missed times, countdowns, rights, references.
const test = require('node:test');
const assert = require('node:assert');
const ScheduleTimes = require('../src/core/shared/ScheduleTimes');
const { Scheduler, LATE_MS } = require('../src/core/exec/Scheduler');
const { ConfigValidator } = require('../src/core/model/ConfigValidator');
const { configMigrations } = require('../src/core/model/Migrations');
const Dashboards = require('../src/core/shared/Dashboards');
const { appHarness, engineHarness, btn, bankStep, dev } = require('./harness');
const { fakeClock, fakeTimer, flush, validConfig, client } = require('./fixtures');

const ALL = [0, 1, 2, 3, 4, 5, 6];
const plan = (extra = {}) => ({ id: 's1', name: 'Club', enabled: true, buttonId: 'b1', kind: 'weekly', utc: true, time: '18:00', days: ALL, date: '', event: 'set', offsetMin: 0, ...extra });
const utc = (text) => Date.parse(`${text}Z`);
const iso = (ms) => (ms === null ? null : new Date(ms).toISOString().slice(0, 16));

// ---------- due times
test('weekly in UTC: the next chosen day, never the same minute again', () => {
  const s = plan({ days: [3] }); // Wednesday
  assert.strictEqual(iso(ScheduleTimes.next(s, utc('2027-01-01T12:00'))), '2027-01-06T18:00');
  assert.strictEqual(iso(ScheduleTimes.next(s, utc('2027-01-06T17:59'))), '2027-01-06T18:00');
  assert.strictEqual(iso(ScheduleTimes.next(s, utc('2027-01-06T18:00'))), '2027-01-13T18:00');
  assert.strictEqual(iso(ScheduleTimes.next(plan(), utc('2027-12-31T20:00'))), '2028-01-01T18:00');
  assert.strictEqual(ScheduleTimes.next(plan({ days: [] }), 0), null);
});

test('once: due one time', () => {
  const s = plan({ kind: 'once', date: '2027-10-30', time: '00:00' });
  assert.strictEqual(iso(ScheduleTimes.next(s, utc('2027-01-01T00:00'))), '2027-10-30T00:00');
  assert.strictEqual(ScheduleTimes.next(s, utc('2027-10-30T00:00')), null);
});

test('local time follows daylight saving: the clock on the wall counts, each day once', () => {
  const zone = process.env.TZ;
  process.env.TZ = 'Europe/Berlin';
  try {
    const s = plan({ utc: false, time: '18:00' });
    assert.strictEqual(iso(ScheduleTimes.next(s, utc('2027-03-27T10:00'))), '2027-03-27T17:00');
    assert.strictEqual(iso(ScheduleTimes.next(s, utc('2027-03-28T10:00'))), '2027-03-28T16:00');
    const night = plan({ utc: false, time: '02:30' });
    const times = [];
    for (let t = utc('2027-10-30T12:00'); times.length < 2;) { t = ScheduleTimes.next(night, t); times.push(iso(t)); }
    assert.deepStrictEqual(times, ['2027-10-31T00:30', '2027-11-01T01:30'], '02:30 exists twice, it counts once');
    assert.strictEqual(iso(ScheduleTimes.next(night, utc('2027-03-27T12:00'))), '2027-03-28T01:30', '02:30 does not exist: an hour later on the wall');
    assert.strictEqual(iso(ScheduleTimes.next(plan({ utc: false, time: '00:30', days: [1] }), utc('2027-06-06T10:00'))), '2027-06-06T22:30', 'the local Monday');
  } finally {
    if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
  }
});

test('sun: known times within 3 minutes, offset, polar day, locator', () => {
  const near = (got, want) => assert.ok(Math.abs(got - utc(want)) <= 3 * 60000, `${iso(got)} instead of ${want}`);
  const s = (event, offsetMin = 0) => plan({ kind: 'sun', event, offsetMin });
  near(ScheduleTimes.next(s('rise'), utc('2024-06-21T00:00'), 'JO62qm'), '2024-06-21T02:43'); // Berlin
  near(ScheduleTimes.next(s('set'), utc('2024-06-21T00:00'), 'JO62qm'), '2024-06-21T19:33');
  near(ScheduleTimes.next(s('set', -15), utc('2024-06-21T00:00'), 'JO62qm'), '2024-06-21T19:18');
  near(ScheduleTimes.next(s('rise'), utc('2024-12-21T00:00'), 'FN20xr'), '2024-12-21T12:17'); // New York
  const first = ScheduleTimes.next(s('set'), utc('2024-06-21T00:00'), 'JO62');
  const second = ScheduleTimes.next(s('set'), first, 'JO62');
  assert.ok(second - first > 23.9 * 3600000 && second - first < 24.1 * 3600000, 'once a day');
  assert.ok(ScheduleTimes.next(s('set'), utc('2024-06-10T00:00'), 'JP99') > utc('2024-07-10T00:00'), 'midnight sun: the next real sunset');
  assert.strictEqual(ScheduleTimes.next(s('set'), 0, ''), null);
  assert.strictEqual(ScheduleTimes.position('ZZ99'), null);
  const berlin = ScheduleTimes.position('JO62qm');
  assert.ok(Math.abs(berlin.lat - 52.52) < 0.05 && Math.abs(berlin.lon - 13.375) < 0.05);
});

test('texts', () => {
  assert.strictEqual(ScheduleTimes.text(plan()), '18:00 UTC, every day');
  assert.strictEqual(ScheduleTimes.text(plan({ utc: false, days: [0, 3] })), '18:00 local time, Wed, Sun');
  assert.strictEqual(ScheduleTimes.text(plan({ kind: 'sun', offsetMin: -15 })), '15 min before sunset, every day');
  assert.strictEqual(ScheduleTimes.text(plan({ kind: 'sun', event: 'rise' })), 'at sunrise, every day');
  assert.strictEqual(ScheduleTimes.text(plan({ kind: 'once', date: '2027-10-30' })), '2027-10-30 18:00 UTC, once');
});

// ---------- configuration
test('config: schedules are checked; version 10 gets an empty list', () => {
  const issues = (s, locator = '') => {
    const c = validConfig();
    c.schedules = [{ ...plan({ buttonId: 'b20' }), ...s }];
    c.settings.locator = locator;
    return new ConfigValidator().validate(c).map((i) => i.path);
  };
  assert.deepStrictEqual(issues({}), []);
  assert.deepStrictEqual(issues({ kind: 'once', date: '2027-02-28', days: [] }), []);
  assert.deepStrictEqual(issues({ kind: 'sun' }, 'JO62'), []);
  assert.deepStrictEqual(issues({ kind: 'sun' }), ['schedules[0].event'], 'the sun needs a locator');
  assert.deepStrictEqual(issues({}, 'XX'), ['settings.locator']);
  assert.deepStrictEqual(issues({ buttonId: 'gone' }), ['schedules[0].buttonId']);
  assert.deepStrictEqual(issues({ kind: 'once', date: '2027-02-30' }), ['schedules[0].date']);
  for (const [bad, path] of [[{ time: '24:00' }, 'time'], [{ days: [] }, 'days'], [{ days: [1, 1] }, 'days'], [{ days: [7] }, 'days'], [{ offsetMin: 999 }, 'offsetMin'], [{ utc: 1 }, 'utc']]) assert.deepStrictEqual(issues(bad), [`schedules[0].${path}`]);
  const old = validConfig();
  old.schemaVersion = 10;
  delete old.schedules;
  delete old.settings.locator;
  const { doc } = configMigrations.run(old);
  assert.deepStrictEqual([doc.schedules, doc.settings.locator], [[], '']);
  assert.deepStrictEqual(new ConfigValidator().validate(doc), []);
});

test('a button of a schedule is in use', () => {
  const c = validConfig();
  c.schedules = [plan({ buttonId: 'b20' })];
  assert.ok(Dashboards.usersOf(c, ['b20']).includes('schedule "Club"'));
});

// ---------- scheduler
async function schedulerHarness(t, { now = '2027-01-01T12:00', schedules = [plan()], stored = null } = {}) {
  const clock = fakeClock(utc(now));
  const timer = fakeTimer(clock);
  let cfg = { schedules, buttons: [{ id: 'b1', title: '40 m' }, { id: 'b2', title: '20 m' }], settings: { locator: '' } };
  const listeners = new Set();
  const h = { clock, timer, fired: [], log: [], warnings: [], docs: [], refuse: null, seq: 0 };
  h.make = (doc) => new Scheduler({
    config: {
      get: () => structuredClone(cfg), onChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
      update: async (fn) => { const next = structuredClone(cfg); if (fn(next) !== false) h.change(() => next); },
    },
    engine: {
      fire: (id, o) => { if (h.refuse) throw h.refuse; h.fired.push([iso(clock.now()), id, o.user, o.source]); return { id }; },
      whenDone: async () => 'done', devicesOf: () => new Set(['dev']),
    },
    store: { read: async () => doc, write: async (_f, d) => { h.docs.push(structuredClone(d)); } },
    random: { token: () => `c${h.seq++}` }, timer, clock, log: { append: async (e) => { h.log.push(e); } },
  });
  h.change = (fn) => { cfg = fn(structuredClone(cfg)) || cfg; for (const l of listeners) l(structuredClone(cfg)); };
  h.run = async (doc) => {
    const s = h.make(doc);
    s.on('warning', (w) => h.warnings.push(w));
    t.after(() => s.close());
    await s.start();
    return s;
  };
  h.s = await h.run(stored);
  return h;
}
const HOUR = 3600000;

test('presses the button at the time, once a day, and not when switched off', async (t) => {
  const h = await schedulerHarness(t);
  assert.strictEqual(iso(h.s.state().schedules[0].next), '2027-01-01T18:00');
  await h.timer.advance(6 * HOUR - 1000);
  assert.deepStrictEqual(h.fired, []);
  await h.timer.advance(1000);
  assert.deepStrictEqual(h.fired, [['2027-01-01T18:00', 'b1', 'Club', 'schedule']]);
  await h.timer.advance(24 * HOUR);
  assert.strictEqual(h.fired.length, 2);
  await h.s.setEnabled('s1', false, { user: 'op' });
  assert.strictEqual(h.s.state().schedules[0].next, null);
  await h.timer.advance(48 * HOUR);
  assert.strictEqual(h.fired.length, 2);
  await h.s.setEnabled('s1', true, { user: 'op' });
  assert.strictEqual(h.fired.length, 2, 'switched on again: nothing is made up for');
  await assert.rejects(h.s.setEnabled('x', true, { user: 'op' }), /does not exist/);
  assert.deepStrictEqual(h.warnings, []);
});

test('SSA² was off: left out, reported once, the next day is normal', async (t) => {
  const h = await schedulerHarness(t, { stored: { schemaVersion: 1, at: utc('2026-12-29T17:00'), countdowns: [{ id: 'x', buttonId: 'b2', at: utc('2027-01-01T11:59') + 59000, user: 'op' }] } });
  assert.deepStrictEqual(h.fired, [], 'also not what was due a second ago');
  assert.strictEqual(h.log.filter((e) => e.event === 'schedule-missed').length, 2);
  assert.match(h.log[0].reason, /"40 m" was due at 2026-12-31 18:00 UTC; SSA² was not running/);
  assert.strictEqual(iso(h.s.state().schedules[0].missed.at), '2026-12-31T18:00');
  assert.deepStrictEqual(h.s.state().countdowns, []);
  await flush();
  await h.s.close();
  h.s = await h.run(h.docs.at(-1)); // the notes stay over the next restart, also the one of the countdown
  assert.strictEqual(iso(h.s.state().schedules[0].missed.at), '2026-12-31T18:00');
  assert.deepStrictEqual(h.s.state().missedCountdowns.map((m) => [m.id, m.buttonId, m.reason]), [['x', 'b2', 'SSA² was not running then']]);
  h.s.cancelCountdown('x', { user: 'op' });
  assert.deepStrictEqual(h.s.state().missedCountdowns, []);
  await h.timer.advance(6 * HOUR);
  assert.strictEqual(h.fired.length, 1);
  assert.strictEqual(h.s.state().schedules[0].missed, null);
});

test('a restart right after the press does not press again; a countdown goes on over a restart', async (t) => {
  const h = await schedulerHarness(t);
  h.s.startCountdown('b2', 400, { user: 'op' });
  await h.timer.advance(6 * HOUR);
  assert.strictEqual(h.fired.length, 1);
  await h.s.close();
  const again = await h.run(h.docs.at(-1));
  assert.strictEqual(h.fired.length, 1);
  assert.deepStrictEqual(h.warnings, []);
  assert.strictEqual(again.state().countdowns.length, 1);
  await h.timer.advance(40 * 60000);
  assert.deepStrictEqual(h.fired.at(-1).slice(1, 3), ['b2', 'Countdown']);
});

test('the computer slept or its clock was set: late ones are missed, nothing is pressed twice', async (t) => {
  const h = await schedulerHarness(t, { now: '2027-01-01T17:59' });
  h.clock.advance(60000 + LATE_MS + 1); // asleep: no timer ran
  await h.timer.advance(30000);
  assert.deepStrictEqual(h.fired, []);
  assert.strictEqual(h.warnings.length, 1);
  await h.timer.advance(24 * HOUR - 5 * 60000);
  assert.strictEqual(h.fired.length, 0);
  await h.timer.advance(5 * 60000);
  assert.strictEqual(h.fired.length, 1);
  h.clock.advance(-30000); // a small correction back over the due time
  await h.timer.advance(120000);
  assert.strictEqual(h.fired.length, 1, 'not twice');
  h.clock.advance(-5 * 60000); // set back by more than the tolerance
  for (let i = 0; i < 20; i++) await h.timer.advance(30000);
  assert.strictEqual(h.fired.length, 1, 'not twice');
  await h.s.close();
  h.clock.t = utc('2027-01-02T17:59') + 40000; // restart with a clock that is 20 s behind the press
  h.s = await h.run(h.docs.at(-1));
  await h.timer.advance(60000);
  assert.strictEqual(h.fired.length, 1, 'not twice');
});

test('maintenance at the due time: pressed when it ends within a minute, else missed', async (t) => {
  const h = await schedulerHarness(t, { now: '2027-01-01T17:59' });
  h.refuse = Object.assign(new Error('restore is in progress'), { code: 'maintenance' });
  await h.timer.advance(90000);
  assert.deepStrictEqual(h.warnings, []);
  h.refuse = null;
  await h.timer.advance(5000);
  assert.strictEqual(h.fired.length, 1);
  h.refuse = Object.assign(new Error('restore is in progress'), { code: 'maintenance' });
  await h.timer.advance(24 * HOUR + LATE_MS);
  assert.strictEqual(h.fired.length, 1);
  assert.match(h.warnings[0], /missed.*restore is in progress/);
  assert.match(h.s.state().schedules[0].missed.reason, /restore/);
});

test('countdown: one per button, limits, cancel, gone with its button; a refusal is reported', async (t) => {
  const h = await schedulerHarness(t, { schedules: [] });
  h.s.startCountdown('b1', 30, { user: 'op' });
  const c = h.s.startCountdown('b1', 10, { user: 'op' });
  assert.deepStrictEqual(h.s.state().countdowns.map((x) => iso(x.at)), ['2027-01-01T12:10']);
  for (const bad of [0, 1441, 1.5, '5', undefined]) assert.throws(() => h.s.startCountdown('b1', bad, { user: 'op' }), (e) => e.name === 'ValidationError');
  assert.throws(() => h.s.startCountdown('zz', 5, { user: 'op' }), /does not exist/);
  h.s.cancelCountdown(c.id, { user: 'op' });
  assert.throws(() => h.s.cancelCountdown(c.id, { user: 'op' }), /ended already/);
  h.s.startCountdown('b2', 5, { user: 'op' });
  h.change((x) => ({ ...x, buttons: x.buttons.slice(0, 1) }));
  assert.deepStrictEqual(h.s.state().countdowns, []);
  h.s.startCountdown('b1', 5, { user: 'op' });
  h.refuse = new Error('restore is in progress');
  await h.timer.advance(5 * 60000);
  assert.match(h.warnings[0], /could not press "40 m": restore/);
  assert.deepStrictEqual(h.fired, []);
});

// ---------- with the real engine
async function pressHarness(t, buttons, schedules, devices) {
  const e = engineHarness(devices, buttons);
  e.cfg.schedules = schedules;
  const warnings = [];
  const s = new Scheduler({
    config: { get: () => e.cfg, onChange: () => () => {} }, engine: e.engine, store: { read: async () => null, write: async () => {} },
    random: { token: () => 'c1' }, timer: e.timer, clock: e.clock, log: { append: async () => {} },
  });
  s.on('warning', (w) => warnings.push(w));
  t.after(() => s.close());
  await s.start();
  return { ...e, s, warnings };
}

test('two entries at the same time for the same device: one after the other, both are pressed', async (t) => {
  const h = await pressHarness(t, [btn('b1', [bankStep('ant', 0, 1)]), btn('b2', [bankStep('ant', 1, 4)])], [plan(), plan({ id: 's2', buttonId: 'b2' })], [dev('ant', { banks: 2, txSource: 'none' })]);
  await h.timer.advance(ScheduleTimes.next(plan(), h.clock.now()) - h.clock.now() + 5000);
  assert.deepStrictEqual(h.conns.ant.sent, ['S/0/1', 'S/1/4']);
  assert.deepStrictEqual(h.engine.runs().map((r) => r.state), ['done', 'done']);
});

test('the device is not connected: given up after a minute, never pressed later, the next planned time is normal', async (t) => {
  const h = await pressHarness(t, [btn('b1', [bankStep('ant', 0, 1)])], [plan()], [dev('ant', { banks: 1, txSource: 'ptt' })]);
  h.conns.ant.setLink(false);
  const wait = ScheduleTimes.next(plan(), h.clock.now()) - h.clock.now();
  await h.timer.advance(wait + LATE_MS - 1000);
  assert.deepStrictEqual(h.warnings, []);
  await h.timer.advance(2000);
  assert.match(h.warnings[0], /missed.*not connected/);
  h.conns.ant.setLink(true);
  await h.timer.advance(HOUR);
  assert.deepStrictEqual(h.conns.ant.sent, []);
  await h.timer.advance(23 * HOUR);
  assert.deepStrictEqual(h.conns.ant.sent, ['S/0/1']);
  assert.strictEqual(h.s.state().schedules[0].missed, null);
});

// ---------- whole SSA²
test('API: admins write schedules, operators switch them and start countdowns; a countdown runs the chain', async (t) => {
  const { app, base, admin } = await appHarness(t);
  const cfg = structuredClone(app.config.get());
  cfg.devices = [dev('ant', { banks: 1, txSource: 'none' })];
  cfg.buttons = [btn('b1', [bankStep('ant', 0, 1)])];
  cfg.schedules = [plan()];
  const put = async (c) => admin.call('PUT', '/api/config', { revision: app.config.revision, config: c });
  assert.strictEqual((await put(cfg)).status, 200);
  await admin.call('POST', '/api/users', { name: 'op', password: 'geheim123', role: 'operator' });
  const op = client(base);
  await op.call('POST', '/api/auth/login', { name: 'op', password: 'geheim123' });
  assert.strictEqual((await op.call('PUT', '/api/config', { revision: app.config.revision, config: cfg })).status, 403);
  assert.strictEqual((await op.call('PUT', '/api/schedules/s1/enabled', { enabled: false })).status, 200);
  assert.strictEqual(app.config.get().schedules[0].enabled, false);
  assert.strictEqual((await op.call('PUT', '/api/schedules/s1/enabled', { enabled: 1 })).status, 400);
  assert.strictEqual((await op.call('PUT', '/api/schedules/nope/enabled', { enabled: true })).status, 404);
  const c = await op.call('POST', '/api/countdowns', { buttonId: 'b1', minutes: 5 });
  assert.strictEqual(c.status, 200);
  const state = (await op.call('GET', '/api/schedules')).data;
  assert.deepStrictEqual(state.countdowns.map((x) => [x.buttonId, x.user]), [['b1', 'op']]);
  assert.strictEqual(typeof state.zone, 'string');
  assert.strictEqual((await op.call('DELETE', `/api/countdowns/${c.data.id}`)).status, 200);
  assert.strictEqual((await op.call('DELETE', `/api/countdowns/${c.data.id}`)).status, 404);
  assert.strictEqual((await client(base).call('GET', '/api/schedules')).status, 401);
  const gone = app.config.get();
  gone.buttons = [];
  assert.strictEqual((await put(gone)).status, 400, 'a button of a schedule cannot be deleted');
  await admin.call('POST', '/api/reset', { area: 'chains', password: 'geheim123' });
  await flush();
});
