'use strict';
// Phase 10: config audit log (who changed what): summaries, monthly files, API, every writer.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('../src/app/App');
const { describeConfigChange, AuditTrail } = require('../src/core/AuditTrail');
const { JsonlRunLog } = require('../src/adapters/JsonlRunLog');
const { validConfig, tempDir, fakeClock, client } = require('./fixtures');

test('describeConfigChange: added, removed, changed fields, renamed, order, settings; never values', () => {
  const a = validConfig();
  assert.deepStrictEqual(describeConfigChange(null, a), ['Configuration created']);
  assert.deepStrictEqual(describeConfigChange(a, structuredClone(a)), []);
  const b = structuredClone(a);
  b.devices[0].name = 'REMOTIUS 2';
  b.devices[0].port = 6000;
  b.devices.pop();
  b.devices.push({ ...a.devices[1], id: 'new', name: 'Amp' });
  b.buttons[0].steps.pop();
  b.groups.push({ id: 'g2', name: 'Amps', collapsed: false, buttonIds: [] });
  b.flexRadios[0].rules[0].maxHz = 14360000;
  b.settings.notifications.webhooks.push({ id: 'h', name: 'x', url: 'https://secret.example/hook', enabled: true, events: [] });
  b.settings.updateCheck = false;
  const lines = describeConfigChange(a, b);
  assert.deepStrictEqual(lines, [
    'Device "REMOTIUS 2" (was "REMOTIUS") changed: name, port',
    'Device "Amp" added',
    'Device "WT32" removed',
    'Flex radio "FLEX-6600" changed: rules',
    'Button "20 m" changed: steps',
    'Group "Amps" added',
    'Settings changed: updateCheck, notifications',
  ]);
  assert.ok(!lines.join(' ').includes('secret.example'), 'no values');
  const c = structuredClone(a);
  c.devices.reverse();
  assert.deepStrictEqual(describeConfigChange(a, c), ['Device order changed']);
});

test('AuditTrail: one entry per change, long lists cut at 30 lines, log errors never throw', async () => {
  const entries = [];
  const clock = fakeClock(Date.parse('2026-12-15T10:00:00Z'));
  const trail = new AuditTrail({ log: { append: async (e) => { entries.push(e); } }, clock });
  const a = validConfig();
  const b = structuredClone(a);
  for (let i = 0; i < 40; i++) b.groups.push({ id: `g${i}`, name: `G${i}`, collapsed: false, buttonIds: [] });
  await trail.configChanged(a, b, { user: 'admin' });
  await trail.configChanged(a, structuredClone(a), { user: 'admin' }); // nothing changed: no entry
  assert.strictEqual(entries.length, 1);
  assert.deepStrictEqual({ ...entries[0], lines: entries[0].lines.length }, { t: '2026-12-15T10:00:00.000Z', user: 'admin', action: 'config', text: '40 changes', lines: 31 });
  assert.strictEqual(entries[0].lines[30], '… and 10 more');
  const errors = [];
  const broken = new AuditTrail({ log: { append: async () => { throw new Error('disk full'); } }, clock, onLogError: (e) => errors.push(e.message) });
  await broken.record({ user: 'x', action: 'users', text: 't' });
  assert.deepStrictEqual(errors, ['disk full']);
});

test('JsonlRunLog month mode: YYYY-MM.jsonl, keeps 12 months, refuses other keys', async (t) => {
  const dir = tempDir(t);
  const clock = fakeClock(Date.parse('2025-01-15T12:00:00Z'));
  const log = new JsonlRunLog(dir, { period: 'month', keepDays: 12, clock });
  for (let m = 0; m < 14; m++) {
    await log.append({ m });
    clock.advance(31 * 24 * 3600 * 1000);
  }
  const months = await log.days();
  assert.strictEqual(months.length, 12);
  assert.match(months[0], /^\d{4}-\d{2}$/);
  assert.strictEqual((await log.read(months[0]))[0].m, 13);
  await assert.rejects(log.read('2025-01-01'), /YYYY-MM/);
  assert.throws(() => new JsonlRunLog(dir, { period: 'year' }), /unknown log period/);
  assert.ok(fs.readdirSync(dir).every((f) => /^\d{4}-\d{2}\.jsonl$/.test(f)));
});

test('audit API: config, users, tokens, restore are recorded with the user; admin only', async (t) => {
  const dir = tempDir(t);
  const app = await createApp({ dataDir: dir, log: () => {} });
  t.after(() => app.close());
  const base = `http://127.0.0.1:${await app.listen(0)}`;
  const admin = client(base);
  await admin.call('POST', '/api/auth/setup', { name: 'admin', password: 'geheim123' });
  const cfg = (await admin.call('GET', '/api/config')).data;
  assert.strictEqual((await admin.call('PUT', '/api/config', { revision: cfg.revision, config: validConfig() })).status, 200);
  await admin.call('POST', '/api/users', { name: 'op', password: 'bediener1', role: 'operator' });
  await admin.call('PUT', '/api/users/op', { role: 'admin' });
  await admin.call('PUT', '/api/users/op', { role: 'operator', password: 'bediener2' });
  const tok = (await admin.call('POST', '/api/tokens', { name: 'Deck', enabled: true, validFrom: null, validUntil: null, windows: [] })).data;
  await admin.call('PUT', `/api/tokens/${tok.id}`, { enabled: false, regenerate: true });
  await admin.call('DELETE', `/api/tokens/${tok.id}`);
  const op = client(base);
  await op.call('POST', '/api/auth/login', { name: 'op', password: 'bediener2' });
  await op.call('PUT', '/api/flex/flex/rules', { enabled: false });
  assert.strictEqual((await op.call('GET', '/api/audit')).status, 403);
  const backup = (await admin.call('GET', '/api/backup')).data;
  await admin.call('DELETE', '/api/users/op');
  await admin.call('PUT', '/api/flex/flex/rules', { enabled: true }); // differs from the backup
  assert.strictEqual((await admin.call('POST', '/api/backup/restore', { backup })).status, 200);
  await app.audit.log.queue;

  const again = client(base);
  await again.call('POST', '/api/auth/login', { name: 'admin', password: 'geheim123' });
  const { months } = (await again.call('GET', '/api/audit')).data;
  assert.strictEqual(months.length, 1);
  const { entries } = (await again.call('GET', `/api/audit/${months[0]}`)).data;
  const rows = entries.map((e) => `${e.user} ${e.action}: ${e.text}`);
  assert.deepStrictEqual(rows.slice(0, 11), [
    'admin users: First admin "admin" created',
    'admin config: 5 changes',
    'admin users: User "op" added (operator)',
    'admin users: User "op": role admin',
    'admin users: User "op": role operator',
    'admin users: User "op": password changed',
    'admin tokens: API token "Deck" added',
    'admin tokens: API token "Deck" changed: switched off, new token text',
    'admin tokens: API token "Deck" removed',
    'op flex-rules: Flex radio "FLEX-6600" changed: rulesEnabled',
    'admin users: User "op" removed',
  ]);
  assert.ok(entries[1].lines.includes('Button "20 m" added'));
  const restore = entries.filter((e) => e.action === 'restore');
  assert.strictEqual(restore.length, 2, 'config summary + restore entry');
  assert.ok(restore.some((e) => /Backup restore: backup of .* restored .*previous state in backups\/pre-restore-/.test(e.text)));
  assert.ok(restore.some((e) => e.text === 'Flex radio "FLEX-6600" changed: rulesEnabled'));
  assert.strictEqual((await again.call('GET', '/api/audit/2026-1')).status, 400);
  assert.ok(fs.existsSync(path.join(dir, 'audit', `${months[0]}.jsonl`)));
});
