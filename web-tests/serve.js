'use strict';
// Starts station-sim (free ports, control API on) and then SSA² for the Playwright run with a fresh, empty data
// dir (first-run setup state). The specs read the sim addresses from test-results/ui-sim.json.
const fs = require('node:fs');
const path = require('node:path');
const dgram = require('node:dgram');
const { startStation, loadConfig } = require('station-sim');

const freeUdpPort = () => new Promise((resolve) => {
  const s = dgram.createSocket('udp4');
  s.bind(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

const results = path.join(__dirname, '..', 'test-results');
const dir = path.join(results, 'ui-data');
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(results, { recursive: true });

(async () => {
  const cfg = loadConfig();
  // a board with virtual buttons and a BCD group (DC3 API 1.1)
  cfg.dc3.push({
    name: 'KEYS', kind: 'caesar', settings: {
      banks: 1, titles: ['Shack'], labels: [[]],
      bcd: [[{ group: 0, title: 'Antenna TRX1', codes: [[1, 'Yagi', '20m'], [2, 'Dipole', '40m'], [5, 'Vertical', '']] }]],
      virtual: [[{ label: ['Yagi', '+ Preamp'], pins: 0x500 }, { label: ['Beverage', '+ Preamp'], pins: 0xc00 }]],
      outputRules: [{ do: 'delay', bank: 0, pins: 0x8000, ms: 60000 }], // API 1.2: relay 15 waits a minute
    },
  });
  cfg.dc3.forEach((d) => { d.port = 0; });
  cfg.flex.radios.forEach((r) => { r.port = 0; });
  cfg.web.port = 0;
  // discovery on free UDP ports (never 3334/4992 in tests): K9AY sends its status beacon, the Flex its packet
  const beaconPort = await freeUdpPort();
  const flexPort = await freeUdpPort();
  cfg.dc3.find((d) => d.name === 'K9AY').beacon = { enabled: true, address: '127.0.0.1', port: beaconPort, heartbeatS: 1 };
  cfg.flex.discovery = { enabled: true, address: '127.0.0.1', port: flexPort, intervalMs: 500 };
  cfg.control = { ...(cfg.control || {}), port: 0 };
  const station = await startStation(cfg, { holdMs: 300 });
  fs.writeFileSync(path.join(results, 'ui-sim.json'), JSON.stringify({
    control: station.control.url,
    dc3: Object.fromEntries(station.devices.map((d) => [d.name, d.port])),
    flex: Object.fromEntries(station.radios.map((r) => [r.id, r.port])),
    web: station.web.url,
  }, null, 2));
  station.web.setRoute('/hook', { status: 204 }); // webhook sink of the notification spec
  // update notice: the release source is a route of the sim's test web service
  station.web.setRoute('/release', { status: 200, json: { tag_name: 'v9.9.9', html_url: 'https://example.invalid/release' } });
  process.env.SSA_RELEASE_URL = `${station.web.url}/release`;
  process.env.SSA_BEACON_PORT = String(beaconPort);
  process.env.SSA_FLEX_DISCOVERY_PORT = String(flexPort);
  process.env.SSA_DATA_DIR = dir;
  require('../src/index.js');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
