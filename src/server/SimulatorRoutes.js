'use strict';
const { HttpError } = require('./Router');
const { demoConfig, isEmptyStation } = require('../core/sim/DemoSetup');
const { nextSimPort } = require('../core/sim/SimSpec');

/**
 * Phase 8: built-in simulator state and the demo setup (user decisions 2026-12-15).
 * GET /api/simulator: process state + the port a new simulated device/radio would get.
 * POST /api/simulator/demo: fills an EMPTY station with the demo setup (409 otherwise, nothing is overwritten).
 */
function addSimulatorRoutes(r, { simulator, config }) {
  r.get('/api/simulator', { perm: 'config.read' }, () => ({ ...simulator.state(), nextPort: nextSimPort(config.get()) }));
  r.post('/api/simulator/demo', { perm: 'config.write' }, async (ctx) => {
    const cfg = config.get();
    if (!isEmptyStation(cfg)) {
      throw new HttpError(409, 'the demo setup is only offered for an empty station (no devices, radios, buttons or groups)', { code: 'not_empty' });
    }
    const revision = await config.save({ ...cfg, ...demoConfig(cfg.settings.simulator.controlPort) }, config.revision,
      { user: ctx.user.name, action: 'demo' });
    return { revision };
  });
  return r;
}

module.exports = { addSimulatorRoutes };
