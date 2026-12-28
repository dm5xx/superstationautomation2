'use strict';
// "Restart SSA²" (Settings): refusals, the API, and the real process with its exit code for systemd / Docker.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { RestartService } = require('../src/core/system/RestartService');
const { appHarness } = require('./harness');
const { tempDir, client } = require('./fixtures');

function service(over = {}) {
  const calls = [];
  return {
    calls,
    s: new RestartService({
      restart: () => calls.push('restart'), installer: { running: false }, engine: { busy: 0, queued: 0 }, guard: { state: () => 'idle' },
      radios: { info: () => null }, config: { get: () => ({ devices: [{ id: 'd', name: 'Ant' }], flexRadios: [{ id: 'r', name: 'Flex' }] }) }, ...over,
    }),
  };
}

test('restart: only on a quiet station, once, and only where something starts SSA² again', () => {
  const ok = service();
  ok.s.accept();
  assert.deepStrictEqual(ok.calls, [], 'the browser gets its answer first');
  assert.throws(() => ok.s.accept(), /already restarting/);
  ok.s.go();
  assert.deepStrictEqual(ok.calls, ['restart']);
  for (const [over, re] of [
    [{ restart: null }, /cannot restart itself/],
    [{ installer: { running: true } }, /update is being installed/],
    [{ engine: { busy: 1, queued: 0 } }, /chain is running or waiting\. Restart when it has ended/],
    [{ engine: { busy: 0, queued: 1 } }, /chain is running/],
    [{ guard: { state: () => 'tx' } }, /Ant transmits\. Restart after TX/],
    [{ guard: { state: () => 'hold' } }, /Ant transmits/],
    [{ radios: { info: () => ({ transmitting: true }) } }, /Flex transmits/],
  ]) {
    const x = service(over);
    assert.throws(() => x.s.accept(), (e) => e.status === 409 && re.test(e.message));
    assert.strictEqual(x.s.accepted, false, 'can be tried again');
  }
});

test('restart over the API: refused while a chain runs, answered before the restart, in the audit log', async (t) => {
  let restarts = 0;
  const { app, admin } = await appHarness(t, { restart: () => { restarts++; } });
  assert.deepStrictEqual((await admin.call('GET', '/api/restart')).data, { available: true });
  Object.defineProperty(app.engine, 'busy', { value: 1, configurable: true });
  assert.strictEqual((await admin.call('POST', '/api/restart')).status, 409);
  assert.strictEqual(restarts, 0);
  delete app.engine.busy;
  const r = await admin.call('POST', '/api/restart');
  assert.deepStrictEqual([r.status, r.data], [202, { restarting: true }]);
  for (let i = 0; i < 100 && !restarts; i++) await new Promise((res) => { setTimeout(res, 20); });
  assert.strictEqual(restarts, 1);
  const { months } = (await admin.call('GET', '/api/audit')).data;
  const audit = JSON.stringify((await admin.call('GET', `/api/audit/${months[0]}`)).data);
  assert.match(audit, /SSA² restarted/);
});

test('restart: without a supervisor the API says so', async (t) => {
  const { admin } = await appHarness(t);
  assert.deepStrictEqual((await admin.call('GET', '/api/restart')).data, { available: false });
  assert.strictEqual((await admin.call('POST', '/api/restart')).status, 409);
});

test('restart: the real process ends with code 75, so systemd (on-failure) and Docker start it again', async (t) => {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], {
    env: { ...process.env, SSA_DATA_DIR: tempDir(t), PORT: '0', SSA_HOST: '127.0.0.1', SSA_RELEASE_URL: 'off', SSA_RESTART: '1', SSA_SELF_UPDATE: '', SSA_DOCKER: '' },
  });
  t.after(() => child.kill());
  let out = '';
  const exited = new Promise((resolve) => { child.on('exit', resolve); });
  const base = await new Promise((resolve, reject) => {
    child.stderr.on('data', (d) => { out += d; });
    child.stdout.on('data', (d) => { out += d; const m = /(http:\/\/127\.0\.0\.1:\d+)/.exec(out); if (m) resolve(m[1]); });
    exited.then(() => reject(new Error(`ended early: ${out}`)));
  });
  const admin = client(base);
  await admin.call('POST', '/api/auth/setup', { name: 'admin', password: 'geheim123' });
  assert.strictEqual((await admin.call('POST', '/api/restart')).status, 202);
  assert.strictEqual(await exited, 75, out);
});
