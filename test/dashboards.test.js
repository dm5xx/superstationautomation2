'use strict';
// Custom dashboards (user decisions 2026-12-30): copy with own buttons, delete, start dashboard of a user, one dashboard as a file.
const test = require('node:test');
const assert = require('node:assert');
const D = require('../src/core/shared/Dashboards');
const { ConfigValidator } = require('../src/core/model/ConfigValidator');
const { configMigrations, usersMigrations } = require('../src/core/model/Migrations');
const { validConfig, listenerRule, client } = require('./fixtures');
const { appHarness, btn, pin } = require('./harness');

const valid = (c) => assert.deepStrictEqual(new ConfigValidator().validate(c), []);

/** Two dashboards: Main (group Bands: b20; ungrouped: loose) and Contest (group Bands: c20 with the same title). */
function twoDashboards() {
  const c = validConfig();
  c.dashboards.push({ id: 'contest', name: 'Contest' });
  c.buttons.push({ ...btn('loose', [pin('wt32', 0, 1, true)]), title: 'Loose' }, { ...btn('c20', [pin('remotius', 0, 3, true)]), title: '20 m' });
  c.groups.push({ id: 'cb', dashboardId: 'contest', name: 'Bands', collapsed: true, buttonIds: ['c20'] });
  valid(c);
  return c;
}

const save = async (h, cfg) => {
  const r = await h.admin.call('PUT', '/api/config', { revision: h.app.config.revision, config: cfg });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
};

test('sections: own groups; buttons without a group only on the first dashboard', () => {
  const c = twoDashboards();
  const view = (id) => D.sections(c, id).map((s) => [s.name, s.buttons.map((b) => b.id)]);
  assert.deepStrictEqual(view('main'), [['Bänder', ['b20']], ['Other', ['loose']]]);
  assert.deepStrictEqual(view('contest'), [['Bands', ['c20']]]);
  c.groups = [];
  assert.deepStrictEqual(view('main'), [['Buttons', ['b20', 'loose', 'c20']]]);
  assert.deepStrictEqual(view('contest'), []);
});

test('pick: the first id that exists, else the first dashboard', () => {
  const c = twoDashboards();
  assert.strictEqual(D.pick(c, null, 'gone', 'contest', 'main').id, 'contest');
  assert.strictEqual(D.pick(c, undefined, 'gone').id, 'main');
});

test('copy: own buttons with new ids, same titles, "Other" becomes a group; the original and its rules do not change', () => {
  const c = twoDashboards();
  const before = structuredClone(c);
  const id = D.copy(c, 'main', ' Field Day ');
  valid(c);
  assert.strictEqual(id, 'field-day');
  assert.deepStrictEqual(c.dashboards.at(-1), { id, name: 'Field Day' });
  const own = D.buttonsOf(c, id);
  assert.deepStrictEqual(own.map((b) => b.title), ['20 m', 'Loose']);
  assert.ok(own.every((b) => !before.buttons.some((x) => x.id === b.id)));
  assert.deepStrictEqual(own[0].steps, before.buttons[0].steps);
  own[0].steps[0].delayMs = 777;
  assert.deepStrictEqual(c.buttons.slice(0, 3), before.buttons, 'a change in the copy does not reach the original');
  assert.deepStrictEqual(c.rules, before.rules);
  assert.deepStrictEqual(D.sections(c, id).map((s) => s.name), ['Bänder', 'Other']);
  assert.throws(() => D.copy(c, 'main', 'CONTEST'), /already a dashboard/);
  assert.throws(() => D.copy(c, 'main', '  '), /Enter a name/);
  assert.throws(() => D.copy(c, 'gone', 'x'), /deleted meanwhile/);
});

test('remove: with or without its buttons; refused for buttons in use and for the last dashboard', () => {
  let c = twoDashboards();
  D.remove(c, 'contest');
  valid(c);
  assert.deepStrictEqual(c.buttons.map((b) => b.id), ['b20', 'loose']);
  assert.throws(() => D.remove(c, 'main'), /last dashboard/);
  c = twoDashboards();
  c.devices[1].offlineButtonId = 'c20';
  assert.throws(() => D.remove(c, 'contest'), /used by: device WT32/);
  D.remove(c, 'contest', { keepButtons: true });
  valid(c);
  assert.deepStrictEqual(D.sections(c, 'main').at(-1).buttons.map((b) => b.id), ['loose', 'c20']);
  c = twoDashboards();
  assert.throws(() => D.remove(c, 'main'), /rule "20 m"/);
  c.rules = [];
  for (const d of c.devices) Object.assign(d, { offlineButtonId: null, onlineButtonId: null });
  D.remove(c, 'main');
  valid(c);
  assert.deepStrictEqual(c.buttons.map((b) => b.id), ['c20'], 'the first dashboard takes its buttons without a group along');
});

test('labels: the group only when it is needed to tell buttons apart', () => {
  const c = twoDashboards();
  const label = (id) => D.buttonLabel(c, c.buttons.find((b) => b.id === id));
  assert.deepStrictEqual(['b20', 'c20', 'loose'].map(label), ['20 m (Main › Bänder)', '20 m (Contest › Bands)', 'Loose']);
  c.groups[1].buttonIds = [];
  assert.strictEqual(label('c20'), '20 m (no group)');
  assert.strictEqual(D.groupLabel(validConfig(), validConfig().groups[0]), 'Bänder');
});

test('validator: at least one dashboard, groups on an existing one; migrations of config and users', () => {
  const paths = (c) => new ConfigValidator().validate(c).map((i) => i.path);
  assert.deepStrictEqual(paths({ ...validConfig(), dashboards: [], groups: [] }), ['dashboards']);
  const c = validConfig();
  c.groups[0].dashboardId = 'gone';
  c.dashboards.push({ id: 'main', name: '' });
  assert.deepStrictEqual(paths(c).sort(), ['dashboards[1].id', 'dashboards[1].name', 'groups[0].dashboardId']);
  assert.deepStrictEqual(paths({ ...validConfig(), settings: { ...validConfig().settings, stationRules: 'x'.repeat(20001) } }), ['settings.stationRules']);
  const { doc } = configMigrations.run({ schemaVersion: 9, groups: [{ id: 'g', name: 'G', collapsed: false, buttonIds: [] }], settings: { updateCheck: true } });
  assert.deepStrictEqual(doc.dashboards, [{ id: 'main', name: 'Main' }]);
  assert.strictEqual(doc.groups[0].dashboardId, 'main');
  assert.strictEqual(doc.settings.stationRules, '');
  assert.strictEqual(usersMigrations.run({ schemaVersion: 1, users: [{ name: 'a' }] }).doc.users[0].dashboardId, null);
});

test('start dashboard: set by the admin, told at the login, only an existing one', async (t) => {
  const h = await appHarness(t);
  await save(h, twoDashboards());
  await h.admin.call('POST', '/api/users', { name: 'op', password: 'bediener1', role: 'operator' });
  let r = await h.admin.call('PUT', '/api/users/op', { dashboardId: 'contest' });
  assert.deepStrictEqual([r.status, r.data.dashboardId], [200, 'contest']);
  r = await h.admin.call('PUT', '/api/users/op', { dashboardId: 'gone' });
  assert.deepStrictEqual([r.status, r.data.error], [400, 'dashboard "gone" does not exist']);
  const op = client(h.base);
  r = await op.call('POST', '/api/auth/login', { name: 'op', password: 'bediener1' });
  assert.strictEqual(r.data.user.dashboardId, 'contest');
  assert.strictEqual((await op.call('GET', '/api/auth/state')).data.user.dashboardId, 'contest');
  assert.strictEqual((await op.call('PUT', '/api/users/op', { dashboardId: null })).status, 403);
  r = await h.admin.call('PUT', '/api/users/op', { dashboardId: null });
  assert.strictEqual(r.data.dashboardId, null);
  assert.strictEqual((await op.call('GET', '/api/auth/state')).status, 200, 'the session goes on');
});

test('a button of the same title: /execute and rules by title keep firing the original', async (t) => {
  const h = await appHarness(t);
  const c = twoDashboards();
  c.buttons[0].steps = [pin('wt32', 0, 5, true)];
  c.buttons[0].errorSteps = [];
  await save(h, c);
  assert.strictEqual(h.app.engine.fire('20 m', { user: 'x' }).buttonId, 'b20');
  assert.strictEqual(h.app.engine.fire('c20', { user: 'x' }).buttonId, 'c20');
});

test('one dashboard as a file: export, load as a copy, rules arrive switched off', async (t) => {
  const h = await appHarness(t);
  await save(h, twoDashboards());
  assert.strictEqual((await h.admin.call('GET', '/api/export/dashboard?id=gone')).status, 400);
  const r = await h.admin.call('GET', '/api/export/dashboard?id=main');
  assert.match(r.headers.get('content-disposition'), /ssa2-dashboard-Main-/);
  const file = r.data;
  assert.deepStrictEqual(file.groups.map((g) => [g.name, g.buttonIds]), [['Bänder', ['b20']], ['Other', ['loose']]]);
  assert.deepStrictEqual(file.rules.map((x) => x.id), ['r20', 'l20']);
  const p = (await h.admin.call('POST', '/api/import/preview', { file })).data;
  assert.deepStrictEqual(p.conflicts, [{ type: 'dashboard', name: 'Main', key: 'dashboard:main' }]);
  assert.deepStrictEqual([p.dropped, p.addresses], [[], []]);
  assert.deepStrictEqual([p.buttons, p.rules], [file.buttons, file.rules]);
  const mapping = { devices: { remotius: 'remotius', wt32: 'wt32' }, radios: { flex: 'flex' } };
  assert.strictEqual((await h.admin.call('POST', '/api/import', { file, mapping })).status, 400, 'rename or replace must be decided');
  const i = await h.admin.call('POST', '/api/import', { file, mapping, decisions: { 'dashboard:main': 'rename' } });
  assert.strictEqual(i.status, 200, JSON.stringify(i.data));
  assert.deepStrictEqual(i.data.added, ['Dashboard "Main (2)"', 'Rule "20 m" (switched off)', 'Rule "20 m run" (switched off)']);
  const cfg = h.app.config.get();
  assert.deepStrictEqual(cfg.rules.map((x) => x.enabled), [true, true, false, false]);
  assert.deepStrictEqual(D.buttonsOf(cfg, 'main-2').map((b) => b.title), ['20 m', 'Loose']);
  assert.strictEqual(cfg.rules[2].onButtonId, D.buttonsOf(cfg, 'main-2')[0].id);
});

test('replace a dashboard by a file: ids stay, missing buttons go unless they are in use, a changed rule is switched off', async (t) => {
  const h = await appHarness(t);
  const c = twoDashboards();
  c.devices[1].offlineButtonId = null;
  c.devices[1].onlineButtonId = 'loose';
  c.buttons.push({ ...btn('extra', [pin('wt32', 0, 2, true)]), title: 'Extra' });
  await save(h, c);
  const file = (await h.admin.call('GET', '/api/export/dashboard?id=main')).data;
  file.buttons = [{ ...file.buttons[0], alt: 'changed' }, { ...btn('c20', [pin('wt32', 1, 0, true)]), title: 'New' }]; // c20 is taken by Contest
  file.groups = [{ id: 'cb', name: 'All', collapsed: false, buttonIds: ['b20', 'c20'] }];
  file.rules = [file.rules[0], { ...file.rules[1], maxHz: 14200000 }, listenerRule('ghost', 1, 2, 'nobody')];
  const p = (await h.admin.call('POST', '/api/import/preview', { file })).data;
  assert.deepStrictEqual(p.dropped, ['Rule "ghost" dropped (its button does not exist here)']);
  assert.deepStrictEqual(p.ifReplaced, [
    'Button "Loose" is not in the file and loses its group (it stays because it is used by device WT32)',
    'Button "Extra" is not in the file and is deleted',
  ]);
  const r = await h.admin.call('POST', '/api/import', {
    file, mapping: { devices: { remotius: 'remotius', wt32: 'wt32' }, radios: { flex: 'flex' } }, decisions: { 'dashboard:main': 'replace' },
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.deepStrictEqual(r.data.replaced, ['Dashboard "Main"', 'Rule "20 m run" (switched off)']);
  assert.deepStrictEqual(r.data.dropped, ['Rule "ghost" dropped (its button does not exist here)']);
  const cfg = h.app.config.get();
  valid(cfg);
  assert.deepStrictEqual(D.sections(cfg, 'main').map((s) => [s.name, s.buttons.map((b) => b.title)]), [['All', ['20 m', 'New']], ['Other', ['Loose']]]);
  assert.strictEqual(cfg.buttons.find((b) => b.id === 'b20').alt, 'changed');
  assert.ok(!cfg.buttons.some((b) => b.title === 'Extra'));
  assert.deepStrictEqual(D.sections(cfg, 'contest'), D.sections(c, 'contest'), 'the other dashboard is untouched');
  assert.deepStrictEqual(cfg.rules.map((x) => [x.id, x.enabled, x.maxHz]), [['r20', true, 14350000], ['l20', false, 14200000]]);
});

test('all chains as a file with several dashboards and equal titles: replace and add keep them apart', async (t) => {
  const h = await appHarness(t);
  const c = twoDashboards();
  c.rules[0].onButtonId = 'c20';
  await save(h, c);
  const file = (await h.admin.call('GET', '/api/export/setup')).data;
  const mapping = { devices: { remotius: 'remotius', wt32: 'wt32' }, radios: { flex: 'flex' } };
  let r = await h.admin.call('POST', '/api/import', { file, mode: 'replace', mapping });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.deepStrictEqual(h.app.config.get(), c, 'the own file changes nothing, also not which of the two "20 m" a rule fires');
  const p = (await h.admin.call('POST', '/api/import/preview', { file })).data;
  assert.deepStrictEqual(p.conflicts.map((x) => x.key), ['button:20 m', 'button:loose', 'group:bänder', 'group:bands']);
  const all = (d) => Object.fromEntries(p.conflicts.map((x) => [x.key, d]));
  r = await h.admin.call('POST', '/api/import', { file, mapping, decisions: all('replace') });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.deepStrictEqual(h.app.config.get(), c);
  r = await h.admin.call('POST', '/api/import', { file, mapping, decisions: all('rename') });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.deepStrictEqual(h.app.config.get().groups.map((g) => [g.dashboardId, g.name]), [['main', 'Bänder'], ['contest', 'Bands'], ['main', 'Bänder (2)'], ['contest', 'Bands (2)']]);
});

const MAPPING = { devices: { remotius: 'remotius', wt32: 'wt32' }, radios: { flex: 'flex' } };

test('replace: a button that gets other steps and is pressed automatically is named before; a rule moved to another button leaves nothing behind', async (t) => {
  const h = await appHarness(t);
  const c = twoDashboards();
  c.rules = [{ ...c.rules[0], id: 'rx', name: 'Loose rule', enabled: true, onButtonId: 'loose', offButtonId: null }];
  for (const d of c.devices) Object.assign(d, { offlineButtonId: null, onlineButtonId: null });
  c.devices[1].offlineButtonId = 'b20';
  await save(h, c);
  const file = (await h.admin.call('GET', '/api/export/dashboard?id=main')).data;
  const preview = async () => (await h.admin.call('POST', '/api/import/preview', { file })).data;
  assert.deepStrictEqual((await preview()).ifReplaced, [], 'the own file changes nothing');
  file.buttons.find((b) => b.id === 'loose').steps[0].pin = 9;
  file.buttons.find((b) => b.id === 'b20').steps[0].delayMs += 1;
  assert.deepStrictEqual((await preview()).ifReplaced, [
    'Button "20 m" gets other steps and is pressed automatically by device WT32',
    'Button "Loose" gets other steps and is pressed automatically by rule "Loose rule"',
  ]);
  // the rule presses b20 now and "Loose" is not in the file any more
  file.buttons = file.buttons.filter((b) => b.id !== 'loose');
  file.groups = file.groups.map((g) => ({ ...g, buttonIds: g.buttonIds.filter((x) => x !== 'loose') })).filter((g) => g.buttonIds.length);
  file.rules[0].onButtonId = 'b20';
  assert.ok((await preview()).ifReplaced.includes('Button "Loose" is not in the file and is deleted'));
  const r = await h.admin.call('POST', '/api/import', { file, mapping: MAPPING, decisions: { 'dashboard:main': 'replace' } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  const cfg = h.app.config.get();
  assert.deepStrictEqual(cfg.rules.map((x) => [x.id, x.enabled, x.onButtonId]), [['rx', false, 'b20']]);
  assert.deepStrictEqual(cfg.buttons.map((b) => b.id), ['b20', 'c20']);
});

test('export takes the id before the name; a damaged file gets a list of mistakes, not a crash', async (t) => {
  const h = await appHarness(t);
  const c = twoDashboards();
  c.dashboards = [{ id: 'main', name: 'Contest' }, { id: 'contest', name: 'Other name' }];
  await save(h, c);
  const file = (await h.admin.call('GET', '/api/export/dashboard?id=contest')).data;
  assert.strictEqual(file.dashboards[0].name, 'Other name');
  for (const step of [
    { type: 'dc3', deviceId: 'wt32', action: 'off', bank: 0, delayMs: 0 },
    { ...pin('wt32', 0, 1, true), onlyIf: 'x' },
    { type: 'sub', delayMs: 0, checks: [{ source: { kind: 'ping', host: '10.0.0.1' }, conditions: 'x' }] },
  ]) {
    const r = await h.admin.call('POST', '/api/import/preview', { file: { ...file, buttons: [{ ...file.buttons[0], steps: [step] }] } });
    assert.strictEqual(r.status, 400, JSON.stringify(step));
    assert.match(r.data.issues[0].path, /^buttons\[0\]\.steps\[0\]/);
  }
  // devices of another station are no mistake: they are chosen in the dialog
  const other = await h.admin.call('POST', '/api/import/preview', { file: { ...file, buttons: [{ ...file.buttons[0], steps: [pin('elsewhere', 3, 1, true)] }] } });
  assert.strictEqual(other.status, 200, JSON.stringify(other.data));
  assert.deepStrictEqual(other.data.refs.devices.map((d) => [d.id, d.needBanks]), [['elsewhere', 4]]);
});
