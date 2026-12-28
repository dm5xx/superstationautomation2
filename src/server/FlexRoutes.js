'use strict';
const { HttpError } = require('./Router');

/**
 * REST API of the FlexRadios: state, the last fired listener rules, and per radio the switches "rules automatic" and
 * "in service" and the operating program the rules follow.
 * Live updates come on /live ("flex" messages).
 */
function addFlexRoutes(r, { radios, rules, radioService, programs }) {
  const withRule = (info) => ({ ...info, rule: rules.current(info.id), known: programs.of(info.id) });

  r.get('/api/flex', { perm: 'config.read' }, () => ({ radios: radios.list().map(withRule), fires: rules.history() }));

  const enabledOf = (ctx) => {
    const enabled = ctx.body && ctx.body.enabled;
    if (typeof enabled !== 'boolean') throw new HttpError(400, '"enabled" (true or false) is required');
    return enabled;
  };

  r.put('/api/flex/:id/rules', { perm: 'flex.rules' }, (ctx) => rules.setEnabled(ctx.params.id, enabledOf(ctx), { user: ctx.user.name }));

  r.put('/api/flex/:id/enabled', { perm: 'flex.rules' }, (ctx) => radioService.setInService(ctx.params.id, enabledOf(ctx), { user: ctx.user.name }));

  r.put('/api/flex/:id/program', { perm: 'flex.rules' }, (ctx) => {
    const clientId = ctx.body && ctx.body.clientId;
    if (clientId !== null && typeof clientId !== 'string') throw new HttpError(400, '"clientId" (text, or null for all programs) is required');
    return radioService.setProgram(ctx.params.id, clientId, { user: ctx.user.name });
  });

  return r;
}

module.exports = { addFlexRoutes };
