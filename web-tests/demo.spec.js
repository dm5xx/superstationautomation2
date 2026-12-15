'use strict';
const { test, expect } = require('@playwright/test');

// Phase 8: fresh SSA² (web-tests/serve-demo.js) -> first-run demo setup on the built-in simulator. Serial.
test.describe.configure({ mode: 'serial' });

async function login(page) {
  await page.goto('/');
  await page.fill('#lName', 'admin');
  await page.fill('#lPass', 'geheim123');
  await page.click('#loginBtn');
  await expect(page.locator('#shell')).toBeVisible();
}

const liveRun = (page) => page.locator('#runList details.run', { hasNot: page.locator('.b.sim') }).first();

test('first run offers the demo; it loads groups, buttons and simulated devices that come online', async ({ page }) => {
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('/');
  await page.fill('#lName', 'admin');
  await page.fill('#lPass', 'geheim123');
  await page.fill('#lPass2', 'geheim123');
  await page.click('#loginBtn');
  await expect(page.locator('dialog[open] h2')).toHaveText('Start with a demo setup?');
  await page.click('dialog[open] button.p');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await expect(page.locator('#groups .bw')).toHaveCount(5);
  for (const id of ['demo-ant', 'demo-bpf', 'demo-amp']) {
    const badge = page.locator(`#devBadges .dev[data-device="${id}"]`);
    await expect(badge.locator('.simmark')).toHaveText('SIM');
    await expect(badge).toHaveClass(/connected/, { timeout: 15000 });
  }
  await expect(page.locator('#flexBadges .dev[data-radio="demo-flex"]')).toHaveClass(/connected/, { timeout: 15000 });
  expect(errors, 'no console errors').toEqual([]);
});

test('demo buttons switch the simulated relays; the 20 m rule fired on connect', async ({ page }) => {
  await login(page);
  // the simulated radio starts on 14.200 MHz: its "20 m band" rule switched the antenna to 1 after the quiet time
  await expect.poll(async () => (await (await page.request.get('/api/devices')).json()).find((d) => d.id === 'demo-ant')?.status?.values[0], { timeout: 10000 }).toBe(1);
  await page.locator('#groups .bw[data-button="demo-amp-on"] .mbtn').click();
  await expect(liveRun(page).locator('.rs')).toHaveText('done');
  const devs = await (await page.request.get('/api/devices')).json();
  expect(devs.find((d) => d.id === 'demo-amp').status.values[0] & 1).toBe(1);
});

test('simulator card: running, page link, demo only for an empty station; a new simulated device gets its port', async ({ page }) => {
  await login(page);
  await page.click('#tabs button[data-tab="settings"]');
  await expect(page.locator('#simState')).toHaveText('Running: 3 simulated device(s), 1 simulated radio(s).');
  await expect(page.locator('#simPage')).toHaveAttribute('href', 'http://127.0.0.1:15900');
  await expect(page.locator('#simDemo')).toBeDisabled();
  await expect(page.locator('#devRows tr[data-device="demo-ant"] .b.simdev')).toHaveText('SIM');

  await page.click('#devAdd');
  await page.fill('#dName', 'Rotator box');
  await page.check('#dSim');
  await expect(page.locator('#dHost')).toHaveValue('127.0.0.1');
  await expect(page.locator('#dPort')).toHaveValue('15905');
  await expect(page.locator('#dHost')).toHaveAttribute('readonly', '');
  await page.fill('#dBanks', '17');
  await page.click('dialog[open] button.p');
  await expect(page.locator('dialog[open]')).toBeVisible(); // browser check: at most 16 banks when simulated
  await page.fill('#dBanks', '2');
  await page.click('dialog[open] button.p');
  await expect(page.locator('#devRows tr[data-device="rotator-box"] .b.simdev')).toHaveText('SIM');
  await expect(page.locator('#simState')).toHaveText('Running: 4 simulated device(s), 1 simulated radio(s).', { timeout: 15000 });
  await expect(page.locator('#devBadges .dev[data-device="rotator-box"]')).toHaveClass(/connected/, { timeout: 15000 });

  // unticking gives the address fields back for a real device
  await page.locator('#devRows tr[data-device="rotator-box"] button', { hasText: 'Edit' }).click();
  await page.uncheck('#dSim');
  await expect(page.locator('#dHost')).toHaveValue('');
  await expect(page.locator('#dHost')).not.toHaveAttribute('readonly', '');
  await page.click('dialog[open] button:has-text("Cancel")');
});
