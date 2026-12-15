'use strict';
const { HttpError } = require('./Router');

const MAX_FILE = 32 * 1024 * 1024;

/**
 * Phase 10: automatic backups (data/backups), export / import, reset, clone and the config audit log.
 * Admin parts need backup.manage (backups, reset, clone) or audit.read; export / import need config.write.
 * The clone API for the OTHER side (/api/clone/info|backup|restore) is public and checked with an API token that
 * has the clone right (Bearer), with its own throttle per IP.
 */
function addDataRoutes(r, { backups, backup, transfer, reset, clone, tokens, throttle, audit }) {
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
    const what = kind === 'chain' ? doc.buttons[0].title : kind === 'snapshot' ? doc.snapshot.name : '';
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
    const b = body(ctx, 'url', 'token');
    if (b.apply !== true) return clone.pullPreview(b.url, b.token);
    const res = await clone.pull(b.url, b.token, { user: ctx.user.name });
    ctx.setSession(null); // the users were replaced
    return res;
  });
  r.post('/api/clone/push', { perm: 'backup.manage' }, async (ctx) => {
    const b = body(ctx, 'url', 'token');
    return b.apply === true ? clone.push(b.url, b.token, { user: ctx.user.name }) : clone.pushPreview(b.url, b.token);
  });

  // clone, the other side: API token with the clone right
  const cloneToken = async (ctx) => {
    const wait = throttle.retryAfter(ctx.ip);
    if (wait > 0) {
      const e = new HttpError(429, `too many wrong tokens, try again in ${Math.ceil(wait / 1000)} s`);
      e.headers = { 'Retry-After': String(Math.ceil(wait / 1000)) };
      throw e;
    }
    const m = /^Bearer\s+(\S+)$/i.exec(ctx.req.headers.authorization || '');
    if (!m) throw new HttpError(401, 'API token required (Authorization: Bearer ...)');
    try {
      const t = await tokens.use(m[1], ctx.ip, { clone: true });
      throttle.success(ctx.ip);
      return t;
    } catch (e) {
      if (e.status === 401) throttle.fail(ctx.ip);
      throw e;
    }
  };
  r.get('/api/clone/info', { public: true }, async (ctx) => {
    await cloneToken(ctx);
    const doc = await backup.export({ kind: 'clone' });
    return { app: doc.app, station: backup.preview(doc) };
  });
  r.get('/api/clone/backup', { public: true }, async (ctx) => {
    const t = await cloneToken(ctx);
    audit.record({ user: `token "${t.name}"`, action: 'clone', text: `Whole station read by another SSA² (${ctx.ip})` });
    return backup.export({ user: `token "${t.name}"`, kind: 'clone' });
  });
  r.post('/api/clone/restore', { public: true, maxBody: MAX_FILE }, async (ctx) => {
    const t = await cloneToken(ctx);
    const b = body(ctx, 'backup');
    const res = await backup.restore(b.backup, {
      user: `token "${t.name}"`, kind: 'pre-clone', keepNetwork: true, title: `Clone pushed from ${ctx.ip}`,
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
