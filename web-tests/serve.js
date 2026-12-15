'use strict';
// Starts station-sim (free ports, control API on) and then SSA² for the Playwright run with a fresh, empty data
// dir (first-run setup state). The specs read the sim addresses from test-results/ui-sim.json.
const fs = require('node:fs');
const path = require('node:path');
const { startStation, loadConfig } = require('station-sim');

const results = path.join(__dirname, '..', 'test-results');
const dir = path.join(results, 'ui-data');
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(results, { recursive: true });

(async () => {
  const cfg = loadConfig();
  cfg.dc3.forEach((d) => { d.port = 0; });
  cfg.flex.radios.forEach((r) => { r.port = 0; });
  cfg.web.port = 0;
  cfg.flex.discovery = { ...(cfg.flex.discovery || {}), enabled: false }; // no fixed UDP port in tests
  cfg.control = { ...(cfg.control || {}), port: 0 };
  const station = await startStation(cfg, { holdMs: 300 });
  fs.writeFileSync(path.join(results, 'ui-sim.json'), JSON.stringify({
    control: station.control.url,
    dc3: Object.fromEntries(station.devices.map((d) => [d.name, d.port])),
    flex: Object.fromEntries(station.radios.map((r) => [r.id, r.port])),
  }, null, 2));
  process.env.SSA_DATA_DIR = dir;
  require('../src/index.js');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
