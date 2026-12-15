'use strict';
const { HttpError } = require('./Router');

const MAX_BACKUP = 32 * 1024 * 1024;

/**
 * Phase 5: GET /execute (API token, StreamDeck & co), token management, backup / restore, device discovery and the
 * update notice. Token texts are stored and shown in plain text (user decision 2026-12-15).
 */
function addSystemRoutes(r, { tokens, engine, throttle, backup, discovery, updates, clock, network }) {
  const tokenOf = (ctx) => {
    const auth = ctx.req.headers.authorization || '';
    const m = /^Bearer\s+(\S+)$/i.exec(auth);
    return m ? m[1] : ctx.query.get('token');
  };

  // StreamDeck: http://<ssa>/execute?command=<button title or id>&token=<token>. Fires like the dashboard (TX rules,
  // queue, conflict rule apply) and answers 202 with the run at once; progress is in the UI and the log.
  r.get('/execute', { public: true }, async (ctx) => {
    const wait = throttle.retryAfter(ctx.ip);
    if (wait > 0) {
      const e = new HttpError(429, `too many wrong tokens, try again in ${Math.ceil(wait / 1000)} s`);
      e.headers = { 'Retry-After': String(Math.ceil(wait / 1000)) };
      throw e;
    }
    const text = tokenOf(ctx);
    if (!text) throw new HttpError(401, 'token required (?token=... or Authorization: Bearer ...)');
    let token;
    try {
      token = await tokens.use(text, ctx.ip);
    } catch (e) {
      if (e.status === 401) throttle.fail(ctx.ip);
      throw e;
    }
    throttle.success(ctx.ip);
    const command = ctx.query.get('command');
    if (!command) throw new HttpError(400, '"command" is required (button title or id)');
    const run = engine.fire(command, { user: `token "${token.name}"`, source: 'execute' });
    ctx.status = 202;
    return { run: run.id, button: run.buttonId, title: run.title, state: run.state };
  });

  const serverTime = () => {
    const now = new Date(clock.now());
    return { now: now.toISOString(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, offsetMin: -now.getTimezoneOffset() };
  };

  r.get('/api/tokens', { perm: 'tokens.manage' }, () => ({ tokens: tokens.list(), server: serverTime() }));
  r.post('/api/tokens', { perm: 'tokens.manage' }, (ctx) => tokens.create(ctx.body || {}));
  r.put('/api/tokens/:id', { perm: 'tokens.manage' }, (ctx) => tokens.update(ctx.params.id, ctx.body || {}));
  r.delete('/api/tokens/:id', { perm: 'tokens.manage' }, async (ctx) => { await tokens.remove(ctx.params.id); });

  r.get('/api/backup', { perm: 'backup.manage' }, async (ctx) => {
    const doc = await backup.export({ user: ctx.user.name });
    const stamp = doc.createdAt.slice(0, 19).replace(/[:T]/g, '-');
    ctx.res.setHeader('Content-Disposition', `attachment; filename="ssa2-backup-${stamp}.json"`);
    return doc;
  });

  const backupOf = (ctx) => {
    if (!ctx.body || typeof ctx.body !== 'object' || !('backup' in ctx.body)) throw new HttpError(400, '"backup" is required');
    return ctx.body.backup;
  };
  r.post('/api/backup/preview', { perm: 'backup.manage', maxBody: MAX_BACKUP }, (ctx) => backup.preview(backupOf(ctx)));
  r.post('/api/backup/restore', { perm: 'backup.manage', maxBody: MAX_BACKUP }, async (ctx) => {
    const summary = await backup.restore(backupOf(ctx), { user: ctx.user.name });
    ctx.setSession(null); // every session has ended: log in again (with the restored users)
    return summary;
  });

  r.post('/api/discovery/scan', { perm: 'config.write' }, (ctx) => discovery.scan({ flex: Boolean(ctx.body && ctx.body.flex) }));

  r.get('/api/update', {}, () => updates.state());
  r.post('/api/update/check', { perm: 'config.write' }, () => updates.check());
  // phase 6: LAN access / port as stored vs. in use (changes apply after a restart)
  r.get('/api/network', { perm: 'config.write' }, () => network());

  return r;
}

module.exports = { addSystemRoutes };
