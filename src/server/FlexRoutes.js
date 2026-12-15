'use strict';
const { HttpError } = require('./Router');

/**
 * REST API of phase 4: FlexRadio state and the on/off switch of the automatic frequency rules.
 * Live updates come on /live ("flex" messages).
 */
function addFlexRoutes(r, { radios, rules }) {
  const withRule = (info) => ({ ...info, rule: rules.current(info.id) });

  r.get('/api/flex', { perm: 'config.read' }, () => ({ radios: radios.list().map(withRule) }));

  r.put('/api/flex/:id/rules', { perm: 'flex.rules' }, (ctx) => {
    const enabled = ctx.body && ctx.body.enabled;
    if (typeof enabled !== 'boolean') throw new HttpError(400, '"enabled" (true or false) is required');
    return rules.setEnabled(ctx.params.id, enabled, { user: ctx.user.name });
  });

  return r;
}

module.exports = { addFlexRoutes };
