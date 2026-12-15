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

// ---- phase 10: export / import, automatic backups, reset, clone, audit log, recovery page ----

test('export a chain and import it again: devices mapped, same name added as a copy; backup + audit listed', async ({ page }, testInfo) => {
  await login(page);
  await page.click('#tabs button[data-tab="settings"]');
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.locator('#btnRows tr[data-button="demo-amp-on"] button', { hasText: 'Export' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^ssa2-chain-Amp_on-\d{4}-\d{2}-\d{2}\.json$/);
  const file = testInfo.outputPath('chain.json');
  await download.saveAs(file);
  await page.setInputFiles('#xpFile', file);
  const dlg = page.locator('dialog[open]');
  await expect(dlg.locator('h2')).toHaveText('Import chain');
  await expect(dlg).toContainText('Which of your devices should it use?');
  await expect(dlg.locator('select.impdev').first()).toHaveValue(/^demo-/);
  await expect(dlg.locator('select.impconf')).toHaveValue('rename');
  await dlg.locator('button.p').click();
  await expect(page.locator('.toast', { hasText: 'Imported: 1 added.' })).toBeVisible();
  await expect(page.locator('#btnRows')).toContainText('Amp on (2)');
  await expect(page.locator('#bkRows tr').first()).toContainText('an import');
  await page.click('#auRefresh');
  await expect(page.locator('#auRows tr').first()).toContainText('Imported chain');
});

test('reset all chains, then restore the automatic backup made before it', async ({ page }) => {
  await login(page);
  await page.click('#tabs button[data-tab="settings"]');
  await page.click('#rsChains');
  await expect(page.locator('dialog[open]')).toContainText('Deletes every button, group and Flex frequency rule');
  await page.click('dialog[open] button.p');
  await expect(page.locator('.toast', { hasText: 'Reset all chains done' })).toBeVisible();
  await expect(page.locator('#btnEmpty')).toBeVisible();
  const row = page.locator('#bkRows tr').first();
  await expect(row).toContainText('a reset');
  await row.locator('button', { hasText: 'Restore' }).click();
  await expect(page.locator('dialog[open]')).toContainText('6 buttons, 2 groups');
  await page.click('dialog[open] button.p');
  await expect(page.locator('#login')).toBeVisible();
  await login(page);
  await expect(page.locator('#groups .bw')).toHaveCount(6);
});

test('clone: a token with the clone right; pull shows the other station first, then replaces this one', async ({ page, baseURL }) => {
  await login(page);
  await page.click('#tabs button[data-tab="settings"]');
  await page.click('#tokAdd');
  await page.fill('#tName', 'Clone');
  await page.check('#tClone');
  await page.click('dialog[open] button.p');
  const row = page.locator('#tokRows tr[data-token="Clone"]');
  await expect(row.locator('.b.clone')).toHaveText('clone');
  const token = await row.locator('.tok').textContent();
  await page.fill('#clUrl', baseURL); // this SSA² stands in for the other one
  await page.fill('#clToken', 'wrong-token-0000000000');
  await page.click('#clPull');
  await expect(page.locator('.toast.err').last()).toContainText('unknown token');
  await page.fill('#clToken', token);
  await page.click('#clPush');
  await expect(page.locator('dialog[open] h2')).toHaveText('Push the whole station');
  await page.click('dialog[open] button:has-text("Cancel")');
  await page.click('#clPull');
  const dlg = page.locator('dialog[open]');
  await expect(dlg.locator('h2')).toHaveText('Pull the whole station');
  await expect(dlg).toContainText('6 buttons');
  await dlg.locator('button.p').click();
  await expect(page.locator('#login')).toBeVisible();
  await login(page);
  await page.click('#tabs button[data-tab="settings"]');
  await expect(page.locator('#bkRows tr').first()).toContainText('a clone');
});

test('factory reset needs the typed word; afterwards the first-start setup appears', async ({ page }) => {
  await login(page);
  await page.click('#tabs button[data-tab="settings"]');
  await page.click('#rsFactory');
  await page.click('dialog[open] button.p');
  await expect(page.locator('dialog[open] .msg')).toHaveText('Type RESET to confirm.');
  await page.fill('#rsConfirm', 'RESET');
  await page.click('dialog[open] button.p');
  await expect(page.locator('#setupHint')).toBeVisible();
});

test('recovery page: data newer than the software -> list with the matching backup, admin restores, SSA² starts', async ({ page }) => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { createApp } = require('../src/app/App');
  const { validConfig } = require('../test/fixtures');
  const { ScryptHasher } = require('../src/adapters/ScryptHasher');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssa2-recovery-'));
  const write = (n, d) => fs.writeFileSync(path.join(dir, n), JSON.stringify(d));
  const cfg = { ...validConfig(), devices: [], flexRadios: [], buttons: [], groups: [] };
  write('config.json', cfg);
  write('users.json', { schemaVersion: 1, users: [{ name: 'admin', role: 'admin', hash: await new ScryptHasher().hash('geheim123') }] });
  write('meta.json', { schemaVersion: 1, appVersion: '0.5.0' });
  // 0.5.0 -> 0.6.0 leaves a pre-update backup; 0.6.0 writes a newer config; then 0.5.0 runs again
  const quiet = { dataDir: dir, log: () => {}, scanner: { scan: async () => [] } };
  await (await createApp({ ...quiet, version: '0.6.0' })).close();
  write('config.json', { ...cfg, schemaVersion: 99 });
  const app = await createApp({ ...quiet, version: '0.5.0' });
  const port = await app.listen(0);
  try {
    await page.goto(`http://127.0.0.1:${port}/`);
    await expect(page).toHaveURL(/recovery\.html$/);
    await expect(page.locator('#recError')).toContainText('newer SSA² version');
    await expect(page.locator('#recList .b.match')).toHaveText('matches');
    await expect(page.locator('#recSummary')).toContainText('0 devices');
    await page.fill('#recUser', 'admin');
    await page.fill('#recPass', 'nope');
    await page.click('#recBtn');
    await expect(page.locator('#recMsg')).toContainText('wrong admin name or password');
    await page.fill('#recPass', 'geheim123');
    await page.click('#recBtn');
    await expect(page.locator('#login')).toBeVisible({ timeout: 15000 });
    await expect(page).toHaveURL(`http://127.0.0.1:${port}/`);
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
