'use strict';
// Phase 15: every API route against every role. A new route that forgets its permission fails here.
const test = require('node:test');
const assert = require('node:assert');
const { can } = require('../src/core/auth/Roles');
const { client } = require('./fixtures');
const { appHarness } = require('./harness');

// routes without a login (own checks: login, clone admin, /execute in the LAN, nothing secret) and routes for every logged-in user
const PUBLIC = [
  'GET /api/health', 'GET /api/auth/state', 'POST /api/auth/setup', 'POST /api/auth/login', 'GET /api/status',
  'GET /execute', 'GET /api/clone/info', 'GET /api/clone/backup', 'POST /api/clone/restore',
];
const ANY_USER = ['POST /api/auth/logout', 'PUT /api/auth/password', 'GET /api/update']; // update notice: every user
const NOT_CALLED = new Set(['POST /api/auth/logout', 'PUT /api/auth/password']); // would end the operator session

test('routes: public list fixed, 401 without login, 403 for the operator exactly where the role lacks the right', async (t) => {
  const { app, base, admin } = await appHarness(t);
  assert.strictEqual((await admin.call('POST', '/api/users', { name: 'op', password: 'bediener1', role: 'operator' })).status, 200);
  const op = client(base);
  assert.strictEqual((await op.call('POST', '/api/auth/login', { name: 'op', password: 'bediener1' })).status, 200);
  const anon = client(base);

  const routes = app.router.routes.map((r) => ({ key: `${r.method} ${r.pattern}`, ...r }));
  assert.deepStrictEqual(routes.filter((r) => r.opts.public).map((r) => r.key).sort(), [...PUBLIC].sort());
  assert.deepStrictEqual(routes.filter((r) => !r.opts.public && !r.opts.perm).map((r) => r.key).sort(), [...ANY_USER].sort());
  assert.ok(routes.length > 60);

  for (const r of routes) {
    if (r.opts.public || NOT_CALLED.has(r.key)) continue;
    const url = r.pattern.replace(/:([A-Za-z]+)/g, 'x-none');
    const body = r.method === 'GET' ? undefined : {};
    assert.strictEqual((await anon.call(r.method, url, body)).status, 401, `${r.key} without login`);
    const res = await op.call(r.method, url, body);
    if (!r.opts.perm || can('operator', r.opts.perm)) assert.ok(![401, 403].includes(res.status), `${r.key}: operator allowed, got ${res.status}`);
    else assert.strictEqual(res.status, 403, `${r.key}: operator must be refused`);
  }
});
