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
