'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { createApp } = require('../src/app/App');
const { byteRange } = require('../src/server/HttpServer');
const { validConfig, tempDir, client, fakeClock } = require('./fixtures');

async function startApp(t) {
  const app = await createApp({ dataDir: tempDir(t), log: () => {} });
  const port = await app.listen(0);
  t.after(() => app.close());
  return { app, base: `http://127.0.0.1:${port}` };
}

test('first run: setup creates the admin once and logs in', async (t) => {
  const { base } = await startApp(t);
  const c = client(base);
  assert.deepStrictEqual((await c.call('GET', '/api/auth/state')).data, { setupNeeded: true, user: null });
  assert.strictEqual((await c.call('GET', '/api/config')).status, 401);
  const r = await c.call('POST', '/api/auth/setup', { name: 'dm5xx', password: 'geheim123' });
  assert.strictEqual(r.status, 200);
  assert.match(r.setCookie, /^ssa_sid=[\w-]+; Max-Age=\d+; Path=\/; HttpOnly; SameSite=Strict$/);
  assert.strictEqual(r.data.user.role, 'admin');
  assert.strictEqual((await client(base).call('POST', '/api/auth/setup', { name: 'evil', password: 'geheim123' })).status, 409);
  const state = (await c.call('GET', '/api/auth/state')).data;
  assert.strictEqual(state.setupNeeded, false);
  assert.ok(state.user.permissions.includes('users.manage'));
});

test('roles: operator reads config but cannot change it or manage users', async (t) => {
  const { base } = await startApp(t);
  const admin = client(base);
  await admin.call('POST', '/api/auth/setup', { name: 'admin', password: 'geheim123' });
  assert.strictEqual((await admin.call('POST', '/api/users', { name: 'op', password: 'bediener1', role: 'operator' })).status, 200);
  const op = client(base);
  assert.strictEqual((await op.call('POST', '/api/auth/login', { name: 'op', password: 'bediener1' })).status, 200);
  const cfg = await op.call('GET', '/api/config');
  assert.strictEqual(cfg.status, 200);
  assert.strictEqual((await op.call('PUT', '/api/config', { revision: cfg.data.revision, config: validConfig() })).status, 403);
  assert.strictEqual((await op.call('GET', '/api/users')).status, 403);
  // demote/promote applies at once, without new login
  await admin.call('PUT', '/api/users/op', { role: 'admin' });
  assert.strictEqual((await op.call('GET', '/api/users')).status, 200);
  // removing the user ends its sessions
  await admin.call('PUT', '/api/users/op', { role: 'operator' });
  assert.strictEqual((await admin.call('DELETE', '/api/users/op')).status, 204);
  assert.strictEqual((await op.call('GET', '/api/config')).status, 401);
  assert.strictEqual((await admin.call('DELETE', '/api/users/admin')).status, 409, 'last admin stays');
});

test('byteRange: one range, open ends, outside the file; anything else is ignored', () => {
  assert.deepStrictEqual(byteRange('bytes=0-', 10), { start: 0, end: 9 });
  assert.deepStrictEqual(byteRange('bytes=2-4', 10), { start: 2, end: 4 });
  assert.deepStrictEqual(byteRange('bytes=2-99', 10), { start: 2, end: 9 });
  assert.deepStrictEqual(byteRange('bytes=-3', 10), { start: 7, end: 9 });
  assert.deepStrictEqual(byteRange('bytes=-99', 10), { start: 0, end: 9 });
  assert.strictEqual(byteRange('bytes=10-', 10), false);
  assert.strictEqual(byteRange('bytes=-0', 10), false);
  assert.strictEqual(byteRange('bytes=0-', 0), false);
  for (const h of [undefined, '', 'bytes=-', 'bytes=4-2', 'bytes=0-1,3-4', 'items=0-1']) assert.strictEqual(byteRange(h, 10), null, String(h));
});

test('static files: parts of a file (a browser seeks in a film)', async (t) => {
  const { base } = await startApp(t);
  const get = (range, method = 'GET') => fetch(`${base}/manual/README.md`, { method, headers: range ? { Range: range } : {} });
  const whole = Buffer.from(await (await get()).arrayBuffer());
  const part = await get('bytes=5-9');
  assert.strictEqual(part.status, 206);
  assert.strictEqual(part.headers.get('content-range'), `bytes 5-9/${whole.length}`);
  assert.strictEqual(part.headers.get('content-length'), '5');
  assert.deepStrictEqual(Buffer.from(await part.arrayBuffer()), whole.subarray(5, 10));
  const outside = await get(`bytes=${whole.length}-`);
  assert.strictEqual(outside.status, 416);
  assert.strictEqual(outside.headers.get('content-range'), `bytes */${whole.length}`);
  const etag = part.headers.get('etag');
  const ask = async (headers) => (await fetch(`${base}/manual/README.md`, { headers })).status;
  assert.strictEqual(await ask({ 'If-None-Match': `"x", W/${etag}` }), 304);
  assert.strictEqual(await ask({ 'If-None-Match': '"x"' }), 200);
  assert.strictEqual(await ask({ Range: 'bytes=5-9', 'If-Range': etag }), 206);
  assert.strictEqual(await ask({ Range: 'bytes=5-9', 'If-Range': '"older"' }), 200, 'another file: the whole one');
  const head = await get('bytes=5-9', 'HEAD');
  assert.strictEqual(head.status, 200);
  assert.strictEqual(head.headers.get('accept-ranges'), 'bytes');
  assert.strictEqual(head.headers.get('content-length'), String(whole.length));
});

test('config: save with revision, validation issues, conflict', async (t) => {
  const { base } = await startApp(t);
  const c = client(base);
  await c.call('POST', '/api/auth/setup', { name: 'admin', password: 'geheim123' });
  const { revision } = (await c.call('GET', '/api/config')).data;
  const bad = validConfig();
  bad.buttons[0].steps[0].pin = 99;
  const r1 = await c.call('PUT', '/api/config', { revision, config: bad });
  assert.strictEqual(r1.status, 400);
  assert.deepStrictEqual(r1.data.issues.map((i) => i.path), ['buttons[0].steps[0].pin']);
  const r2 = await c.call('PUT', '/api/config', { revision, config: validConfig() });
  assert.deepStrictEqual(r2, { ...r2, status: 200, data: { revision: revision + 1 } });
  assert.strictEqual((await c.call('PUT', '/api/config', { revision, config: validConfig() })).status, 409);
  assert.deepStrictEqual((await c.call('GET', '/api/config')).data.config, validConfig());
});

test('login: wrong password, throttle, logout, own password change', async (t) => {
  const { base } = await startApp(t);
  const c = client(base);
  await c.call('POST', '/api/auth/setup', { name: 'admin', password: 'geheim123' });
  const other = client(base);
  assert.strictEqual((await other.call('POST', '/api/auth/login', { name: 'admin', password: 'geheim123' })).status, 200);
  assert.strictEqual((await c.call('PUT', '/api/auth/password', { current: 'falsch', password: 'neuesPasswort' })).status, 403);
  assert.strictEqual((await c.call('PUT', '/api/auth/password', { current: 'geheim123', password: 'neuesPasswort' })).status, 204);
  assert.strictEqual((await c.call('GET', '/api/config')).status, 200, 'own session continues');
  assert.strictEqual((await other.call('GET', '/api/config')).status, 401, 'other sessions end');
  assert.strictEqual((await c.call('POST', '/api/auth/logout')).status, 204);
  assert.strictEqual((await c.call('GET', '/api/config')).status, 401);
  // the wrong "current" password above counts for this address (a good password clears only the name)
  for (let i = 0; i < 4; i++) assert.strictEqual((await c.call('POST', '/api/auth/login', { name: 'admin', password: 'x' })).status, 401);
  const locked = await c.call('POST', '/api/auth/login', { name: 'admin', password: 'neuesPasswort' });
  assert.strictEqual(locked.status, 429);
  assert.strictEqual(locked.headers.get('retry-after'), '60');
});

test('request hygiene: JSON only, size limit, unknown routes, static files only from public/', async (t) => {
  const { base } = await startApp(t);
  const c = client(base);
  assert.strictEqual((await c.call('POST', '/api/auth/login', 'name=a&password=b', { 'Content-Type': 'application/x-www-form-urlencoded' })).status, 415);
  assert.strictEqual((await c.call('POST', '/api/auth/login', '{bad')).status, 400);
  assert.strictEqual((await c.call('POST', '/api/auth/login', { name: 'x'.repeat(2 * 1024 * 1024), password: 'y' })).status, 413);
  assert.strictEqual((await c.call('GET', '/api/nope')).status, 404);
  assert.strictEqual((await c.call('DELETE', '/api/config')).status, 405);
  const index = await fetch(`${base}/`);
  assert.strictEqual(index.status, 200);
  assert.match(index.headers.get('content-security-policy'), /default-src 'self'/);
  assert.strictEqual(index.headers.get('x-content-type-options'), 'nosniff');
  assert.strictEqual((await fetch(`${base}/..%2fpackage.json`)).status, 404);
  assert.strictEqual((await fetch(`${base}/%2e%2e/%2e%2e/package.json`)).status, 404);
  assert.strictEqual((await fetch(`${base}/%00`)).status, 400, 'NUL byte: no 500');
  assert.strictEqual((await fetch(`${base}/manual/a%00.md`)).status, 400);
  // raw request without URL normalisation by fetch
  const status = await new Promise((resolve) => {
    http.get(`${base}/../package.json`, (res) => { res.resume(); resolve(res.statusCode); });
  });
  assert.strictEqual(status, 404);
  assert.strictEqual((await c.call('GET', '/api/health')).data.name, 'superstationautomation2');
  // phase 14: the manual folder and the Markdown renderer for the Help tab, nothing outside the folder
  const md = await fetch(`${base}/manual/README.md`);
  assert.strictEqual(md.status, 200);
  assert.match(md.headers.get('content-type'), /text\/markdown/);
  assert.match(await md.text(), /# SSA² user manual/);
  assert.strictEqual((await fetch(`${base}/manual/img/overview.png`)).headers.get('content-type'), 'image/png');
  assert.match(await (await fetch(`${base}/vendor/marked.esm.js`)).text(), /export/);
  assert.strictEqual((await fetch(`${base}/manual/..%2f..%2fpackage.json`)).status, 404);
  assert.strictEqual((await fetch(`${base}/manual/`)).status, 404);
  const raw = await new Promise((resolve) => {
    http.get(`${base}/manual/../../package.json`, (res) => { res.resume(); resolve(res.statusCode); });
  });
  assert.strictEqual(raw, 404);
});

test('phase 3 API: bank switch with 409 codes, snapshots save/list/load/delete, operator rights', async (t) => {
  const { fakeConnection } = require('./fixtures');
  const conns = {};
  const app = await createApp({ dataDir: tempDir(t), log: () => {}, createConnection: (d) => { conns[d.id] = fakeConnection(d); return conns[d.id]; } });
  const port = await app.listen(0);
  t.after(() => app.close());
  const a = client(`http://127.0.0.1:${port}`);
  await a.call('POST', '/api/auth/setup', { name: 'admin', password: 'secret123' });
  const { data } = await a.call('GET', '/api/config');
  const cfg = { ...data.config, devices: [{ id: 'rem', name: 'REM', kind: 'dc3', host: 'h', port: 59, transport: 'ws', banks: 2, txSource: 'ptt', holdMs: 0, simulated: false, heartbeatMs: 5000, failLimit: 3, offlineAfterMs: 30000, offlineButtonId: null, onlineButtonId: null, pos: null }] };
  assert.strictEqual((await a.call('PUT', '/api/config', { revision: data.revision, config: cfg })).status, 200);
  await a.call('POST', '/api/users', { name: 'op', password: 'secret123', role: 'operator' });
  const o = client(`http://127.0.0.1:${port}`);
  await o.call('POST', '/api/auth/login', { name: 'op', password: 'secret123' });

  let r = await o.call('POST', '/api/devices/rem/switch', { bank: 1, pin: 2, on: true });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.data.status.values, [0, 4]);
  conns.rem.ptt(0, true);
  r = await o.call('POST', '/api/devices/rem/switch', { bank: 1, pin: 2, on: false });
  assert.deepStrictEqual([r.status, r.data.code, r.data.state], [409, 'tx', 'tx']);
  conns.rem.ptt(0, false);
  r = await o.call('POST', '/api/devices/rem/switch', { bank: 5, pin: 2, on: false });
  assert.strictEqual(r.status, 400);

  r = await o.call('POST', '/api/snapshots', { name: 'cq', devices: ['rem'] });
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await o.call('POST', '/api/snapshots', { name: 'cq', devices: ['rem'] })).data.code, 'exists');
  assert.deepStrictEqual((await o.call('GET', '/api/snapshots')).data.snapshots.map((s) => s.name), ['cq']);
  r = await o.call('POST', '/api/snapshots/cq/load');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.run.title, 'Snapshot cq');
  assert.strictEqual((await o.call('GET', '/api/snapshots/nope')).status, 404);
  r = await o.call('POST', '/api/runs/nope/override', { deviceId: 'rem' });
  assert.strictEqual(r.status, 404);
  assert.strictEqual((await o.call('DELETE', '/api/snapshots/cq')).status, 204);
});

test('phase 4 API: Flex state, rules on/off by the operator (saved, logged), bad input', async (t) => {
  const { app, base } = await startApp(t);
  const admin = client(base);
  await admin.call('POST', '/api/auth/setup', { name: 'admin', password: 'geheim123' });
  const cfg = validConfig();
  cfg.flexRadios[0].host = '127.0.0.1';
  cfg.flexRadios[0].port = 9; // nothing listens: the radio stays offline
  assert.strictEqual((await admin.call('PUT', '/api/config', { revision: 1, config: cfg })).status, 200);
  await admin.call('POST', '/api/users', { name: 'op', password: 'bediener1', role: 'operator' });
  const op = client(base);
  await op.call('POST', '/api/auth/login', { name: 'op', password: 'bediener1' });

  const list = await op.call('GET', '/api/flex');
  assert.strictEqual(list.status, 200);
  assert.deepStrictEqual(list.data.radios.map((r) => [r.id, r.online, r.usable, r.rulesEnabled]), [['flex', false, false, true]]);
  assert.deepStrictEqual(list.data.radios[0].rule, { fired: null, pending: null, slices: {} });
  assert.strictEqual(app.guard.state('remotius'), 'unknown', 'device of the 20 m rule chain: Flex not connected');

  const off = await op.call('PUT', '/api/flex/flex/rules', { enabled: false });
  assert.strictEqual(off.status, 200);
  assert.strictEqual(app.config.get().flexRadios[0].rulesEnabled, false);
  assert.strictEqual((await op.call('PUT', '/api/flex/flex/rules', { enabled: 'no' })).status, 400);
  assert.strictEqual((await op.call('PUT', '/api/flex/nope/rules', { enabled: true })).status, 404);
  await app.runLog.queue;
  const day = (await app.runLog.days())[0];
  assert.ok((await app.runLog.read(day)).some((e) => e.event === 'flex-rules' && e.user === 'op' && e.enabled === false));
});

test('session: only use keeps it alive and renews the cookie, what a page fetches by itself does not', async (t) => {
  const DAY = 24 * 3600 * 1000;
  const clock = fakeClock();
  const app = await createApp({ dataDir: tempDir(t), log: () => {}, clock });
  const port = await app.listen(0);
  t.after(() => app.close());
  const c = client(`http://127.0.0.1:${port}`);
  await c.call('POST', '/api/auth/setup', { name: 'admin', password: 'geheim123' });
  clock.advance(8 * DAY);
  const look = await c.call('GET', '/api/config');
  assert.strictEqual(look.status, 200);
  assert.strictEqual(look.setCookie, null, 'a look renews nothing');
  clock.advance(5 * DAY); // day 13
  const use = await c.call('GET', '/api/config', undefined, { 'X-SSA-Active': '1' });
  assert.strictEqual(use.status, 200);
  assert.match(use.setCookie, /Max-Age=1209600/, 'the cookie lives 14 days again');
  clock.advance(13 * DAY); // day 26: alive because of the use on day 13, not of the look on day 8
  assert.strictEqual((await c.call('GET', '/api/config')).status, 200);
  clock.advance(2 * DAY); // day 28: 15 days after the last use, the look on day 26 did not count
  assert.strictEqual((await c.call('GET', '/api/config')).status, 401);
});

test('session: a slow request does not bring back the cookie of a session that ended meanwhile', async (t) => {
  const DAY = 24 * 3600 * 1000;
  const clock = fakeClock();
  const app = await createApp({ dataDir: tempDir(t), log: () => {}, clock });
  const base = `http://127.0.0.1:${await app.listen(0)}`;
  t.after(() => app.close());
  const c = client(base);
  await c.call('POST', '/api/auth/setup', { name: 'admin', password: 'geheim123' });
  let release;
  const held = new Promise((r) => { release = r; });
  let entered;
  const inside = new Promise((r) => { entered = r; });
  app.router.post('/api/slow', {}, async () => { entered(); await held; return { ok: true }; });
  clock.advance(2 * DAY); // the cookie is due for renewal
  const old = c.cookie;
  const slow = fetch(`${base}/api/slow`, { method: 'POST', headers: { Cookie: old, 'Content-Type': 'application/json' }, body: '{}' });
  await inside;
  const changed = await c.call('PUT', '/api/auth/password', { current: 'geheim123', password: 'geheim456' });
  assert.strictEqual(changed.status, 204);
  assert.notStrictEqual(c.cookie, old, 'a fresh session id');
  release();
  const late = await slow;
  assert.strictEqual(late.status, 200);
  assert.strictEqual(late.headers.get('set-cookie'), null, 'the ended session id is not sent again');
  // a login while the old session is due for renewal answers with the new id
  clock.advance(2 * DAY);
  const before = c.cookie;
  const again = await c.call('POST', '/api/auth/login', { name: 'admin', password: 'geheim456' });
  assert.strictEqual(again.status, 200);
  assert.notStrictEqual(c.cookie, before);
  assert.strictEqual((await c.call('GET', '/api/config')).status, 200);
});
