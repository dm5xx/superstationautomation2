'use strict';
const { defineConfig } = require('@playwright/test');

// Servers: "main" (ui.spec.js) runs against station-sim started by serve.js; "demo" (demo.spec.js) and "manual"
// (manual.spec.js, screenshots) are fresh SSA² instances whose first-run demo uses the built-in simulator.
// One worker: each server's first-run setup happens once.
module.exports = defineConfig({
  testDir: 'web-tests',
  workers: 1,
  use: { browserName: process.env.SSA_UI_BROWSER || 'chromium' }, // 'firefox': when Chromium downloads hang on this PC (workflows.md)
  webServer: [
    { command: 'node web-tests/serve.js', env: { PORT: '3100' }, url: 'http://127.0.0.1:3100/api/health', reuseExistingServer: false },
    { command: 'node web-tests/serve-demo.js', env: { PORT: '3101' }, url: 'http://127.0.0.1:3101/api/health', reuseExistingServer: false },
    {
      command: 'node web-tests/serve-demo.js', env: { PORT: '3102', SSA_UI_DATA: 'manual-data', SSA_SIM_PORT: '16900' },
      url: 'http://127.0.0.1:3102/api/health', reuseExistingServer: false,
    },
  ],
  projects: [
    { name: 'main', testMatch: /ui\.spec\.js/, use: { baseURL: 'http://127.0.0.1:3100' } },
    { name: 'demo', testMatch: /demo\.spec\.js/, use: { baseURL: 'http://127.0.0.1:3101' } },
    // npm run manual: screenshots of the real UI for docs/manual (not part of test:ui)
    { name: 'manual', testMatch: /manual\.spec\.js/, use: { baseURL: 'http://127.0.0.1:3102', viewport: { width: 1280, height: 800 } } },
  ],
});
