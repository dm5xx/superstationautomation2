'use strict';
const { test, expect } = require('@playwright/test');
const { openTab, runsOpen } = require('./tabs');
const dgram = require('node:dgram');
const { freeUdpPort, radioInfo } = require('./logger-packets');
const { multiFlex, B } = require('../test/fake-multiflex');

// One server, fresh data dir (web-tests/serve.js); the tests run in order and build on each other.
test.describe.configure({ mode: 'serial' });
test.beforeEach(({ page }) => runsOpen(page));

async function login(page, name, password) {
  await page.goto('/#dashboard');
  await page.fill('#lName', name);
  await page.fill('#lPass', password);
  await page.click('#loginBtn');
}

test('first run: setup form creates the admin, shell with logo and tabs', async ({ page }) => {
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('/#dashboard');
  await expect(page.locator('#loginTitle')).toHaveText('Create the first admin');
  await page.fill('#lName', 'admin');
  await page.fill('#lPass', 'geheim123');
  await page.fill('#lPass2', 'anders123');
  await page.click('#loginBtn');
  await expect(page.locator('#loginMsg')).toContainText('do not match');
  await page.fill('#lPass2', 'geheim123');
  await page.click('#loginBtn');
  await expect(page.locator('#shell')).toBeVisible();
  // phase 8: the demo setup is offered once; this suite builds its own station, so it starts empty
  await expect(page.locator('#firstStart h2')).toHaveText('Welcome to SSA²');
  await page.click('#firstStart [data-choice="empty"]');
  await expect(page.locator('#firstStartNext')).toHaveText('Start empty');
  await page.click('#firstStartNext');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await expect(page.locator('header h1 img')).toHaveAttribute('src', 'logo.svg');
  await expect(page.locator('#tabs button')).toHaveText(['Overview', 'Dashboard', 'Devices', 'Snapshots', 'Flex', 'Listener', 'Settings', 'Log', 'Help']);
  await expect(page.locator('#who')).toContainText('admin');
  await expect(page.locator('#live')).toHaveText('online');
  expect(errors, 'no console errors (CSP etc.)').toEqual([]);
});

test('settings: cards start folded, heading buttons still work, the browser remembers an open card', async ({ page }) => {
  await login(page, 'admin', 'geheim123');
  await expect(page.locator('#live')).toHaveText('online');
  await openTab(page, 'settings', { unfold: false });
  const cards = page.locator('#tab-settings > .card');
  await expect(page.locator('#tab-settings > .card.folded')).toHaveCount(await cards.count());
  await expect(page.locator('#updNow')).toBeHidden();
  await page.click('#btnAdd'); // a button in a folded heading does its own work
  await expect(page.locator('dialog[open]')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await expect(page.locator('#btnRows')).toBeHidden();
  await page.locator('#tab-settings h2[data-help-at="update"]').click();
  await expect(page.locator('#updNow')).toBeVisible();
  await expect(page.locator('#updInstall')).toBeHidden(); // this installation cannot update itself
  await page.reload();
  await expect(page.locator('#updNow')).toBeVisible();
  await expect(page.locator('#tab-settings > .card:not(.folded)')).toHaveCount(1);
});

test('header: folds without the mouse, unfolds over the page, STOP stays put', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 }); // narrow: unfolded the badges need a second row
  await login(page, 'admin', 'geheim123');
  await expect(page.locator('#live')).toHaveText('online');
  const header = page.locator('header');
  const height = async () => (await header.boundingBox()).height;
  const mainTop = () => page.locator('main').evaluate((n) => n.getBoundingClientRect().top);
  await page.mouse.move(1, 700);
  await expect(header).not.toHaveClass(/open/);
  const low = await height();
  const top = await mainTop();
  const stop = await page.locator('#estop').boundingBox();
  // STOP, link state, user and Log out have the same height
  const heights = await page.locator('#estop, #live, #who, #logout').evaluateAll((n) => n.map((x) => x.getBoundingClientRect().height));
  expect(heights).toEqual([24, 24, 24, 24]);
  // resting on STOP does not unfold the header
  await page.mouse.move(stop.x + 5, stop.y + 5);
  await page.waitForTimeout(500);
  await expect(header).not.toHaveClass(/open/);
  expect(await page.locator('#estop').boundingBox()).toEqual(stop);
  // the rest of the header does; the page below keeps its place
  await page.hover('header h1');
  await expect(header).toHaveClass(/open/);
  expect(await height()).toBeGreaterThan(low);
  expect(await mainTop()).toBe(top);
  await page.click('#tabs button[data-tab="devices"]');
  await expect(page.locator('#tab-devices')).toBeVisible();
  await page.mouse.move(1, 700);
  await expect(header).not.toHaveClass(/open/);
  expect(await height()).toBe(low);
  expect(await mainTop()).toBe(top);
  // keyboard: focus on a tab unfolds it
  await page.keyboard.press('Tab');
  await page.locator('#tabs button[data-tab="overview"]').focus();
  await expect(header).toHaveClass(/open/);
});

test('admin creates an operator; tabs keep their place in the URL', async ({ page }) => {
  await login(page, 'admin', 'geheim123');
  await openTab(page, 'settings');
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
  await expect(page.locator('#tab-overview')).toBeVisible();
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
  await openTab(page, 'settings');
  await page.click('#devAdd');
  await page.click('dialog[open] .wizplain'); // phase 12: the plain form behind the wizard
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
  await expect(page.locator('#devRows tr[data-device="remotius"] .b')).toHaveText(/^online · \d+ ms$/);
});

test('button editor: guided step, free text, colors with contrast, test run, save', async ({ page }) => {
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await login(page, 'admin', 'geheim123');
  await openTab(page, 'settings');
  await page.click('#btnAdd');
  await page.click('dialog[open] .wizplain'); // phase 12: the plain form behind the wizard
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

test('button editor: a relay step shows bank name and relay label of the device as tooltip', async ({ page }) => {
  await page.route('**/api/devices/*/labels', (r) => {
    const labels = Array.from({ length: 5 }, () => Array.from({ length: 16 }, () => ['', '']));
    labels[1][3] = ['Flex -1 auf', 'OM Power'];
    labels[4][2] = ['WARC', 'ON'];
    return r.fulfill({ json: { labels: { titles: ['', 'TX to PA', '', '', 'Extras'], labels } } });
  });
  await login(page, 'admin', 'geheim123');
  await openTab(page, 'settings');
  await page.locator('#btnRows tr[data-button="20-m"] button', { hasText: 'Edit' }).click();
  const sums = page.locator('#eSteps > li .ehead .sum');
  await expect(sums.nth(0)).toHaveAttribute('title', /^TX to PA: Flex -1 auf.*OM Power → on$/);
  await expect(sums.nth(1)).toHaveAttribute('title', /^Extras: only on: WARC.*ON, pin 3$/);
  // several relays off, only if another relay is on; the server accepts it (dry run)
  const card = page.locator('#eSteps > li').nth(0);
  await card.locator('button', { hasText: 'Edit' }).click();
  await card.locator('.eAction').selectOption('off');
  await expect(card.locator('.tiles .key.on')).toHaveCount(1);
  await card.locator('.tiles .key[data-pin="1"]').click();
  await expect(card.locator('.eFree')).toHaveCount(0);
  await card.locator('.oiAdd').click();
  await card.locator('.oiPin').selectOption('3');
  await card.locator('.oiOn').selectOption('0');
  await expect(sums.nth(0)).toContainText(/^Only if bank 1 pin 3 \(Flex -1 auf.*OM Power\) is off: Bank 1 of REMOTIUS: pins 1, 3 off/);
  await expect(card.locator('.onlyif select').first()).toHaveValue('remotius'); // the device of the step unless changed
  await page.click('#eTestBtn');
  await expect(page.locator('#eTest .rs')).toHaveText('done');
  await card.locator('.onlyif button[title="Delete condition"]').click();
  await expect(sums.nth(0)).toHaveText(/^Bank 1 of REMOTIUS: pins 1, 3 off/);
  await card.locator('.eAction').selectOption('pin');
  await expect(card.locator('.eFree')).toHaveValue('s/1/1/1');
  // the step switches its relay, but the relay does not decide whether the button glows
  await expect(card.locator('.eGlow')).toHaveValue('1');
  await card.locator('.eGlow').selectOption('0');
  await expect(sums.nth(0)).toContainText('does not count for the glow');
  await page.click('#eTestBtn');
  await expect(page.locator('#eTest .rs')).toHaveText('done');
  await card.locator('.eGlow').selectOption('1');
  await expect(sums.nth(0)).not.toContainText('does not count');
});

test('editor shows server validation issues on the step card', async ({ page }) => {
  await login(page, 'admin', 'geheim123');
  await openTab(page, 'settings');
  await page.click('#btnAdd');
  await page.click('dialog[open] .wizplain'); // phase 12: the plain form behind the wizard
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
  await openTab(page, 'settings');
  await page.click('#grpAdd');
  await expect(page.locator('#grpList .grow')).toHaveCount(1);
  await page.locator('#grpList .gname').fill('Bands');
  await page.locator('#grpList .gname').press('Tab');
  await page.locator('#grpList .gadd').selectOption('20-m');
  await expect(page.locator('#grpList .chip')).toContainText('20 m');
  await openTab(page, 'dashboard');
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

test('lit button: glows while its relays are set, also for another user; goes out when a relay is switched elsewhere', async ({ page }) => {
  await login(page, 'op', 'bediener2');
  const wrap = page.locator('#groups .bw[data-button="20-m"]');
  await expect(wrap).toHaveClass(/lit/); // fired by the test before
  await expect(wrap.locator('.mbtn')).toHaveAttribute('title', /Active: the relays are set like this, last run .+ by op/);
  await expect(wrap.locator('.mbtn')).toHaveAttribute('aria-current', 'true');
  const relay = async (on) => expect((await page.request.post('/api/devices/remotius/switch', { data: { bank: 1, pin: 3, on } })).ok()).toBe(true);
  await relay(false);
  await expect(wrap).not.toHaveClass(/lit/);
  await expect(wrap.locator('.mbtn')).not.toHaveAttribute('title', /Active/);
  await relay(true);
  await expect(wrap).toHaveClass(/lit/);
});

test('runs card: below the buttons, folded with data in it, at most 5 runs, open state is remembered', async ({ browser, baseURL }) => {
  const ctx = await browser.newContext({ baseURL }); // without the opened card of the other specs
  const page = await ctx.newPage();
  await login(page, 'op', 'bediener2');
  await expect(page.locator('#shell')).toBeVisible();
  for (let i = 0; i < 6; i++) {
    const { id } = await (await page.request.post('/api/buttons/20-m/fire')).json();
    await expect.poll(async () => (await (await page.request.get('/api/runs')).json()).runs.find((r) => r.id === id).final).toBe(true);
  }
  await expect(page.locator('#runList details.run')).toHaveCount(5);
  await expect(page.locator('#runList')).toBeHidden();
  await expect(page.locator('#runsClear')).toBeHidden();
  const y = async (sel) => (await page.locator(sel).boundingBox()).y;
  expect(await y('#runs')).toBeGreaterThan(await y('#groups'));
  await page.click('#runs .cfold');
  await expect(page.locator('#runList details.run').first()).toBeVisible();
  await page.reload();
  await expect(page.locator('#runList details.run').first()).toBeVisible();
  await ctx.close();
});

test('TX queue: PTT pressed -> run waits (orange, warning, header count), runs after release', async ({ page, request }) => {
  await login(page, 'op', 'bediener2');
  await expect(page.locator('#devBadges .dev[data-device="remotius"]')).toHaveClass(/connected/);
  expect((await ptt(request, true)).ok()).toBe(true);
  await expect(page.locator('#devBadges .dev[data-device="remotius"]')).toHaveAttribute('data-tx', 'tx');
  await page.click('#runsClear');
  await page.locator('#groups .bw[data-button="20-m"] .mbtn').click();
  await expect(page.locator('#queue')).toHaveText('1 waiting for TX');
  await expect(page.locator('#runsNow')).toHaveText('1 waiting for TX');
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

test('gray button: a relay in the way blocks it with the reason as tooltip; a click only tells why; free again by itself', async ({ page }) => {
  await login(page, 'admin', 'geheim123');
  await expect(page.locator('#shell')).toBeVisible();
  const read = async () => (await page.request.get('/api/config')).json();
  const save = async ({ revision, config }) => expect((await page.request.put('/api/config', { data: { revision, config } })).ok()).toBe(true);
  const relay = async (on) => expect((await page.request.post('/api/devices/remotius/switch', { data: { bank: 4, pin: 6, on } })).ok()).toBe(true);
  const first = await read();
  first.config.buttons.push({
    id: 'gray', title: 'Gray', alt: 'second line', style: { accent: '#ff3b3b', bg: '#24272d', fg: '#ffffff' }, errorSteps: [],
    steps: [{ type: 'sub', delayMs: 0, checks: [{ source: { kind: 'dc3', deviceId: 'remotius', bank: 4 }, conditions: [{ kind: 'pin', pin: 6, on: false }], mode: 'once', intervalMs: 500, timeoutMs: 1000, fireAndForget: false, skipInTest: false, delayMs: 0 }] }],
  });
  await save(first);
  const wrap = page.locator('#groups .bw[data-button="gray"]');
  await expect(wrap.locator('.mbtn')).toHaveAttribute('title', 'second line');
  await relay(true);
  await expect(wrap).toHaveClass(/blocked/);
  await expect(wrap.locator('.mbtn')).toHaveAttribute('title', /^Blocked: .+ is on \(REMOTIUS\)$/);
  const runs = async () => (await (await page.request.get('/api/runs')).json()).runs.filter((r) => r.buttonId === 'gray').length;
  await wrap.locator('.mbtn').click({ force: true });
  await expect(page.locator('.toast.warn', { hasText: '"Gray" is blocked' })).toBeVisible();
  expect(await runs()).toBe(0);
  await relay(false);
  await expect(wrap).not.toHaveClass(/blocked/);
  await expect(wrap.locator('.mbtn')).toHaveAttribute('title', 'second line');
  await wrap.locator('.mbtn').click();
  await expect.poll(runs).toBe(1);
  const last = await read();
  last.config.buttons = last.config.buttons.filter((b) => b.id !== 'gray');
  await save(last);
});

test('log tab lists the runs of today', async ({ page }) => {
  await login(page, 'op', 'bediener2');
  await openTab(page, 'log');
  await expect(page.locator('#logRows tr').first()).toBeVisible();
  await expect(page.locator('#logRows')).toContainText('20 m');
  await expect(page.locator('#logRows')).toContainText('waits (TX)');
});

// ---- phase 3: bank view, snapshots, override dialog ----
const devValues = async (page) => (await (await page.request.get('/api/devices')).json()).find((d) => d.id === 'remotius').status.values;
const simDev = (request, body) => request.post(`${sim().control}/api/dc3/REMOTIUS`, { data: body });

test('bank view: operator switches a relay; refused with a hint while transmitting', async ({ page, request }) => {
  const errors = [];
  // the refused click is an expected 409; the browser logs every failed request as a console error
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 409/.test(m.text())) errors.push(m.text()); });
  await login(page, 'op', 'bediener2');
  await openTab(page, 'devices');
  const dev = page.locator('#bankList .devblock[data-device="remotius"]');
  await expect(dev.locator('.bank')).toHaveCount(5);
  await expect(dev.locator('h2 .b').first()).toHaveText(/^online/);
  const key = dev.locator('.bank[data-bank="4"] .key[data-pin="0"]');
  const was = (await devValues(page))[4] & 1;
  await key.click();
  await expect.poll(async () => (await devValues(page))[4] & 1).toBe(was ? 0 : 1);
  await expect(key).toHaveClass(was ? /^(?!.*\bon\b)/ : /\bon\b/);
  await ptt(request, true);
  await expect(dev).toHaveAttribute('data-tx', 'tx');
  await key.click();
  await expect(page.locator('.toast.warn')).toContainText('REMOTIUS is transmitting: not switched');
  expect((await devValues(page))[4] & 1).toBe(was ? 0 : 1);
  await ptt(request, false);
  await expect(dev).toHaveAttribute('data-tx', 'idle');
  expect(errors).toEqual([]);
});

test('snapshots: save, change a relay, load restores it (run in the dashboard), show values, delete', async ({ page }) => {
  await login(page, 'op', 'bediener2');
  await openTab(page, 'snapshots');
  await expect(page.locator('#snapPick input[data-device="remotius"]')).toBeChecked();
  const before = await devValues(page);
  await page.fill('#snapName', 'cq_test');
  await page.click('#snapForm button');
  await expect(page.locator('#snapRows tr[data-snapshot="cq_test"]')).toHaveCount(1);
  await page.locator('#snapRows tr[data-snapshot="cq_test"] .x.t').click();
  await expect(page.locator('#snapRows .snapvals')).toContainText(`REMOTIUS: B0=${before[0]}`);
  // same name again: replace prompt (cancel keeps the old one)
  page.once('dialog', (d) => d.dismiss());
  await page.fill('#snapName', 'CQ_TEST');
  await page.click('#snapForm button');
  await expect(page.locator('#snapRows tr')).toHaveCount(2); // row + values row
  // change bank 4 in the bank view, then load the snapshot
  await openTab(page, 'devices');
  await page.locator('.devblock[data-device="remotius"] .bank[data-bank="4"] .key[data-pin="5"]').click();
  await expect.poll(async () => (await devValues(page))[4]).not.toBe(before[4]);
  await openTab(page, 'snapshots');
  await page.locator('#snapRows tr[data-snapshot="cq_test"] button', { hasText: 'Load' }).click();
  // phase 11: preview first - bank 4 is the only changed bank
  const prev = page.locator('#snapPreview');
  await expect(prev.locator('h2')).toHaveText('Load snapshot cq_test');
  await expect(prev.locator('tr[data-device="remotius"]')).toHaveAttribute('data-state', 'ok');
  await expect(prev.locator('.snapb.chg')).toHaveCount(1);
  await expect(prev.locator('.snapb.chg')).toContainText('B4');
  await prev.locator('button', { hasText: /^Load$/ }).click();
  await expect(page).toHaveURL(/#dashboard$/);
  const run = liveRun(page);
  await expect(run.locator('summary b')).toHaveText('Snapshot cq_test');
  await expect(run.locator('.rs')).toHaveText('done', { timeout: 10000 });
  await expect(run.locator('.sc.done')).toHaveCount(5);
  expect(await devValues(page)).toEqual(before);
  await openTab(page, 'snapshots');
  page.once('dialog', (d) => d.accept());
  await page.locator('#snapRows tr[data-snapshot="cq_test"] button', { hasText: 'Delete' }).click();
  await expect(page.locator('#snapEmpty')).toBeVisible();
});

test('snapshots: saving is refused while a chosen device is offline', async ({ page, request }) => {
  await login(page, 'op', 'bediener2');
  await openTab(page, 'snapshots');
  await simDev(request, { online: false });
  await expect(page.locator('#snapPick label.warn')).toContainText('REMOTIUS (no status)', { timeout: 15000 });
  await page.fill('#snapName', 'nope');
  await page.click('#snapForm button');
  await expect(page.locator('#snapMsg')).toContainText('not saved: no status from REMOTIUS');
  await simDev(request, { online: true });
  await expect(page.locator('#snapPick label.warn')).toHaveCount(0, { timeout: 15000 });
});

test('override: a run waiting for an unknown TX state offers the dialog; the decision is logged', async ({ page, request }) => {
  await login(page, 'op', 'bediener2');
  await simDev(request, { online: false });
  await expect(page.locator('#devBadges .dev[data-device="remotius"]')).toHaveAttribute('data-tx', 'unknown', { timeout: 15000 });
  await page.click('#runsClear');
  await page.locator('#groups .bw[data-button="20-m"] .mbtn').click();
  const run = liveRun(page);
  await expect(run.locator('.rs')).toContainText('REMOTIUS is in an unknown TX state');
  // cancel keeps waiting
  await run.locator('.ovr').click();
  await expect(page.locator('#ovrDialog')).toContainText('hot switching');
  await page.locator('#ovrDialog button[value="cancel"]').click();
  await expect(run.locator('.rs')).toContainText('unknown TX state');
  // confirm: the command goes out (device offline here, so the step fails and the run ends)
  await run.locator('.ovr').click();
  await page.locator('#ovrDialog button[value="ok"]').click();
  await expect(run.locator('.warns')).toContainText('op overrode the unknown TX state of REMOTIUS');
  await expect(run.locator('.rs')).toHaveText('failed', { timeout: 15000 });
  await simDev(request, { online: true });
  await expect(page.locator('#devBadges .dev[data-device="remotius"]')).toHaveAttribute('data-tx', 'idle', { timeout: 15000 });
  await openTab(page, 'log');
  await expect(page.locator('#logRows')).toContainText('TX override');
});

// ---- phase 4: FlexRadio (station-sim Flex 1: slice A 14.200 USB = TX, slice B 7.050 CW) ----
const simFlex = (request, body) => request.post(`${sim().control}/api/flex/1`, { data: body });
const lsnBox = (page) => page.locator('#lsnRadios .lsnradio[data-radio="flex-sim"]');
const ruleRow = (page, id) => page.locator(`#ruleRows tr[data-rule="${id}"]`);
const flexBox = (page) => page.locator('#flexList .devblock[data-radio="flex-sim"]');

test('flex: admin adds the radio; header badge with TX frequency, tab shows slice and interlock', async ({ page }) => {
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await login(page, 'admin', 'geheim123');
  await openTab(page, 'flex');
  await expect(page.locator('#flexEmpty')).toBeVisible();
  // the port is taken by another program: the form says so instead of "No radio heard"
  await page.route('**/api/discovery/scan', (r) => r.fulfill({ json: { dc3: [], flex: [], errors: ['FlexRadio discovery (UDP 4992): EACCES'], ms: 1 } }), { times: 1 });
  await page.click('#flexAdd');
  await page.click('dialog[open] .wizplain');
  await expect(page.locator('#flexHeard')).toContainText('EACCES');
  await page.click('dialog[open] button:has-text("Cancel")');
  await page.click('#flexAdd');
  await page.click('dialog[open] .wizplain'); // phase 12: the plain form behind the wizard
  // the radio announces itself: picking it in the drop-down fills the form
  await expect(page.locator('#flexHeard option')).toHaveCount(2, { timeout: 10000 });
  await page.selectOption('#flexHeard', { index: 1 });
  await expect(page.locator('#fName')).not.toHaveValue('');
  await expect(page.locator('#fHost')).not.toHaveValue('');
  await page.fill('#fName', 'FLEX-SIM');
  await expect(page.locator('#fId')).toHaveValue('flex-sim');
  await page.fill('#fHost', '127.0.0.1');
  await page.fill('#fPort', String(sim().flex[1]));
  await page.fill('#fQuiet', '300');
  await page.click('dialog[open] button.p');
  const badge = page.locator('#flexBadges .dev[data-radio="flex-sim"]');
  await expect(badge).toHaveClass(/connected/);
  await expect(badge).toHaveText('FLEX-SIM 14.200 USB');
  await expect(badge).toHaveAttribute('data-tx', 'idle');
  await expect(flexBox(page)).toContainText('A · 14.200 MHz · USB');
  await expect(flexBox(page)).toContainText('SSA² interlock');
  await expect(flexBox(page)).toContainText('ready');
  await expect(flexBox(page)).toContainText('0 frequency rule(s) listen to this radio');
  expect(errors).toEqual([]);
});

test('flex: a rule makes the Flex a TX source of the chain devices; tuning into it fires the button', async ({ page, request }) => {
  await login(page, 'admin', 'geheim123');
  await openTab(page, 'listener');
  await expect(page.locator('#lsnCount')).toHaveText('1 of 8');
  await page.click('#ruleAdd');
  await page.fill('#rName', '40 m');
  await page.fill('#rMin', '7.0');
  await page.fill('#rMax', '7.2');
  await page.selectOption('#rButton', '20-m');
  await page.click('dialog[open] button.p');
  await expect(ruleRow(page, '40-m')).toContainText('7.000 – 7.200 MHz');
  await expect(ruleRow(page, '40-m')).toContainText('all radios');
  await openTab(page, 'settings');
  await expect(page.locator('#devRows tr[data-device="remotius"]')).toContainText('PTT · Flex: FLEX-SIM, hold 200 ms');
  await openTab(page, 'dashboard');
  await page.click('#runsClear');
  expect((await simFlex(request, { slice: { index: 0, hz: 7050000 } })).ok()).toBe(true);
  const run = liveRun(page);
  await expect(run).toContainText('20 m');
  await expect(run.locator('.rs')).toHaveText('done');
  await openTab(page, 'listener');
  await expect(ruleRow(page, '40-m').locator('.b')).toHaveText('active');
  await expect(lsnBox(page).locator('tr[data-slice="A"]')).toContainText('40 m');
  await expect(page.locator('#fireRows tr').first()).toContainText('done');
  await openTab(page, 'log');
  await expect(page.locator('#logRows')).toContainText('Flex rule fired');
});

test('flex: operator switches the rules off (nothing fires) and on; Flex TX blocks the chain devices', async ({ page, request }) => {
  await login(page, 'op', 'bediener2');
  await openTab(page, 'listener');
  await expect(page.locator('#ruleAdd')).toBeHidden();
  await expect(ruleRow(page, '40-m').locator('button')).toHaveCount(0);
  await expect(ruleRow(page, '40-m').locator('.ruleOn')).toBeDisabled();
  const toggle = lsnBox(page).locator('input.rulesOn');
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await expect(page.locator('.toast')).toContainText('Automatic rules of FLEX-SIM off');
  const runsBefore = (await (await page.request.get('/api/runs')).json()).runs.length;
  await simFlex(request, { slice: { index: 0, hz: 14200000 } });
  await simFlex(request, { slice: { index: 0, hz: 7100000 } });
  await expect(page.locator('#flexBadges .dev[data-radio="flex-sim"]')).toHaveText('FLEX-SIM 7.100 USB');
  await page.waitForTimeout(800);
  expect((await (await page.request.get('/api/runs')).json()).runs.length).toBe(runsBefore);
  await toggle.check();
  await expect(page.locator('.toast').last()).toContainText('Automatic rules of FLEX-SIM on');
  // switching on inside a range counts as entering (user decision): the 40 m rule fires again
  await expect.poll(async () => (await (await page.request.get('/api/runs')).json()).runs.length).toBe(runsBefore + 1);

  await simFlex(request, { ptt: true });
  await expect(page.locator('#flexBadges .dev[data-radio="flex-sim"]')).toHaveAttribute('data-tx', 'tx');
  await expect(page.locator('#devBadges .dev[data-device="remotius"]')).toHaveAttribute('data-tx', 'tx');
  await simFlex(request, { ptt: false });
  await expect(page.locator('#devBadges .dev[data-device="remotius"]')).toHaveAttribute('data-tx', 'idle');
});

test('listener: OFF before ON, slice rule, filter, order, copy, one rule per band, radio out of service', async ({ page, request }) => {
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('dialog', (d) => d.accept());
  await login(page, 'admin', 'geheim123');
  await openTab(page, 'listener');
  await simFlex(request, { slice: { index: 0, hz: 3600000 } });
  // the 40 m rule gets an OFF button; a second rule listens to slice B only
  await ruleRow(page, '40-m').locator('button', { hasText: 'Edit' }).click();
  await page.selectOption('#rOff', '20-m');
  await page.click('dialog[open] button.p');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await page.click('#ruleAdd');
  await page.fill('#rName', 'RX 30');
  await page.fill('#rMin', '10.1');
  await page.fill('#rMax', '10.15');
  await page.uncheck('#rAllRadios');
  await page.click('dialog[open] button.p');
  await expect(page.locator('dialog[open] .msg')).toHaveText('Tick at least one radio, or "All radios".');
  await page.locator('dialog[open] input[data-radio="flex-sim"]').check();
  await page.selectOption('#rSlices', 'list');
  await page.locator('#rLetters input[data-slice="B"]').check();
  await page.selectOption('#rButton', '20-m');
  await page.click('dialog[open] button.p');
  await expect(ruleRow(page, 'rx-30')).toContainText('FLEX-SIM');
  await simFlex(request, { slice: { index: 0, hz: 7050000 } });
  await expect(page.locator('#fireRows tr').first()).toContainText('40 m');
  await expect(page.locator('#fireRows tr').first()).toContainText('done');
  await simFlex(request, { slice: { index: 1, hz: 10120000 } });
  await expect(page.locator('#fireRows tr').nth(0)).toContainText('slice B · 10.120 MHz');
  await expect(page.locator('#fireRows tr').nth(0)).toContainText('ON');
  await expect(page.locator('#fireRows tr').nth(1)).toContainText('OFF');
  await simFlex(request, { slice: { index: 1, hz: 7050000 } });

  // filter: range, slice, text, state; kept after a reload
  const rows = page.locator('#ruleRows tr');
  await expect(rows).toHaveCount(2);
  await page.fill('#rfMin', '8');
  await expect(rows).toHaveCount(1);
  await expect(page.locator('#ruleHits')).toHaveText('1 of 2 rules');
  await page.reload();
  await expect(page.locator('#rfMin')).toHaveValue('8');
  await expect(rows).toHaveCount(1);
  await page.click('#rfReset');
  await expect(rows).toHaveCount(2);
  await page.selectOption('#rfSlice', 'B');
  await expect(rows).toHaveCount(1);
  await page.selectOption('#rfSlice', '');
  await page.fill('#rfText', 'rx');
  await expect(rows).toHaveCount(1);
  await page.fill('#rfText', 'nothing like this');
  await expect(page.locator('#ruleEmpty')).toHaveText('No rule fits the filter.');
  await page.click('#rfReset');
  await page.selectOption('#rfRadio', 'flex:flex-sim');
  await expect(rows).toHaveCount(2);
  await page.click('#rfReset');

  // copy goes below its original and overlaps it; move up; switch off; delete
  await ruleRow(page, '40-m').locator('button', { hasText: 'Copy' }).click();
  await page.fill('#rName', '40 m b');
  await page.click('dialog[open] button.p');
  await expect(rows.nth(1)).toHaveAttribute('data-rule', '40-m-b');
  await expect(rows.nth(1)).toContainText('overlaps');
  await rows.nth(1).locator('button', { hasText: '↑' }).click();
  await expect(rows.nth(0)).toHaveAttribute('data-rule', '40-m-b');
  await rows.nth(0).locator('.ruleOn').uncheck();
  await expect(rows.nth(0)).toHaveClass('off');
  await rows.nth(0).locator('button', { hasText: 'Delete' }).click();
  await expect(rows).toHaveCount(2);

  // one rule per band
  await page.click('#ruleBands');
  await expect(page.locator('dialog[open] select[data-band="20 m"]')).toHaveValue('20-m');
  await page.locator('dialog[open] select[data-band="80 m"]').selectOption('20-m');
  await page.click('dialog[open] button.p');
  await expect(rows).toHaveCount(4);
  for (const id of ['80-m', '20-m', 'rx-30']) {
    await ruleRow(page, id).locator('button', { hasText: 'Delete' }).click();
    await expect(ruleRow(page, id)).toHaveCount(0);
  }

  // out of service: no connection, no TX source; back in service
  await expect(page.locator('#devBadges .dev[data-device="remotius"]')).toHaveAttribute('data-tx', 'idle');
  // a slice moves between mouse down and up: the click still counts
  await lsnBox(page).locator('.inService').hover();
  await page.mouse.down();
  await simFlex(request, { slice: { index: 0, hz: 7123000 } });
  await expect(lsnBox(page).locator('tr[data-slice="A"]')).toContainText('7.123');
  await page.mouse.up();
  await expect(lsnBox(page)).toContainText('out of service');
  await expect(page.locator('#flexBadges .dev[data-radio="flex-sim"]')).toHaveCount(0);
  await expect(page.locator('#devBadges .dev[data-device="remotius"]')).toHaveAttribute('data-tx', 'idle');
  await lsnBox(page).locator('.inService').check();
  await expect(lsnBox(page)).toContainText('online');
  await simFlex(request, { slice: { index: 0, hz: 7100000 } });
  await expect(page.locator('#flexBadges .dev[data-radio="flex-sim"]')).toHaveText('FLEX-SIM 7.100 USB');
  expect(errors).toEqual([]);
});

/** Changes the Flex radios through the API of the logged-in page. */
async function saveRadios(page, fn, arg) {
  const r = await (await page.request.get('/api/config')).json();
  r.config.flexRadios = fn(r.config.flexRadios, arg);
  const res = await page.request.put('/api/config', { data: { revision: r.revision, config: r.config } });
  expect(res.status(), await res.text()).toBe(200);
}

test('listener: two programs on one radio (multiFLEX): both slices with their station, rules follow one of them', async ({ page }) => {
  const radio = await multiFlex();
  try {
    page.on('dialog', (d) => d.accept());
    await login(page, 'admin', 'geheim123');
    await openTab(page, 'flex');
    await saveRadios(page, (list, port) => [...list, { ...list[0], id: 'multi', name: 'MULTI', host: '127.0.0.1', port, simulated: false, rulesEnabled: false, pos: null }], radio.port);
    await openTab(page, 'listener');
    const box = page.locator('#lsnRadios .lsnradio[data-radio="multi"]');
    await expect(box.locator('tr[data-slice="A"]')).toHaveCount(2);
    await expect(box).toContainText('Laptop 2');
    const select = box.locator('select.program');
    await expect(select).toHaveValue('');
    radio.send('slice 1 in_use=0');
    radio.send(`client ${B.handle} disconnected forced=0`);
    await expect(select.locator('option')).toContainText(['all programs', 'Laptop 2 (not connected)']);
    await select.selectOption(B.id);
    await expect(page.locator('.toast').last()).toContainText('rules follow Laptop 2');
    await page.reload();
    await expect(select).toHaveValue(B.id);
    await select.selectOption('');
    await expect(page.locator('.toast').last()).toContainText('rules follow all programs');
    await saveRadios(page, (list) => list.filter((r) => r.id !== 'multi'));
    await expect(box).toHaveCount(0);
  } finally {
    await radio.close();
  }
});

test('listener: contest logger heard over UDP, added, rule for radio 2 while running, operator switch, removed', async ({ page }) => {
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('dialog', (d) => d.accept());
  const socket = dgram.createSocket('udp4');
  try {
    const port = await freeUdpPort();
    const send = (nr, hz, running) => socket.send(radioInfo({ station: 'CONTEST-PC1', nr, hz, running }), port, '127.0.0.1');
    await login(page, 'admin', 'geheim123');
    await openTab(page, 'listener');
    await expect(page.locator('#logLink')).toHaveText('not listening');
    await page.click('#logSetup');
    await page.check('#lgOn');
    await page.fill('#lgPort', String(port));
    await page.click('dialog[open] button.p');
    await expect(page.locator('#logLink')).toHaveText(`listening on UDP ${port}`);
    send(1, 14025000, false);
    await expect(page.locator('#logHeardRows tr[data-station="CONTEST-PC1"] button')).toBeVisible();
    await page.click('#logAdd');
    await page.selectOption('#lgFound', 'CONTEST-PC1');
    await expect(page.locator('#lgStation')).toHaveValue('CONTEST-PC1');
    await expect(page.locator('#lgName')).toHaveValue('CONTEST-PC1');
    await page.fill('#lgName', 'Contest PC');
    await page.click('dialog[open] button.p');
    await expect(page.locator('#logHeard')).toBeHidden();

    await page.click('#ruleAdd');
    await expect(page.locator('#rAllRadios')).toBeVisible();
    await page.selectOption('#rSource', 'logger');
    await expect(page.locator('#rAllRadios')).toBeHidden();
    await expect(page.locator('#rAllLoggers')).toBeVisible();
    await page.selectOption('#rBand', { label: '15 m' });
    await page.fill('#rMax', '21.2');
    await expect(page.locator('#rBand option:checked')).toHaveText('15 m');
    await page.fill('#rMax', '22');
    await expect(page.locator('#rBand')).toHaveValue('');
    await page.fill('#rMax', '21.45');
    await page.fill('#rName', 'Run 15');
    await page.selectOption('#rChannel', 'R2');
    await page.selectOption('#rRun', 'run');
    await page.selectOption('#rButton', '20-m');
    await page.click('dialog[open] button.p');
    await expect(ruleRow(page, 'run-15')).toContainText('radio 2 · Run');
    await expect(ruleRow(page, 'run-15')).toContainText('all loggers');

    const box = page.locator('#logList .lsnradio[data-logger="contest-pc"]');
    send(1, 14025000, false);
    send(2, 21025000, false);
    await expect(box.locator('tr[data-channel="R2"]')).toContainText('15 m');
    await expect(box.locator('tr[data-channel="TX"]')).toContainText('TX = radio 1');
    await expect(ruleRow(page, 'run-15')).not.toContainText('active');
    send(2, 21025000, true);
    await expect(ruleRow(page, 'run-15')).toContainText('active');
    await expect(page.locator('#fireRows tr').first()).toContainText('radio 2 · 21.025 MHz');
    await expect(page.locator('#fireRows tr').first()).toContainText('done');
    // edited again: the form shows what was saved
    await ruleRow(page, 'run-15').locator('button', { hasText: 'Edit' }).click();
    await expect(page.locator('#rChannel')).toHaveValue('R2');
    await expect(page.locator('#rRun')).toHaveValue('run');
    await page.click('dialog[open] button:has-text("Cancel")');
    await page.selectOption('#rfRadio', 'logger:contest-pc');
    await expect(page.locator('#ruleRows tr')).toHaveCount(1);
    await page.click('#rfReset');
    await box.locator('input.rulesOn').uncheck();
    await expect(page.locator('.toast').last()).toContainText('Automatic rules of Contest PC off');
    await ruleRow(page, 'run-15').locator('button', { hasText: 'Delete' }).click();
    await expect(ruleRow(page, 'run-15')).toHaveCount(0);
    await box.locator('input.rulesOn').check();
    await expect(page.locator('.toast').last()).toContainText('Automatic rules of Contest PC on');
    await page.click('#logSetup');
    await page.uncheck('#lgOn');
    await page.click('dialog[open] button.p');
    await expect(page.locator('#logLink')).toHaveText('not listening');

    // input off: the form of a new logger hears anyway, asks again while it is open, and names the loggers it wakes up
    await page.evaluate('Heard.RENEW_MS = 300');
    let asked = 0;
    page.on('request', (r) => { if (r.url().endsWith('/api/loggers/listen')) asked += 1; });
    await page.click('#logAdd');
    await expect(page.locator('#lgOffHint')).toContainText('also for Contest PC');
    await expect.poll(() => asked).toBeGreaterThan(2);
    socket.send(radioInfo({ station: 'SECOND', nr: 1, hz: 7025000, running: false }), port, '127.0.0.1');
    await expect(page.locator('#lgFound option[value="SECOND"]')).toHaveCount(1);
    // a logger that went silent is not offered for ever
    await page.click('dialog[open] button:has-text("Cancel")');
    await page.evaluate('Heard.FRESH_MS = -1');
    await page.click('#logAdd');
    await expect(page.locator('#lgFound')).toBeDisabled();
    await page.click('dialog[open] button:has-text("Cancel")');
    await box.locator('button', { hasText: 'Delete' }).click();
    await expect(box).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    socket.close();
  }
});

test('flex: editor step "FlexRadio command" tunes the radio', async ({ page }) => {
  await login(page, 'admin', 'geheim123');
  await openTab(page, 'settings');
  await page.click('#btnAdd');
  await page.click('dialog[open] .wizplain'); // phase 12: the plain form behind the wizard
  const ed = page.locator('#btnEditor');
  await page.fill('#eTitle', 'Tune 20');
  await ed.locator('select.eType[data-list="steps"]').selectOption('flex');
  await ed.locator('button[data-list="steps"]').click();
  const card = ed.locator('#eSteps > li').nth(0);
  await card.locator('input[placeholder="slice tune 0 14.200"]').fill('slice tune 0 14.100');
  await card.locator('input[placeholder="slice tune 0 14.200"]').press('Tab');
  await expect(card.locator('.ehead .sum')).toContainText('FLEX-SIM');
  await page.click('#eSave');
  await expect(page.locator('#btnRows tr[data-button="tune-20"]')).toHaveCount(1);
  const r = await page.request.post('/api/buttons/tune-20/fire', { data: {} });
  expect(r.ok()).toBe(true);
  await expect(page.locator('#flexBadges .dev[data-radio="flex-sim"]')).toHaveText('FLEX-SIM 14.100 USB');
});

// ---- phase 5: update notice, find devices, remote access + /execute, backup/restore ----

test('update notice: header shows the newer release for everybody; the daily check can be switched off', async ({ page }) => {
  await login(page, 'op', 'bediener2');
  await expect(page.locator('#updBadge')).toHaveText('Version 9.9.9 available');
  await expect(page.locator('#updBadge')).toHaveAttribute('href', 'https://example.invalid/release');
  await page.click('#logout');
  await login(page, 'admin', 'geheim123');
  await openTab(page, 'settings');
  await expect(page.locator('#updState')).toContainText('Latest release: 9.9.9 (newer)');
  await page.locator('#updCheck').uncheck();
  await expect(page.locator('#updBadge')).toBeHidden();
  await expect(page.locator('#updState')).toContainText('Daily check is off');
  await page.locator('#updCheck').check();
  await expect(page.locator('#updBadge')).toBeVisible();
});

// ---- phase 6: Settings > Network ----

test('network: LAN checkbox is stored and asks for a restart; the port set by PORT is locked', async ({ page }) => {
  await login(page, 'admin', 'geheim123');
  await openTab(page, 'settings');
  await expect(page.locator('#netState')).toContainText('In use: port 3100, this computer only.');
  await expect(page.locator('#netState')).toContainText('Set by the environment');
  await expect(page.locator('#netPort')).toBeDisabled();
  await page.locator('#netLan').check();
  await page.click('#netSave');
  await expect(page.locator('#netState')).toContainText('restart SSA² to apply');
  await page.locator('#netLan').uncheck();
  await page.click('#netSave');
  await expect(page.locator('#netState')).not.toContainText('restart');
  // this server was started by hand: nothing would start it again
  await expect(page.locator('#rstState')).toContainText('cannot restart itself');
  await expect(page.locator('#rstGo')).toBeHidden();
});

test('find devices: the beacon of K9AY and the Flex packet are listed; Add opens the filled-in form', async ({ page }) => {
  await login(page, 'admin', 'geheim123');
  await openTab(page, 'settings');
  await page.click('#devFind');
  await page.locator('#discFlex').check();
  await page.click('#discGo');
  const out = page.locator('#discOut');
  await expect(out.locator('tr[data-found="k9ay1"]')).toContainText('127.0.0.1:59', { timeout: 15000 });
  await expect(out.locator('tr[data-found="k9ay1"]')).toContainText('beacon, port not confirmed');
  await expect(out.locator('tr[data-found="FLEX-SIM"]')).toContainText('configured as FLEX-SIM');
  await out.locator('tr[data-found="k9ay1"] button').click();
  // phase 12: "Add" opens the device wizard with the found values (no kind step)
  await expect(page.locator('#devWizard .wizsteps span')).toHaveText(['Name', 'Address', 'Banks and TX', 'Check and save']);
  await expect(page.locator('#wdName')).toHaveValue('k9ay1');
  await page.click('#devWizardNext');
  await expect(page.locator('#wdHost')).toHaveValue('127.0.0.1');
  await expect(page.locator('#wdPort')).toHaveValue('59');
  await page.click('#devWizardNext');
  await expect(page.locator('#wdBanks')).toHaveValue('1');
  await page.locator('dialog[open] button', { hasText: 'Cancel' }).click();
});

test('/execute needs no login in the LAN; remote access: a new key is shown once, bad address refused, state shown', async ({ page, request }) => {
  await login(page, 'admin', 'geheim123');
  await openTab(page, 'settings');
  await expect(page.locator('#exUrls')).toContainText('/execute?command=<button title or id>');
  const r = await request.get(`/execute?command=${encodeURIComponent('Tune 20')}`);
  expect(r.status()).toBe(202);
  expect((await r.json()).title).toBe('Tune 20');

  await expect(page.locator('#rmState')).toHaveText('Off.');
  await expect(page.locator('#rmNew')).toBeHidden();
  await page.check('#rmOn');
  await page.fill('#rmUrl', 'http://relay.example.org');
  await page.click('#rmSave');
  await expect(page.locator('.toast.err').last()).toContainText('must start with wss://');
  await expect(page.locator('#rmPair')).toBeHidden();
  await page.fill('#rmUrl', 'ws://127.0.0.1:9/dev'); // nobody there
  await page.click('#rmSave');
  await expect(page.locator('#rmPairKey')).toHaveText(/^[0-9a-f]{32}$/);
  const id = await page.locator('#rmPairId').textContent();
  expect(id).toMatch(/^r-[0-9a-f]{8}$/);
  await expect(page.locator('#rmCmd')).toContainText(`relay-admin adddevice ${id} `);
  await expect(page.locator('#rmState')).toContainText('the portal refused the connection', { timeout: 10000 });
  await expect(page.locator('#rmPair')).toBeVisible(); // the state refresh leaves the key on the page

  await page.reload();
  await expect(page.locator('#rmId')).toHaveValue(id);
  await expect(page.locator('#rmOn')).toBeChecked();
  await expect(page.locator('#rmPair')).toBeHidden();
  page.once('dialog', (d) => d.accept());
  await page.click('#rmNew');
  await expect(page.locator('#rmPairKey')).toHaveText(/^[0-9a-f]{32}$/);
  await page.uncheck('#rmOn');
  await page.click('#rmSave');
  await expect(page.locator('#rmState')).toHaveText('Off.');
});

test('connection watch + webhook: REMOTIUS goes offline (badge, toast, log, webhook) and comes back', async ({ page, request }) => {
  await login(page, 'admin', 'geheim123');
  await openTab(page, 'settings');
  // webhook to the simulator's web service
  await page.click('#whAdd');
  await page.fill('#whName', 'Shack chat');
  await page.fill('#whUrl', `${sim().web}/hook`);
  await page.click('dialog[open] button:has-text("Send test")');
  await expect(page.locator('.toast').last()).toContainText('Test sent: HTTP 204');
  await page.click('dialog[open] button.p');
  await expect(page.locator('#whRows tr[data-webhook="Shack chat"]')).toContainText('Device offline, Device back online, Chain failed');
  // faster watch for the test: heartbeat 1 s, 2 misses
  await page.click('#devRows tr[data-device="remotius"] button:has-text("Edit")');
  await expect(page.locator('#dBeat')).toHaveValue('5000');
  await expect(page.locator('#dFails')).toHaveValue('3');
  await expect(page.locator('#dOffChain')).toHaveValue('');
  await page.fill('#dBeat', '1000');
  await page.fill('#dFails', '2');
  await page.click('dialog[open] button.p');
  await expect(page.locator('#devRows tr[data-device="remotius"] .b')).toHaveText(/^online · \d+ ms$/);
  await simDev(request, { online: false });
  await expect(page.locator('#devRows tr[data-device="remotius"] .b')).toHaveText('offline', { timeout: 10000 });
  await expect(page.locator('#devBadges .dev[data-device="remotius"]')).toHaveClass(/disconnected/);
  await expect(page.locator('.toast', { hasText: 'REMOTIUS is offline' })).toBeVisible();
  await simDev(request, { online: true });
  await expect(page.locator('.toast', { hasText: 'REMOTIUS is back online' })).toBeVisible({ timeout: 10000 });
  await expect(page.locator('#devRows tr[data-device="remotius"] .b')).toHaveText(/^online/);
  const calls = (await (await request.get(`${sim().control}/api/state`)).json()).web.calls.filter((c) => c.path === '/hook');
  const events = calls.map((c) => JSON.parse(c.body).event);
  expect(events).toEqual(['test', 'device-offline', 'device-online']);
  expect(JSON.parse(calls[1].body).text).toMatch(/^REMOTIUS is offline/);
  await openTab(page, 'log');
  await expect(page.locator('#logRows tr', { hasText: 'device offline' }).first()).toBeVisible();
  await expect(page.locator('#logRows tr', { hasText: 'device back online' }).first()).toContainText(/was offline \d+ s/);
});

test('backup: download, delete a user, restore the file: user back, everybody logged out', async ({ page }, testInfo) => {
  await login(page, 'admin', 'geheim123');
  await openTab(page, 'settings');
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#bkDownload')]);
  expect(download.suggestedFilename()).toMatch(/^ssa2-backup-.+\.json$/);
  const file = testInfo.outputPath('backup.json');
  await download.saveAs(file);
  expect((await page.request.delete('/api/users/op')).status()).toBe(204);

  await page.setInputFiles('#bkFile', file);
  const dlg = page.locator('dialog[open]');
  await expect(dlg).toContainText('Restore backup');
  await expect(dlg).toContainText('admin (admin), op (operator)');
  await dlg.locator('button.p').click();
  await expect(page.locator('#login')).toBeVisible();
  await login(page, 'admin', 'geheim123');
  await openTab(page, 'settings');
  await expect(page.locator('#users')).toContainText('op');
  await openTab(page, 'log');
  await expect(page.locator('#logRows')).toContainText('backup restored');
});

test('virtual buttons and BCD codes: bank view sections, chain steps in the editor, lit button', async ({ page, request }) => {
  await login(page, 'admin', 'geheim123');
  await expect(page.locator('#live')).toHaveText('online');
  const { config, revision } = await (await page.request.get('/api/config')).json();
  const like = config.devices[0];
  config.devices.push({ ...like, id: 'keys', name: 'KEYS', port: sim().dc3.KEYS, banks: 1, txSource: 'none', offlineButtonId: null, onlineButtonId: null });
  expect((await page.request.put('/api/config', { data: { config, revision } })).ok()).toBe(true);
  const status = async () => (await (await page.request.get('/api/devices')).json()).find((d) => d.id === 'keys').status;
  await expect.poll(async () => Boolean(await status())).toBe(true);
  await page.reload();
  await openTab(page, 'devices');
  const bank = page.locator('.devblock[data-device="keys"] .bank');
  await expect(bank.locator('.ksec')).toHaveText(['Virtual buttons', 'Antenna TRX1', 'Relays']);
  await expect(bank.locator('.key[data-pin]')).toHaveCount(12); // BCD relays have no keys of their own
  await bank.locator('.key[data-button="0"]').click();
  await expect(bank.locator('.key[data-button="0"]')).toHaveClass(/\bon\b/);
  await expect(bank.locator('.key[data-pin].on')).toHaveCount(2);
  await bank.locator('.key[data-code="0:5"]').click();
  await expect(bank.locator('.key[data-code="0:5"]')).toHaveClass(/\bon\b/);
  expect(await status()).toMatchObject({ values: [0x505], buttons: [1] });
  // a status that arrives between press and release redraws the bank: the click must not get lost
  await bank.locator('.key[data-pin="12"]').hover();
  await page.mouse.down();
  await request.post(`${sim().control}/api/dc3/KEYS`, { data: { key: { bank: 0, key: 13, on: true } } });
  await expect.poll(async () => (await status()).values[0]).toBe(0x2505);
  await page.waitForTimeout(300); // the page got the status too
  await page.mouse.up();
  await expect.poll(async () => (await status()).values[0]).toBe(0x3505);
  await expect(bank.locator('.key[data-pin="13"]')).toHaveClass(/\bon\b/);
  await request.post(`${sim().control}/api/dc3/KEYS`, { data: { bank: { bank: 0, value: 0x505 } } });
  await expect.poll(async () => (await status()).values[0]).toBe(0x505);
  // a relay the board switches on later: dashed until then, a second click takes the order back
  const later = bank.locator('.key[data-pin="15"]');
  await later.click();
  await expect(later).toHaveClass(/\blater\b/);
  await expect(later).toContainText('on later');
  await expect(later).not.toHaveClass(/\bon\b/);
  expect((await status()).waiting).toEqual([0x8000]);
  await later.click();
  await expect(later).not.toHaveClass(/\blater\b/);
  expect(await status()).not.toHaveProperty('waiting');
  // a relay the virtual button needs: refused, the reason names the button
  await bank.locator('.key[data-pin="8"]').click();
  await expect(page.locator('.toast', { hasText: 'virtual buttons on: 0' })).toBeVisible();

  await openTab(page, 'settings');
  await page.click('#btnAdd');
  await page.click('dialog[open] .wizplain');
  const ed = page.locator('#btnEditor');
  await page.fill('#eTitle', 'Beverage');
  await ed.locator('button[data-list="steps"]').click();
  const one = ed.locator('#eSteps > li').nth(0);
  await one.locator('.form select').first().selectOption('keys');
  await one.locator('.eAction').selectOption('button');
  await one.locator('.tiles .key[data-button="1"]').click();
  await expect(one.locator('.ehead .sum')).toHaveText('Bank 0 of KEYS: virtual button 1 (Beverage + Preamp) on');
  await expect(one.locator('.eFree')).toHaveValue('s/0/17/1');
  await ed.locator('button[data-list="steps"]').click();
  const two = ed.locator('#eSteps > li').nth(1);
  await two.locator('.form select').first().selectOption('keys');
  await two.locator('.eFree').fill('s/0/34/1');
  await two.locator('.eFree').press('Tab');
  await expect(two.locator('.eAction')).toHaveValue('code');
  await expect(two.locator('.tiles .key[data-code="2"]')).toHaveClass(/\bon\b/);
  await expect(two.locator('.ehead .sum')).toHaveText('Bank 0 of KEYS: BCD group 0 code 2 (Dipole 40m) on');
  await page.click('#eSave');
  await expect(ed).toBeHidden();
  await openTab(page, 'dashboard');
  const btn = page.locator('#groups [data-button="beverage"] .mbtn');
  await expect(btn).toBeVisible();
  await btn.click();
  await expect.poll(async () => { const s = await status(); return [s.values[0], s.buttons[0]]; }).toEqual([0xd02, 3]);
  // the snapshot dialog tells which virtual buttons change
  expect((await page.request.post('/api/snapshots', { data: { name: 'keys', devices: ['keys'] } })).ok()).toBe(true);
  await request.post(`${sim().control}/api/dc3/KEYS`, { data: { key: { bank: 0, key: 16, on: false } } });
  await expect.poll(async () => (await status()).buttons[0]).toBe(2);
  await openTab(page, 'snapshots');
  await page.locator('#snapRows tr[data-snapshot="keys"] button', { hasText: 'Load' }).click();
  await expect(page.locator('#snapPreview .snapb.chg')).toHaveText('B0 3074 → 3330 (V1 → V0+V1)');
});
