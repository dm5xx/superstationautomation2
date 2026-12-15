'use strict';
const { HttpError } = require('./Router');

/**
 * REST API of phase 3: bank view switching, TX override of a waiting run, snapshots.
 * Refusals (TX, busy, override needed, offline, exists) come back as 409 {error, code, state?}.
 */
function addStationRoutes(r, { switcher, engine, snapshots }) {
  const body = (ctx) => {
    if (!ctx.body || typeof ctx.body !== 'object') throw new HttpError(400, 'JSON body required');
    return ctx.body;
  };

  // {bank, pin, on} or {bank, value}; override:true after the user confirmed the dialog for TX state "unknown"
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

  r.post('/api/snapshots/:name/load', { perm: 'snapshot.load' }, (ctx) => snapshots.load(ctx.params.name, { user: ctx.user.name }));

  r.post('/api/snapshots/:name/test', { perm: 'snapshot.load' }, (ctx) => snapshots.load(ctx.params.name, { user: ctx.user.name, dryRun: true }));

  return r;
}

module.exports = { addStationRoutes };
