'use strict';
const { HttpError } = require('./Router');

/** REST API of the contest loggers: state, the last fired logger rules, "rules automatic" per logger. Live: /live "loggers". */
function addLoggerRoutes(r, { loggers, loggerRules }) {
  r.get('/api/loggers', { perm: 'config.read' }, () => ({ ...loggerState(loggers, loggerRules), fires: loggerRules.history() }));

  // form "New logger": hear stations even while the logger input is off (3 min)
  // background: the open form asks again every minute by itself, that is not use of the session
  r.post('/api/loggers/listen', { perm: 'config.write', background: true }, () => {
    loggers.listenFor();
    return { listening: true };
  });

  r.put('/api/loggers/:id/rules', { perm: 'flex.rules' }, (ctx) => {
    const enabled = ctx.body && ctx.body.enabled;
    if (typeof enabled !== 'boolean') throw new HttpError(400, '"enabled" (true or false) is required');
    return loggerRules.setEnabled(ctx.params.id, enabled, { user: ctx.user.name });
  });

  return r;
}

/** LoggerRegistry.state() with the rule of every channel (FrequencyRuleEngine.current). */
function loggerState(loggers, loggerRules) {
  const s = loggers.state();
  return { ...s, loggers: s.loggers.map((l) => ({ ...l, rule: loggerRules.current(l.id) })) };
}

module.exports = { addLoggerRoutes, loggerState };
