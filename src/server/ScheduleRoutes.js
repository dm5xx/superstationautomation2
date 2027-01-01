'use strict';
const { HttpError } = require('./Router');

/** Schedules and countdowns: operators switch them on and off and start countdowns; admins write schedules with the configuration. */
function addScheduleRoutes(r, { scheduler }) {
  r.get('/api/schedules', { perm: 'config.read' }, () => scheduler.state());
  r.put('/api/schedules/:id/enabled', { perm: 'schedule.use' }, (ctx) => {
    const enabled = ctx.body && ctx.body.enabled;
    if (typeof enabled !== 'boolean') throw new HttpError(400, '"enabled" must be true or false');
    return scheduler.setEnabled(ctx.params.id, enabled, { user: ctx.user.name });
  });
  r.post('/api/countdowns', { perm: 'schedule.use' }, (ctx) => {
    const { buttonId, minutes } = ctx.body || {};
    return scheduler.startCountdown(buttonId, minutes, { user: ctx.user.name });
  });
  r.delete('/api/countdowns/:id', { perm: 'schedule.use' }, (ctx) => scheduler.cancelCountdown(ctx.params.id, { user: ctx.user.name }));
  return r;
}

module.exports = { addScheduleRoutes };
