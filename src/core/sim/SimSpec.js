'use strict';
const L = require('../model/Limits');

// Slices every simulated Flex radio starts with (slice 0 transmits): 20 m USB and 40 m CW.
const SIM_SLICES = Object.freeze([{ hz: 14200000, mode: 'USB' }, { hz: 7050000, mode: 'CW' }]);
const PTT_GPIO = 39; // the PTT input pin of the DC3 boards; station-sim needs a gpio per PTT

/**
 * Turns the simulated devices and radios of a station config into a station-sim config (decision 2026-12-15:
 * station-sim runs as its own process, SSA² only talks to it over the network). null = nothing simulated.
 * Device names in the simulator are the SSA² ids (unique); the simulator page listens on settings.simulator.controlPort.
 */
function simSpec(cfg) {
  const devices = (cfg.devices || []).filter((d) => d.simulated === true);
  const radios = (cfg.flexRadios || []).filter((r) => r.simulated === true);
  if (!devices.length && !radios.length) return null;
  return {
    host: L.SIM_HOST,
    control: { port: cfg.settings.simulator.controlPort },
    dc3: devices.map((d) => ({
      name: d.id,
      kind: 'caesar',
      port: d.port,
      settings: { banks: d.banks, ptts: d.txSource === 'ptt' ? [{ gpio: PTT_GPIO, bank: 0 }] : [] },
    })),
    flex: {
      radios: radios.map((r, i) => ({ id: i + 1, port: r.port, name: r.name, slices: SIM_SLICES.map((s) => ({ ...s })) })),
      discovery: { enabled: false }, // never announce a fake radio to SmartSDR clients in the LAN
    },
  };
}

/** Lowest port above the simulator page that no simulated device or radio uses (for a new simulated entry). */
function nextSimPort(cfg) {
  const used = new Set([...(cfg.devices || []), ...(cfg.flexRadios || [])].filter((x) => x.simulated === true).map((x) => x.port));
  let port = cfg.settings.simulator.controlPort + 1;
  while (used.has(port)) port += 1;
  return port;
}

module.exports = { simSpec, nextSimPort, SIM_SLICES };
