'use strict';
const path = require('node:path');
const { test, expect } = require('@playwright/test');

// `npm run manual`: screenshots of the real UI for docs/manual/img (fresh SSA² from serve-demo.js on port 3102,
// demo setup on the built-in simulator, simulator page on 16900). Rerun after every UI change (CLAUDE.md).
test.describe.configure({ mode: 'serial' });

const IMG = path.join(__dirname, '..', 'docs', 'manual', 'img');
const shot = (target, name) => target.screenshot({ path: path.join(IMG, `${name}.png`) });

async function login(page) {
  await page.goto('/');
  await page.fill('#lName', 'admin');
  await page.fill('#lPass', 'geheim123');
  await page.click('#loginBtn');
  await expect(page.locator('#shell')).toBeVisible();
}

test('getting started: first admin and the demo offer', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#loginTitle')).toHaveText('Create the first admin');
  await page.fill('#lName', 'admin');
  await page.fill('#lPass', 'geheim123');
  await page.fill('#lPass2', 'geheim123');
  await shot(page, 'first-admin');
  await page.click('#loginBtn');
  await expect(page.locator('dialog[open] h2')).toHaveText('Start with a demo setup?');
  await shot(page, 'demo-offer');
  await page.click('dialog[open] button.p');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  for (const id of ['demo-ant', 'demo-bpf', 'demo-amp']) {
    await expect(page.locator(`#devBadges .dev[data-device="${id}"]`)).toHaveClass(/connected/, { timeout: 15000 });
  }
  await expect(page.locator('#flexBadges .dev[data-radio="demo-flex"]')).toHaveClass(/connected/, { timeout: 15000 });
  await page.waitForTimeout(2500); // the 20 m rule fires after its quiet time; let its run card appear
  await shot(page, 'dashboard-demo');
});

test('simulator: card, simulated device form, simulator page', async ({ page }) => {
  await login(page);
  await page.click('#tabs button[data-tab="settings"]');
  await expect(page.locator('#simState')).toContainText('Running');
  await shot(page.locator('#simCard'), 'simulator-card');
  await page.click('#devAdd');
  await page.fill('#dName', 'Rotator box');
  await page.check('#dSim');
  await expect(page.locator('#dHost')).toHaveValue('127.0.0.1');
  await shot(page.locator('dialog[open]'), 'device-simulated');
  await page.click('dialog[open] button:has-text("Cancel")');
  const href = await page.locator('#simPage').getAttribute('href');
  await page.goto(href);
  await page.waitForTimeout(1000);
  await shot(page, 'simulator-page');
});

test('connection watch: device states, watch settings with an offline chain, a webhook', async ({ page }) => {
  await login(page);
  await page.click('#tabs button[data-tab="settings"]');
  await expect(page.locator('#devRows tr[data-device="demo-amp"] td').nth(6).locator('.b')).toHaveText(/^online · \d+ ms$/, { timeout: 15000 });
  await shot(page.locator('.card', { has: page.locator('#devRows') }), 'device-states');
  await page.click('#devRows tr[data-device="demo-ant"] button:has-text("Edit")');
  await page.selectOption('#dOffChain', { label: 'Amp off' });
  await page.fill('#dOffAfter', '60');
  await page.locator('#dOnChain').scrollIntoViewIfNeeded();
  await shot(page.locator('dialog[open]'), 'device-watch');
  await page.click('dialog[open] button:has-text("Cancel")');
  await page.click('#whAdd');
  await page.fill('#whName', 'Shack chat');
  await page.fill('#whUrl', 'https://chat.example.org/hooks/ssa2');
  await shot(page.locator('dialog[open]'), 'webhook-form');
  await page.click('dialog[open] button:has-text("Cancel")');
});
