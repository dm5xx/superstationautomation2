'use strict';
// Fresh SSA² without station-sim around it (phase 8), used by two Playwright projects: "demo" (port 3101) and "manual"
// (screenshots for docs/manual, port 3102). The first-run demo starts SSA²'s own built-in simulator.
// SSA_UI_DATA: data folder name under test-results; SSA_SIM_PORT: simulator page port (two servers must not share one).
const fs = require('node:fs');
const path = require('node:path');
const { emptyConfig } = require('../src/core/model/Migrations');

const dir = path.join(__dirname, '..', 'test-results', process.env.SSA_UI_DATA || 'ui-demo-data');
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });
const cfg = emptyConfig();
if (process.env.SSA_SIM_PORT) cfg.settings.simulator.controlPort = Number(process.env.SSA_SIM_PORT);
fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(cfg, null, 2));
process.env.SSA_RELEASE_URL = 'off';
if (process.env.SSA_UI_DATA) process.env.SSA_RESTART = '1'; // manual: the screenshot shows the restart button (never clicked)
process.env.SSA_DATA_DIR = dir;
require('../src/index.js');
