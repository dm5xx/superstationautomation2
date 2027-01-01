'use strict';
// Phase 10: backup store (data/backups), data upgrade at start (pre-update backup, every old schema version),
// recovery mode (downgrade, failed migration, broken file) incl. restore and restart on the same port.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('../src/app/App');
const { JsonFileStore } = require('../src/adapters/JsonFileStore');
const { ScryptHasher } = require('../src/adapters/ScryptHasher');
const { BackupStore } = require('../src/core/backup/BackupStore');
const { DataUpgrade, StartupError } = require('../src/core/backup/DataUpgrade');
const { RecoveryService } = require('../src/core/backup/RecoveryService');
const { prepareBackup, replaceSnapshots } = require('../src/core/backup/BackupFormat');
const { CONFIG_VERSION, USERS_VERSION } = require('../src/core/model/Migrations');
const { tempDir, fakeClock, fakeHasher, client, validConfig } = require('./fixtures');

const FIX = path.join(__dirname, 'fixtures-data');
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(FIX, name), 'utf8'));
const APP = { name: 'superstationautomation2', version: '0.2.0' };
const writeJson = (dir, name, doc) => {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), JSON.stringify(doc));
};
const readJson = (dir, name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
const backupFiles = (dir) => (fs.existsSync(path.join(dir, 'backups')) ? fs.readdirSync(path.join(dir, 'backups')).sort() : []);

/** A data dir as an older release left it: config of `configFile`, users, tokens, one snapshot, meta of `version`. */
function oldData(t, { configFile = 'config-v1.json', version = '0.1.2' } = {}) {
  const dir = tempDir(t);
  writeJson(dir, 'config.json', fixture(configFile));
  writeJson(dir, 'users.json', fixture('users-v1.json'));
  writeJson(dir, 'tokens.json', fixture('tokens-v1.json'));
  writeJson(dir, 'snapshots/cqww.json', fixture('snapshot-v1.json'));
  if (version) writeJson(dir, 'meta.json', { schemaVersion: 1, appVersion: version });
  return dir;
}

/** An update may add attributes, never change or drop a stored value (user decision 2026-12-28). The one exception is
 * v7: the rules of a radio moved to the common list. */
function keepsValues(before, now, at = 'config') {
  for (const [k, v] of Object.entries(before)) {
    if (k === 'schemaVersion' || (k === 'rules' && at.startsWith('config.flexRadios'))) continue;
    if (v && typeof v === 'object') {
      assert.ok(now[k] && typeof now[k] === 'object', `${at}.${k} is kept`);
      keepsValues(v, now[k], `${at}.${k}`);
    } else assert.strictEqual(now[k], v, `${at}.${k} keeps its value`);
  }
}

test('BackupStore: names with kind, label and UTC stamp; newest first; keeps 5 pre-update and 10 of other kinds', async (t) => {
  const clock = fakeClock(Date.parse('2026-12-15T10:30:00.123Z'));
  const b = new BackupStore({ store: new JsonFileStore(tempDir(t)), clock });
  const name = await b.save('pre-update', { a: 1 }, '0.1.2-0.2.0');
  assert.strictEqual(name, 'pre-update-0.1.2-0.2.0-20261215-103000-123.json');
  assert.deepStrictEqual(BackupStore.parse(name), { name, kind: 'pre-update', label: '0.1.2-0.2.0', createdAt: '2026-12-15T10:30:00.123Z' });
  // same millisecond: a new name, nothing overwritten
  assert.strictEqual(await b.save('pre-reset', { a: 2 }), 'pre-reset-20261215-103000-123.json');
  assert.strictEqual(await b.save('pre-reset', { a: 3 }), 'pre-reset-20261215-103000-124.json');
  assert.deepStrictEqual(await b.read('pre-reset-20261215-103000-124.json'), { a: 3 });
  for (let i = 0; i < 12; i++) {
    clock.advance(1000);
    await b.save('pre-update', { i }, `x${i}`);
    await b.save('pre-reset', { i });
  }
  const list = await b.list();
  assert.strictEqual(list.filter((x) => x.kind === 'pre-update').length, 5);
  assert.strictEqual(list.filter((x) => x.kind === 'pre-reset').length, 10);
  assert.strictEqual(list[0].label === 'x11' || list[1].label === 'x11', true, 'newest first');
  assert.ok(list.every((x, i) => i === 0 || list[i - 1].createdAt >= x.createdAt));
  // only names the store writes are accepted
  for (const bad of ['config.json', '../users.json', 'pre-update-x.json', 'manual-20261215-103000-123.json', 'pre-update--20261215-103000-123.json']) {
    await assert.rejects(b.read(bad), { status: 404 }, bad);
    await assert.rejects(b.remove(bad), { status: 404 }, bad);
  }
  await assert.rejects(b.read('pre-reset-20991215-103000-123.json'), { status: 404 });
  await assert.rejects(b.save('manual', {}), /unknown backup kind/);
  await b.remove(list[0].name);
  assert.strictEqual((await b.list()).length, 14);
  assert.strictEqual(BackupStore.parse('pre-reset-20261315-103000-123'), null);
});

for (const configFile of ['config-v1.json', 'config-v2.json', 'config-v3.json', 'config-v4.json', 'config-v5.json', 'config-v6.json', 'config-v7.json', 'config-v8.json', 'config-v9.json']) {
  test(`data upgrade: ${configFile} + users/tokens/snapshot v1 -> current, pre-update backup with the old files first`, async (t) => {
    const dir = oldData(t, { configFile });
    const before = readJson(dir, 'config.json');
    const clock = fakeClock(Date.parse('2026-12-15T10:00:00Z'));
    const store = new JsonFileStore(dir);
    const backups = new BackupStore({ store, clock });
    const res = await new DataUpgrade({ store, backups, clock, app: APP }).run();
    assert.strictEqual(res.from, '0.1.2');
    assert.deepStrictEqual(res.migrated, ['config.json', 'users.json']);
    assert.deepStrictEqual(readJson(dir, 'users.json').users.map((u) => u.dashboardId), [null, null]);
    assert.strictEqual(fs.existsSync(path.join(dir, 'tokens.json')), false, 'the API tokens of older versions are deleted');
    assert.match(res.backup, /^pre-update-0\.1\.2-0\.2\.0-20261215-100000-000\.json$/);
    const saved = readJson(dir, `backups/${res.backup}`);
    assert.deepStrictEqual(saved.config, before, 'the backup holds the file as it was');
    assert.strictEqual(saved.kind, 'pre-update');
    assert.strictEqual(saved.tokens, undefined);
    assert.strictEqual(saved.app.version, '0.1.2');
    assert.strictEqual(saved.snapshots.length, 1);
    const now = readJson(dir, 'config.json');
    assert.strictEqual(now.schemaVersion, CONFIG_VERSION);
    keepsValues(before, now);
    assert.strictEqual(readJson(dir, 'meta.json').appVersion, '0.2.0');
    // the backup restores (old schema inside, migrated on the way)
    const p = prepareBackup(saved);
    assert.deepStrictEqual(p.config, now);
    // the station starts on the upgraded data; a second start changes nothing and saves no new backup
    const app = await createApp({ dataDir: dir, log: () => {}, clock, version: '0.2.0' });
    t.after(() => app.close());
    assert.strictEqual(app.recovery, false);
    assert.strictEqual(app.config.get().devices.length, 2);
    assert.strictEqual(app.users.find('admin').role, 'admin');
    assert.strictEqual(app.upgrade.backup, null);
    assert.strictEqual(backupFiles(dir).length, 1);
  });
}

test('data upgrade: fresh dir = no backup; same version = no backup; version change without migration = backup', async (t) => {
  const dir = tempDir(t);
  const clock = fakeClock();
  const store = new JsonFileStore(dir);
  const backups = new BackupStore({ store, clock });
  const up = (version) => new DataUpgrade({ store, backups, clock, app: { ...APP, version } }).run();
  assert.deepStrictEqual(await up('0.2.0'), { from: null, backup: null, migrated: [] });
  assert.deepStrictEqual(backupFiles(dir), []);
  writeJson(dir, 'config.json', validConfig());
  assert.strictEqual((await up('0.2.0')).backup, null);
  clock.advance(1000);
  const res = await up('0.3.0');
  assert.deepStrictEqual(res.migrated, []);
  assert.match(res.backup, /^pre-update-0\.2\.0-0\.3\.0-/);
  // data of a release before phase 10 (no meta.json)
  fs.rmSync(path.join(dir, 'meta.json'));
  clock.advance(1000);
  assert.match((await up('0.3.0')).backup, /^pre-update-unknown-0\.3\.0-/);
});

test('data upgrade refuses newer, invalid and unreadable data and changes nothing on disk', async (t) => {
  const cases = [
    ['config.json', { ...validConfig(), schemaVersion: CONFIG_VERSION + 1 }, 'newer'],
    ['users.json', { schemaVersion: 3, users: [] }, 'newer'],
    ['snapshots/x.json', { schemaVersion: 7, name: 'x' }, 'newer'],
    ['config.json', { ...validConfig(), devices: [{ id: 'broken' }] }, 'invalid'],
    ['users.json', { schemaVersion: 1, users: 'x' }, 'invalid'],
    ['users.json', { schemaVersion: 1, users: [{ name: 7, role: 'admin', hash: 'h' }] }, 'invalid'],
    ['config.json', { schemaVersion: 'x' }, 'invalid'],
  ];
  for (const [file, doc, reason] of cases) {
    const dir = oldData(t);
    writeJson(dir, file, doc);
    const snap = () => Object.fromEntries(['config.json', 'users.json', 'tokens.json', 'meta.json'].map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')]));
    const before = snap();
    const store = new JsonFileStore(dir);
    const clock = fakeClock();
    await assert.rejects(new DataUpgrade({ store, backups: new BackupStore({ store, clock }), clock, app: APP }).run(),
      (e) => e instanceof StartupError && e.reason === reason && e.part === file, `${file} ${reason}`);
    assert.deepStrictEqual(snap(), before, `${file}: untouched`);
    assert.deepStrictEqual(backupFiles(dir), [], `${file}: no backup written`);
  }
  const dir = oldData(t);
  fs.writeFileSync(path.join(dir, 'users.json'), '{broken');
  const store = new JsonFileStore(dir);
  await assert.rejects(new DataUpgrade({ store, backups: new BackupStore({ store, clock: fakeClock() }), clock: fakeClock(), app: APP }).run(),
    (e) => e.reason === 'unreadable' && e.part === 'users.json' && /cannot be read/.test(e.message));
  // a broken snapshot file never stopped a start
  const ok = oldData(t, { configFile: 'config-v4.json' });
  fs.writeFileSync(path.join(ok, 'snapshots', 'bad.json'), 'nope');
  const s2 = new JsonFileStore(ok);
  const r = await new DataUpgrade({ store: s2, backups: new BackupStore({ store: s2, clock: fakeClock() }), clock: fakeClock(), app: APP }).run();
  assert.deepStrictEqual(r.migrated, ['config.json', 'users.json']);
});

test('recovery service: matching pre-update backup on a downgrade, restore only for an admin, pre-restore backup', async (t) => {
  const dir = oldData(t, { configFile: 'config-v4.json' });
  const clock = fakeClock(Date.parse('2026-12-15T10:00:00Z'));
  const store = new JsonFileStore(dir);
  const backups = new BackupStore({ store, clock });
  // 0.2.0 upgrades the data, later 0.3.0 runs (and writes a newer config), then 0.2.0 is installed again
  await new DataUpgrade({ store, backups, clock, app: APP }).run();
  clock.advance(60000);
  await backups.save('pre-update', { other: true }, '0.1.0-0.1.2');
  writeJson(dir, 'config.json', { ...validConfig(), schemaVersion: CONFIG_VERSION + 1 });
  const error = await new DataUpgrade({ store, backups, clock, app: APP }).run().catch((e) => e);
  assert.strictEqual(error.reason, 'newer');
  const r = new RecoveryService({ store, backups, hasher: fakeHasher, clock, app: APP, error });
  const state = await r.state();
  assert.strictEqual(state.recovery, true);
  assert.strictEqual(state.error.reason, 'newer');
  assert.deepStrictEqual(state.backups.filter((b) => b.matching).map((b) => b.label), []);
  // the matching backup is the one 0.2.0 wrote when it was updated to a newer version
  clock.advance(1000);
  const from020 = await backups.save('pre-update', JSON.parse(fs.readFileSync(path.join(dir, 'backups', state.backups.at(-1).name), 'utf8')), '0.2.0-0.3.0');
  const st2 = await r.state();
  assert.deepStrictEqual(st2.backups.filter((b) => b.matching).map((b) => b.name), [from020]);
  const prev = await r.preview(from020);
  assert.strictEqual(prev.devices, 2);
  await assert.rejects(r.restore(from020, { user: 'admin', password: 'wrong' }), { status: 401 });
  await assert.rejects(r.restore(from020, { user: 'op', password: 'bediener1' }), { status: 401 }, 'operators cannot restore');
  await assert.rejects(r.restore(from020, { user: '', password: '' }), { status: 401 });
  await assert.rejects(r.restore('pre-update-0.1.0-0.1.2-x.json', { user: 'admin', password: 'geheim123' }), { status: 404 });
  await assert.rejects(r.restore(backupFiles(dir).find((f) => f.includes('0.1.0-0.1.2')), { user: 'admin', password: 'geheim123' }),
    (e) => Array.isArray(e.issues), 'a broken backup is refused');
  const sum = await r.restore(from020, { user: 'ADMIN', password: 'geheim123' });
  assert.strictEqual(sum.devices, 2);
  assert.strictEqual(readJson(dir, 'config.json').schemaVersion, CONFIG_VERSION);
  assert.strictEqual(readJson(dir, 'meta.json').appVersion, '0.2.0');
  const pre = backupFiles(dir).find((f) => f.startsWith('pre-restore-'));
  assert.ok(pre, 'current (newer) data kept as pre-restore backup');
  assert.strictEqual(readJson(dir, `backups/${pre}`).config.schemaVersion, CONFIG_VERSION + 1);
});

test('a config.json with a host the URL parser refuses starts in recovery mode, not with a crash', async (t) => {
  const dir = tempDir(t);
  const cfg = validConfig();
  cfg.devices[0].host = '192.168.1.300'; // stored by an older version: new WebSocket() throws on it
  writeJson(dir, 'config.json', cfg);
  const logs = [];
  const app = await createApp({ dataDir: dir, log: (m) => logs.push(m), version: '0.2.0' });
  t.after(() => app.close());
  assert.strictEqual(app.recovery, true);
  assert.ok(logs.some((m) => /recovery mode/.test(m) && /devices\[0\]\.host/.test(m)), logs.join('\n'));
  assert.deepStrictEqual(readJson(dir, 'config.json'), cfg, 'nothing on disk is changed');
});

test('a stored Flex radio host the URL parser would refuse does not stop the station: the radio is merely offline', async (t) => {
  const dir = tempDir(t);
  const cfg = validConfig();
  cfg.flexRadios[0].host = '192.168.1.300';
  writeJson(dir, 'config.json', cfg);
  const app = await createApp({ dataDir: dir, log: () => {}, version: '0.2.0' });
  t.after(() => app.close());
  assert.strictEqual(app.recovery, false);
  assert.strictEqual(app.config.get().flexRadios[0].host, '192.168.1.300');
});

test('users.json without users (factory reset, restart before the first admin): normal start with the setup form', async (t) => {
  const dir = tempDir(t);
  writeJson(dir, 'users.json', { schemaVersion: USERS_VERSION, users: [] });
  const app = await createApp({ dataDir: dir, log: () => {}, version: '0.2.0' });
  t.after(() => app.close());
  assert.strictEqual(app.recovery, false);
  assert.strictEqual(app.users.setupNeeded, true);
  assert.throws(() => prepareBackup({ ssaBackup: 1, config: validConfig(), users: { schemaVersion: USERS_VERSION, users: [] }, snapshots: [] }), /needs at least one admin/, 'a backup without an admin is still refused');
});

test('recovery mode end to end: page API, restore with an admin of the current users.json, restart on the same port', async (t) => {
  const dir = oldData(t, { configFile: 'config-v4.json' });
  const hash = await new ScryptHasher().hash('geheim123'); // the real app checks scrypt hashes
  writeJson(dir, 'users.json', { schemaVersion: 1, users: [{ name: 'admin', role: 'admin', hash }, { name: 'op', role: 'operator', hash }] });
  // an earlier good state as a pre-update backup, then a broken config
  const first = await createApp({ dataDir: dir, log: () => {}, version: '0.2.0' });
  await first.close();
  writeJson(dir, 'config.json', { ...validConfig(), devices: 'broken' });
  const logs = [];
  const app = await createApp({ dataDir: dir, log: (m) => logs.push(m), version: '0.2.0' });
  t.after(() => app.close());
  assert.strictEqual(app.recovery, true);
  assert.strictEqual(app.config, null);
  assert.ok(logs.some((m) => /recovery mode/.test(m)));
  const port = await app.listen(0);
  const c = client(`http://127.0.0.1:${port}`);
  assert.strictEqual((await c.call('GET', '/api/health')).data.recovery, true);
  assert.deepStrictEqual((await c.call('GET', '/api/auth/state')).data, { recovery: true, setupNeeded: false, user: null });
  assert.strictEqual((await c.call('GET', '/api/config')).status, 404, 'nothing else runs');
  const st = (await c.call('GET', '/api/recovery')).data;
  assert.strictEqual(st.error.reason, 'invalid');
  assert.strictEqual(st.error.part, 'config.json');
  assert.ok(st.error.issues.length > 0);
  const name = st.backups[0].name;
  const prev = await c.call('POST', '/api/recovery/preview', { name });
  assert.strictEqual(prev.status, 200);
  assert.strictEqual(prev.data.users, 2, 'only a count before a login');
  assert.strictEqual((await c.call('POST', '/api/recovery/preview', {})).status, 400);
  for (let i = 0; i < 5; i++) assert.strictEqual((await c.call('POST', '/api/recovery/restore', { name, user: 'admin', password: 'x' })).status, 401);
  assert.strictEqual((await c.call('POST', '/api/recovery/restore', { name, user: 'admin', password: 'x' })).status, 429);
  await app.close();

  // a new process: users.json is fine and its admin may restore
  const app2 = await createApp({ dataDir: dir, log: () => {}, version: '0.2.0' });
  t.after(() => app2.close());
  const port2 = await app2.listen(0);
  const c2 = client(`http://127.0.0.1:${port2}`);
  const res = await c2.call('POST', '/api/recovery/restore', { name, user: 'admin', password: 'geheim123' });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.data.restarting, true);
  const station = await app2.restart();
  assert.strictEqual(station.recovery, false);
  assert.strictEqual(app2.config.get().devices.length, 2);
  const health = await c2.call('GET', '/api/health');
  assert.strictEqual(health.data.recovery, undefined, 'the station answers on the same port');
  assert.strictEqual((await c2.call('POST', '/api/auth/login', { name: 'admin', password: 'geheim123' })).status, 200);
});

test('update state says how SSA² was installed (Docker shows ./update.sh in the UI)', async (t) => {
  for (const install of ['docker', 'server']) {
    const app = await createApp({ dataDir: tempDir(t), log: () => {}, install: install === 'server' ? undefined : install });
    t.after(() => app.close());
    const c = client(`http://127.0.0.1:${await app.listen(0)}`);
    await c.call('POST', '/api/auth/setup', { name: 'admin', password: 'geheim123' });
    assert.strictEqual((await c.call('GET', '/api/update')).data.install, install);
  }
});

test('replaceSnapshots: a name that differs only in case survives on a case-insensitive file system', async () => {
  const files = new Map([['cqww.json', 'CQWW.json'], ['old.json', 'old.json']]); // key = lower case, like Windows/macOS
  const store = {
    list: async () => [...files.values()],
    write: async (f, doc) => { const n = f.split('/')[1]; files.set(n.toLowerCase(), n); },
    remove: async (f) => { files.delete(f.split('/')[1].toLowerCase()); },
  };
  await replaceSnapshots(store, [{ name: 'cqww' }, { name: 'new' }]);
  assert.deepStrictEqual([...files.values()].sort(), ['cqww.json', 'new.json']);
});
