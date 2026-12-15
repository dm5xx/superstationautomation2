'use strict';
const { Router, HttpError } = require('./Router');
const { ROLES } = require('../core/auth/Roles');

/**
 * REST API of phase 1: health, login/setup/logout, own password, configuration (read/write with revision),
 * user management. Every handler returns plain data; HttpServer turns it into JSON.
 */
function buildApiRoutes({ health, users, sessions, throttle, config }) {
  const r = new Router();
  const me = (u) => (u ? { name: u.name, role: u.role, permissions: ROLES[u.role] } : null);
  const login = (ctx, name) => ctx.setSession(sessions.create(name), sessions.idleMs);
  const requireFields = (body, ...keys) => {
    if (!body || typeof body !== 'object') throw new HttpError(400, 'JSON body required');
    for (const k of keys) if (!(k in body)) throw new HttpError(400, `"${k}" is required`);
    return body;
  };

  r.get('/api/health', { public: true }, () => health.snapshot());

  r.get('/api/auth/state', { public: true }, (ctx) => ({ setupNeeded: users.setupNeeded, user: me(ctx.user) }));

  r.post('/api/auth/setup', { public: true }, async (ctx) => {
    const { name, password } = requireFields(ctx.body, 'name', 'password');
    const user = await users.setup(name, password);
    login(ctx, user.name);
    return { user: me(user) };
  });

  r.post('/api/auth/login', { public: true }, async (ctx) => {
    const { name, password } = requireFields(ctx.body, 'name', 'password');
    const wait = throttle.retryAfter(ctx.ip);
    if (wait > 0) {
      const e = new HttpError(429, `too many failed logins, try again in ${Math.ceil(wait / 1000)} s`);
      e.headers = { 'Retry-After': String(Math.ceil(wait / 1000)) };
      throw e;
    }
    const user = await users.authenticate(name, password);
    if (!user) {
      throttle.fail(ctx.ip);
      throw new HttpError(401, 'wrong name or password');
    }
    throttle.success(ctx.ip);
    login(ctx, user.name);
    return { user: me(user) };
  });

  r.post('/api/auth/logout', {}, (ctx) => {
    sessions.destroy(ctx.sid);
    ctx.setSession(null);
  });

  r.put('/api/auth/password', {}, async (ctx) => {
    const { current, password } = requireFields(ctx.body, 'current', 'password');
    if (!(await users.authenticate(ctx.user.name, current))) throw new HttpError(403, 'current password is wrong');
    await users.setPassword(ctx.user.name, password); // ends all sessions of the user ...
    login(ctx, ctx.user.name); // ... and this one continues with a fresh session id
  });

  r.get('/api/config', { perm: 'config.read' }, () => ({ revision: config.revision, config: config.get() }));

  r.put('/api/config', { perm: 'config.write' }, async (ctx) => {
    const { revision, config: next } = requireFields(ctx.body, 'revision', 'config');
    return { revision: await config.save(next, revision) };
  });

  r.get('/api/users', { perm: 'users.manage' }, () => users.list());

  r.post('/api/users', { perm: 'users.manage' }, async (ctx) => {
    const { name, password, role } = requireFields(ctx.body, 'name', 'password', 'role');
    return users.create(name, password, role);
  });

  r.put('/api/users/:name', { perm: 'users.manage' }, async (ctx) => {
    const body = requireFields(ctx.body);
    if (body.role !== undefined) await users.setRole(ctx.params.name, body.role);
    if (body.password !== undefined) await users.setPassword(ctx.params.name, body.password);
    return users.list().find((u) => u.name.toLowerCase() === ctx.params.name.toLowerCase());
  });

  r.delete('/api/users/:name', { perm: 'users.manage' }, async (ctx) => {
    await users.remove(ctx.params.name);
  });

  return r;
}

module.exports = { buildApiRoutes };
