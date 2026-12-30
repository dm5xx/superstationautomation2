'use strict';
const { HttpError } = require('./Router');

/**
 * REST API of phase 3: bank view switching, TX override of a waiting run, snapshots (phase 11: preview, from file).
 * Refusals (TX, busy, override needed, offline, exists) come back as 409 {error, code, state?}.
 */
function addStationRoutes(r, { switcher, engine, snapshots, transfer }) {
  const body = (ctx) => {
    if (!ctx.body || typeof ctx.body !== 'object') throw new HttpError(400, 'JSON body required');
    return ctx.body;
  };

  // {bank, pin, on}, {bank, button, on}, {bank, group, code, on} or {bank, value}; override:true after the user confirmed the dialog for TX state "unknown"
  r.post('/api/devices/:id/switch', { perm: 'bank.switch' }, async (ctx) => {
    const b = body(ctx);
    if (b.override === true && !ctx.can('tx.override')) throw new HttpError(403, 'not allowed to override the TX state');
    return switcher.switch(ctx.params.id, b, { user: ctx.user.name, override: b.override === true });
  });

  r.post('/api/runs/:id/override', { perm: 'tx.override' }, (ctx) => {
    const { deviceId } = body(ctx);
    if (typeof deviceId !== 'string') throw new HttpError(400, '"deviceId" is required');
    return engine.override(ctx.params.id, deviceId, { user: ctx.user.name });
  });

  r.get('/api/snapshots', { perm: 'snapshot.load' }, async () => ({ snapshots: await snapshots.list() }));

  r.get('/api/snapshots/:name', { perm: 'snapshot.load' }, (ctx) => snapshots.get(ctx.params.name));

  r.post('/api/snapshots', { perm: 'snapshot.save' }, (ctx) => {
    const b = body(ctx);
    return snapshots.save(b.name, b.devices, { user: ctx.user.name, overwrite: b.overwrite === true });
  });

  r.delete('/api/snapshots/:name', { perm: 'snapshot.save' }, (ctx) => snapshots.remove(ctx.params.name, { user: ctx.user.name }));

  // phase 11: preview with differences; {reachableOnly:true} loads only the reachable devices (else 409 unreachable)
  r.get('/api/snapshots/:name/preview', { perm: 'snapshot.load' }, (ctx) => snapshots.preview(ctx.params.name));

  r.post('/api/snapshots/:name/load', { perm: 'snapshot.load' }, (ctx) => snapshots.load(ctx.params.name, {
    user: ctx.user.name, reachableOnly: Boolean(ctx.body && ctx.body.reachableOnly === true),
  }));

  // load from a file without saving it: {file} -> preview; {file, reachableOnly?} -> run
  const MAX_FILE = 4 * 1024 * 1024;
  r.post('/api/snapshot-file/preview', { perm: 'snapshot.load', maxBody: MAX_FILE }, (ctx) => {
    const snap = transfer.snapshotOf(body(ctx).file);
    return { snapshot: snap, preview: snapshots.plan(snap, { byName: true }) };
  });
  r.post('/api/snapshot-file/load', { perm: 'snapshot.load', maxBody: MAX_FILE }, (ctx) => {
    const b = body(ctx);
    return snapshots.loadFile(transfer.snapshotOf(b.file), { user: ctx.user.name, reachableOnly: b.reachableOnly === true });
  });

  r.post('/api/snapshots/:name/test', { perm: 'snapshot.load' }, (ctx) => snapshots.load(ctx.params.name, { user: ctx.user.name, dryRun: true }));

  return r;
}

module.exports = { addStationRoutes };
