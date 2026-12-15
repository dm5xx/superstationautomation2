'use strict';
// Starts SSA² for the Playwright run with a fresh, empty data dir (first-run setup state).
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, '..', 'test-results', 'ui-data');
fs.rmSync(dir, { recursive: true, force: true });
process.env.SSA_DATA_DIR = dir;
require('../src/index.js');
