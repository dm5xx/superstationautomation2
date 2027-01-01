'use strict';
const { PluginPackage, DECKS } = require('../core/deck/PluginPackage');

const LOCAL = ['127.0.0.1', 'localhost', '::1'];

/** GET /api/streamdeck: sizes, `lan` (other computers can reach SSA²), `portal` (the caller came over the Caesar Portal).
 * GET /api/streamdeck/plugin: the plugin for the Elgato software with the address of this SSA² and the chosen dashboard. */
function addStreamDeckRoutes(r, { config, plugin, network }) {
  r.get('/api/streamdeck', { perm: 'chain.fire' }, (ctx) => ({
    decks: DECKS.map(({ id, name, columns, rows }) => ({ id, name, columns, rows })),
    lan: !LOCAL.includes(network().active.host), portal: ctx.portalUser !== null,
  }));
  r.get('/api/streamdeck/plugin', { perm: 'chain.fire' }, async (ctx) => {
    const address = PluginPackage.address(ctx.query.get('address'));
    const wanted = ctx.query.get('dashboard');
    const dashboard = config.get().dashboards.some((d) => d.id === wanted) ? wanted : null;
    const file = await plugin.build({ address, dashboard });
    ctx.res.writeHead(200, {
      'Content-Type': 'application/octet-stream', 'Content-Length': file.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': 'attachment; filename="SSA2.streamDeckPlugin"',
    });
    ctx.res.end(file);
  });
  return r;
}

module.exports = { addStreamDeckRoutes };
