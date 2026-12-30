'use strict';
const { HttpError } = require('./Router');
const { loginKeys } = require('../core/auth/SessionManager');

const MAX_FILE = 32 * 1024 * 1024;

/**
 * Phase 10: automatic backups (data/backups), export / import, reset, clone and the config audit log.
 * Admin parts need backup.manage (backups, reset, clone) or audit.read; export / import need config.write.
 * The clone API for the OTHER side (/api/clone/info|backup|restore) takes name and password of an admin with every
 * call (HTTP Basic), throttled like the login.
 */
function addDataRoutes(r, { backups, backup, transfer, reset, clone, users, throttle, audit }) {
  const body = (ctx, ...keys) => {
    if (!ctx.body || typeof ctx.body !== 'object') throw new HttpError(400, 'JSON body required');
    for (const k of keys) if (!(k in ctx.body)) throw new HttpError(400, `"${k}" is required`);
    return ctx.body;
  };
  const attach = (ctx, name) => ctx.res.setHeader('Content-Disposition', `attachment; filename="${name}"`);

  // automatic backups
  r.get('/api/backups', { perm: 'backup.manage' }, async () => ({ backups: await backups.list() }));
  r.get('/api/backups/:name', { perm: 'backup.manage' }, async (ctx) => {
    const doc = await backups.read(ctx.params.name);
    attach(ctx, ctx.params.name);
    return doc;
  });
  r.post('/api/backups/:name/preview', { perm: 'backup.manage' }, async (ctx) => backup.preview(await backups.read(ctx.params.name)));
  r.post('/api/backups/:name/restore', { perm: 'backup.manage' }, async (ctx) => {
    const doc = await backups.read(ctx.params.name);
    const res = await backup.restore(doc, { user: ctx.user.name, title: `Restore of ${ctx.params.name}` });
    ctx.setSession(null);
    return res;
  });
  r.delete('/api/backups/:name', { perm: 'backup.manage' }, async (ctx) => {
    await backups.read(ctx.params.name); // 404 for unknown names
    await backups.remove(ctx.params.name);
    audit.record({ user: ctx.user.name, action: 'backup', text: `Backup ${ctx.params.name} deleted` });
  });

  // export / import
  r.get('/api/export/:kind', { perm: 'config.write' }, async (ctx) => {
    const kind = ctx.params.kind;
    const doc = await transfer.export(kind, { id: ctx.query.get('id'), name: ctx.query.get('name'), user: ctx.user.name });
    const what = kind === 'chain' ? doc.buttons[0].title : kind === 'dashboard' ? doc.dashboards[0].name : kind === 'snapshot' ? doc.snapshot.name : '';
    const safe = what.replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 40);
    attach(ctx, `ssa2-${kind}${safe ? `-${safe}` : ''}-${doc.createdAt.slice(0, 10)}.json`);
    return doc;
  });
  r.post('/api/import/preview', { perm: 'config.write', maxBody: MAX_FILE }, (ctx) => {
    const b = body(ctx, 'file');
    return transfer.preview(b.file, { mode: b.mode });
  });
  r.post('/api/import', { perm: 'config.write', maxBody: MAX_FILE }, (ctx) => {
    const b = body(ctx, 'file');
    return transfer.import(b.file, {
      mapping: b.mapping || {}, decisions: b.decisions || {}, mode: b.mode || 'merge', network: b.network === true, user: ctx.user.name,
    });
  });

  // reset
  r.post('/api/reset', { perm: 'backup.manage' }, async (ctx) => {
    const b = body(ctx, 'area', 'confirm');
    if (b.confirm !== true) throw new HttpError(400, '"confirm" must be true');
    const res = await reset.reset(b.area, { user: ctx.user.name });
    if (b.area === 'factory') ctx.setSession(null);
    return res;
  });

  // clone, this side (admin): preview / apply pull or push
  r.post('/api/clone/pull', { perm: 'backup.manage' }, async (ctx) => {
    const b = body(ctx, 'url', 'name', 'password');
    if (b.apply !== true) return clone.pullPreview(b.url, { name: b.name, password: b.password });
    const res = await clone.pull(b.url, { name: b.name, password: b.password }, { user: ctx.user.name });
    ctx.setSession(null); // the users were replaced
    return res;
  });
  r.post('/api/clone/push', { perm: 'backup.manage' }, async (ctx) => {
    const b = body(ctx, 'url', 'name', 'password');
    return b.apply === true ? clone.push(b.url, { name: b.name, password: b.password }, { user: ctx.user.name }) : clone.pushPreview(b.url, { name: b.name, password: b.password });
  });

  // clone, the other side: an admin of this SSA² (HTTP Basic), checked before the body is read
  const cloneAdmin = async (ctx) => {
    const m = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(ctx.req.headers.authorization || '');
    if (!m) throw new HttpError(401, 'name and password of an admin required (HTTP Basic)');
    const text = Buffer.from(m[1], 'base64').toString('utf8');
    const at = text.indexOf(':');
    const name = at < 0 ? text : text.slice(0, at);
    const keys = loginKeys(ctx.ip, name);
    const user = await throttle.attempt(keys, () => users.authenticate(name, at < 0 ? '' : text.slice(at + 1)), { clear: [keys[1]] });
    if (!user) throw new HttpError(401, 'wrong name or password');
    if (user.role !== 'admin') throw new HttpError(403, `"${user.name}" is not an admin`);
    return user;
  };
  r.get('/api/clone/info', { public: true, auth: cloneAdmin }, async () => {
    const doc = await backup.export({ kind: 'clone' });
    return { app: doc.app, station: backup.preview(doc) };
  });
  r.get('/api/clone/backup', { public: true, auth: cloneAdmin }, async (ctx) => {
    audit.record({ user: ctx.auth.name, action: 'clone', text: `Whole station read by another SSA² (${ctx.ip})` });
    return backup.export({ user: ctx.auth.name, kind: 'clone' });
  });
  r.post('/api/clone/restore', { public: true, auth: cloneAdmin, maxBody: MAX_FILE }, async (ctx) => {
    const b = body(ctx, 'backup');
    const res = await backup.restore(b.backup, {
      user: ctx.auth.name, kind: 'pre-clone', keepNetwork: true, title: `Clone pushed from ${ctx.ip}`,
    });
    return res;
  });

  // config audit log (admin), one file per month
  r.get('/api/audit', { perm: 'audit.read' }, async () => ({ months: await audit.log.days() }));
  r.get('/api/audit/:month', { perm: 'audit.read' }, async (ctx) => {
    if (!/^\d{4}-\d{2}$/.test(ctx.params.month)) throw new HttpError(400, 'month must be YYYY-MM');
    return { month: ctx.params.month, entries: await audit.log.read(ctx.params.month) };
  });
  return r;
}

module.exports = { addDataRoutes };
