'use strict';

/** Settings > Remote access: the line to the Caesar Portal (admin). POST answers a new key once, GET never. */
function addRelayRoutes(r, { relay, audit }) {
  r.get('/api/relay', { perm: 'relay.manage' }, () => relay.state());
  r.post('/api/relay', { perm: 'relay.manage' }, async (ctx) => {
    const before = relay.state();
    const after = await relay.save(ctx.body, { delayed: ctx.portalUser !== null });
    const what = [];
    if (before.enabled !== after.enabled) what.push(after.enabled ? 'switched on' : 'switched off');
    if (before.url !== after.url) what.push('portal address');
    if (after.token) what.push('new key');
    if (what.length) audit.record({ user: ctx.user.name, action: 'relay', text: `Remote access: ${what.join(', ')}` });
    return after;
  });
  return r;
}

module.exports = { addRelayRoutes };
