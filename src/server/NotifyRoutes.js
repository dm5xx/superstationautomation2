'use strict';
const { Issues } = require('../core/model/Issues');

/**
 * Phase 9: device outage state and webhook notifications.
 * GET /api/watch (config.read): outage state per device {reach, since, offlineChainRan}.
 * GET /api/notifications (config.write): last delivery result per webhook id.
 * POST /api/notifications/test {url, name?} (config.write): sends one test notification, answers {ok, status, ms};
 * an unreachable URL is 200 {ok:false, error} (the test itself worked).
 */
function addNotifyRoutes(r, { notifier, watch, devices }) {
  r.get('/api/watch', { perm: 'config.read' }, () => Object.fromEntries(devices.list().map((d) => [d.id, watch.info(d.id)])));
  r.get('/api/notifications', { perm: 'config.write' }, () => ({ results: notifier.state() }));
  r.post('/api/notifications/test', { perm: 'config.write' }, async (ctx) => {
    const body = ctx.body || {};
    const is = new Issues();
    is.url(body.url, 'url');
    is.throwIfAny();
    try {
      return await notifier.test({ url: body.url, name: typeof body.name === 'string' ? body.name : '' }, { user: ctx.user && ctx.user.name });
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });
  return r;
}

module.exports = { addNotifyRoutes };
