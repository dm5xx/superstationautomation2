'use strict';
// Phase 10: export / import (mapping, conflicts, merge / replace), reset per area, clone between two instances,
// automatic backups API.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('../src/app/App');
const { CloneService } = require('../src/core/backup/CloneService');
const { refsOfButtons, remapButton } = require('../src/core/backup/TransferService');
const { validConfig, tempDir, client, fakeConnection, listenerRule } = require('./fixtures');

async function station(t, cfg = validConfig()) {
  const dir = tempDir(t);
  const app = await createApp({ dataDir: dir, log: () => {}, createConnection: (d) => fakeConnection(d) });
  t.after(() => app.close());
  const base = `http://127.0.0.1:${await app.listen(0)}`;
  const admin = client(base);
  await admin.call('POST', '/api/auth/setup', { name: 'admin', password: 'geheim123' });
  if (cfg) {
    const r = await admin.call('PUT', '/api/config', { revision: app.config.revision, config: cfg });
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  }
  return { app, dir, base, admin };
}

/** A second, different station: devices "Antenna" (3 banks) and "Amp" (1 bank), radio "Flex 2", one button. */
function otherConfig() {
  const c = validConfig();
  c.devices = [
    { ...c.devices[0], id: 'ant', name: 'Antenna', banks: 3 },
    { ...c.devices[1], id: 'amp', name: 'Amp', banks: 1 },
  ];
  c.flexRadios = [{ ...c.flexRadios[0], id: 'f2', name: 'Flex 2' }];
  c.rules = [];
  c.buttons = [{ id: 'b20', title: '20 m', alt: '', style: c.buttons[0].style, steps: [{ type: 'dc3', deviceId: 'ant', action: 'bank', bank: 0, value: 1, delayMs: 0 }], errorSteps: [] }];
  c.groups = [{ id: 'bands', name: 'Bänder', collapsed: false, buttonIds: ['b20'] }];
  return c;
}

test('a step condition on another device: exported as a reference, mapped on import', () => {
  const b = { steps: [{ type: 'dc3', deviceId: 'a', action: 'pin', bank: 0, pin: 1, on: true, delayMs: 0, onlyIf: [{ deviceId: 'b', bank: 2, pin: 1, on: true }, { bank: 1, pin: 1, on: true }] }], errorSteps: [] };
  assert.deepStrictEqual([...refsOfButtons([b]).devices], [['a', 1], ['b', 2]]);
  const [s] = remapButton(b, { a: 'x', b: 'y' }, {}).steps;
  assert.deepStrictEqual([s.deviceId, s.onlyIf], ['x', [{ deviceId: 'y', bank: 2, pin: 1, on: true }, { bank: 1, pin: 1, on: true }]]);
});

test('refsOfButtons: devices with the highest bank, radios, from steps, error steps and checks', () => {
  const r = refsOfButtons(validConfig().buttons);
  assert.deepStrictEqual([...r.devices], [['remotius', 2]]);
  assert.deepStrictEqual([...r.radios], ['flex']);
});

test('export chain + setup, import into another station with device mapping, bank check and conflicts', async (t) => {
  const a = await station(t);
  const b = await station(t, otherConfig());
  const chain = await a.admin.call('GET', '/api/export/chain?id=b20');
  assert.strictEqual(chain.status, 200);
  assert.match(chain.headers.get('content-disposition'), /ssa2-chain-20_m-\d{4}-\d{2}-\d{2}\.json/);
  assert.deepStrictEqual(chain.data.refs.devices, [{ id: 'remotius', name: 'REMOTIUS', banks: 5 }]);
  assert.strictEqual((await a.admin.call('GET', '/api/export/chain?id=nope')).status, 400);
  assert.strictEqual((await a.admin.call('GET', '/api/export/whatever')).status, 400);

  const prev = (await b.admin.call('POST', '/api/import/preview', { file: chain.data })).data;
  assert.strictEqual(prev.kind, 'chain');
  assert.deepStrictEqual(prev.refs.devices, [{ id: 'remotius', name: 'REMOTIUS', needBanks: 3, suggestion: null }], 'no device with that id or name here');
  assert.deepStrictEqual(prev.refs.radios, [{ id: 'flex', name: 'FLEX-6600', suggestion: null }]);
  assert.deepStrictEqual(prev.conflicts, [{ type: 'button', name: '20 m', key: 'button:20 m' }]);
  // missing mapping, too small device, missing decision
  let r = await b.admin.call('POST', '/api/import', { file: chain.data, mapping: { devices: { remotius: 'amp' } } });
  assert.strictEqual(r.status, 400);
  const paths = r.data.issues.map((i) => i.path).sort();
  assert.deepStrictEqual(paths, ['decisions.button:20 m', 'mapping.devices.remotius', 'mapping.radios.flex']);
  assert.match(r.data.issues.find((i) => i.path === 'mapping.devices.remotius').message, /"Amp" has 1 banks, "REMOTIUS" needs 3/);
  const ok = { file: chain.data, mapping: { devices: { remotius: 'ant' }, radios: { flex: 'f2' } } };
  r = await b.admin.call('POST', '/api/import', { ...ok, decisions: { 'button:20 m': 'rename' } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.deepStrictEqual(r.data.added, ['Button "20 m (2)"']);
  assert.match(r.data.backup, /^pre-import-/);
  let cfg = b.app.config.get();
  const added = cfg.buttons.find((x) => x.title === '20 m (2)');
  assert.strictEqual(added.id, '20-m-2');
  assert.ok(added.steps.filter((s) => s.type === 'dc3').every((s) => s.deviceId === 'ant'));
  assert.strictEqual(added.steps.find((s) => s.type === 'flex').radioId, 'f2');
  // replace keeps the id (group membership stays)
  r = await b.admin.call('POST', '/api/import', { ...ok, decisions: { 'button:20 m': 'replace' } });
  assert.deepStrictEqual(r.data.replaced, ['Button "20 m"']);
  cfg = b.app.config.get();
  assert.strictEqual(cfg.buttons.find((x) => x.id === 'b20').steps.length, 5);
  assert.deepStrictEqual(cfg.groups[0].buttonIds, ['b20']);

  // setup, replace mode: everything replaced, the Flex rule of b keeps its button by title
  b.app.config.get();
  const bcfg = b.app.config.get();
  bcfg.rules = [
    listenerRule('r', 14000000, 14350000, '20-m-2', { name: '20' }),
    listenerRule('r2', 7000000, 7200000, 'b20', { name: '40', offButtonId: '20-m-2' }),
  ];
  bcfg.devices[1].offlineButtonId = 'b20';
  await b.app.config.save(bcfg, b.app.config.revision);
  const setup = (await a.admin.call('GET', '/api/export/setup')).data;
  const sp = (await b.admin.call('POST', '/api/import/preview', { file: setup, mode: 'replace' })).data;
  assert.deepStrictEqual(sp.conflicts, []);
  assert.deepStrictEqual(sp.dropped, [
    'Rule "20" dropped (button "20 m (2)" is not in the file)',
    'Rule "40": OFF button "20 m (2)" is not in the file (set to none)',
  ]);
  r = await b.admin.call('POST', '/api/import', { file: setup, mode: 'replace', mapping: ok.mapping });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  cfg = b.app.config.get();
  assert.deepStrictEqual(cfg.buttons.map((x) => x.title), ['20 m']);
  assert.deepStrictEqual(cfg.groups.map((g) => [g.name, g.buttonIds]), [['Bänder', ['b20']]]);
  assert.deepStrictEqual(cfg.rules.map((x) => [x.name, x.onButtonId, x.offButtonId]), [['40', 'b20', null]]);
  assert.strictEqual(cfg.devices[1].offlineButtonId, 'b20', 'same title in the file: kept');

  // setup merge: group conflict renamed; the imported group takes its buttons out of the old ones
  r = await b.admin.call('POST', '/api/import', {
    file: setup, mode: 'merge', mapping: ok.mapping, decisions: { 'button:20 m': 'rename', 'group:bänder': 'rename' },
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  cfg = b.app.config.get();
  assert.deepStrictEqual(cfg.groups.map((g) => [g.name, g.buttonIds]), [['Bänder', ['b20']], ['Bänder (2)', ['20-m-2']]]);

  // operators cannot export or import
  await b.admin.call('POST', '/api/users', { name: 'op', password: 'bediener1', role: 'operator' });
  const op = client(b.base);
  await op.call('POST', '/api/auth/login', { name: 'op', password: 'bediener1' });
  assert.strictEqual((await op.call('GET', '/api/export/setup')).status, 403);
  assert.strictEqual((await op.call('POST', '/api/import/preview', { file: setup })).status, 403);
});

test('import: devices merge (rules / chains without their button dropped, network on request), snapshot, bad files', async (t) => {
  const a = await station(t);
  const acfg = a.app.config.get();
  acfg.settings.network = { lan: true, port: 3080 };
  acfg.devices[1].onlineButtonId = 'b20';
  await a.app.config.save(acfg, a.app.config.revision);
  const devs = (await a.admin.call('GET', '/api/export/devices')).data;
  assert.deepStrictEqual(devs.refs.buttons, [{ id: 'b20', title: '20 m' }]);
  const b = await station(t, { ...otherConfig(), loggers: [], buttons: [], groups: [] });
  const p = (await b.admin.call('POST', '/api/import/preview', { file: devs })).data;
  assert.deepStrictEqual(p.conflicts, []);
  assert.deepStrictEqual(p.dropped, [
    'Device "WT32": online chain "20 m" does not exist here (set to none)',
    'Rule "20 m" dropped (button "20 m" does not exist here)',
    'Rule "20 m run" dropped (button "20 m" does not exist here)',
  ]);
  assert.deepStrictEqual(p.network, { lan: true, port: 3080 });
  let r = await b.admin.call('POST', '/api/import', { file: devs });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  let cfg = b.app.config.get();
  assert.deepStrictEqual(cfg.devices.map((d) => [d.id, d.name, d.onlineButtonId]), [['ant', 'Antenna', null], ['amp', 'Amp', null], ['remotius', 'REMOTIUS', null], ['wt32', 'WT32', null]]);
  assert.deepStrictEqual([cfg.flexRadios.map((x) => x.name), cfg.rules], [['Flex 2', 'FLEX-6600'], []]);
  assert.strictEqual(cfg.settings.network, undefined, 'network only when asked');
  // again: all names exist now -> decisions; replace keeps the id, network taken
  const p2 = (await b.admin.call('POST', '/api/import/preview', { file: devs })).data;
  assert.deepStrictEqual(p2.conflicts.map((c) => c.key), ['device:remotius', 'device:wt32', 'radio:flex-6600', 'logger:contest pc']);
  r = await b.admin.call('POST', '/api/import', {
    file: devs, network: true, decisions: { 'device:remotius': 'replace', 'device:wt32': 'rename', 'radio:flex-6600': 'replace', 'logger:contest pc': 'replace' },
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  cfg = b.app.config.get();
  assert.deepStrictEqual(cfg.devices.map((d) => [d.id, d.name]), [['ant', 'Antenna'], ['amp', 'Amp'], ['remotius', 'REMOTIUS'], ['wt32', 'WT32'], ['wt32-2', 'WT32 (2)']]);
  assert.deepStrictEqual(cfg.settings.network, { lan: true, port: 3080 });

  // snapshot: device mapping onto a device with enough banks, name conflict renamed
  await a.app.snapshots.store.write('snapshots/cqww.json', {
    schemaVersion: 1, name: 'cqww', createdAt: '2026-12-01T10:00:00.000Z', createdBy: 'admin', devices: [{ deviceId: 'remotius', name: 'REMOTIUS', banks: [1, 2, 3] }],
  });
  const snap = (await a.admin.call('GET', '/api/export/snapshot?name=cqww')).data;
  assert.strictEqual(snap.kind, 'snapshot');
  const sp = (await b.admin.call('POST', '/api/import/preview', { file: snap })).data;
  assert.deepStrictEqual(sp.refs.devices, [{ id: 'remotius', name: 'REMOTIUS', needBanks: 3, suggestion: 'remotius' }]);
  r = await b.admin.call('POST', '/api/import', { file: snap, mapping: { devices: { remotius: 'ant' } } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  r = await b.admin.call('POST', '/api/import', { file: snap, mapping: { devices: { remotius: 'ant' } }, decisions: { 'snapshot:cqww': 'rename' } });
  assert.deepStrictEqual(r.data.added, ['Snapshot "cqww_2"']);
  const stored = JSON.parse(fs.readFileSync(path.join(b.dir, 'snapshots', 'cqww_2.json'), 'utf8'));
  assert.deepStrictEqual(stored.devices, [{ deviceId: 'ant', name: 'Antenna', banks: [1, 2, 3] }]);

  // bad files
  const bad = async (file, re) => {
    const res = await b.admin.call('POST', '/api/import/preview', { file });
    assert.strictEqual(res.status, 400, JSON.stringify(file).slice(0, 80));
    assert.match(JSON.stringify(res.data), re);
  };
  await bad({ ssaBackup: 1 }, /full backup/);
  await bad({ ssaExport: 2, kind: 'chain' }, /newer SSA/);
  await bad({ ssaExport: 1, kind: 'x' }, /must be one of/);
  await bad({ ssaExport: 1, kind: 'chain', schemaVersion: 99, buttons: [] }, /newer than this software/);
  await bad({ ...devs, devices: 'x' }, /must be a list/);
  await bad({ ...devs, devices: [{ id: 1 }] }, /not a valid device/);
  await bad({ ...snap, snapshot: { schemaVersion: 1, name: '../x' } }, /snapshot/);
  await bad([], /not an export file/);
  // older schema: a v4 chain file (devices without link fields) still imports
  const v4 = { ...(await a.admin.call('GET', '/api/export/chain?id=b20')).data, schemaVersion: 4 };
  assert.strictEqual((await b.admin.call('POST', '/api/import/preview', { file: v4 })).status, 200);
  // an import that would make the configuration invalid is refused as a whole
  const broken = structuredClone(devs);
  broken.devices = [{ ...broken.devices[0], name: 'New', banks: 0 }];
  broken.flexRadios = [];
  broken.loggers = [];
  const before = (await b.app.backups.list()).length;
  r = await b.admin.call('POST', '/api/import', { file: broken });
  assert.strictEqual(r.status, 400);
  assert.ok(r.data.issues.some((i) => /banks/.test(i.path)));
  assert.strictEqual((await b.app.backups.list()).length, before, 'no backup for a refused import');
});

test('reset per area with a backup first; factory reset ends with the setup; busy refused', async (t) => {
  const a = await station(t);
  await a.app.snapshots.store.write('snapshots/cqww.json', {
    schemaVersion: 1, name: 'cqww', createdAt: '2026-12-01T10:00:00.000Z', createdBy: 'admin', devices: [{ deviceId: 'remotius', name: 'REMOTIUS', banks: [1] }],
  });
  const cfg0 = a.app.config.get();
  cfg0.devices[1].onlineButtonId = 'b20';
  cfg0.settings.network = { lan: true, port: 3080 };
  await a.app.config.save(cfg0, a.app.config.revision);
  assert.strictEqual((await a.admin.call('POST', '/api/reset', { area: 'chains' })).status, 400, 'confirm required');
  assert.strictEqual((await a.admin.call('POST', '/api/reset', { area: 'all', confirm: true })).status, 400);
  let r = await a.admin.call('POST', '/api/reset', { area: 'chains', confirm: true });
  assert.strictEqual(r.status, 200);
  assert.match(r.data.backup, /^pre-reset-/);
  let cfg = a.app.config.get();
  assert.deepStrictEqual([cfg.buttons.length, cfg.groups.length, cfg.devices.length, cfg.rules.length, cfg.devices[1].onlineButtonId], [0, 0, 2, 0, null]);
  assert.ok(fs.existsSync(path.join(a.dir, 'snapshots', 'cqww.json')), 'snapshots stay');
  r = await a.admin.call('POST', '/api/reset', { area: 'devices', confirm: true });
  cfg = a.app.config.get();
  assert.deepStrictEqual([cfg.devices.length, cfg.flexRadios.length, cfg.settings.network], [0, 0, undefined]);
  assert.deepStrictEqual(fs.readdirSync(path.join(a.dir, 'snapshots')), []);
  // the backup restores the state before
  const list = (await a.admin.call('GET', '/api/backups')).data.backups;
  assert.deepStrictEqual(list.map((x) => x.kind), ['pre-reset', 'pre-reset']);
  const pv = (await a.admin.call('POST', `/api/backups/${list[1].name}/preview`)).data;
  assert.deepStrictEqual([pv.devices, pv.buttons, pv.snapshots], [2, 1, ['cqww']]);
  // a live run blocks resets
  Object.defineProperty(a.app.engine, 'busy', { value: 1, configurable: true });
  assert.strictEqual((await a.admin.call('POST', '/api/reset', { area: 'factory', confirm: true })).status, 409);
  delete a.app.engine.busy; // the getter of the class again
  // operators cannot reset
  await a.admin.call('POST', '/api/users', { name: 'op', password: 'bediener1', role: 'operator' });
  const op = client(a.base);
  await op.call('POST', '/api/auth/login', { name: 'op', password: 'bediener1' });
  assert.strictEqual((await op.call('POST', '/api/reset', { area: 'chains', confirm: true })).status, 403);
  r = await a.admin.call('POST', '/api/reset', { area: 'factory', confirm: true });
  assert.strictEqual(r.status, 200);
  assert.match(r.data.backup, /^pre-factory-reset-/);
  assert.deepStrictEqual((await client(a.base).call('GET', '/api/auth/state')).data, { setupNeeded: true, user: null });
  assert.strictEqual((await op.call('GET', '/api/config')).status, 401, 'every session ended');
  assert.deepStrictEqual(a.app.tokens.list(), []);
  // the new first admin sees the backups and can restore the state before the factory reset
  const fresh = client(a.base);
  await fresh.call('POST', '/api/auth/setup', { name: 'neu', password: 'geheim123' });
  const lst = (await fresh.call('GET', '/api/backups')).data.backups;
  assert.strictEqual(lst[0].kind, 'pre-factory-reset');
  assert.strictEqual((await fresh.call('GET', `/api/backups/${lst[0].name}`)).data.users.users[0].name, 'admin');
  r = await fresh.call('POST', `/api/backups/${lst[0].name}/restore`);
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.backup, /^pre-restore-/);
  assert.strictEqual(a.app.users.find('admin').role, 'admin');
  assert.strictEqual(a.app.users.find('neu'), null);
  const again = client(a.base);
  await again.call('POST', '/api/auth/login', { name: 'admin', password: 'geheim123' });
  assert.strictEqual((await again.call('DELETE', `/api/backups/${lst[0].name}`)).status, 204);
  assert.strictEqual((await again.call('DELETE', '/api/backups/config.json')).status, 404);
  assert.strictEqual((await again.call('GET', `/api/backups/${lst[0].name}`)).status, 404);
});

test('clone: pull and push between two instances with a clone token; network stays; token rights checked', async (t) => {
  const a = await station(t);
  const b = await station(t, otherConfig());
  const bcfg = b.app.config.get();
  bcfg.settings.network = { lan: true, port: 3999 };
  await b.app.config.save(bcfg, b.app.config.revision);
  const tok = (await b.admin.call('POST', '/api/tokens', { name: 'Clone', enabled: true, clone: true, validFrom: null, validUntil: null, windows: [] })).data;
  const plain = (await b.admin.call('POST', '/api/tokens', { name: 'Deck', enabled: true, validFrom: null, validUntil: null, windows: [] })).data;
  assert.strictEqual(tok.clone, true);
  assert.strictEqual(plain.clone, false);

  // the remote API itself
  const anon = client(b.base);
  assert.strictEqual((await anon.call('GET', '/api/clone/info')).status, 401);
  assert.strictEqual((await anon.call('GET', '/api/clone/info', undefined, { Authorization: `Bearer ${plain.token}` })).status, 403);
  const info = await anon.call('GET', '/api/clone/info', undefined, { Authorization: `Bearer ${tok.token}` });
  assert.strictEqual(info.status, 200);
  assert.deepStrictEqual([info.data.station.devices, info.data.station.buttons], [2, 1]);

  // pull b -> a: preview, then apply; a keeps its network setting (none), its sessions end
  let r = await a.admin.call('POST', '/api/clone/pull', { url: `${b.base}/whatever`, token: tok.token });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(r.data.from, b.base);
  assert.deepStrictEqual([r.data.devices, r.data.flexRadios, r.data.tokens], [2, 1, 2]);
  r = await a.admin.call('POST', '/api/clone/pull', { url: b.base, token: tok.token, apply: true });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.backup, /^pre-clone-/);
  const acfg = a.app.config.get();
  assert.deepStrictEqual(acfg.devices.map((d) => d.id), ['ant', 'amp']);
  assert.strictEqual(acfg.settings.network, undefined, 'network not copied');
  assert.strictEqual((await a.admin.call('GET', '/api/config')).status, 401, 'logged out');

  // push a -> b after a change on a
  const a2 = client(a.base);
  await a2.call('POST', '/api/auth/login', { name: 'admin', password: 'geheim123' });
  const c = a.app.config.get();
  c.buttons[0].title = 'Twenty';
  await a.app.config.save(c, a.app.config.revision);
  r = await a2.call('POST', '/api/clone/push', { url: b.base, token: tok.token });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.deepStrictEqual([r.data.remote.station.buttons, r.data.local.buttons], [1, 1]);
  r = await a2.call('POST', '/api/clone/push', { url: b.base, token: tok.token, apply: true });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(b.app.config.get().buttons[0].title, 'Twenty');
  assert.deepStrictEqual(b.app.config.get().settings.network, { lan: true, port: 3999 }, 'b keeps its network');
  assert.ok((await b.app.backups.list()).some((x) => x.kind === 'pre-clone'));

  // errors: wrong token, plain token, not an SSA², nobody there, bad URL, busy
  const err = async (body, status, re) => {
    const res = await a2.call('POST', '/api/clone/pull', body);
    assert.strictEqual(res.status, status, JSON.stringify(res.data));
    assert.match(res.data.error + JSON.stringify(res.data.issues || ''), re);
  };
  await err({ url: b.base, token: 'x'.repeat(30) }, 502, /HTTP 401.*unknown token/);
  await err({ url: b.base, token: plain.token }, 502, /no clone right/);
  await err({ url: 'http://127.0.0.1:1', token: tok.token }, 502, /not reachable/);
  await err({ url: 'ftp://x', token: tok.token }, 400, /http/);
  await err({ url: b.base, token: '' }, 400, /token/);
  Object.defineProperty(b.app.engine, 'busy', { value: 1, configurable: true });
  const busy = await a2.call('POST', '/api/clone/push', { url: b.base, token: tok.token, apply: true });
  assert.strictEqual(busy.status, 409);
  assert.match(busy.data.error, /chain is running/);
  delete b.app.engine.busy;
  assert.strictEqual(CloneService.base('https://x.local:8443/a/b?c=1'), 'https://x.local:8443');
});

test('clone API: token checked before the body is read; wrong tokens throttled (429), also for the right token', async (t) => {
  const clock = { t: Date.parse('2026-12-16T10:00:00Z'), now() { return this.t; } };
  const dir = tempDir(t);
  const app = await createApp({ dataDir: dir, log: () => {}, clock, createConnection: (d) => fakeConnection(d) });
  t.after(() => app.close());
  const base = `http://127.0.0.1:${await app.listen(0)}`;
  const admin = client(base);
  await admin.call('POST', '/api/auth/setup', { name: 'admin', password: 'geheim123' });
  const tok = (await admin.call('POST', '/api/tokens', { name: 'Clone', enabled: true, clone: true, validFrom: null, validUntil: null, windows: [] })).data;
  const anon = client(base);
  // no token: 401 for a big body without reading it, and no throttle count
  const big = JSON.stringify({ backup: { pad: 'x'.repeat(4 * 1024 * 1024) } });
  for (let i = 0; i < 6; i++) assert.strictEqual((await anon.call('POST', '/api/clone/restore', big)).status, 401);
  const bearer = (v) => ({ Authorization: `Bearer ${v}` });
  assert.strictEqual((await anon.call('GET', '/api/clone/info', undefined, bearer(tok.token))).status, 200);
  for (let i = 0; i < 5; i++) assert.strictEqual((await anon.call('GET', '/api/clone/info', undefined, bearer('w'.repeat(32)))).status, 401);
  const locked = await anon.call('GET', '/api/clone/info', undefined, bearer(tok.token));
  assert.strictEqual(locked.status, 429);
  assert.ok(Number(locked.headers.get('retry-after')) > 0);
  assert.strictEqual((await anon.call('POST', '/api/clone/restore', big, bearer(tok.token))).status, 429, 'refused before the body');
  clock.t += 60000;
  assert.strictEqual((await anon.call('GET', '/api/clone/info', undefined, bearer(tok.token))).status, 200);
});
