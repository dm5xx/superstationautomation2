'use strict';
const L = require('../model/Limits');
const { DEVICE_LINK_DEFAULTS, MAIN_DASHBOARD } = require('../model/Migrations');

const STYLE = {
  band: { accent: '#32cd32', bg: '#24272d', fg: '#ffffff' },
  amp: { accent: '#ff8c00', bg: '#24272d', fg: '#ffffff' },
  off: { accent: '#dc3545', bg: '#24272d', fg: '#ffffff' },
};

const pin = (deviceId, bank, p, on, delayMs = 100) => ({ type: 'dc3', deviceId, action: 'pin', bank, pin: p, on, delayMs });
const bank = (deviceId, b, value, delayMs = 100) => ({ type: 'dc3', deviceId, action: 'bank', bank: b, value, delayMs });

/**
 * The demo station offered at the first start (user decision 2026-12-15): three simulated DC3 boards and one simulated
 * FlexRadio on the built-in simulator, buttons for two bands and an amplifier, a sub-chain check, Flex frequency
 * rules (on: tuning the simulated radio to 40 m switches the station). Everything can be changed or deleted.
 * Ports follow the simulator page port (controlPort + 1 ...).
 */
function demoConfig(controlPort) {
  const dev = (id, name, port, banks, txSource) => ({
    id, name, kind: 'dc3', host: L.SIM_HOST, port, transport: 'ws', banks, txSource, holdMs: 500, simulated: true, ...DEVICE_LINK_DEFAULTS, pos: null,
  });
  const rule = (id, name, minHz, maxHz, onButtonId) => ({
    id, name, enabled: true, source: 'flex', run: '', role: '', radioIds: ['demo-flex'], slices: 'tx', rxAnt: '', txAnt: '', minHz, maxHz, onButtonId, offButtonId: null,
  });
  return {
    devices: [
      dev('demo-ant', 'Antenna switch', controlPort + 1, 1, 'ptt'),
      dev('demo-bpf', 'Band filters', controlPort + 2, 1, 'none'),
      dev('demo-amp', 'Amplifier', controlPort + 3, 2, 'ptt'),
    ],
    flexRadios: [{
      id: 'demo-flex', name: 'FLEX demo', host: L.SIM_HOST, port: controlPort + 4, settleMs: 200, quietMs: 1000,
      enabled: true, rulesEnabled: true, program: null, simulated: true, pos: null,
    }],
    rules: [
      rule('demo-r20', '20 m band', 14000000, 14350000, 'demo-20m'),
      rule('demo-r40', '40 m band', 7000000, 7300000, 'demo-40m'),
    ],
    buttons: [
      {
        id: 'demo-20m', title: '20 m', alt: 'Yagi + 20 m filter', style: STYLE.band,
        steps: [bank('demo-ant', 0, 1), bank('demo-bpf', 0, 4, 0)], errorSteps: [],
      },
      {
        id: 'demo-40m', title: '40 m', alt: 'Dipole + 40 m filter', style: STYLE.band,
        steps: [bank('demo-ant', 0, 2), bank('demo-bpf', 0, 2, 0)], errorSteps: [],
      },
      {
        id: 'demo-amp-on', title: 'Amp on', alt: 'Switch the amplifier on and check it', style: STYLE.amp,
        steps: [
          pin('demo-amp', 0, 0, true, 0),
          {
            type: 'sub', delayMs: 0, checks: [{
              source: { kind: 'dc3', deviceId: 'demo-amp', bank: 0 }, mode: 'repeat', intervalMs: 200, timeoutMs: 2000,
              fireAndForget: false, skipInTest: false, delayMs: 0, conditions: [{ kind: 'pin', pin: 0, on: true }],
            }],
          },
        ],
        errorSteps: [pin('demo-amp', 0, 0, false, 0)],
      },
      {
        id: 'demo-amp-off', title: 'Amp off', alt: 'Switch the amplifier off', style: STYLE.amp,
        steps: [pin('demo-amp', 0, 0, false, 0)], errorSteps: [],
      },
      {
        id: 'demo-all-off', title: 'All off', alt: 'Every relay off', style: STYLE.off,
        steps: [bank('demo-amp', 0, 0), bank('demo-bpf', 0, 0), bank('demo-ant', 0, 0, 0)], errorSteps: [],
      },
    ],
    dashboards: [{ ...MAIN_DASHBOARD }],
    groups: [
      { id: 'demo-g-bands', dashboardId: MAIN_DASHBOARD.id, name: 'Bands', collapsed: false, buttonIds: ['demo-20m', 'demo-40m'] },
      { id: 'demo-g-amp', dashboardId: MAIN_DASHBOARD.id, name: 'Amplifier', collapsed: false, buttonIds: ['demo-amp-on', 'demo-amp-off', 'demo-all-off'] },
    ],
  };
}

/** True when the station has nothing configured yet (the demo is only offered then). */
function isEmptyStation(cfg) {
  return ['devices', 'flexRadios', 'buttons', 'groups'].every((k) => !(cfg[k] || []).length);
}

module.exports = { demoConfig, isEmptyStation };
