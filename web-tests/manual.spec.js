'use strict';
const path = require('node:path');
const { test, expect } = require('@playwright/test');
const { AgSim } = require('../tools/ag-sim');
const { startLaterBoard, LATER_ID } = require('../tools/later-board');
const { openTab, runsOpen } = require('./tabs');
const dgram = require('node:dgram');
const { freeUdpPort, radioInfo } = require('./logger-packets');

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
  await expect(page.locator('#firstStart h2')).toHaveText('Welcome to SSA²');
  await page.click('#firstStart [data-choice="demo"]');
  await shot(page, 'demo-offer');
  await page.click('#firstStartNext');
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
  await openTab(page, 'settings');
  await expect(page.locator('#simState')).toContainText('Running');
  await shot(page.locator('#simCard'), 'simulator-card');
  await page.click('#devAdd');
  await page.click('dialog[open] .wizplain'); // phase 12: the plain form behind the wizard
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
  await openTab(page, 'settings');
  await expect(page.locator('#devRows tr[data-device="demo-amp"] td').nth(6).locator('.b')).toHaveText(/^online · \d+ ms$/, { timeout: 15000 });
  await shot(page.locator('.card', { has: page.locator('#devRows') }), 'device-states');
  // DC3 API version (phase 13): a board that reports an API major SSA² does not know; off/on makes SSA² ask again
  const sim = (data) => page.request.post('http://127.0.0.1:16900/api/dc3/demo-ant', { data });
  const antState = page.locator('#devRows tr[data-device="demo-ant"] td').nth(6).locator('.b');
  for (const data of [{ apiVersion: '2.0' }, { online: false }, { online: true }]) await sim(data);
  await expect(antState).toHaveText(/^online · \d+ ms · API 2\.0\?$/, { timeout: 15000 });
  await expect(antState).toHaveAttribute('title', /unknown API version 2\.0/);
  await expect(page.locator('.toast.warn', { hasText: 'unknown API version 2.0' })).toBeVisible();
  await page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
  await shot(page.locator('.card', { has: page.locator('#devRows') }), 'device-api');
  for (const data of [{ apiVersion: '1.0' }, { online: false }, { online: true }]) await sim(data);
  await expect(antState).toHaveText(/^online · \d+ ms$/, { timeout: 15000 });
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
  await openTab(page, 'settings');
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
  await page.fill('#clName', 'admin');
  await page.fill('#clPass', 'geheim123');
  await shot(page.locator('#clCard'), 'clone-card');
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

test('overview, emergency stop, snapshot preview, remote access, make real', async ({ page }) => {
  await runsOpen(page);
  await login(page);
  // overview: the first tab after a plain start
  await openTab(page, 'overview');
  for (const id of ['demo-ant', 'demo-bpf', 'demo-amp']) {
    await expect(page.locator(`#ovSvg g[data-device="${id}"]`)).toHaveAttribute('data-state', 'ok', { timeout: 15000 });
  }
  await expect(page.locator('#ovSvg g[data-radio="demo-flex"]')).toHaveAttribute('data-state', 'ok', { timeout: 15000 });
  await page.mouse.move(5, 795); // no hover highlight
  await page.screenshot({ path: path.join(IMG, 'overview.png'), fullPage: true });

  // emergency stop: a run waits for TX, STOP cancels it
  const ptt = (pressed) => page.request.post('http://127.0.0.1:16900/api/dc3/demo-amp', { data: { ptt: { index: 0, pressed } } });
  await ptt(true);
  await openTab(page, 'dashboard');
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
  await openTab(page, 'snapshots');
  await page.fill('#snapName', 'evening');
  await page.click('#snapForm button');
  await expect(page.locator('#snapRows tr[data-snapshot="evening"]')).toHaveCount(1);
  await openTab(page, 'dashboard');
  await page.click('#runsClear');
  await page.locator('#groups .bw[data-button="demo-40m"] .mbtn').click();
  await expect(page.locator('#runList details.run').first().locator('.rs')).toHaveText('done');
  await openTab(page, 'snapshots');
  await page.locator('#snapRows tr[data-snapshot="evening"] button', { hasText: 'Load' }).click();
  await expect(page.locator('#snapPreview .snapb.chg').first()).toBeVisible();
  await shot(page.locator('#snapPreview'), 'snapshot-preview');
  await page.locator('#snapPreview button', { hasText: 'Cancel' }).click();
  await shot(page.locator('.card', { has: page.locator('#snapFromFile') }), 'snapshot-list');

  // remote access and the addresses for other programs (no real portal: the answers are played)
  const relay = { enabled: true, url: 'wss://relay.example.org/dev', id: 'r-1a2b3c4d', tokenSet: true, state: 'connected', error: null };
  await page.route('**/api/relay', (route) => route.fulfill({
    json: route.request().method() === 'POST'
      ? { ...relay, state: 'connecting', token: '0123456789abcdef0123456789abcdef' } : relay,
  }));
  await openTab(page, 'settings');
  await expect(page.locator('#rmState')).toHaveText('Connected to the portal.');
  await shot(page.locator('#rmCard'), 'remote-card');
  await page.click('#rmSave');
  await expect(page.locator('#rmPairKey')).toHaveText(/^0123/);
  await page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
  await shot(page.locator('#rmCard'), 'remote-pairing');
  await shot(page.locator('#exCard'), 'execute-card');
  await page.click('#sdOpen');
  await expect(page.locator('.dkey[aria-label^="Bands"]')).toBeVisible();
  await page.fill('#sdAddress', 'http://192.168.1.10:3000');
  await shot(page.locator('#sdDialog'), 'streamdeck-dialog');
  await page.locator('#sdKeys .dkey[aria-label^="Bands"]').click();
  await expect(page.locator('#sdKeys .dkey[aria-label^="40 m"]')).toBeVisible();
  await page.waitForTimeout(3500); // the tick "just finished" has ended
  await page.locator('#sdKeys').evaluate((n) => { Object.assign(n.style, { gridTemplateColumns: 'repeat(5, 176px)', maxWidth: 'none', position: 'fixed', inset: '0 auto auto 0', zIndex: 9 }); }); // larger: also used on big screens
  await shot(page.locator('#sdKeys'), 'streamdeck-keys');
  await page.click('#sdDialog button:has-text("Close")');

  // timetable: a countdown and two entries, then the empty form
  await openTab(page, 'dashboard');
  await page.click('#groups .bw[data-button="demo-amp-off"] .later');
  await page.click('dialog[open] button.p');
  const entry = async (fill) => { await page.click('#ttAdd'); await fill(); await page.click('dialog[open] button.p'); await expect(page.locator('dialog[open]')).toHaveCount(0); };
  await entry(async () => { await page.selectOption('#scButton', 'demo-20m'); for (const d of [1, 2, 4, 5, 6, 0]) await page.uncheck(`#scDays [data-day="${d}"]`); await page.fill('#scName', 'Club evening'); });
  await entry(async () => { await page.selectOption('#scButton', 'demo-40m'); await page.selectOption('#scKind', 'sun'); await page.fill('#scOffset', '15'); await page.selectOption('#scSide', 'before'); await page.fill('#scLocator', 'JO62'); await page.fill('#scName', 'Evening on 40 m'); });
  await expect(page.locator('#ttRows tr')).toHaveCount(3);
  await page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
  await shot(page.locator('#ttCard'), 'timetable');
  await page.click('#ttAdd');
  await shot(page.locator('dialog[open]'), 'timetable-entry');
  await page.click('dialog[open] button:has-text("Cancel")');
  await openTab(page, 'settings');

  // make real (dialog only)
  await page.locator('#devRows tr[data-device="demo-amp"] .mkreal').click();
  await page.fill('#mrHost', '192.168.1.50');
  await shot(page.locator('dialog[open]'), 'make-real');
  await page.click('dialog[open] button:has-text("Cancel")');
});

test('wizards and help: help popover, device, radio, button and check wizards', async ({ page }) => {
  await login(page);
  const cfg = (await (await page.request.get('/api/config')).json()).config;
  const ant = cfg.devices.find((d) => d.id === 'demo-ant');
  await openTab(page, 'settings');
  await page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
  await page.locator('h2[data-help-at="devices"]').evaluate((e) => { e.scrollIntoView({ block: 'start' }); scrollBy(0, -90); }); // room below for the help
  await page.click('h2[data-help-at="devices"] .hlp');
  await expect(page.locator('#helpPop')).toBeVisible();
  const card = await page.locator('h2[data-help-at="devices"]').boundingBox();
  await page.screenshot({ path: path.join(IMG, 'help-popover.png'), clip: { x: Math.max(0, card.x - 10), y: Math.max(0, card.y - 10), width: 620, height: 300 } });
  await page.keyboard.press('Escape');

  // device wizard: kind, then Test connection against a simulated board
  await page.click('#devAdd');
  await shot(page.locator('#devWizard'), 'wizard-device-kind');
  await page.click('#devWizard [data-choice="real"]');
  await page.click('#devWizardNext');
  await page.fill('#wdName', 'Rotator box');
  await page.click('#devWizardNext');
  await page.fill('#wdHost', '127.0.0.1');
  await page.fill('#wdPort', String(ant.port));
  await page.click('#wdTest');
  await expect(page.locator('#wdProbe')).toContainText('OK: DC3 device');
  await shot(page.locator('#devWizard'), 'wizard-device-probe');
  await page.click('#devWizard button:has-text("Cancel")');

  // Antenna Genius: the address page, then its antennas in the bank view; it is removed again
  const sim = new AgSim();
  const port = await sim.listen();
  await page.click('#devAdd');
  await page.click('#devWizard [data-choice="ag"]');
  await page.click('#devWizardNext');
  await page.fill('#wdName', 'Antennas radio 1');
  await page.click('#devWizardNext');
  await page.fill('#wdHost', '127.0.0.1');
  await page.fill('#wdPort', String(port));
  await page.click('#wdTest');
  await expect(page.locator('#wdProbe')).toContainText('OK: Antenna Genius');
  await page.locator('#wdHost').evaluate((n) => { n.value = '192.168.1.60'; }); // only the picture
  await page.locator('#wdPort').evaluate((n) => { n.value = '9007'; });
  await shot(page.locator('#devWizard'), 'antenna-genius-wizard');
  await page.click('#devWizardNext');
  await page.selectOption('#wdTx', 'ptt');
  for (let i = 0; i < 2; i++) await page.click('#devWizardNext');
  await expect(page.locator('#devRows tr[data-device="antennas-radio-1"]')).toContainText('online');
  await openTab(page, 'devices');
  const block = page.locator('#bankList .devblock[data-device="antennas-radio-1"]');
  await block.locator('.key[data-pin="1"]').click();
  await expect(block.locator('.key[data-pin="1"]')).toHaveClass(/ on/);
  await block.locator('.addr').evaluate((n) => { n.textContent = '192.168.1.60:9007 · TCP'; });
  await page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
  await shot(block, 'antenna-genius');
  await openTab(page, 'settings');
  page.once('dialog', (d) => d.accept());
  await page.locator('#devRows tr[data-device="antennas-radio-1"] button:has-text("Delete")').click();
  await expect(page.locator('#devRows tr[data-device="antennas-radio-1"]')).toHaveCount(0);
  await sim.close();

  // button wizard: templates, band switch, summary
  await page.click('#btnAdd');
  await shot(page.locator('#chainWizard'), 'wizard-chain-templates');
  await page.click('#chainWizard [data-choice="bandSwitch"]');
  await page.click('#chainWizardNext');
  await page.click('#chainWizard .chip:has-text("15 m")');
  await page.click('#chainWizard .wsw[data-sw="0"] .chip[data-pin="2"]');
  await page.click('#wcAddSw');
  await page.locator('#chainWizard .wsw[data-sw="1"] select').first().selectOption('demo-bpf');
  await page.click('#chainWizard .wsw[data-sw="1"] .chip[data-pin="3"]');
  await page.locator('#chainWizard label', { hasText: 'Also tune a FlexRadio' }).locator('input').check();
  await page.fill('#wcMhz', '21.2');
  await shot(page.locator('#chainWizard'), 'wizard-chain-band');
  await page.click('#chainWizardNext');
  await page.click('#chainWizardNext');
  await expect(page.locator('#chainWizard .wsum li')).toHaveCount(3);
  await shot(page.locator('#chainWizard'), 'wizard-chain-summary');
  await page.click('#chainWizard button:has-text("Cancel")');

  // check wizard from the editor
  await page.click('#btnAdd');
  await page.click('#chainWizard .wizplain');
  await page.fill('#eTitle', 'Checked');
  await page.click('#eGuidedCheck');
  await page.click('#checkWizard [data-choice="relay"]');
  await page.click('#checkWizardNext');
  await page.fill('#wkWait', '10');
  await shot(page.locator('#checkWizard'), 'wizard-check');
  await page.click('#checkWizard button:has-text("Cancel")');
  await page.click('#btnEditor button:has-text("Close")');

  // radio wizard: band rules
  await openTab(page, 'flex');
  await page.click('#flexAdd');
  await page.click('#flexWizard [data-choice="sim"]');
  await page.click('#flexWizardNext');
  await page.fill('#wfName', 'FLEX-8600');
  await page.click('#flexWizardNext');
  await page.click('#flexWizardNext');
  await page.check('#flexWizard input[data-band="20 m"]');
  await page.check('#flexWizard input[data-band="40 m"]');
  await shot(page.locator('#flexWizard'), 'wizard-flex-rules');
  await page.click('#flexWizard button:has-text("Cancel")');
});

test('phase 14: chains, bank view, FlexRadio, settings, log and the Help tab', async ({ page }) => {
  await runsOpen(page);
  await login(page);
  const clean = () => page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
  // buttons and chains: a finished run with green steps, a run waiting for TX, the editor
  await page.click('#runsClear');
  await page.locator('#groups .bw[data-button="demo-40m"] .mbtn').click();
  await expect(page.locator('#runList details.run').first().locator('.rs')).toHaveText('done');
  await page.locator('#runList details.run').first().evaluate((d) => { d.open = true; });
  await clean();
  await shot(page.locator('#runs'), 'run-done');
  const ptt = (pressed) => page.request.post('http://127.0.0.1:16900/api/dc3/demo-amp', { data: { ptt: { index: 0, pressed } } });
  await ptt(true);
  await page.click('#runsClear');
  await page.locator('#groups .bw[data-button="demo-amp-on"] .mbtn').click();
  await expect(page.locator('#queue')).toHaveText('1 waiting for TX');
  await clean();
  await shot(page.locator('#runs'), 'run-queued');
  // a gray button: its check asks for the opposite of what relay 1 of the antenna switch is now (removed again below)
  const values = (await (await page.request.get('/api/devices')).json()).find((d) => d.id === 'demo-ant').status.values;
  const before = await (await page.request.get('/api/config')).json();
  const withGray = structuredClone(before.config);
  withGray.buttons.push({
    id: 'gray', title: 'Station 2: 40 m', alt: '', style: { accent: '#ff6b6b', bg: '#43202a', fg: '#ffffff' }, errorSteps: [],
    steps: [{ type: 'sub', delayMs: 0, checks: [{ source: { kind: 'dc3', deviceId: 'demo-ant', bank: 0 }, conditions: [{ kind: 'pin', pin: 1, on: !(values[0] & 2) }], mode: 'once', intervalMs: 500, timeoutMs: 1000, fireAndForget: false, skipInTest: false, delayMs: 0 }] }],
  });
  withGray.groups[0].buttonIds.push('gray');
  const put = async (config) => {
    const { revision } = await (await page.request.get('/api/config')).json();
    expect((await page.request.put('/api/config', { data: { revision, config } })).ok()).toBe(true);
  };
  await put(withGray);
  await expect(page.locator('#groups .bw.blocked[data-button="gray"]')).toBeVisible();
  await shot(page.locator('#groups .grp').first(), 'gray-button'); // the 40 m button glows: fired above
  await put(before.config);
  await expect(page.locator('#groups .bw[data-button="gray"]')).toHaveCount(0);
  await ptt(false);
  await expect(page.locator('#queue')).toBeHidden({ timeout: 15000 });
  await openTab(page, 'settings');
  await shot(page.locator('.card', { has: page.locator('#btnRows') }), 'buttons-card');
  await page.click('#btnRows tr[data-button="demo-amp-on"] button:has-text("Edit")');
  await expect(page.locator('#btnEditor')).toBeVisible();
  await shot(page.locator('#btnEditor'), 'button-editor');
  await shot(page.locator('#btnEditor .ecols'), 'streamdeck-editor');
  await page.click('#btnEditor button:has-text("Close")');

  // devices: bank view and the plain device form
  await openTab(page, 'devices');
  await expect(page.locator('#bankList .devblock').first()).toBeVisible();
  await page.waitForTimeout(500);
  await clean();
  await shot(page.locator('#bankList .devblock').first(), 'bank-view');
  // the same board with names of virtual buttons and a BCD group (the demo boards have none)
  const labels = {
    titles: ['Shack'], labels: [Array.from({ length: 16 }, (_, p) => ({ 8: ['Yagi', '20m'], 9: ['Vertical', '80m'], 10: ['Preamp', ''], 11: ['Beverage', 'NE'] }[p] || ['Antenna', `${p}`]))],
    virtual: [[{ label: ['Yagi', '+ Preamp'], pins: 0x500 }, { label: ['Beverage', '+ Preamp'], pins: 0xc00 }]],
    bcd: [[{ group: 0, title: 'Antenna TRX1', codes: Array.from({ length: 10 }, (_, i) => [i + 1, 'Antenna', `${i + 1}`]) }]],
  };
  await page.route('**/api/devices/*/labels', (r) => r.fulfill({ json: { labels } }));
  await page.reload();
  await openTab(page, 'devices');
  await expect(page.locator('#bankList .devblock').first().locator('.key[data-button]')).toHaveCount(2);
  await clean();
  await shot(page.locator('#bankList .devblock').first(), 'bank-keys');
  await page.unroute('**/api/devices/*/labels');
  // a board that switches relay 1 on later; the other pictures stay without it
  const late = await startLaterBoard(60000);
  try {
    const withLate = structuredClone(before.config);
    withLate.devices.push(late.device(withLate.devices.find((d) => d.id === 'demo-ant')));
    await put(withLate);
    await page.reload();
    await openTab(page, 'devices');
    const box = page.locator(`#bankList .devblock[data-device="${LATER_ID}"]`);
    await box.locator('.key[data-pin="0"]').click();
    await expect(box.locator('.key[data-pin="0"]')).toHaveClass(/\bon\b/);
    await box.locator('.key[data-pin="1"]').click();
    await expect(box.locator('.key[data-pin="1"]')).toHaveClass(/\blater\b/);
    await page.mouse.move(0, 0);
    await clean();
    await shot(box, 'bank-later');
    await put(before.config);
    await expect(box).toHaveCount(0);
  } finally {
    await late.station.stop();
  }
  await openTab(page, 'settings');
  await page.click('#devRows tr[data-device="demo-ant"] button:has-text("Edit")');
  await shot(page.locator('dialog[open]'), 'device-form');
  await page.click('dialog[open] button:has-text("Cancel")');

  // FlexRadio: radio card; listener: radios, rule list, rule form
  await openTab(page, 'flex');
  const radio = page.locator('#flexList .devblock').first();
  await expect(radio).toContainText('online', { timeout: 15000 });
  await clean();
  await shot(radio, 'flex-radio');
  await openTab(page, 'listener');
  await expect(page.locator('#lsnRadios tr[data-slice="A"]')).toBeVisible();
  await expect(page.locator('#fireRows tr').first()).toBeVisible();
  await clean();
  await shot(page.locator('#lsnCard'), 'listener-radios');
  await shot(page.locator('#ruleCard'), 'listener-rules');
  await page.locator('#ruleRows tr').first().locator('button:has-text("Edit")').click();
  await shot(page.locator('dialog[open]'), 'listener-rule-form');
  await page.click('dialog[open] button:has-text("Cancel")');

  // contest loggers: two stations, a rule for one of them (removed again)
  const socket = dgram.createSocket('udp4');
  const port = await freeUdpPort();
  const send = (o) => socket.send(radioInfo(o), port, '127.0.0.1');
  const stations = [{ station: 'CONTEST-PC1', nr: 1, hz: 14025000, running: true }, { station: 'CONTEST-PC1', nr: 2, hz: 21030000, running: false },
    { station: 'MULT', app: 'DXLog', nr: 1, hz: 7012000, running: false, role: 'M' }];
  await page.click('#logSetup');
  await page.check('#lgOn');
  await page.fill('#lgPort', String(port));
  await page.click('dialog[open] button.p');
  await expect(page.locator('#logLink')).toContainText('listening on');
  send(stations[0]);
  await page.locator('#logHeardRows button').click();
  await page.click('dialog[open] button.p');
  await expect(page.locator('#logList .lsnradio')).toHaveCount(1);
  stations.forEach(send);
  await expect(page.locator('#logHeardRows tr[data-station="MULT"]')).toBeVisible();
  await expect(page.locator('#logList tr[data-channel="R2"]')).toContainText('15 m');
  await page.locator('#logLink').evaluate((e) => { e.textContent = 'listening on UDP 12060'; }); // the test uses a free port
  await clean();
  await shot(page.locator('#logCard'), 'listener-loggers');
  await page.click('#ruleAdd');
  await page.selectOption('#rSource', 'logger');
  await page.selectOption('#rBand', { label: '20 m' });
  await page.selectOption('#rRun', 'run');
  await shot(page.locator('dialog[open]'), 'listener-logger-rule');
  await page.click('dialog[open] button:has-text("Cancel")');
  page.once('dialog', (d) => d.accept());
  await page.locator('#logList button:has-text("Delete")').click();
  await expect(page.locator('#logList .lsnradio')).toHaveCount(0);
  await page.click('#logSetup');
  await page.uncheck('#lgOn');
  await page.click('dialog[open] button.p');
  await expect(page.locator('#logLink')).toHaveText('not listening');
  socket.close();

  // settings: users, network; log tab
  await openTab(page, 'settings');
  await page.fill('#uName', 'operator1');
  await shot(page.locator('.card', { has: page.locator('#userForm') }), 'users-card');
  await page.fill('#uName', '');
  await shot(page.locator('#netCard'), 'network-card');
  await expect(page.locator('#rstGo')).toBeVisible();
  await shot(page.locator('#restartCard'), 'restart-card');
  await openTab(page, 'log');
  await expect(page.locator('#logRows tr').first()).toBeVisible();
  await clean();
  await shot(page, 'log-tab');

  // Help tab
  await page.goto('/#help/chains.md');
  await expect(page.locator('#manText h1')).toBeVisible();
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await page.mouse.move(5, 795);
  await page.waitForTimeout(500);
  await shot(page, 'help-tab');
  await page.evaluate(() => localStorage.setItem('ssa.videoLang', 'en'));
  await page.goto('/#help/videos.md');
  await expect(page.locator('#manText h1')).toHaveText('All videos');
  const film = page.locator('.vid[data-video="press-button"]');
  await film.scrollIntoViewIfNeeded();
  await page.waitForTimeout(2500); // its first picture, and the sign for loading is gone
  await shot(film, 'help-video');
});

// Runs last: it adds a second dashboard (user decisions 2026-12-30)
test('dashboards: bar, settings, AI assistant, import preview', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1100 });
  await login(page);
  await page.click('#dashCopy');
  await page.fill('#dbName', 'Contest');
  await page.locator('dialog[open] button.p').click();
  await expect(page.locator('#dashPick')).toHaveValue('contest');
  const clean = () => page.evaluate(() => document.querySelectorAll('.toast').forEach((x) => x.remove()));
  await clean();
  await shot(page.locator('#tab-dashboard'), 'dashboard-bar');
  await openTab(page, 'settings');
  await page.selectOption('#dbSel', 'contest');
  await clean();
  await shot(page.locator('.card', { has: page.locator('#dbSel') }), 'dashboard-settings');
  await page.selectOption('#aiWhat', 'change:contest');
  await page.fill('#aiWish', 'Only 20 m and 40 m. The amplifier goes off first.');
  await page.fill('#aiRules', '- Never connect both amplifiers to the same antenna.\n- Switch the amplifier off and wait 500 ms before the antenna changes.');
  await page.click('#aiMake');
  await expect(page.locator('#aiOut')).toBeVisible();
  await clean();
  await shot(page.locator('#aiCard'), 'ai-assistant');
  const text = await page.locator('#aiText').inputValue();
  const doc = JSON.parse([...text.matchAll(/```json\n([\s\S]*?)\n```/g)].at(-1)[1]);
  const buttons = doc.buttons.filter((b) => ['20 m', '40 m'].includes(b.title)).map((b) => ({
    ...b, steps: [{ type: 'dc3', deviceId: 'demo-amp', action: 'pin', bank: 0, pin: 0, on: false, delayMs: 500 }, ...b.steps],
  }));
  await page.fill('#aiAnswer', JSON.stringify({ ...doc, groups: [{ name: 'Bands', buttonIds: buttons.map((b) => b.id) }], buttons }));
  await page.click('#aiCheck');
  await page.locator('#impDetails details').first().locator('summary').click();
  await page.locator('dialog.import .impconf').selectOption('replace');
  await shot(page.locator('dialog.import'), 'ai-import');
});
