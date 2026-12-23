'use strict';
// Phase 15: the /live WebSocket entry point (LiveHub): login + same-origin checks, hello, broadcasts, sockets of
// ended sessions are closed at once (user removed, password changed, restore).
const test = require('node:test');
const assert = require('node:assert');
const WebSocket = require('ws');
const { client, validConfig } = require('./fixtures');
const { appHarness } = require('./harness');

const startApp = (t) => appHarness(t);

/** Opens /live; resolves {ws, messages, closed} after the first message, or {status} when the upgrade is refused. */
function open(port, { cookie, origin, path = '/live' } = {}) {
  return new Promise((resolve) => {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    if (origin) headers.Origin = origin;
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers });
    const messages = [];
    const closed = new Promise((r) => ws.on('close', (code) => r(code)));
    ws.on('unexpected-response', (_req, res) => resolve({ status: res.statusCode }));
    ws.on('error', (e) => resolve({ error: e.message }));
    ws.on('message', (d) => {
      messages.push(JSON.parse(d.toString()));
      if (messages.length === 1) resolve({ ws, messages, closed });
    });
  });
}

const until = async (fn, ms = 2000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
};

test('live: login and same origin required; hello; config broadcast; ended sessions are closed at once', async (t) => {
  const { app, port, base, admin } = await startApp(t);
  assert.strictEqual((await open(port)).status, 401, 'no cookie');
  assert.strictEqual((await open(port, { cookie: admin.cookie, origin: 'http://evil.example' })).status, 403);
  assert.strictEqual((await open(port, { cookie: admin.cookie, origin: 'null' })).status, 403);
  assert.ok((await open(port, { cookie: admin.cookie, path: '/other' })).error, 'other paths are dropped');

  const a = await open(port, { cookie: admin.cookie, origin: base });
  assert.strictEqual(a.messages[0].type, 'hello');
  for (const k of ['devices', 'runs', 'revision', 'tx', 'radios']) assert.ok(k in a.messages[0], k);
  t.after(() => a.ws.terminate());

  const r = await admin.call('PUT', '/api/config', { revision: app.config.revision, config: validConfig() });
  assert.strictEqual(r.status, 200);
  await until(() => a.messages.some((m) => m.type === 'config' && m.revision === r.data.revision));

  // an operator whose account is removed: the socket closes now (not after the 30 s recheck)
  assert.strictEqual((await admin.call('POST', '/api/users', { name: 'op', password: 'bediener1', role: 'operator' })).status, 200);
  const op = client(base);
  assert.strictEqual((await op.call('POST', '/api/auth/login', { name: 'op', password: 'bediener1' })).status, 200);
  const o = await open(port, { cookie: op.cookie, origin: base });
  assert.strictEqual((await admin.call('DELETE', '/api/users/op')).status, 204);
  const code = await Promise.race([o.closed, new Promise((r) => setTimeout(() => r('still open after 2 s'), 2000))]);
  assert.strictEqual(code, 4001);
  assert.strictEqual(a.ws.readyState, WebSocket.OPEN, 'other sessions stay');
});

test('live: a browser that stops reading is dropped instead of filling the memory; the others stay', async (t) => {
  const { app, port, base, admin } = await startApp(t);
  const a = await open(port, { cookie: admin.cookie, origin: base });
  const b = await open(port, { cookie: admin.cookie, origin: base });
  t.after(() => { a.ws.terminate(); b.ws.terminate(); });
  assert.strictEqual(app.live.clients.size, 2);
  b.ws._socket.pause(); // a sleeping laptop: the TCP connection stays, nothing is read any more
  const text = 'x'.repeat(256 * 1024);
  for (let i = 0; i < 400 && app.live.clients.size === 2; i += 1) {
    app.live.broadcast({ type: 'notice', text });
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.strictEqual(app.live.clients.size, 1, 'the stalled socket is gone');
  await until(() => a.messages.some((m) => m.type === 'notice'));
  assert.strictEqual(a.ws.readyState, WebSocket.OPEN, 'the reading browser stays');
});

test('live: a message larger than the keep-alive closes that socket (1009)', async (t) => {
  const { port, base, admin } = await startApp(t);
  const a = await open(port, { cookie: admin.cookie, origin: base });
  t.after(() => a.ws.terminate());
  a.ws.send('ping');
  a.ws.send('x'.repeat(8 * 1024));
  const code = await Promise.race([a.closed, new Promise((r) => setTimeout(() => r('still open after 2 s'), 2000))]);
  assert.strictEqual(code, 1009);
});
