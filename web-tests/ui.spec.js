'use strict';
const { test, expect } = require('@playwright/test');

test('UI shows server status', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#status')).toContainText('online');
});
