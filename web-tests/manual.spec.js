'use strict';
const path = require('node:path');
const { test, expect } = require('@playwright/test');

// `npm run manual`: screenshots of the real UI for docs/manual/img (fresh SSA² from serve-demo.js on port 3102,
// demo setup on the built-in simulator, simulator page on 16900). Rerun after every UI change (CLAUDE.md).
test.describe.configure({ mode: 'serial' });

const IMG = path.join(__dirname, '..', 'docs', 'manual', 'img');
const shot = (target, name) => target.screenshot({ path: path.join(IMG, `${name}.png`) });

async function login(page) {
  await page.goto('/#dashboard');
  await page.fill('#lName', 'admin');
  await page.fill('#lPass', 'geheim123');
  await page.click('#loginBtn');
  await expect(page.locator('#shell')).toBeVisible();
}

test('getting started: first admin and the demo offer', async ({ page }) => {
  await page.goto('/#dashboard');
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

test('backups and moving data: backup card, import dialog, clone, reset, audit log, recovery page', async ({ page }, testInfo) => {
  await login(page);
  await page.click('#tabs button[data-tab="settings"]');
  // an import makes an automatic backup and an audit entry
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.locator('#btnRows tr[data-button="demo-20m"] button', { hasText: 'Export' }).click(),
  ]);
  const file = testInfo.outputPath('chain.json');
  await download.saveAs(file);
  await page.setInputFiles('#xpFile', file);
  await expect(page.locator('dialog[open] h2')).toHaveText('Import chain');
  await shot(page.locator('dialog[open]'), 'import-dialog');
  await page.click('dialog[open] button.p');
  await expect(page.locator('.toast', { hasText: 'Imported' })).toBeVisible();
  await expect(page.locator('#bkRows tr').first()).toContainText('an import');
  await shot(page.locator('#bkCard'), 'backup-card');
  await shot(page.locator('#xferCard'), 'transfer-card');
  await page.fill('#clUrl', 'http://192.168.1.20:3000');
  await page.fill('#clToken', 'k3V9xQ2mT7pL0aR5sW8yZ1cB4nD6fH0j');
  await shot(page.locator('#clCard'), 'clone-card');
  await page.click('#tokAdd');
  await page.fill('#tName', 'Clone');
  await page.check('#tClone');
  await shot(page.locator('dialog[open]'), 'token-clone');
  await page.click('dialog[open] button:has-text("Cancel")');
  await page.click('#rsFactory');
  await page.fill('#rsConfirm', 'RESET');
  await shot(page.locator('dialog[open]'), 'reset-dialog');
  await page.click('dialog[open] button:has-text("Cancel")');
  await page.click('#auRefresh');
  await expect(page.locator('#auRows tr').first()).toContainText('Imported chain');
  await shot(page.locator('#auCard'), 'audit-log');

  // recovery page: a separate SSA² whose data was written by a newer version
  const fs = require('node:fs');
  const os = require('node:os');
  const { createApp } = require('../src/app/App');
  const { emptyConfig } = require('../src/core/model/Migrations');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssa2-manual-'));
  const write = (n, d) => fs.writeFileSync(path.join(dir, n), JSON.stringify(d));
  write('config.json', emptyConfig());
  write('meta.json', { schemaVersion: 1, appVersion: '1.2.0' });
  const { ScryptHasher } = require('../src/adapters/ScryptHasher');
  write('users.json', { schemaVersion: 1, users: [{ name: 'admin', role: 'admin', hash: await new ScryptHasher().hash('geheim123') }] });
  const quiet = { dataDir: dir, log: () => {}, scanner: { scan: async () => [] } };
  await (await createApp({ ...quiet, version: '1.3.0' })).close();
  write('config.json', { ...emptyConfig(), schemaVersion: 99 });
  const app = await createApp({ ...quiet, version: '1.2.0' });
  const port = await app.listen(0);
  try {
    await page.goto(`http://127.0.0.1:${port}/`);
    await expect(page.locator('#recList .b.match')).toBeVisible();
    await expect(page.locator('#recSummary')).toContainText('0 devices');
    await shot(page.locator('#recovery'), 'recovery-page');
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('overview, emergency stop, snapshot preview, token rights, make real', async ({ page }) => {
  await login(page);
  // overview: the first tab after a plain start
  await page.click('#tabs button[data-tab="overview"]');
  for (const id of ['demo-ant', 'demo-bpf', 'demo-amp']) {
    await expect(page.locator(`#ovSvg g[data-device="${id}"]`)).toHaveAttribute('data-state', 'ok', { timeout: 15000 });
  }
  await expect(page.locator('#ovSvg g[data-radio="demo-flex"]')).toHaveAttribute('data-state', 'ok', { timeout: 15000 });
  await page.mouse.move(5, 795); // no hover highlight
  await page.screenshot({ path: path.join(IMG, 'overview.png'), fullPage: true });

  // emergency stop: a run waits for TX, STOP cancels it
  const ptt = (pressed) => page.request.post('http://127.0.0.1:16900/api/dc3/demo-amp', { data: { ptt: { index: 0, pressed } } });
  await ptt(true);
  await page.click('#tabs button[data-tab="dashboard"]');
  await page.click('#runsClear');
  await page.locator('#groups .bw[data-button="demo-amp-on"] .mbtn').click();
  await expect(page.locator('#queue')).toHaveText('1 waiting for TX');
  await shot(page.locator('header'), 'estop-header');
  await page.click('#estop');
  await expect(page.locator('.toast.warn', { hasText: 'Emergency stop by admin' })).toBeVisible();
  await page.waitForTimeout(600); // let the toast fade in
  await shot(page, 'estop-done');
  await ptt(false);

  // snapshot preview: save, change the station, Load shows what changes
  await page.click('#tabs button[data-tab="snapshots"]');
  await page.fill('#snapName', 'evening');
  await page.click('#snapForm button');
  await expect(page.locator('#snapRows tr[data-snapshot="evening"]')).toHaveCount(1);
  await page.click('#tabs button[data-tab="dashboard"]');
  await page.click('#runsClear');
  await page.locator('#groups .bw[data-button="demo-40m"] .mbtn').click();
  await expect(page.locator('#runList details.run').first().locator('.rs')).toHaveText('done');
  await page.click('#tabs button[data-tab="snapshots"]');
  await page.locator('#snapRows tr[data-snapshot="evening"] button', { hasText: 'Load' }).click();
  await expect(page.locator('#snapPreview .snapb.chg').first()).toBeVisible();
  await shot(page.locator('#snapPreview'), 'snapshot-preview');
  await page.locator('#snapPreview button', { hasText: 'Cancel' }).click();
  await shot(page.locator('.card', { has: page.locator('#snapFromFile') }), 'snapshot-list');

  // API tokens with rights, example URLs
  await page.click('#tabs button[data-tab="settings"]');
  await page.click('#tokAdd');
  await page.fill('#tName', 'StreamDeck');
  await page.check('#tRights input[data-right="snapshot"]');
  await page.check('#tRights input[data-right="stop"]');
  await shot(page.locator('dialog[open]'), 'token-rights');
  await page.click('dialog[open] button.p');
  await expect(page.locator('#tokRows tr[data-token="StreamDeck"]')).toHaveCount(1);
  await page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
  await shot(page.locator('.card', { has: page.locator('#tokUrls') }), 'token-card');

  // make real (dialog only)
  await page.locator('#devRows tr[data-device="demo-amp"] .mkreal').click();
  await page.fill('#mrHost', '192.168.1.50');
  await shot(page.locator('dialog[open]'), 'make-real');
  await page.click('dialog[open] button:has-text("Cancel")');
});
