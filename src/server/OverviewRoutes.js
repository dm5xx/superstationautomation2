'use strict';
const { HttpError } = require('./Router');

/**
 * Phase 11: GET /api/status (open in the LAN, read only, CORS *; user decision 2026-12-15), the emergency stop and
 * the node positions of the Overview topology (stored in config.json).
 */
function addOverviewRoutes(r, { status, engine, layout }) {
  r.get('/api/status', { public: true, cors: true }, () => status.status());

  r.post('/api/emergency-stop', { perm: 'emergency.stop' }, (ctx) => engine.stopAll({ user: ctx.user.name, source: 'ui' }));

  // {positions: {"device:<id>"|"flex:<id>": {x, y} | null}} (0-1 of the drawing area, null = automatic place)
  r.put('/api/overview/positions', { perm: 'overview.arrange' }, async (ctx) => {
    if (!ctx.body || typeof ctx.body !== 'object') throw new HttpError(400, 'JSON body required');
    return layout.arrange(ctx.body.positions, { user: ctx.user.name });
  });
  return r;
}

module.exports = { addOverviewRoutes };
