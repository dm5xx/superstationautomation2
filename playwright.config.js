'use strict';
const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: 'web-tests',
  workers: 1, // the specs share one server whose first-run setup happens once
  webServer: { command: 'node web-tests/serve.js', env: { PORT: '3100' }, url: 'http://127.0.0.1:3100/api/health', reuseExistingServer: false },
  use: { baseURL: 'http://127.0.0.1:3100' },
});
