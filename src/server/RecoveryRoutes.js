'use strict';
const { HttpError } = require('./Router');
const { loginKeys } = require('../core/auth/SessionManager');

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
    const { user, password } = ctx.body || {};
    const keys = loginKeys(ctx.ip, user);
    const summary = await throttle.attempt(keys, () => recovery.restore(nameOf(ctx), { user, password }), { clear: [keys[1]] });
    ctx.res.once('close', () => onRestored()); // also when the browser went away before the answer
    return { ...summary, restarting: true };
  });
  return r;
}

module.exports = { addRecoveryRoutes };
