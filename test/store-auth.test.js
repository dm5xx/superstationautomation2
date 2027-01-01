'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { JsonFileStore } = require('../src/adapters/JsonFileStore');
const { ScryptHasher } = require('../src/adapters/ScryptHasher');
const { ConfigService } = require('../src/core/ConfigService');
const { UserService } = require('../src/core/auth/UserService');
const { SessionManager, LoginThrottle, loginKeys } = require('../src/core/auth/SessionManager');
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

test('ConfigService: parallel saves on the same revision -> one wins, one conflicts (no lost update)', async (t) => {
  const svc = new ConfigService(new JsonFileStore(tempDir(t)));
  await svc.load();
  const a = validConfig();
  const b = validConfig();
  b.devices = b.devices.slice(0, 1);
  const res = await Promise.allSettled([svc.save(a, 1), svc.save(b, 1)]);
  assert.deepStrictEqual(res.map((r) => r.status), ['fulfilled', 'rejected']);
  assert.strictEqual(res[1].reason.name, 'ConflictError');
  assert.strictEqual(svc.revision, 2);
  assert.strictEqual(svc.get().devices.length, 2);
  // update() reads inside the queue: it sees a save that is still being written and builds on it
  const c = validConfig();
  c.devices[0].name = 'Renamed';
  const p1 = svc.save(c, 2);
  const p2 = svc.update((cfg) => { cfg.devices[1].name = 'Also'; });
  assert.deepStrictEqual(await Promise.all([p1, p2]), [3, 4]);
  assert.deepStrictEqual(svc.get().devices.map((d) => d.name), ['Renamed', 'Also']);
  assert.strictEqual(await svc.update(() => false), 4, 'false = nothing saved');
  await assert.rejects(svc.update(() => { throw new Error('nope'); }), /nope/);
  assert.strictEqual(await svc.update(() => false), 4, 'the queue goes on after a failed job');
});

test('ConfigService: a listener that throws neither fails the stored save nor skips the listeners after it', async (t) => {
  const logs = [];
  const svc = new ConfigService(new JsonFileStore(tempDir(t)), undefined, undefined, (m) => logs.push(m));
  await svc.load();
  const seen = [];
  svc.onChange(() => seen.push('first'));
  svc.onChange(() => { throw new Error('Invalid URL'); });
  svc.onChange((cfg, revision) => seen.push(`last ${revision}`));
  assert.strictEqual(await svc.save(validConfig(), 1), 2);
  assert.deepStrictEqual(seen, ['first', 'last 2']);
  assert.strictEqual(svc.get().devices.length, 2);
  assert.strictEqual(logs.length, 1);
  assert.match(logs[0], /config listener: .*Invalid URL/);
  assert.strictEqual(await svc.update((cfg) => { cfg.devices[0].name = 'Renamed'; }), 3, 'the queue goes on');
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
  assert.deepStrictEqual(await users.authenticate('ADMIN', 'geheim123'), { name: 'admin', role: 'admin', dashboardId: null });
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

/** JsonFileStore whose writes can be made to fail (disk full) or to take their time. */
function shakyStore(t) {
  const real = new JsonFileStore(tempDir(t));
  const store = {
    fail: false, delay: 0, writes: 0,
    read: (name) => real.read(name),
    async write(name, doc) {
      store.writes += 1;
      const copy = structuredClone(doc);
      if (store.delay) await new Promise((r) => setTimeout(r, store.delay));
      if (store.fail) throw new Error('disk full');
      return real.write(name, copy);
    },
  };
  return store;
}

test('UserService: a change that cannot be written is not live in memory either, and sends no event', async (t) => {
  const store = shakyStore(t);
  const users = new UserService(store, fakeHasher, fakeClock());
  await users.load();
  await users.setup('admin', 'geheim123');
  await users.create('op', 'geheim123', 'operator');
  const events = [];
  users.onChange((ev, name) => events.push(`${ev}:${name}`));
  const before = JSON.stringify(users.list());
  store.fail = true;
  await assert.rejects(users.create('new', 'geheim123', 'operator'), /disk full/);
  await assert.rejects(users.setPassword('op', 'neuesPasswort'), /disk full/);
  await assert.rejects(users.setRole('op', 'admin'), /disk full/);
  await assert.rejects(users.setDashboard('op', 'main'), /disk full/);
  await assert.rejects(users.remove('op'), /disk full/);
  await assert.rejects(users.replace({ users: [{ name: 'boss', role: 'admin', hash: 'fake$geheim123', dashboardId: null }] }), /disk full/);
  assert.strictEqual(JSON.stringify(users.list()), before);
  assert.strictEqual(users.find('new'), null);
  assert.deepStrictEqual(await users.authenticate('op', 'geheim123'), { name: 'op', role: 'operator', dashboardId: null }, 'the old password still counts');
  assert.strictEqual(await users.authenticate('op', 'neuesPasswort'), null);
  assert.deepStrictEqual(events, []);
  store.fail = false;
  await users.setRole('op', 'admin'); // the queue goes on after failed writes
  await users.setDashboard('op', 'main');
  await users.setPassword('op', 'neuesPasswort');
  await users.remove('admin');
  assert.deepStrictEqual(events, ['password:op', 'removed:admin']);
  const reloaded = new UserService(store, fakeHasher, fakeClock());
  await reloaded.load();
  assert.deepStrictEqual(reloaded.list().map(({ name, role, dashboardId }) => ({ name, role, dashboardId })), [{ name: 'op', role: 'admin', dashboardId: 'main' }]);
  assert.deepStrictEqual(await reloaded.authenticate('op', 'neuesPasswort'), { name: 'op', role: 'admin', dashboardId: 'main' });
});

test('UserService: changes at the same time are written one after another, none is lost', async (t) => {
  const store = shakyStore(t);
  const users = new UserService(store, fakeHasher, fakeClock());
  await users.load();
  await users.setup('admin', 'geheim123');
  await users.create('a', 'geheim123', 'admin');
  store.delay = 20;
  const res = await Promise.allSettled([
    users.create('b', 'geheim123', 'operator'), users.create('B', 'geheim123', 'operator'), users.setDashboard('a', 'main'),
    users.setRole('admin', 'operator'), users.setRole('a', 'operator'), users.remove('a'),
  ]);
  assert.deepStrictEqual(res.map((r) => r.status), ['fulfilled', 'rejected', 'fulfilled', 'fulfilled', 'rejected', 'rejected']);
  assert.match(res[1].reason.message, /exists already/);
  assert.match(res[4].reason.message, /last admin/, 'checked on the state the earlier change left');
  assert.match(res[5].reason.message, /last admin/);
  const reloaded = new UserService(store, fakeHasher, fakeClock());
  await reloaded.load();
  const want = [{ name: 'admin', role: 'operator', dashboardId: null }, { name: 'a', role: 'admin', dashboardId: 'main' }, { name: 'b', role: 'operator', dashboardId: null }];
  assert.deepStrictEqual(reloaded.list().map(({ name, role, dashboardId }) => ({ name, role, dashboardId })), want);
  assert.deepStrictEqual(users.list(), reloaded.list(), 'memory and file agree');
});

test('UserService: a user that was still being created while a factory reset emptied the list is refused (no station without an admin)', async (t) => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const slow = { ...fakeHasher, hash: async (p) => { if (p === 'langsam123') await gate; return fakeHasher.hash(p); } };
  const users = new UserService(new JsonFileStore(tempDir(t)), slow, fakeClock());
  await users.load();
  await users.setup('admin', 'geheim123');
  const op = users.create('op', 'langsam123', 'operator');
  await users.replace({ schemaVersion: 2, users: [] });
  release();
  await assert.rejects(op, (e) => e.name === 'AuthError' && e.status === 409 && /first admin/.test(e.message));
  assert.strictEqual(users.setupNeeded, true);
  await users.setup('chef', 'geheim123');
  assert.deepStrictEqual(users.list().map((u) => u.name), ['chef']);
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

test('looking at a session does not keep it alive; a used one renews its cookie once per 1/14 of the idle time', () => {
  const clock = fakeClock();
  const sm = new SessionManager(clock, { token: () => 'a' }, { idleMs: 1400 });
  const id = sm.create('admin');
  assert.strictEqual(sm.cookieDue(id), false, 'just set at the login');
  clock.advance(700);
  assert.strictEqual(sm.touch(id, false), 'admin');
  assert.strictEqual(sm.cookieDue(id), true);
  assert.strictEqual(sm.cookieDue(id), false, 'once');
  clock.advance(701);
  assert.strictEqual(sm.touch(id, false), null, 'the look at 700 did not count as use');
  assert.strictEqual(sm.cookieDue(id), false, 'ended');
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

test('login throttle attempt: parallel checks cannot pass the limit; per name; a good login clears only its name', async () => {
  const clock = fakeClock();
  const th = new LoginThrottle(clock);
  const admin = loginKeys('1.2.3.4', 'Admin');
  assert.deepStrictEqual(admin, ['ip:1.2.3.4', 'name:admin']);
  // 5 parallel wrong attempts are let in, the 6th is refused while they run
  const running = [];
  const resolvers = [];
  for (let i = 0; i < 5; i++) running.push(th.attempt(admin, () => new Promise((r) => resolvers.push(r))));
  await assert.rejects(th.attempt(admin, async () => true), (e) => e.status === 429 && e.headers['Retry-After'] === '1');
  for (const r of resolvers) r(false);
  assert.deepStrictEqual(await Promise.all(running), [false, false, false, false, false]);
  await assert.rejects(th.attempt(admin, async () => true), (e) => e.status === 429 && /60 s/.test(e.message));
  await assert.rejects(th.attempt(loginKeys('9.9.9.9', 'admin'), async () => true), { status: 429 }, 'the name is locked from every address');
  clock.advance(60000);

  // an operator cannot reset the address counter with their own good login
  const op = loginKeys('5.5.5.5', 'op');
  const guess = loginKeys('5.5.5.5', 'admin');
  for (let i = 0; i < 4; i++) assert.strictEqual(await th.attempt(guess, async () => false), false);
  assert.ok(await th.attempt(op, async () => ({ name: 'op' }), { clear: [op[1]] }));
  await th.attempt(guess, async () => false); // the 5th failure of that address
  await assert.rejects(th.attempt(op, async () => true), { status: 429 }, 'the address is locked');
  clock.advance(60000);

  // a 401 thrown by the check counts; other errors do not
  const k = loginKeys('7.7.7.7', 'x');
  await assert.rejects(th.attempt(k, async () => { const e = new Error('no'); e.status = 401; throw e; }), { status: 401 });
  await assert.rejects(th.attempt(k, async () => { throw new Error('disk'); }), /disk/);
  assert.strictEqual(th.entries.get(k[0]).count, 1);
  assert.strictEqual(th.pending.size, 0);
});

test('JsonFileStore: a rename briefly refused (Windows EPERM) is retried; refused for good -> error, no temp file left', async (t) => {
  const fsp = require('node:fs/promises');
  const dir = tempDir(t);
  const store = new JsonFileStore(dir);
  const orig = fsp.rename;
  t.after(() => { fsp.rename = orig; });
  let fails = 2;
  fsp.rename = async (...a) => {
    if (fails-- > 0) throw Object.assign(new Error('busy'), { code: 'EPERM' });
    return orig(...a);
  };
  await store.write('a.json', { x: 1 });
  assert.deepStrictEqual(await store.read('a.json'), { x: 1 });
  fsp.rename = async () => { throw Object.assign(new Error('held'), { code: 'EBUSY' }); };
  await assert.rejects(store.write('a.json', { x: 2 }), /held/);
  assert.deepStrictEqual(require('node:fs').readdirSync(dir), ['a.json'], 'no temp file left');
  fsp.rename = async () => { throw Object.assign(new Error('disk'), { code: 'EIO' }); };
  await assert.rejects(store.write('a.json', { x: 3 }), /disk/, 'other errors are not retried');
  fsp.rename = orig;
  assert.deepStrictEqual(await store.read('a.json'), { x: 1 }, 'the old document stays');
});

test('login throttle: guessed names cannot fill the memory (key length capped, ended entries swept)', () => {
  const clock = fakeClock();
  const th = new LoginThrottle(clock);
  // no user name is longer than 40 characters: longer ones share a short key
  const long = loginKeys('1.2.3.4', 'A'.repeat(100000))[1];
  assert.ok(long.length <= 50, `key length ${long.length}`);
  assert.notStrictEqual(long, loginKeys('1.2.3.4', 'a'.repeat(40))[1], 'never the key of a possible user');
  assert.strictEqual(long, loginKeys('1.2.3.4', 'a'.repeat(41) + 'b')[1]);

  for (let i = 0; i < 3000; i++) th.fail(`name:n${i}`);
  assert.strictEqual(th.entries.size, 3000, 'entries inside their window stay');
  th.fail('name:locked');
  for (let i = 0; i < 4; i++) th.fail('name:locked'); // locked for 60 s from now
  clock.advance(15 * 60000 + 1);
  th.fail('name:new');
  assert.deepStrictEqual([...th.entries.keys()], ['name:new'], 'windows that ended are dropped at the next failure');

  // a flood inside one window never passes the hard cap; the oldest entries go first
  for (let i = 0; i < 25000; i++) th.fail(`name:f${i}`);
  assert.ok(th.entries.size <= 20000, `size ${th.entries.size}`);
  assert.ok(th.entries.has('name:f24999'));
});
