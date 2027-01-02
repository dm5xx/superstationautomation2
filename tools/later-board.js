'use strict';
const { startStation, loadConfig } = require('station-sim');

const ID = 'preamp-box';

/**
 * A simulated board beside the demo that switches its relay 1 (preamplifier) on only `ms` after the order, as "delay" in
 * the web page of a real board does (DC3 API 1.2). The simulator built into SSA² has no such setting. For the picture
 * and the film of the manual. Resolves to {station, device}: device(like) makes the entry for the SSA² configuration from another one.
 */
async function startLaterBoard(ms) {
  const cfg = loadConfig();
  cfg.dc3 = [{
    name: 'PREAMP', kind: 'caesar', port: 0,
    settings: {
      banks: 1, titles: ['Receive antenna'], labels: [[['Power', 'supply'], ['Preamp', '']]],
      outputRules: [{ do: 'delay', bank: 0, pins: 0x0002, ms }],
    },
  }];
  cfg.flex.radios = [];
  cfg.flex.discovery = { enabled: false };
  cfg.web.port = 0;
  cfg.control = { ...(cfg.control || {}), port: 0 };
  const station = await startStation(cfg, { holdMs: 300 });
  const device = (like) => ({ ...like, id: ID, name: 'Preamp box', port: station.devices[0].port, banks: 1, txSource: 'none', simulated: false });
  return { station, device };
}

module.exports = { startLaterBoard, LATER_ID: ID };
