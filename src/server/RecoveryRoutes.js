'use strict';
const { HttpError } = require('./Router');

/**
 * Routes of the recovery mode (phase 10): the only API while SSA² cannot start on its data. Everything is public;
 * restoring needs an admin name + password in the request (checked by RecoveryService), with the login throttle.
 * `onRestored` restarts SSA² on the same address after the answer went out.
 */
function addRecoveryRoutes(r, { recovery, throttle, app, onRestored }) {
  const nameOf = (ctx) => {
    const name = ctx.body && ctx.body.name;
    if (typeof name !== 'string' || !name) throw new HttpError(400, '"name" (backup file) is required');
    return name;
  };
  r.get('/api/health', { public: true }, () => ({ ok: true, name: app.name, version: app.version, recovery: true }));
  r.get('/api/auth/state', { public: true }, () => ({ recovery: true, setupNeeded: false, user: null }));
  r.get('/api/recovery', { public: true }, () => recovery.state());
  r.post('/api/recovery/preview', { public: true }, async (ctx) => {
    const s = await recovery.preview(nameOf(ctx));
    return { ...s, users: s.users.length }; // no user names before a login
  });
  r.post('/api/recovery/restore', { public: true }, async (ctx) => {
    const wait = throttle.retryAfter(ctx.ip);
    if (wait > 0) {
      const e = new HttpError(429, `too many failed logins, try again in ${Math.ceil(wait / 1000)} s`);
      e.headers = { 'Retry-After': String(Math.ceil(wait / 1000)) };
      throw e;
    }
    const { user, password } = ctx.body || {};
    let summary;
    try {
      summary = await recovery.restore(nameOf(ctx), { user, password });
    } catch (e) {
      if (e.status === 401) throttle.fail(ctx.ip);
      throw e;
    }
    throttle.success(ctx.ip);
    ctx.res.once('close', () => onRestored()); // also when the browser went away before the answer
    return { ...summary, restarting: true };
  });
  return r;
}

module.exports = { addRecoveryRoutes };
