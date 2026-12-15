'use strict';
const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: 'web-tests',
  webServer: { command: 'node src/index.js', env: { PORT: '3100' }, url: 'http://127.0.0.1:3100/api/health', reuseExistingServer: false },
  use: { baseURL: 'http://127.0.0.1:3100' },
});
