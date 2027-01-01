'use strict';
const { test, expect } = require('@playwright/test');
const { AgSim } = require('../tools/ag-sim');
const { openTab, runsOpen } = require('./tabs');

// Phase 8: fresh SSA² (web-tests/serve-demo.js) -> first-run demo setup on the built-in simulator. Serial.
test.describe.configure({ mode: 'serial' });
test.beforeEach(({ page }) => runsOpen(page));

async function login(page) {
  await page.goto('/#dashboard');
  await page.fill('#lName', 'admin');
  await page.fill('#lPass', 'geheim123');
  await page.click('#loginBtn');
  await expect(page.locator('#shell')).toBeVisible();
}

const liveRun = (page) => page.locator('#runList details.run', { hasNot: page.locator('.b.sim') }).first();

test('first run offers the demo; it loads groups, buttons and simulated devices that come online', async ({ page }) => {
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('/#dashboard');
  await page.fill('#lName', 'admin');
  await page.fill('#lPass', 'geheim123');
  await page.fill('#lPass2', 'geheim123');
  await page.click('#loginBtn');
  await expect(page.locator('#firstStart h2')).toHaveText('Welcome to SSA²');
  await page.click('#firstStart [data-choice="demo"]');
  await page.click('#firstStartNext');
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

// StreamDeck (user decision 2027-01-01): the picture in the dialog is a real one; another browser sees what it does
test('StreamDeck: keys follow the other browser and switch; short text in the editor; the file to download', async ({ page, browser }) => {
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await login(page);
  await page.click('#dashDeck');
  const key = (label) => page.locator(`#sdKeys .dkey[aria-label^="${label}"]`);
  await expect(page.locator('#sdKeys .dkey')).toHaveCount(15);
  await expect(page.locator('#sdLocal')).toContainText('this computer');
  await key('Bands').click();
  await expect(key('40 m')).toBeEnabled();
  const other = await browser.newPage();
  await login(other);
  await other.locator('#groups .bw[data-button="demo-40m"] .mbtn').click();
  await expect(key('40 m, active')).toBeVisible({ timeout: 10000 });
  await key('20 m').click();
  await expect(other.locator('#groups .bw.lit[data-button="demo-20m"]')).toBeVisible({ timeout: 10000 });
  await expect(key('20 m, active')).toBeVisible();
  await page.selectOption('#sdSize', 'xl');
  await expect(page.locator('#sdKeys .dkey')).toHaveCount(32);
  await expect(key('STOP')).toBeVisible();
  await page.fill('#sdAddress', 'shack-pc:3000');
  await expect(page.locator('#sdGet')).toHaveAttribute('href', /address=http%3A%2F%2Fshack-pc%3A3000&/);
  await expect(page.locator('#sdLocal')).toContainText('Allow access from other computers');
  const file = await page.request.get(await page.locator('#sdGet').getAttribute('href'));
  expect(file.headers()['content-disposition']).toContain('SSA2.streamDeckPlugin');
  await page.fill('#sdAddress', 'nonsense');
  await expect(page.locator('#sdLocal')).toContainText('not an address');
  await expect(page.locator('#sdGet')).not.toHaveAttribute('href', /./);
  await other.goto('/#settings');
  await openTab(other, 'settings');
  await other.click('#btnRows tr[data-button="demo-20m"] button:has-text("Edit")');
  await other.fill('#eDeckText', 'Twenty');
  await other.selectOption('#eDeckIcon', 'beam');
  await other.click('#eSave');
  await expect(other.locator('#btnEditor')).toHaveCount(0);
  await key('Bands').click();
  await expect(key('Twenty')).toBeVisible();
  await page.click('#sdDialog button:has-text("Close")');
  await other.close();
  expect(errors).toEqual([]);
});

test('StreamDeck dialog: a lost connection clears the keys and comes back by itself; over the portal it asks for the LAN address', async ({ page }) => {
  await page.routeWebSocket(/\/deck$/, (ws) => { const server = ws.connectToServer(); page.cutDeck = () => { server.close(); ws.close(); }; });
  await login(page);
  await page.click('#dashDeck');
  const stop = page.locator('#sdKeys .dkey[aria-label^="STOP"]');
  await expect(stop).toBeEnabled();
  await page.cutDeck();
  await expect(page.locator('#sdState')).toContainText('Trying again');
  await expect(stop).toHaveCount(0);
  await expect(page.locator('#sdKeys img[src]')).toHaveCount(0);
  await expect(stop).toBeEnabled({ timeout: 10000 });
  await expect(page.locator('#sdState')).toBeEmpty();
  await stop.click();
  await expect(page.locator('#sdKeys .dkey[aria-label="STOP, nothing was running"]')).toBeVisible();
  await page.click('#sdDialog button:has-text("Close")');
  await page.route('**/api/streamdeck', async (route) => { const r = await route.fetch(); await route.fulfill({ json: { ...(await r.json()), lan: true, portal: true } }); });
  await page.click('#dashDeck');
  await expect(page.locator('#sdAddress')).toHaveValue('');
  await expect(page.locator('#sdLocal')).toContainText('cannot use the portal');
  await page.fill('#sdAddress', page.url());
  await expect(page.locator('#sdGet')).toHaveClass(/off/);
  await page.fill('#sdAddress', 'http://192.168.1.10:3000');
  await expect(page.locator('#sdLocal')).toBeHidden();
  await expect(page.locator('#sdGet')).not.toHaveClass(/off/);
});

// Antenna Genius (user decision 2027-01-01): one port = one device
test('Antenna Genius: wizard, antennas in the bank view, one at a time, editor offers only its antennas', async ({ page }) => {
  const sim = new AgSim();
  const port = await sim.listen();
  try {
    await login(page);
    await openTab(page, 'settings');
    await page.click('#devAdd');
    await page.click('#devWizard [data-choice="ag"]');
    await page.click('#devWizardNext');
    await page.fill('#wdName', 'AG radio 2');
    await page.click('#devWizardNext');
    await expect(page.locator('#wdPort')).toHaveValue('9007');
    await page.fill('#wdHost', '127.0.0.1');
    await page.fill('#wdPort', String(port));
    await page.locator('#devWizard select').selectOption({ label: 'Port B' });
    await page.click('#wdTest');
    await expect(page.locator('#wdProbe')).toHaveText('OK: Antenna Genius, firmware 4.1.16, 8 antennas.');
    await page.click('#devWizardNext');
    await expect(page.locator('#wdBanks')).toHaveCount(0);
    await page.click('#devWizardNext');
    await expect(page.locator('#devWizard')).toContainText('Please choose: is the PTT');
    await page.selectOption('#wdTx', 'ptt'); // nothing is preset: a wrong "yes" would promise a protection that is not there
    await page.click('#devWizardNext');
    await expect(page.locator('#devWizard .wsum')).toContainText('Antenna Genius, port B');
    await page.click('#devWizardNext');
    const row = page.locator('#devRows tr[data-device="ag-radio-2"]');
    await expect(row).toContainText('online');
    await row.locator('button:has-text("Edit")').click();
    await expect(page.locator('#dAgPort')).toHaveValue('2');
    await expect(page.locator('#dTransport')).toHaveCount(0);
    await page.fill('#dHold', '100');
    await page.click('dialog[open] button.p');
    await expect(page.locator('dialog[open]')).toHaveCount(0);

    await openTab(page, 'devices');
    const key = (n) => page.locator(`#bankList .devblock[data-device="ag-radio-2"] .key[data-pin="${n}"]`);
    await expect(key(1)).toContainText('Yagi 20m');
    await expect(page.locator('#bankList .devblock[data-device="ag-radio-2"] .key')).toHaveCount(6);
    await key(1).click();
    await expect(key(1)).toHaveClass(/ on/);
    await key(2).click();
    await expect(key(2)).toHaveClass(/ on/);
    await expect(key(1)).not.toHaveClass(/ on/);
    expect(sim.ports[2].rx).toBe(2);
    const head = page.locator('#bankList .devblock[data-device="ag-radio-2"] .bhead');
    await expect(head).toContainText('Port B');
    await expect(head).toContainText('antenna 2: Dipole 40m');
    await expect(head).not.toContainText('Bank');
    sim.set(1, { rx: 5, tx: 5 });
    await expect(key(5)).toContainText('in use on port A');
    await expect(key(5)).toBeDisabled();
    sim.set(1, { rx: 0, tx: 0 });
    await expect(key(5)).toBeEnabled();
    sim.antennas[0].name = 'New_Yagi';
    for (const s of sim.sockets.keys()) s.destroy();
    await expect(key(1), 'names are read again after a new connection').toContainText('New Yagi', { timeout: 15000 });
    sim.set(2, { sending: 1 });
    await expect(page.locator('#bankList .devblock[data-device="ag-radio-2"]')).toHaveAttribute('data-tx', 'tx');
    await key(1).click();
    await expect(page.locator('.toast', { hasText: 'is transmitting' })).toBeVisible();
    expect(sim.ports[2].rx).toBe(2);

    await openTab(page, 'settings');
    page.once('dialog', (d) => d.accept());
    await row.locator('button:has-text("Delete")').click();
    await expect(row).toHaveCount(0);
  } finally {
    await sim.close();
  }
});

// Time control (user decisions 2027-01-01)
test('timetable: countdown at the button, entries by day and by sun, switch, edit, delete, missing values', async ({ page }) => {
  await login(page);
  await page.click('#groups .bw[data-button="demo-40m"] .later');
  await page.click('dialog[open] button:has-text("10 min")');
  await page.click('dialog[open] button.p');
  const size = await page.evaluate(() => { const c = document.querySelector('#groups .bw .later').getBoundingClientRect(); const t = document.querySelector('#groups .bw small').getBoundingClientRect(); return t.bottom <= c.top; });
  expect(size, 'the clock does not cover the text of the button').toBe(true);
  const down = page.locator('tr[data-countdown="demo-40m"]');
  await expect(down).toContainText('in 10 min, started by');
  await expect(page.locator('#ttNext')).toHaveText('next in 10 min');
  await expect(page.locator('#groups .bw[data-button="demo-40m"] .due')).toContainText(/⏱ \d\d:\d\d local/);
  await down.locator('button').click();
  await expect(down).toHaveCount(0);
  await expect(page.locator('#groups .bw[data-button="demo-40m"] .due')).toBeHidden();

  await page.click('#ttAdd');
  await page.selectOption('#scButton', 'demo-20m');
  for (const d of [1, 2, 4, 5, 6, 0]) await page.uncheck(`#scDays [data-day="${d}"]`);
  await page.fill('#scName', 'Club evening');
  await page.click('dialog[open] button.p');
  const club = page.locator('tr[data-schedule="club-evening"]');
  await expect(club).toContainText('18:00 UTC, Wed');
  await expect(club).toContainText(/Wed.*18:00 UTC \(in/);
  await club.locator('input').click();
  await expect(club).toContainText('switched off');
  await club.locator('input').click();
  await expect(club).toContainText('(in ');

  await page.click('#ttAdd');
  await page.selectOption('#scKind', 'once');
  await page.click('dialog[open] button.p');
  await expect(page.locator('dialog[open] .msg')).toHaveText('Choose a date.');
  await page.fill('#scDate', '2026-01-01');
  await page.fill('#scName', 'Too late');
  await page.click('dialog[open] button.p');
  await expect(page.locator('.toast', { hasText: 'already over' })).toBeVisible();
  const late = page.locator('tr[data-schedule="too-late"]');
  await expect(late).toContainText('over');
  await late.locator('button:has-text("Delete")').click();
  await page.click('dialog[open] button.p');
  await expect(late).toHaveCount(0);

  await page.click('#ttAdd');
  await page.selectOption('#scKind', 'sun');
  await expect(page.locator('#scTime')).toBeHidden();
  await page.fill('#scOffset', '15');
  await page.selectOption('#scSide', 'before');
  await page.click('dialog[open] button.p');
  await expect(page.locator('dialog[open] .msg')).toContainText('locator');
  await page.fill('#scLocator', 'JO62');
  await page.fill('#scName', 'Evening');
  await page.click('dialog[open] button.p');
  await expect(page.locator('tr[data-schedule="evening"]')).toContainText('15 min before sunset, every day');

  await club.locator('button:has-text("Edit")').click();
  await expect(page.locator('#scName')).toHaveValue('Club evening');
  await page.fill('#scTime', '19:30');
  await page.selectOption('#scUtc', 'local');
  await page.click('dialog[open] button.p');
  await expect(club).toContainText('19:30 local time, Wed');
  for (const id of ['club-evening', 'evening']) {
    await page.locator(`tr[data-schedule="${id}"] button:has-text("Delete")`).click();
    await page.click('dialog[open] button.p');
    await expect(page.locator(`tr[data-schedule="${id}"]`)).toHaveCount(0);
  }
  await expect(page.locator('#ttEmpty')).toBeVisible();
});

// Custom dashboards (user decisions 2026-12-30)
test('dashboards: save as new gets its own buttons; choose, address, start dashboard after the login, delete', async ({ page }) => {
  await login(page);
  await expect(page.locator('#dashBar')).toBeVisible();
  await page.click('#dashCopy');
  await page.fill('#dbName', 'Contest');
  await page.locator('dialog[open] button.p').click();
  await expect(page).toHaveURL(/#dashboard\/contest$/);
  await expect(page.locator('#dashPick')).toHaveValue('contest');
  await expect(page.locator('#groups .bw')).toHaveCount(5);
  await expect(page.locator('#groups .bw[data-button="demo-20m"]')).toHaveCount(0);
  await page.locator('#groups .bw[data-button="amp-on"] .mbtn').click();
  await expect(liveRun(page).locator('.rs')).toHaveText('done');

  // edit the copy: a group goes, the original keeps it
  await openTab(page, 'settings');
  await page.selectOption('#dbSel', 'contest');
  await expect(page.locator('#grpList .grow')).toHaveCount(2);
  await page.locator('#grpList .grow').first().locator('button', { hasText: '▼' }).click();
  await expect(page.locator('#grpList .gname').first()).toHaveValue('Amplifier');
  await page.locator('#btnRows tr[data-button="40-m"] button.d').waitFor();
  page.once('dialog', (d) => d.accept());
  await page.locator('#btnRows tr[data-button="40-m"] button.d').click();
  await expect(page.locator('#btnRows tr[data-button="40-m"]')).toHaveCount(0);
  await page.locator('#users tr', { hasText: 'admin' }).locator('.ustart').selectOption('contest');
  await expect(page.locator('.toast', { hasText: 'Start dashboard of admin changed' })).toBeVisible();
  await openTab(page, 'dashboard');
  await expect(page.locator('#groups .bw')).toHaveCount(4);
  await page.selectOption('#dashPick', 'main');
  await expect(page).toHaveURL(/#dashboard\/main$/);
  await expect(page.locator('#groups .bw')).toHaveCount(5);
  await openTab(page, 'log');
  await openTab(page, 'dashboard');
  await expect(page.locator('#dashPick'), 'the tab comes back to the chosen one').toHaveValue('main');

  // logout and login: the start dashboard; an address wins; an unknown one is named
  const enter = async (hash) => {
    await page.hover('header h1');
    await page.click('#logout');
    await expect(page.locator('#lName'), 'logged out before the page is left').toBeVisible();
    await page.goto('about:blank');
    await page.goto(`/${hash}`);
    await page.fill('#lName', 'admin');
    await page.fill('#lPass', 'geheim123');
    await page.click('#loginBtn');
    await expect(page.locator('#dashPick')).toBeVisible();
  };
  await enter('');
  await expect(page.locator('#dashPick')).toHaveValue('contest');
  await enter('#dashboard/main');
  await expect(page.locator('#dashPick')).toHaveValue('main');
  await enter('#dashboard/nothing');
  await expect(page.locator('#dashPick')).toHaveValue('contest');
  await expect(page.locator('#dashMissing')).toContainText('no dashboard with the address "nothing"');
});

test('AI assistant: text without addresses, errors to copy back, import after reading, clean up', async ({ page }) => {
  await login(page);
  await openTab(page, 'settings');
  await page.selectOption('#aiWhat', 'change:contest');
  await page.fill('#aiRules', '- Amplifier off before the antenna changes.');
  await page.click('#aiMake');
  await expect(page.locator('#aiMsg')).toContainText('describe what the dashboard should do');
  await page.fill('#aiWish', 'Nur noch 20 m');
  await page.click('#aiMake');
  await expect(page.locator('#aiOut')).toBeVisible();
  const text = await page.locator('#aiText').inputValue();
  expect(text).toContain('Amplifier off before the antenna changes.');
  expect(text).not.toContain('127.0.0.1');
  const doc = JSON.parse([...text.matchAll(/```json\n([\s\S]*?)\n```/g)].at(-1)[1]);
  const keep = doc.buttons.find((b) => b.title === '20 m');
  const answer = { ...doc, groups: [{ name: 'Bands', buttonIds: [keep.id] }], buttons: [{ ...keep, alt: 'by AI' }] };
  const bad = { ...answer, buttons: [{ ...answer.buttons[0], steps: [{ ...keep.steps[0], deviceId: 'invented' }] }] };
  await page.fill('#aiAnswer', `Done!\n\`\`\`json\n${JSON.stringify(bad)}\n\`\`\``);
  await page.click('#aiCheck');
  await expect(page.locator('#aiIssues li')).toHaveText('buttons[0].steps[0].deviceId: device "invented" does not exist');
  await page.fill('#aiAnswer', `Done!\n\`\`\`json\n${JSON.stringify(answer)}\n\`\`\``);
  await page.click('#aiCheck');
  const dlg = page.locator('dialog.import');
  await expect(dlg.locator('#impDetails summary')).toHaveText('20 m');
  await expect(page.locator('#aiIssueBox')).toBeHidden();
  await dlg.locator('#impDetails summary').click();
  await expect(dlg.locator('#impDetails li').first()).toContainText('(');
  await expect(dlg.locator('#impReplaced')).toBeHidden();
  await dlg.locator('.impconf').selectOption('replace');
  await expect(dlg.locator('#impReplaced')).toContainText('Button "Amp on" is not in the file and is deleted');
  await dlg.locator('button.p').click();
  await expect(dlg).toHaveCount(0);
  await openTab(page, 'dashboard');
  await expect(page.locator('#dashPick')).toHaveValue('contest');
  await expect(page.locator('#groups .bw')).toHaveCount(1);
  await expect(page.locator('#groups .bw small')).toHaveText('by AI');

  await openTab(page, 'settings');
  await page.selectOption('#dbSel', 'contest');
  await page.click('#dbDel');
  await page.locator('dialog[open] button.p').click();
  await expect(page.locator('#dbSel option')).toHaveCount(1);
  await expect(page.locator('#dbDel')).toBeDisabled();
  await expect(page.locator('#btnRows tr')).toHaveCount(5);
  await page.locator('#users tr', { hasText: 'admin' }).locator('.ustart').selectOption('');
  await expect(page.locator('.toast', { hasText: 'Start dashboard of admin changed' })).toBeVisible();
});

test('simulator card: running, page link, demo only for an empty station; a new simulated device gets its port', async ({ page }) => {
  await login(page);
  await openTab(page, 'settings');
  await expect(page.locator('#simState')).toHaveText('Running: 3 simulated device(s), 1 simulated radio(s).');
  await expect(page.locator('#simPage')).toHaveAttribute('href', 'http://127.0.0.1:15900');
  await expect(page.locator('#simDemo')).toBeDisabled();
  await expect(page.locator('#devRows tr[data-device="demo-ant"] .b.simdev')).toHaveText('SIM');

  await page.click('#devAdd');
  await page.click('dialog[open] .wizplain'); // phase 12: the plain form behind the wizard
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

// ---- phase 11: overview, emergency stop, snapshot preview / file, /execute, make real ----

const SIM = 'http://127.0.0.1:15900';
const devPos = async (page, id) => (await (await page.request.get('/api/config')).json()).config.devices.find((d) => d.id === id).pos;

test('overview is the first tab: a node per device and radio, drag stores the place, automatic layout clears it', async ({ page }) => {
  await page.goto('/');
  await page.fill('#lName', 'admin');
  await page.fill('#lPass', 'geheim123');
  await page.click('#loginBtn');
  await expect(page.locator('#tabs button').first()).toHaveText('Overview');
  await expect(page.locator('#tab-overview')).toBeVisible();
  const nodes = page.locator('#ovSvg g.ovnode[data-device], #ovSvg g.ovnode[data-radio]');
  await expect(nodes).toHaveCount(5);
  await expect(page.locator('#ovSvg g[data-device="demo-amp"]')).toHaveAttribute('data-state', 'ok', { timeout: 15000 });
  await expect(page.locator('#ovSvg g[data-device="rotator-box"] .ovsim')).toHaveText('SIM');
  await expect(page.locator('#ovSvg g[data-radio="demo-flex"]')).toHaveAttribute('data-state', 'ok');
  await expect(page.locator('#ovCounters tr')).toHaveCount(4);
  await expect(page.locator('#ovUptime')).toContainText('Running for');
  await expect(page.locator('#ovLast tr').first()).toBeVisible(); // the 20 m rule and the amp run
  await expect(page.locator('#ovReset')).toBeHidden();

  expect(await devPos(page, 'demo-ant')).toBeNull();
  const box = await page.locator('#ovSvg g[data-device="demo-ant"] rect').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 80, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => devPos(page, 'demo-ant')).not.toBeNull();
  await expect(page.locator('#ovReset')).toBeVisible();
  page.once('dialog', (d) => d.accept());
  await page.click('#ovReset');
  await expect.poll(() => devPos(page, 'demo-ant')).toBeNull();
  await expect(page.locator('#ovReset')).toBeHidden();
});

test('emergency stop: a run waiting for TX is stopped at once, every browser gets the warning', async ({ page }) => {
  await login(page);
  const badge = page.locator('#devBadges .dev[data-device="demo-amp"]');
  await expect(badge).toHaveClass(/connected/, { timeout: 15000 });
  const ptt = (pressed) => page.request.post(`${SIM}/api/dc3/demo-amp`, { data: { ptt: { index: 0, pressed } } });
  expect((await ptt(true)).ok()).toBe(true);
  await expect(badge).toHaveAttribute('data-tx', 'tx');
  await page.click('#runsClear');
  await page.locator('#groups .bw[data-button="demo-amp-on"] .mbtn').click();
  await expect(page.locator('#queue')).toHaveText('1 waiting for TX');
  await page.click('#estop');
  await expect(liveRun(page).locator('.rs')).toHaveText('stopped');
  await expect(page.locator('.toast.warn', { hasText: 'Emergency stop by admin: 1 chain(s) stopped and rolled back' })).toBeVisible();
  await expect(page.locator('#queue')).toBeHidden();
  await ptt(false);
  await expect(badge).not.toHaveAttribute('data-tx', 'tx', { timeout: 5000 });
});

test('snapshot: Load shows the changed banks first; a snapshot file is previewed without saving it', async ({ page }, testInfo) => {
  await login(page);
  await openTab(page, 'snapshots');
  await page.fill('#snapName', 'demo_all');
  await page.click('#snapForm button');
  await expect(page.locator('#snapRows tr[data-snapshot="demo_all"]')).toHaveCount(1);
  await openTab(page, 'dashboard');
  await page.click('#runsClear');
  await page.locator('#groups .bw[data-button="demo-40m"] .mbtn').click();
  await expect(liveRun(page).locator('.rs')).toHaveText('done');

  await openTab(page, 'snapshots');
  await page.locator('#snapRows tr[data-snapshot="demo_all"] button', { hasText: 'Load' }).click();
  const prev = page.locator('#snapPreview');
  await expect(prev.locator('h2')).toHaveText('Load snapshot demo_all');
  await expect(prev.locator('tr[data-state="ok"]')).toHaveCount(4);
  await expect(prev.locator('tr[data-device="demo-ant"] .snapb.chg')).toHaveCount(1);
  await prev.locator('button', { hasText: /^Load$/ }).click();
  await expect(page).toHaveURL(/#dashboard$/);
  await expect(liveRun(page).locator('summary b')).toHaveText('Snapshot demo_all');
  await expect(liveRun(page).locator('.rs')).toHaveText('done', { timeout: 10000 });

  await openTab(page, 'snapshots');
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.locator('#snapRows tr[data-snapshot="demo_all"] button', { hasText: 'Export' }).click(),
  ]);
  const file = testInfo.outputPath('snapshot.json');
  await download.saveAs(file);
  await page.setInputFiles('#snapFile', file);
  await expect(prev.locator('h2')).toHaveText(/^Load snapshot demo_all from .+\.json$/);
  await expect(prev.locator('.snapb.chg')).toHaveCount(0); // just loaded: nothing changes
  await prev.locator('button', { hasText: 'Cancel' }).click();
  await expect(prev).toHaveCount(0);
  await expect(page.locator('#snapRows tr[data-snapshot]')).toHaveCount(1); // the file was not saved
});

test('make real: only host and port change; an unreachable real device -> snapshot loads the reachable devices only', async ({ page }) => {
  await login(page);
  await openTab(page, 'settings');
  await page.locator('#devRows tr[data-device="rotator-box"] .mkreal').click();
  await expect(page.locator('dialog[open] h2')).toHaveText('Make Rotator box real');
  await expect(page.locator('#mrUsage')).toContainText('0 button(s) and 0 rule(s) use this device and stay');
  await page.fill('#mrHost', '127.0.0.1');
  await page.fill('#mrPort', '9'); // nothing listens there
  await page.click('dialog[open] button.p');
  await expect(page.locator('.toast', { hasText: 'Rotator box is real now (127.0.0.1:9).' })).toBeVisible();
  await expect(page.locator('#devRows tr[data-device="rotator-box"] .b.simdev')).toHaveCount(0);
  await expect(page.locator('#simState')).toHaveText('Running: 3 simulated device(s), 1 simulated radio(s).', { timeout: 15000 });
  await expect(page.locator('#devBadges .dev[data-device="rotator-box"]')).not.toHaveClass(/connected/, { timeout: 30000 });
  for (const id of ['demo-ant', 'demo-bpf', 'demo-amp']) {
    await expect(page.locator(`#devBadges .dev[data-device="${id}"]`)).toHaveClass(/connected/, { timeout: 15000 });
  }

  await openTab(page, 'overview');
  await expect(page.locator('#ovSvg g[data-device="rotator-box"]')).toHaveAttribute('data-state', /^(off|conn)$/);
  await expect(page.locator('#ovSvg g[data-device="rotator-box"] .ovsim')).toHaveCount(0);

  await openTab(page, 'snapshots');
  await page.locator('#snapRows tr[data-snapshot="demo_all"] button', { hasText: 'Load' }).click();
  const prev = page.locator('#snapPreview');
  await expect(prev.locator('tr[data-device="rotator-box"]')).toHaveAttribute('data-state', 'offline');
  await expect(prev.locator('p.warn')).toContainText('Not reachable: Rotator box');
  await expect(prev.locator('button.p')).toHaveText('Load reachable devices only');
  await prev.locator('button', { hasText: 'Cancel' }).click();
});

test('/execute: example URLs, stop without a login; /api/status is open with CORS', async ({ page, request }) => {
  await login(page);
  await openTab(page, 'settings');
  await expect(page.locator('#exUrls')).toContainText('/execute?stop=all');
  await expect(page.locator('#statusUrl')).toHaveText(/\/api\/status$/);
  expect((await request.get('/execute?stop=all')).status()).toBe(200);
  expect((await request.get('/execute?stop=all', { headers: { Origin: 'http://evil.example' } })).status()).toBe(403);
  const st = await request.get('/api/status');
  expect(st.status()).toBe(200);
  expect(st.headers()['access-control-allow-origin']).toBe('*');
  expect((await st.json()).devices.map((d) => d.id)).toContain('demo-amp');
});

test('take over demo: one dialog per simulated radio and device; Skip leaves it simulated', async ({ page }) => {
  await login(page);
  await openTab(page, 'settings');
  await page.click('#simTakeOver');
  const titles = [];
  for (let i = 0; i < 4; i += 1) {
    const h = page.locator('dialog[open] h2');
    await expect(h).toHaveText(new RegExp(`^${i + 1}/4: Make .+ real$`));
    titles.push(await h.textContent());
    await page.click('dialog[open] button:has-text("Skip")');
  }
  expect(titles[0]).toBe('1/4: Make FLEX demo real');
  await expect(page.locator('.toast', { hasText: '0 of 4 simulated device(s)/radio(s) made real.' })).toBeVisible();
  await expect(page.locator('#simState')).toHaveText('Running: 3 simulated device(s), 1 simulated radio(s).');
});

// ---- phase 10: export / import, automatic backups, reset, clone, audit log, recovery page ----

test('export a chain and import it again: devices mapped, same name added as a copy; backup + audit listed', async ({ page }, testInfo) => {
  await login(page);
  await openTab(page, 'settings');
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
  await openTab(page, 'settings');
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

test('clone: with an admin login; pull shows the other station first, then replaces this one', async ({ page, baseURL }) => {
  await login(page);
  await openTab(page, 'settings');
  await page.fill('#clUrl', baseURL); // this SSA² stands in for the other one
  await page.fill('#clName', 'admin');
  await page.fill('#clPass', 'wrong');
  await page.click('#clPull');
  await expect(page.locator('.toast.err').last()).toContainText('wrong name or password');
  await page.fill('#clPass', 'geheim123');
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
  await openTab(page, 'settings');
  await expect(page.locator('#bkRows tr').first()).toContainText('a clone');
});

test('factory reset needs the typed word; afterwards the first-start setup appears', async ({ page }) => {
  await login(page);
  await openTab(page, 'settings');
  await page.click('#rsFactory');
  await page.click('dialog[open] button.p');
  await expect(page.locator('dialog[open] .msg')).toHaveText('Type RESET to confirm.');
  await page.fill('#rsConfirm', 'RESET');
  await page.click('dialog[open] button.p');
  await expect(page.locator('#setupHint')).toBeVisible();
});

// ---------- phase 12: wizards + help (the station is empty after the factory reset above) ----------

const cfgOf = async (page) => (await (await page.request.get('/api/config')).json()).config;

test('guided first start: network, simulated device, simulated radio, band switch button from a template', async ({ page }) => {
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('/#dashboard');
  await page.fill('#lName', 'admin');
  await page.fill('#lPass', 'geheim123');
  await page.fill('#lPass2', 'geheim123');
  await page.click('#loginBtn');
  await expect(page.locator('#firstStart h2')).toHaveText('Welcome to SSA²');
  await page.click('#firstStartNext');
  await expect(page.locator('#firstStart .msg')).toHaveText('Choose one of the three.');
  await page.click('#firstStart [data-choice="guided"]');
  await page.click('#firstStartNext');
  await expect(page.locator('#firstStart .wizbody')).toHaveAttribute('data-step', 'network');
  await page.locator('#firstStart label', { hasText: 'Allow access from the LAN' }).locator('input').check();
  await page.click('#firstStartNext');
  await page.locator('#firstStart label', { hasText: 'I have a FlexRadio' }).locator('input').check();
  await expect(page.locator('#firstStartNext')).toHaveText('Start');
  await page.click('#firstStartNext');

  // device wizard
  await expect(page.locator('#devWizard .wizsteps span')).toHaveText(['Kind', 'Name', 'Address', 'Banks and TX', 'Check and save']);
  await page.click('#devWizard [data-choice="sim"]');
  await expect(page.locator('#devWizard .wizsteps span')).toHaveText(['Kind', 'Name', 'Banks and TX', 'Check and save']);
  await page.click('#devWizardNext');
  await page.click('#devWizard .chip:has-text("Antenna switch")');
  await expect(page.locator('#wdName')).toHaveValue('Antenna switch');
  await page.click('#devWizardNext');
  await page.fill('#wdBanks', '20');
  await page.click('#devWizardNext');
  await expect(page.locator('#wdBanks:invalid')).toHaveCount(1); // the browser refuses > 16 for a simulated board
  await expect(page.locator('#devWizard .wizbody')).toHaveAttribute('data-step', 'tx');
  await page.fill('#wdBanks', '2');
  await page.click('#devWizardNext');
  await expect(page.locator('#devWizard .wsum')).toContainText('simulated (built-in simulator)');
  await page.click('#devWizardNext');

  // radio wizard: no buttons yet -> no band rules
  await page.click('#flexWizard [data-choice="sim"]');
  await page.click('#flexWizardNext');
  await page.fill('#wfName', 'FLEX-SIM');
  await page.click('#flexWizardNext');
  await expect(page.locator('#wfSettle')).toHaveValue('200');
  await page.click('#flexWizardNext');
  await expect(page.locator('#flexWizard .wizbody')).toContainText('There are no buttons yet');
  await page.click('#flexWizardNext');
  await page.click('#flexWizardNext');

  // button wizard: band switch with Flex tune
  await expect(page.locator('#chainWizard')).toBeVisible();
  await page.click('#chainWizard [data-choice="bandSwitch"]');
  await page.click('#chainWizardNext');
  await expect(page.locator('#wcTitle')).toHaveValue('20 m');
  await page.click('#chainWizard .wsw[data-sw="0"] .chip[data-pin="1"]');
  await page.locator('#chainWizard label', { hasText: 'Also tune a FlexRadio' }).locator('input').check();
  await page.fill('#wcMhz', '14.2');
  await page.click('#chainWizardNext');
  await page.click('#chainWizardNext');
  await expect(page.locator('#chainWizard .wsum li')).toHaveText([/Bank 0 of Antenna switch: value 2 \(pins 1 on\)/, /FLEX-SIM: "slice tune 0 14.2"/]);
  await page.click('#chainWizardNext');
  await expect(page.locator('dialog[open]')).toHaveCount(0);

  const cfg = await cfgOf(page);
  expect(cfg.devices.map((d) => [d.id, d.simulated, d.banks, d.host])).toEqual([['antenna-switch', true, 2, '127.0.0.1']]);
  expect(cfg.flexRadios.map((r) => [r.id, r.simulated, r.enabled, r.rulesEnabled])).toEqual([['flex-sim', true, true, true]]);
  expect(cfg.rules).toEqual([]);
  expect(cfg.buttons.map((b) => [b.id, b.steps.length])).toEqual([['20-m', 2]]);
  expect(cfg.settings.network.lan).toBe(true);
  expect(cfg.settings.network.port).toBe((await (await page.request.get('/api/network')).json()).port);
  await expect(page.locator('#groups .bw[data-button="20-m"]')).toBeVisible();
  expect(errors, 'no console errors').toEqual([]);
});

test('help icon: popover with text and manual link, also inside a dialog; Esc closes it', async ({ page }) => {
  await login(page);
  await openTab(page, 'settings');
  await page.click('h2[data-help-at="devices"] .hlp');
  const pop = page.locator('#helpPop');
  await expect(pop).toBeVisible();
  await expect(pop.locator('b')).toHaveText('Devices');
  await expect(pop.locator('a.hman')).toHaveAttribute('href', '#help/wizards.md#devices');
  await page.keyboard.press('Escape');
  await expect(pop).toBeHidden();
  await page.click('#devRows tr[data-device="antenna-switch"] button:has-text("Edit")');
  await page.locator('dialog[open] .hlp[data-help="device.transport"]').click();
  await expect(pop).toBeVisible();
  await expect(pop).toContainText('WebSocket: the board tells SSA² at once');
  await page.keyboard.press('Escape');
  await expect(pop).toBeHidden();
  await expect(page.locator('dialog[open]')).toHaveCount(1); // Esc closed only the help
  await expect(pop.locator('a.hman')).toHaveAttribute('target', '_blank'); // from a dialog: new window keeps the input
  await page.click('dialog[open] button:has-text("Cancel")');
});

test('Help tab (phase 14): chapter list, pictures, links between chapters; "More in the manual" jumps to the heading', async ({ page }) => {
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await login(page);
  await openTab(page, 'help');
  await expect(page.locator('#manText h1')).toHaveText('SSA² user manual');
  const toc = page.locator('#manToc a');
  expect(await toc.count()).toBeGreaterThan(8);
  await expect(toc.first()).toHaveClass(/on/);
  await page.click('#manToc a[data-chapter="overview.md"]');
  await expect(page).toHaveURL(/#help\/overview\.md$/);
  await expect(page.locator('#manText h1')).toContainText('overview');
  const img = page.locator('#manText img').first();
  await expect(img).toHaveAttribute('src', /^\/manual\/img\/.+\.png$/);
  await expect.poll(() => img.evaluate((i) => i.complete && i.naturalWidth > 0)).toBe(true);
  // a link to another chapter stays in the app
  await page.goto('/#help');
  await page.locator('#manText a[href="#help/wizards.md"]').click();
  await expect(page.locator('#manToc a.on')).toHaveAttribute('data-chapter', 'wizards.md');
  // "?" outside a dialog -> Help tab at the heading
  await openTab(page, 'settings');
  await page.click('h2[data-help-at="devices"] .hlp');
  await page.click('#helpPop a.hman');
  await expect(page.locator('#helpPop')).toBeHidden();
  await expect(page.locator('#tab-help')).toHaveClass(/on/);
  await expect(page.locator('#man-devices')).toBeInViewport();
  // unknown chapter -> contents; raw HTML in a chapter would be shown as text (renderer.html)
  await page.goto('/#help/nope.md');
  await expect(page.locator('#manText h1')).toHaveText('SSA² user manual');
  expect(errors, 'no console errors').toEqual([]);
});

test('films: "Watch the video" plays the film in the Help tab; language is remembered; seeking; new window from a dialog', async ({ page }) => {
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await login(page);
  await openTab(page, 'settings');
  await page.click('h2[data-help-at="devices"] .hlp');
  await page.click('#helpPop a.hvid');
  await expect(page).toHaveURL(/#help\/videos\.md#video-new-device$/);
  const fig = page.locator('#man-video-new-device');
  await expect(fig).toBeInViewport();
  await expect(fig.locator('video')).toBeFocused();
  // the picture ends above the controls, so they never cover the subtitles
  expect(await fig.locator('video').evaluate((v) => v.clientHeight - v.clientWidth * 0.625)).toBeGreaterThan(55);
  const at = () => fig.locator('video').evaluate((v) => v.currentTime);
  await expect.poll(at, { timeout: 10000 }).toBeGreaterThan(0.3);
  // the other language: every film of the page, the running one goes on in it
  await fig.locator('[data-lang="de"]').click();
  await expect(fig.locator('video')).toHaveAttribute('src', '/manual/video/new-device.de.webm');
  await expect(page.locator('#man-video-first-start video')).toHaveAttribute('src', '/manual/video/first-start.de.webm');
  await expect.poll(at, { timeout: 10000 }).toBeGreaterThan(0.3);
  await fig.locator('video').evaluate((v) => { v.currentTime = 20; });
  await expect.poll(() => fig.locator('video').evaluate((v) => !v.seeking && v.currentTime >= 20 && v.readyState >= 2), { timeout: 10000 }).toBe(true);
  // starting another film stops this one
  await page.locator('#man-video-first-start video').evaluate((v) => v.play());
  await expect.poll(() => fig.locator('video').evaluate((v) => v.paused)).toBe(true);
  await page.goto('/#help/chains.md');
  await page.reload();
  await expect(page.locator('#manText .vid video').first()).toHaveAttribute('src', /\.de\.webm$/);
  await openTab(page, 'settings');
  await page.click('#devRows tr[data-device="antenna-switch"] button:has-text("Edit")');
  await page.locator('dialog[open] .hlp[data-help="device.heartbeat"]').click();
  await expect(page.locator('#helpPop a.hvid')).toHaveAttribute('target', '_blank');
  await page.keyboard.press('Escape');
  await page.click('dialog[open] button:has-text("Cancel")');
  expect(errors, 'no console errors').toEqual([]);
  // a film that does not load says so; the message goes when it plays
  await page.route('**/video/press-button.*.webm', (r) => r.abort());
  await page.goto('/#help/videos.md#video-press-button');
  const broken = page.locator('#man-video-press-button');
  await expect(broken.locator('.msg')).toContainText('could not be loaded');
  await page.unroute('**/video/press-button.*.webm');
  await broken.locator('[data-lang="en"]').click();
  await broken.locator('video').evaluate((v) => v.play());
  await expect(broken.locator('.msg')).toHaveCount(0);
  await page.evaluate(() => localStorage.removeItem('ssa.videoLang'));
});

test('device wizard: Test connection reads the bank count; "Use the plain form" keeps the answers', async ({ page }) => {
  await login(page);
  const dev = (await cfgOf(page)).devices[0];
  await openTab(page, 'settings');
  await page.click('#devAdd');
  await page.click('#devWizard [data-choice="real"]');
  await page.click('#devWizardNext');
  await page.fill('#wdName', 'Antenna switch');
  await page.click('#devWizardNext');
  await expect(page.locator('#devWizard .msg')).toHaveText('A device named Antenna switch exists already.');
  await page.fill('#wdName', 'Probe box');
  await page.click('#devWizardNext');
  await page.fill('#wdHost', '127.0.0.1');
  await page.fill('#wdPort', String(dev.port));
  await page.click('#wdTest');
  await expect(page.locator('#wdProbe')).toHaveText('OK: DC3 device with 2 bank(s). Banks set to 2.');
  await page.click('#devWizardNext');
  await expect(page.locator('#wdBanks')).toHaveValue('2');
  await page.click('#devWizard .wizplain');
  await expect(page.locator('#dName')).toHaveValue('Probe box');
  await expect(page.locator('#dHost')).toHaveValue('127.0.0.1');
  await expect(page.locator('#dPort')).toHaveValue(String(dev.port));
  await expect(page.locator('#dBanks')).toHaveValue('2');
  await page.click('dialog[open] button:has-text("Cancel")');
});

test('button wizard: amp on/off makes two buttons; antenna select -> editor -> guided check', async ({ page }) => {
  await login(page);
  await openTab(page, 'settings');
  await page.click('#btnAdd');
  await page.click('#chainWizard [data-choice="ampOnOff"]');
  await page.click('#chainWizardNext');
  await page.locator('#chainWizard label', { hasText: 'Has an "operate" relay' }).locator('input').check();
  await page.fill('#wcWarm', '2');
  await page.locator('#chainWizard label', { hasText: 'Power on only when a relay is on' }).locator('input').check();
  await page.click('#chainWizardNext');
  await page.click('#chainWizardNext');
  await expect(page.locator('#chainWizard .wizbody h3')).toHaveText(['Amp on', 'Amp off']);
  await expect(page.locator('#chainWizard button:has-text("Open in the editor")')).toBeHidden();
  await page.click('#chainWizardNext');
  await expect(page.locator('#btnRows tr[data-button="amp-on"]')).toBeVisible();
  await expect(page.locator('#btnRows tr[data-button="amp-off"]')).toBeVisible();

  await page.click('#btnAdd');
  await page.click('#chainWizard [data-choice="antennaSelect"]');
  await page.click('#chainWizardNext');
  await expect(page.locator('#wcTitle')).toHaveValue('Yagi');
  await page.click('#chainWizardNext');
  await page.click('#chainWizardNext');
  await page.click('#chainWizard button:has-text("Open in the editor")');
  await expect(page.locator('#eTitle')).toHaveValue('Yagi');
  await page.click('#eGuidedCheck');
  await expect(page.locator('#checkWizard [data-choice="flexBand"]')).toBeEnabled();
  await page.click('#checkWizard [data-choice="relay"]');
  await page.click('#checkWizardNext');
  await page.fill('#wkWait', '5');
  await page.click('#checkWizardNext');
  await expect(page.locator('#checkWizard .wsum')).toContainText('every 500 ms up to 5000 ms');
  await page.click('#checkWizardNext');
  await expect(page.locator('#eSteps > li')).toHaveCount(2);
  await page.click('#eSave');
  await expect(page.locator('#btnEditor')).toHaveCount(0);
  const yagi = (await cfgOf(page)).buttons.find((b) => b.id === 'yagi');
  expect(yagi.steps.map((s) => s.type)).toEqual(['dc3', 'sub']);
  expect(yagi.steps[1].checks[0]).toMatchObject({ mode: 'repeat', intervalMs: 500, timeoutMs: 5000 });
});

test('Flex rule form fills a band and its button', async ({ page }) => {
  await login(page);
  await openTab(page, 'listener');
  await page.click('#ruleAdd');
  await page.selectOption('#rBand', { label: '20 m' });
  await expect(page.locator('#rName')).toHaveValue('20 m');
  await expect(page.locator('#rMin')).toHaveValue('14');
  await expect(page.locator('#rMax')).toHaveValue('14.35');
  await expect(page.locator('#rButton')).toHaveValue('20-m');
  await page.click('dialog[open] button.p');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  const rules = (await cfgOf(page)).rules;
  expect(rules.map((r) => [r.name, r.minHz, r.maxHz, r.onButtonId])).toEqual([['20 m', 14000000, 14350000, '20-m']]);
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
  const cfg = { ...validConfig(), devices: [], flexRadios: [], loggers: [], rules: [], buttons: [], groups: [] };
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

test('restart button: asks, SSA² goes away and comes back, the login appears', async ({ page }) => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { createApp } = require('../src/app/App');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssa2-restart-'));
  let port = 0;
  let app = null;
  let again = null;
  // plays the supervisor: a new SSA² on the same data and port
  const start = async () => {
    app = await createApp({ dataDir: dir, log: () => {}, scanner: { scan: async () => [] }, restart: () => { again = app.close().then(start); } });
    port = await app.listen(port);
  };
  await start();
  try {
    const first = app;
    await page.request.post(`http://127.0.0.1:${port}/api/auth/setup`, { data: { name: 'admin', password: 'geheim123' } });
    await page.goto(`http://127.0.0.1:${port}/#settings`);
    await expect(page.locator('#tabs button[data-tab="settings"]')).toBeAttached();
    if (await page.locator('#firstStart').isVisible()) await page.keyboard.press('Escape');
    await page.locator('#restartCard .cfold').click();
    const dismissed = new Promise((res) => { page.once('dialog', (d) => d.dismiss().then(res)); });
    await page.click('#rstGo');
    await dismissed; // the page asks the server first: the dialog opens after the click
    await expect(page.locator('#rstGo')).toBeEnabled();
    expect(again).toBeNull();
    page.once('dialog', (d) => { expect(d.message()).toContain('log in again'); d.accept(); });
    await page.click('#rstGo');
    await expect(page.locator('#login')).toBeVisible({ timeout: 20000 });
    await again;
    expect(app).not.toBe(first);
  } finally {
    await again;
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
