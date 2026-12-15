'use strict';
const { HttpError } = require('./Router');
const { ValidationError } = require('../core/model/Issues');

/**
 * REST API of phase 2: device state and labels, firing and testing buttons, runs, run log.
 * Firing returns at once with the run; progress follows on /live.
 */
function addExecRoutes(r, { devices, guard, engine, config, runLog }) {
  const withTx = (d) => ({ ...d, tx: guard.state(d.id) });

  r.get('/api/devices', { perm: 'config.read' }, () => devices.list().map(withTx));

  r.get('/api/devices/:id/labels', { perm: 'config.read' }, async (ctx) => {
    if (!devices.has(ctx.params.id)) throw new HttpError(404, `device "${ctx.params.id}" does not exist`);
    return { labels: await devices.labels(ctx.params.id) };
  });

  r.post('/api/buttons/:id/fire', { perm: 'chain.fire' }, (ctx) => engine.fire(ctx.params.id, { user: ctx.user.name }));

  r.post('/api/buttons/:id/test', { perm: 'chain.fire' }, (ctx) => engine.fire(ctx.params.id, { user: ctx.user.name, dryRun: true }));

  // Editor: test an unsaved button. It is validated inside the current configuration first.
  r.post('/api/chains/test', { perm: 'config.write' }, (ctx) => {
    const button = ctx.body && ctx.body.button;
    if (!button || typeof button !== 'object') throw new HttpError(400, '"button" is required');
    const cfg = config.get();
    const i = cfg.buttons.findIndex((b) => b.id === button.id);
    if (i >= 0) cfg.buttons[i] = button;
    else cfg.buttons.push(button);
    const at = i >= 0 ? i : cfg.buttons.length - 1;
    const issues = config.validator.validate(cfg).filter((x) => x.path.startsWith(`buttons[${at}]`))
      .map((x) => ({ ...x, path: x.path.replace(`buttons[${at}]`, 'button') }));
    if (issues.length) throw new ValidationError(issues);
    return engine.testDraft(button, { user: ctx.user.name });
  });

  r.get('/api/runs', { perm: 'config.read' }, () => ({ runs: engine.runs(), queued: engine.queued }));

  r.post('/api/runs/:id/cancel', { perm: 'chain.fire' }, (ctx) => engine.cancel(ctx.params.id, { user: ctx.user.name }));

  r.get('/api/log', { perm: 'log.read' }, async () => ({ days: await runLog.days() }));

  r.get('/api/log/:day', { perm: 'log.read' }, async (ctx) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ctx.params.day)) throw new HttpError(400, 'day must be YYYY-MM-DD');
    return { day: ctx.params.day, entries: await runLog.read(ctx.params.day) };
  });

  return r;
}

module.exports = { addExecRoutes };
