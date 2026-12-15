'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { JsonFileStore } = require('../src/adapters/JsonFileStore');
const { ScryptHasher } = require('../src/adapters/ScryptHasher');
const { ConfigService } = require('../src/core/ConfigService');
const { UserService } = require('../src/core/auth/UserService');
const { SessionManager, LoginThrottle } = require('../src/core/auth/SessionManager');
const { can } = require('../src/core/auth/Roles');
const { validConfig, tempDir, fakeHasher, fakeClock } = require('./fixtures');

test('JsonFileStore: read missing, write, list, remove, no temp files left', async (t) => {
  const dir = tempDir(t);
  const s = new JsonFileStore(dir);
  assert.strictEqual(await s.read('config.json'), null);
  await Promise.all([1, 2, 3].map((n) => s.write('snapshots/a.json', { n })));
  assert.deepStrictEqual(await s.read('snapshots/a.json'), { n: 3 }, 'writes to one name keep their order');
  await s.write('snapshots/b.json', {});
  assert.deepStrictEqual(await s.list('snapshots'), ['a.json', 'b.json']);
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'snapshots')).filter((f) => f.endsWith('.tmp')), []);
  await s.remove('snapshots/a.json');
  await s.remove('snapshots/a.json');
  assert.deepStrictEqual(await s.list('snapshots'), ['b.json']);
  assert.deepStrictEqual(await s.list('nothing'), []);
});

test('JsonFileStore refuses names outside the data dir and reports broken JSON', async (t) => {
  const dir = tempDir(t);
  const s = new JsonFileStore(dir);
  for (const bad of ['../x.json', 'a/../../x.json', '/abs.json', 'x.txt', 'a\\b.json', '.hidden.json', 'a/.x.json', '../.json']) {
    await assert.rejects(s.read(bad), /invalid document name/, bad);
  }
  await s.write('backups/pre-update-0.1.2-0.2.0.json', { a: 1 });
  assert.deepStrictEqual(await s.read('backups/pre-update-0.1.2-0.2.0.json'), { a: 1 });
  fs.writeFileSync(path.join(dir, 'config.json'), '{broken');
  await assert.rejects(s.read('config.json'), /config.json is not valid JSON/);
});

test('ScryptHasher: verify right/wrong password, salted', async () => {
  const h = new ScryptHasher();
  const a = await h.hash('geheim123');
  assert.match(a, /^scrypt\$16384\$8\$1\$/);
  assert.notStrictEqual(a, await h.hash('geheim123'));
  assert.strictEqual(await h.verify('geheim123', a), true);
  assert.strictEqual(await h.verify('geheim124', a), false);
  assert.strictEqual(await h.verify('x', 'garbage'), false);
});

test('ConfigService: creates an empty config, validates saves, detects conflicts', async (t) => {
  const store = new JsonFileStore(tempDir(t));
  const svc = new ConfigService(store);
  assert.deepStrictEqual((await svc.load()).devices, []);
  assert.strictEqual(svc.revision, 1);
  let seen = 0;
  svc.onChange(() => seen++);
  assert.strictEqual(await svc.save(validConfig(), 1), 2);
  await assert.rejects(svc.save(validConfig(), 1), (e) => e.name === 'ConflictError' && e.current === 2);
  const bad = validConfig();
  bad.devices[0].banks = 0;
  await assert.rejects(svc.save(bad, 2), (e) => e.name === 'ValidationError');
  assert.strictEqual(svc.revision, 2, 'a refused save changes nothing');
  assert.strictEqual(seen, 1);
  const copy = svc.get();
  copy.devices = [];
  assert.strictEqual(svc.get().devices.length, 2, 'get() hands out copies');
  const again = new ConfigService(store);
  assert.deepStrictEqual(await again.load(), validConfig());
});

test('ConfigService refuses an invalid config.json on load', async (t) => {
  const store = new JsonFileStore(tempDir(t));
  const bad = validConfig();
  bad.groups[0].buttonIds = ['ghost'];
  await store.write('config.json', bad);
  await assert.rejects(new ConfigService(store).load(), /config.json groups\[0\].buttonIds\[0\]/);
});

test('roles: operator may fire, switch and use snapshots, not edit', () => {
  for (const p of ['chain.fire', 'bank.switch', 'snapshot.load', 'snapshot.save', 'config.read']) assert.ok(can('operator', p), p);
  for (const p of ['config.write', 'users.manage']) assert.ok(!can('operator', p), p);
  assert.ok(can('admin', 'users.manage'));
  assert.ok(!can('nobody', 'config.read'));
  assert.throws(() => can('admin', 'typo'), /unknown permission/);
});

test('UserService: setup once, login, last admin protected, events', async (t) => {
  const store = new JsonFileStore(tempDir(t));
  const users = new UserService(store, fakeHasher, fakeClock());
  await users.load();
  assert.strictEqual(users.setupNeeded, true);
  await assert.rejects(users.setup('admin', 'short'), (e) => e.issues[0].path === 'password');
  const [a, b] = await Promise.allSettled([users.setup('admin', 'geheim123'), users.setup('other', 'geheim123')]);
  assert.strictEqual(a.status, 'fulfilled');
  assert.strictEqual(b.status, 'rejected', 'a second setup at the same time is refused');
  assert.strictEqual(users.setupNeeded, false);
  assert.deepStrictEqual(await users.authenticate('ADMIN', 'geheim123'), { name: 'admin', role: 'admin' });
  assert.strictEqual(await users.authenticate('admin', 'wrong'), null);
  assert.strictEqual(await users.authenticate('ghost', 'geheim123'), null);
  await assert.rejects(users.create('Admin', 'geheim123', 'operator'), /exists already/);
  await assert.rejects(users.create('op', 'geheim123', 'root'), (e) => e.issues[0].path === 'role');
  await users.create('op', 'geheim123', 'operator');
  await assert.rejects(users.setRole('admin', 'operator'), /last admin/);
  await assert.rejects(users.remove('admin'), /last admin/);
  const events = [];
  users.onChange((ev, name) => events.push(`${ev}:${name}`));
  await users.setPassword('op', 'neuesPasswort');
  await users.remove('op');
  assert.deepStrictEqual(events, ['password:op', 'removed:op']);
  const reloaded = new UserService(store, fakeHasher, fakeClock());
  await reloaded.load();
  assert.deepStrictEqual(reloaded.list().map((u) => u.name), ['admin']);
  assert.ok(!JSON.stringify(reloaded.list()).includes('fake$'), 'list() never contains hashes');
});

test('sessions expire after idle time and can be ended per user', () => {
  const clock = fakeClock();
  let n = 0;
  const sm = new SessionManager(clock, { token: () => `t${++n}` }, { idleMs: 1000 });
  const s1 = sm.create('admin');
  const s2 = sm.create('Admin');
  clock.advance(900);
  assert.strictEqual(sm.touch(s1), 'admin');
  clock.advance(900);
  assert.strictEqual(sm.touch(s1), 'admin', 'sliding expiry');
  assert.strictEqual(sm.touch(s2), null, 'expired');
  const s3 = sm.create('admin');
  sm.destroyUser('ADMIN', s3);
  assert.strictEqual(sm.touch(s1), null);
  assert.strictEqual(sm.touch(s3), 'admin');
  assert.strictEqual(sm.touch(undefined), null);
});

test('login throttle locks an address after 5 failures for 60 s', () => {
  const clock = fakeClock();
  const th = new LoginThrottle(clock);
  for (let i = 0; i < 4; i++) th.fail('1.2.3.4');
  assert.strictEqual(th.retryAfter('1.2.3.4'), 0);
  th.fail('1.2.3.4');
  assert.strictEqual(th.retryAfter('1.2.3.4'), 60000);
  assert.strictEqual(th.retryAfter('5.6.7.8'), 0);
  clock.advance(60000);
  assert.strictEqual(th.retryAfter('1.2.3.4'), 0);
  th.fail('1.2.3.4');
  th.success('1.2.3.4');
  assert.strictEqual(th.retryAfter('1.2.3.4'), 0);
});
