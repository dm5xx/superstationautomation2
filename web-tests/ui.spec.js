'use strict';
const { test, expect } = require('@playwright/test');

// One server, fresh data dir (web-tests/serve.js); the tests run in order and build on each other.
test.describe.configure({ mode: 'serial' });

async function login(page, name, password) {
  await page.goto('/');
  await page.fill('#lName', name);
  await page.fill('#lPass', password);
  await page.click('#loginBtn');
}

test('first run: setup form creates the admin, shell with logo and tabs', async ({ page }) => {
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('/');
  await expect(page.locator('#loginTitle')).toHaveText('Create the first admin');
  await page.fill('#lName', 'admin');
  await page.fill('#lPass', 'geheim123');
  await page.fill('#lPass2', 'anders123');
  await page.click('#loginBtn');
  await expect(page.locator('#loginMsg')).toContainText('do not match');
  await page.fill('#lPass2', 'geheim123');
  await page.click('#loginBtn');
  await expect(page.locator('#shell')).toBeVisible();
  await expect(page.locator('header h1 img')).toHaveAttribute('src', 'logo.svg');
  await expect(page.locator('#tabs button')).toHaveText(['Dashboard', 'Devices', 'Snapshots', 'Flex', 'Settings', 'Log']);
  await expect(page.locator('#who')).toContainText('admin');
  await expect(page.locator('#live')).toHaveText('online');
  expect(errors, 'no console errors (CSP etc.)').toEqual([]);
});

test('admin creates an operator; tabs keep their place in the URL', async ({ page }) => {
  await login(page, 'admin', 'geheim123');
  await page.click('#tabs button[data-tab="settings"]');
  await expect(page).toHaveURL(/#settings$/);
  await expect(page.locator('#users tr')).toHaveCount(1);
  await page.fill('#uName', 'op');
  await page.fill('#uPass', 'bediener1');
  await page.selectOption('#uRole', 'operator');
  await page.click('#userForm button');
  await expect(page.locator('#users tr')).toHaveCount(2);
  await page.reload();
  await expect(page.locator('#tab-settings')).toBeVisible();
});

test('operator sees no settings tab and cannot open it by URL', async ({ page }) => {
  await login(page, 'op', 'bediener1');
  await expect(page.locator('#who')).toContainText('Operator');
  await expect(page.locator('#tabs button[data-tab="settings"]')).toBeHidden();
  await page.goto('/#settings');
  await expect(page.locator('#tab-dashboard')).toBeVisible();
  await expect(page.locator('#tab-settings')).toBeHidden();
});

test('wrong password is refused; logout returns to the login form', async ({ page }) => {
  await login(page, 'op', 'falsch123');
  await expect(page.locator('#loginMsg')).toHaveText('Wrong name or password.');
  await page.fill('#lPass', 'bediener1');
  await page.click('#loginBtn');
  await expect(page.locator('#shell')).toBeVisible();
  await page.click('#logout');
  await expect(page.locator('#loginTitle')).toHaveText('Log in');
});

test('own password change via the user badge', async ({ page }) => {
  await login(page, 'op', 'bediener1');
  await page.click('#who');
  await page.fill('#pwCur', 'bediener1');
  await page.fill('#pwNew', 'bediener2');
  await page.fill('#pwNew2', 'bediener2');
  await page.click('#pwForm button[value="ok"]');
  await expect(page.locator('.toast')).toContainText('Password changed');
  await page.click('#logout');
  await login(page, 'op', 'bediener2');
  await expect(page.locator('#shell')).toBeVisible();
});

// ---- phase 2: devices, button editor, dashboard, runs, TX queue (station-sim from serve.js) ----
const fs = require('node:fs');
const path = require('node:path');

const sim = () => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'test-results', 'ui-sim.json'), 'utf8'));
/** Newest live (non-test) run card. */
const liveRun = (page) => page.locator('#runList details.run', { hasNot: page.locator('.b.sim') }).first();
const ptt = (request, pressed) => request.post(`${sim().control}/api/dc3/REMOTIUS`, { data: { ptt: { index: 0, pressed } } });

test('admin adds a device; header badge goes online', async ({ page }) => {
  await login(page, 'admin', 'geheim123');
  await page.click('#tabs button[data-tab="settings"]');
  await page.click('#devAdd');
  await page.fill('#dName', 'REMOTIUS');
  await expect(page.locator('#dId')).toHaveValue('remotius');
  await page.fill('#dHost', '127.0.0.1');
  await page.fill('#dPort', String(sim().dc3.REMOTIUS));
  await page.fill('#dBanks', '5');
  await page.selectOption('#dTx', 'ptt');
  await page.fill('#dHold', '200');
  await page.click('dialog[open] button.p');
  await expect(page.locator('#devRows tr')).toHaveCount(1);
  await expect(page.locator('#devBadges .dev[data-device="remotius"]')).toHaveClass(/connected/);
  await expect(page.locator('#devRows tr[data-device="remotius"] .b')).toHaveText('online');
});

test('button editor: guided step, free text, colors with contrast, test run, save', async ({ page }) => {
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await login(page, 'admin', 'geheim123');
  await page.goto('/#settings');
  await page.click('#btnAdd');
  const ed = page.locator('#btnEditor');
  await page.fill('#eTitle', '20 m');
  await page.fill('#eAlt', 'Yagi');
  // step 1 guided: bank 1, relay 3 on
  await ed.locator('button[data-list="steps"]').click();
  const card1 = ed.locator('#eSteps > li').nth(0);
  await card1.locator('.eBank').selectOption('1');
  await card1.locator('.tiles .key[data-pin="3"]').click();
  await expect(card1.locator('.tiles .key[data-pin="3"]')).toHaveClass(/on/);
  await expect(card1.locator('.ehead .sum')).toContainText('Bank 1 of REMOTIUS: pin 3');
  await expect(card1.locator('.ehead .sum')).toContainText('on');
  await expect(card1.locator('.eFree')).toHaveValue('s/1/3/1');
  // step 2 by free text: whole bank 4 = 12 (pins 2 and 3; bank 4 of the sim REMOTIUS has no exclusive group)
  await ed.locator('button[data-list="steps"]').click();
  const card2 = ed.locator('#eSteps > li').nth(1);
  await card2.locator('.eFree').fill('S/4/12');
  await card2.locator('.eFree').press('Tab');
  await expect(card2.locator('.ehead .sum')).toContainText('Bank 4 of REMOTIUS: value 12 (pins 2, 3 on)');
  await expect(card2.locator('.tiles .key.on')).toHaveCount(2);
  // colors: white text on white background is swapped for black
  await ed.locator('.crow').nth(0).locator('.sw[title="#ffb347"]').click();
  await ed.locator('.crow').nth(1).locator('.sw[title="#ffffff"]').click();
  await expect(ed.locator('.colors .warn')).toContainText('black is used instead');
  await expect(ed.locator('.colors .mbtn')).toHaveCSS('color', 'rgb(0, 0, 0)');
  await ed.locator('.crow').nth(1).locator('.sw[title="#24272d"]').click();
  await expect(ed.locator('.colors .warn')).toHaveText('');
  // dry run of the unsaved button
  await page.click('#eTestBtn');
  await expect(page.locator('#eTest .rs')).toHaveText('done');
  await expect(page.locator('#eTest .sc.done')).toHaveCount(2);
  await page.click('#eSave');
  await expect(ed).toBeHidden();
  await expect(page.locator('#btnRows tr[data-button="20-m"]')).toHaveCount(1);
  expect(errors, 'no console errors (CSP etc.)').toEqual([]);
});

test('editor shows server validation issues on the step card', async ({ page }) => {
  await login(page, 'admin', 'geheim123');
  await page.goto('/#settings');
  await page.click('#btnAdd');
  const ed = page.locator('#btnEditor');
  await page.fill('#eTitle', 'Broken');
  await ed.locator('select.eType[data-list="steps"]').selectOption('http');
  await ed.locator('button[data-list="steps"]').click();
  await page.click('#eSave');
  await expect(page.locator('#eIssues li').first()).toContainText('step 1');
  await expect(ed.locator('#eSteps > li.bad')).toHaveCount(1);
  await ed.locator('button', { hasText: 'Close' }).click();
  await expect(page.locator('#btnRows tr')).toHaveCount(1);
});

test('groups: create, add the button, fold state stays per browser', async ({ page }) => {
  await login(page, 'admin', 'geheim123');
  await page.goto('/#settings');
  await page.click('#grpAdd');
  await expect(page.locator('#grpList .grow')).toHaveCount(1);
  await page.locator('#grpList .gname').fill('Bands');
  await page.locator('#grpList .gname').press('Tab');
  await page.locator('#grpList .gadd').selectOption('20-m');
  await expect(page.locator('#grpList .chip')).toContainText('20 m');
  await page.click('#tabs button[data-tab="dashboard"]');
  const grp = page.locator('#groups .grp').first();
  await expect(grp.locator('.bhead .t')).toHaveText('Bands');
  await expect(grp.locator('.bw[data-button="20-m"] .mbtn')).toBeVisible();
  await grp.locator('.bhead').click();
  await page.reload();
  await expect(page.locator('#groups .grp').first()).toHaveClass(/fold/);
  await page.locator('#groups .grp .bhead').first().click();
  await expect(page.locator('#groups .bw[data-button="20-m"] .mbtn')).toBeVisible();
});

test('operator fires the button: live step cards turn green, relays switched', async ({ page }) => {
  await login(page, 'op', 'bediener2');
  const btn = page.locator('#groups .bw[data-button="20-m"] .mbtn');
  await expect(btn).toHaveCSS('border-color', 'rgb(255, 179, 71)');
  await btn.click();
  const run = liveRun(page);
  await expect(run.locator('.rs')).toHaveText('done');
  await expect(run.locator('.sc.done')).toHaveCount(2);
  const devs = await (await page.request.get('/api/devices')).json();
  const values = devs.find((d) => d.id === 'remotius').status.values;
  expect(values[1] & 8).toBe(8);
  expect(values[4]).toBe(12);
});

test('TX queue: PTT pressed -> run waits (orange, warning, header count), runs after release', async ({ page, request }) => {
  await login(page, 'op', 'bediener2');
  await expect(page.locator('#devBadges .dev[data-device="remotius"]')).toHaveClass(/connected/);
  expect((await ptt(request, true)).ok()).toBe(true);
  await expect(page.locator('#devBadges .dev[data-device="remotius"]')).toHaveAttribute('data-tx', 'tx');
  await page.click('#runsClear');
  await page.locator('#groups .bw[data-button="20-m"] .mbtn').click();
  await expect(page.locator('#queue')).toHaveText('1 waiting for TX');
  const run = liveRun(page);
  await expect(run.locator('.rs')).toContainText('waits: REMOTIUS is transmitting');
  await expect(run.locator('.sc.wait')).toHaveCount(1);
  await expect(page.locator('.toast.warn')).toContainText('waits');
  await ptt(request, false);
  await expect(run.locator('.rs')).toHaveText('done');
  await expect(page.locator('#queue')).toBeHidden();
});

test('refused command: red card with the reason, run failed and rolled back', async ({ page }) => {
  await login(page, 'admin', 'geheim123');
  await expect(page.locator('#shell')).toBeVisible();
  const { revision, config } = await (await page.request.get('/api/config')).json();
  config.buttons.push({
    id: 'bpf', title: 'BPF 2+3', alt: '', style: { accent: '#ff3b3b', bg: '#24272d', fg: '#ffffff' }, errorSteps: [],
    steps: [
      { type: 'dc3', deviceId: 'remotius', action: 'pin', bank: 3, pin: 0, on: true, delayMs: 0 },
      { type: 'dc3', deviceId: 'remotius', action: 'bank', bank: 2, value: 12, delayMs: 0 }, // exclusive group: refused
    ],
  });
  expect((await page.request.put('/api/config', { data: { revision, config } })).ok()).toBe(true);
  await page.click('#runsClear');
  await page.locator('#groups .bw[data-button="bpf"] .mbtn').click();
  const run = liveRun(page);
  await expect(run.locator('.rs')).toHaveText('failed', { timeout: 10000 });
  await expect(run.locator('.sc.done')).toHaveCount(1);
  await expect(run.locator('.sc.failed .why')).toContainText('did not apply S/2/12');
  await expect(page.locator('.toast.warn').first()).toContainText('aborted');
  const devs = await (await page.request.get('/api/devices')).json();
  expect(devs.find((d) => d.id === 'remotius').status.values[3] & 1).toBe(0); // rolled back
});

test('log tab lists the runs of today', async ({ page }) => {
  await login(page, 'op', 'bediener2');
  await page.click('#tabs button[data-tab="log"]');
  await expect(page.locator('#logRows tr').first()).toBeVisible();
  await expect(page.locator('#logRows')).toContainText('20 m');
  await expect(page.locator('#logRows')).toContainText('waits (TX)');
});
