'use strict';
const { Router, HttpError } = require('./Router');
const { loginKeys } = require('../core/auth/SessionManager');
const { ROLES } = require('../core/auth/Roles');

/**
 * REST API of phase 1: health, login/setup/logout, own password, configuration (read/write with revision),
 * user management. Every handler returns plain data; HttpServer turns it into JSON.
 */
function buildApiRoutes({ health, users, sessions, throttle, config, audit = { record: async () => {} } }) {
  const r = new Router();
  const me = (u) => (u ? { name: u.name, role: u.role, dashboardId: u.dashboardId, permissions: ROLES[u.role] } : null);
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
    audit.record({ user: user.name, action: 'users', text: `First admin "${user.name}" created` });
    login(ctx, user.name);
    return { user: me(user) };
  });

  r.post('/api/auth/login', { public: true }, async (ctx) => {
    const { name, password } = requireFields(ctx.body, 'name', 'password');
    const keys = loginKeys(ctx.ip, name);
    const user = await throttle.attempt(keys, () => users.authenticate(name, password), { clear: [keys[1]] });
    if (!user) throw new HttpError(401, 'wrong name or password');
    login(ctx, user.name);
    return { user: me(user) };
  });

  r.post('/api/auth/logout', {}, (ctx) => {
    sessions.destroy(ctx.sid);
    ctx.setSession(null);
  });

  r.put('/api/auth/password', {}, async (ctx) => {
    const { current, password } = requireFields(ctx.body, 'current', 'password');
    const keys = loginKeys(ctx.ip, ctx.user.name);
    const ok = await throttle.attempt(keys, () => users.authenticate(ctx.user.name, current), { clear: [keys[1]], what: 'wrong passwords' });
    if (!ok) throw new HttpError(403, 'current password is wrong');
    await users.setPassword(ctx.user.name, password); // ends all sessions of the user ...
    audit.record({ user: ctx.user.name, action: 'users', text: 'Own password changed' });
    login(ctx, ctx.user.name); // ... and this one continues with a fresh session id
  });

  r.get('/api/config', { perm: 'config.read' }, () => ({ revision: config.revision, config: config.get() }));

  // the list of listener rules has no limit, so the body may be as large as a restore
  r.put('/api/config', { perm: 'config.write', maxBody: 32 * 1024 * 1024 }, async (ctx) => {
    const { revision, config: next } = requireFields(ctx.body, 'revision', 'config');
    return { revision: await config.save(next, revision, { user: ctx.user.name }) };
  });

  r.get('/api/users', { perm: 'users.manage' }, () => users.list());

  r.post('/api/users', { perm: 'users.manage' }, async (ctx) => {
    const { name, password, role } = requireFields(ctx.body, 'name', 'password', 'role');
    const user = await users.create(name, password, role);
    audit.record({ user: ctx.user.name, action: 'users', text: `User "${user.name}" added (${user.role})` });
    return user;
  });

  r.put('/api/users/:name', { perm: 'users.manage' }, async (ctx) => {
    const body = requireFields(ctx.body);
    if (body.role !== undefined) {
      await users.setRole(ctx.params.name, body.role);
      audit.record({ user: ctx.user.name, action: 'users', text: `User "${ctx.params.name}": role ${body.role}` });
    }
    if (body.dashboardId !== undefined) { // the dashboard after the login
      const d = config.get().dashboards.find((x) => x.id === body.dashboardId);
      if (body.dashboardId !== null && !d) throw new HttpError(400, `dashboard "${body.dashboardId}" does not exist`);
      await users.setDashboard(ctx.params.name, body.dashboardId);
      audit.record({ user: ctx.user.name, action: 'users', text: `User "${ctx.params.name}": start dashboard ${d ? `"${d.name}"` : 'none'}` });
    }
    if (body.password !== undefined) {
      await users.setPassword(ctx.params.name, body.password);
      audit.record({ user: ctx.user.name, action: 'users', text: `User "${ctx.params.name}": password changed` });
    }
    return users.list().find((u) => u.name.toLowerCase() === ctx.params.name.toLowerCase());
  });

  r.delete('/api/users/:name', { perm: 'users.manage' }, async (ctx) => {
    await users.remove(ctx.params.name);
    audit.record({ user: ctx.user.name, action: 'users', text: `User "${ctx.params.name}" removed` });
  });

  return r;
}

module.exports = { buildApiRoutes };
