'use strict';
// Phase 6: where the server listens (Settings > Network, SSA_HOST / PORT), release script helpers.
const test = require('node:test');
const assert = require('node:assert');
const { createApp } = require('../src/app/App');
const { resolveListen, networkState } = require('../src/core/NetworkSettings');
const { ConfigValidator } = require('../src/core/model/ConfigValidator');
const fs = require('node:fs');
const path = require('node:path');
const { rotateLog, MAX_LOG_BYTES } = require('../src/adapters/TextLog');
const { nextVersion } = require('../tools/release');
const { validConfig, tempDir, client } = require('./fixtures');

function freePort() {
  return new Promise((resolve) => {
    const srv = require('node:net').createServer().listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

test('resolveListen: defaults local:3000, LAN checkbox -> 0.0.0.0, environment wins', () => {
  assert.deepStrictEqual(resolveListen(undefined), { host: '127.0.0.1', port: 3000, fixed: { host: false, port: false } });
  assert.deepStrictEqual(resolveListen({ network: { lan: true, port: 8080 } }), { host: '0.0.0.0', port: 8080, fixed: { host: false, port: false } });
  assert.deepStrictEqual(resolveListen({ network: { lan: false, port: 8080 } }, { SSA_HOST: '0.0.0.0', PORT: '3001' }),
    { host: '0.0.0.0', port: 3001, fixed: { host: true, port: true } });
  assert.strictEqual(resolveListen({ network: { lan: true, port: 80 } }, { PORT: 'x' }).port, 80, 'invalid PORT ignored');
});

test('networkState: restart needed when the stored settings differ from the address in use', () => {
  const active = { host: '127.0.0.1', port: 3000, requestedPort: 3000, env: {} };
  assert.strictEqual(networkState({ network: { lan: false, port: 3000 } }, active).restartNeeded, false);
  assert.strictEqual(networkState({ network: { lan: true, port: 3000 } }, active).restartNeeded, true);
  assert.strictEqual(networkState({ network: { lan: false, port: 3001 } }, active).restartNeeded, true);
  const docker = { host: '0.0.0.0', port: 3000, requestedPort: 3000, env: { SSA_HOST: '0.0.0.0' } };
  const s = networkState({ network: { lan: false, port: 3000 } }, docker);
  assert.strictEqual(s.restartNeeded, false, 'environment fixes the host');
  assert.deepStrictEqual(s.fixed, { host: true, port: false });
});

test('config: settings.network is optional; lan bool, port 1-65535', () => {
  const v = new ConfigValidator();
  const cfg = validConfig();
  assert.deepStrictEqual(v.validate(cfg), []);
  cfg.settings.network = { lan: true, port: 8080 };
  assert.deepStrictEqual(v.validate(cfg), []);
  cfg.settings.network = { lan: 'yes', port: 70000 };
  assert.deepStrictEqual(v.validate(cfg).map((i) => i.path).sort(), ['settings.network.lan', 'settings.network.port']);
});

test('app.start listens per settings; GET /api/network (admin) shows stored vs. in use', async (t) => {
  const app = await createApp({ dataDir: tempDir(t), log: () => {} });
  t.after(() => app.close());
  const free = await freePort();
  await app.config.save({ ...app.config.get(), settings: { ...app.config.get().settings, updateCheck: false, network: { lan: false, port: free } } }, app.config.revision);
  const { host, port } = await app.start({ SSA_HOST: '127.0.0.1' });
  assert.deepStrictEqual({ host, port }, { host: '127.0.0.1', port: free });
  const base = `http://127.0.0.1:${port}`;
  const admin = client(base);
  await admin.call('POST', '/api/auth/setup', { name: 'admin', password: 'geheim123' });
  let r = await admin.call('GET', '/api/network');
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.data, { lan: false, port: free, active: { host: '127.0.0.1', port }, fixed: { host: true, port: false }, restartNeeded: false });
  const cfg = (await admin.call('GET', '/api/config')).data;
  cfg.config.settings.network = { lan: true, port: free + 1 };
  assert.strictEqual((await admin.call('PUT', '/api/config', cfg)).status, 200);
  r = await admin.call('GET', '/api/network');
  assert.strictEqual(r.data.restartNeeded, true, 'port changed');
  assert.strictEqual(r.data.lan, true);
  await admin.call('POST', '/api/users', { name: 'op', password: 'bediener1', role: 'operator' });
  const op = client(base);
  await op.call('POST', '/api/auth/login', { name: 'op', password: 'bediener1' });
  assert.strictEqual((await op.call('GET', '/api/network')).status, 403);
});

test('release: next version for patch / minor / major, anything else refused', () => {
  assert.strictEqual(nextVersion('0.1.0', 'patch'), '0.1.1');
  assert.strictEqual(nextVersion('0.1.9', 'minor'), '0.2.0');
  assert.strictEqual(nextVersion('1.4.2', 'major'), '2.0.0');
  assert.throws(() => nextVersion('0.1.0', 'huge'), /patch, minor or major/);
});

test('coverage gate: lcov parsed per layer, below the minimum fails', () => {
  const { parseLcov, evaluate } = require('../tools/coverage-gate');
  const lcov = [
    'TN:', 'SF:src\\core\\A.js', 'LF:100', 'LH:95', 'BRF:20', 'BRH:16', 'end_of_record',
    'SF:src/adapters/B.js', 'LF:10', 'LH:7', 'BRF:0', 'BRH:0', 'end_of_record',
    'SF:tools/x.js', 'LF:10', 'LH:0', 'end_of_record',
  ].join('\r\n');
  const files = parseLcov(lcov);
  assert.equal(files.length, 3);
  const r = Object.fromEntries(evaluate(files).map((x) => [x.layer, x]));
  assert.equal(r.core.lines, 95);
  assert.equal(r.core.branches, 80);
  assert.equal(r.core.ok, false, 'branches 80 < 85');
  assert.equal(r.adapters.ok, false, 'lines 70 < 80');
  assert.equal(r.server.files, 0);
  assert.equal(r.server.ok, true, 'without a source list a layer without files passes');
  // with the source list: a file no test loaded, an empty layer, a weak single file fail
  const sources = { core: ['src/core/A.js', 'src/core/Untested.js'], adapters: ['src/adapters/B.js'], server: ['src/server/S.js'], app: [] };
  const s = Object.fromEntries(evaluate(files, undefined, { sources }).map((x) => [x.layer, x]));
  assert.deepStrictEqual(s.core.missing, ['src/core/Untested.js']);
  assert.equal(s.server.ok, false, 'a layer with sources but no covered file fails');
  assert.equal(s.app.ok, true);
  const weak = parseLcov(['SF:src/app/W.js', 'LF:100', 'LH:50', 'end_of_record', 'SF:src/app/Big.js', 'LF:1000', 'LH:1000', 'end_of_record'].join('\n'));
  const w = evaluate(weak, [{ layer: 'app', lines: 80 }])[0];
  assert.equal(w.lines > 95, true);
  assert.deepStrictEqual([w.ok, w.weak], [false, ['src/app/W.js 50%']], 'a weak file cannot hide in a good layer');
  const { sourcesOf } = require('../tools/coverage-gate');
  assert.ok(sourcesOf(require('node:path').join(__dirname, '..')).core.includes('src/core/ConfigService.js'));
});

test('log of the desktop app: a file above the limit becomes ssa.log.1 at the start (replacing the one before), smaller ones stay', (t) => {
  const file = path.join(tempDir(t), 'ssa.log');
  const names = () => fs.readdirSync(path.dirname(file)).sort();
  assert.strictEqual(MAX_LOG_BYTES, 5 * 1024 * 1024);
  assert.strictEqual(rotateLog(file, 100), false, 'no log yet');
  fs.writeFileSync(file, 'a'.repeat(100));
  assert.strictEqual(rotateLog(file, 100), false, 'at the limit');
  assert.deepStrictEqual(names(), ['ssa.log']);
  fs.appendFileSync(file, 'b');
  assert.strictEqual(rotateLog(file, 100), true);
  assert.deepStrictEqual(names(), ['ssa.log.1']);
  fs.writeFileSync(file, 'c'.repeat(200));
  assert.strictEqual(rotateLog(file, 100), true);
  assert.deepStrictEqual(names(), ['ssa.log.1']);
  assert.strictEqual(fs.readFileSync(`${file}.1`, 'utf8'), 'c'.repeat(200), 'the older part is replaced');
  fs.writeFileSync(file, 'd'.repeat(200));
  fs.rmSync(`${file}.1`);
  fs.mkdirSync(path.join(`${file}.1`, 'x'), { recursive: true }); // the old part cannot be replaced: logging goes on in the big file
  assert.strictEqual(rotateLog(file, 100), false);
  assert.strictEqual(fs.statSync(file).size, 200);
});
