'use strict';
// Update of a Linux server: signed package, download + hand-over (UpdateInstaller, UpdateInbox), root helper.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createApp } = require('../src/app/App');
const { UpdateInstaller } = require('../src/core/update/UpdateInstaller');
const { UpdateInbox } = require('../src/adapters/UpdateInbox');
const { sign, verify, parsePackage, PUBLIC_KEY } = require('../src/core/update/UpdatePackage');
const { applyUpdate, SAVE, RESTORE } = require('../deploy/linux/apply-update');
const { LINUX_PATHS, describe, page } = require('../tools/publish-web');
const { tempDir, client, validConfig } = require('./fixtures');

const pair = crypto.generateKeyPairSync('ed25519');
const KEY = pair.privateKey.export({ type: 'pkcs8', format: 'pem' });
const PUB = pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const signed = (version, content) => { const sha256 = sha(content); return { version, sha256, signature: sign(version, sha256, KEY) }; };

test('update package: the signature binds version and content to the key', () => {
  const s = signed('1.2.3', 'x');
  verify(s, PUB);
  assert.throws(() => verify({ ...s, version: '1.2.4' }, PUB), /signature is not valid/);
  assert.throws(() => verify({ ...s, sha256: sha('y') }, PUB), /signature is not valid/);
  assert.throws(() => verify(s, PUBLIC_KEY), /signature is not valid/, 'another key');
  assert.throws(() => verify({ ...s, version: '../1' }, PUB), /bad version/);
  assert.throws(() => verify({ ...s, signature: 'x' }, PUB), /bad description/);
  const ok = { file: 'ssa2-1.2.3-linux.tar.gz', size: 1, sha256: s.sha256, signature: s.signature };
  assert.deepStrictEqual(parsePackage({ ...ok, extra: 1 }), ok);
  for (const bad of [null, 'x', { ...ok, file: '../a.tar.gz' }, { ...ok, file: 'https://x/a.tar.gz' }, { ...ok, size: 0 }, { ...ok, size: 1e12 }, { ...ok, sha256: 'A' }, { ...ok, signature: '' }]) {
    assert.strictEqual(parsePackage(bad), null);
  }
});

test('web folder: the description names both packages; a package holds program files only', () => {
  const s = signed('1.2.3', 'x');
  const d = describe('1.2.3', { size: 1, ...s }, 'now');
  assert.strictEqual(d.tag_name, 'v1.2.3');
  assert.ok(parsePackage(d.linux));
  assert.match(page('1.2.3'), /SSA2-Setup-1\.2\.3\.exe/);
  const tracked = spawnSync('git', ['ls-files', ...LINUX_PATHS], { cwd: path.join(__dirname, '..'), encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
  assert.ok(tracked.length > 50);
  assert.deepStrictEqual(tracked.filter((f) => f.endsWith('.json')).sort(), ['package-lock.json', 'package.json', 'src/streamdeck/manifest.json'], 'no station data (JSON) in a package; the manifest belongs to the StreamDeck plugin');
});

function installer(over = {}) {
  const calls = [];
  const s = signed('0.2.0', 'pkg');
  const updates = { url: 'https://x.example/ssa2/latest.json', package: { file: 'p.tar.gz', size: 3, ...s }, check: async () => ({ latest: '0.2.0', newer: true, error: null }) };
  const inbox = { download: async (url, max) => { calls.push(['download', url, max]); return { size: 3, sha256: s.sha256 }; }, request: async (r) => { calls.push(['request', r]); } };
  const deps = {
    inbox, updates, engine: { busy: false, queued: 0 }, guard: { state: () => 'idle' }, radios: { info: () => ({ transmitting: false }) },
    config: { get: () => ({ devices: [{ id: 'd', name: 'Ant' }], flexRadios: [{ id: 'r', name: 'Flex' }] }) }, publicKey: PUB, ...over,
  };
  return { i: new UpdateInstaller(deps), calls, deps, s };
}

test('installer: hands a verified package over; refuses while busy, on TX, without a newer or genuine package', async () => {
  const a = installer();
  assert.deepStrictEqual(await a.i.install(), { version: '0.2.0' });
  assert.deepStrictEqual(a.calls, [['download', 'https://x.example/ssa2/p.tar.gz', 3], ['request', a.s]]);
  const refused = async (over, re) => {
    const x = installer(over);
    await assert.rejects(x.i.install(), re);
    assert.ok(!x.calls.some(([k]) => k === 'request'), 'nothing handed over');
    assert.strictEqual(x.i.running, false);
  };
  await refused({ inbox: null }, /cannot update itself/);
  await refused({ engine: { busy: true, queued: 0 } }, /chain is running/);
  await refused({ engine: { busy: false, queued: 1 } }, /chain is running/);
  await refused({ guard: { state: () => 'tx' } }, /Ant transmits/);
  await refused({ radios: { info: () => ({ transmitting: true }) } }, /Flex transmits/);
  const up = a.deps.updates;
  await refused({ updates: { ...up, check: async () => ({ error: 'update check: HTTP 500' }) } }, /HTTP 500/);
  await refused({ updates: { ...up, check: async () => ({ newer: false }) } }, /up to date/);
  await refused({ updates: { ...up, package: null } }, /no Linux package/);
  await refused({ publicKey: PUBLIC_KEY }, /signature is not valid/);
  await refused({ inbox: { ...a.deps.inbox, download: async () => ({ size: 3, sha256: sha('evil') }) } }, /damaged/);
  const slow = installer({ inbox: { download: () => new Promise(() => {}), request: async () => {} } });
  slow.i.install();
  await assert.rejects(slow.i.install(), /already being installed/);
});

test('install over the API: admin only, package downloaded, request left for the helper, last result shown', async (t) => {
  const content = crypto.randomBytes(5000);
  const s = signed('9.0.0', content);
  let served = content;
  const web = http.createServer((req, res) => {
    if (req.url === '/ssa2/latest.json') res.end(JSON.stringify({ tag_name: 'v9.0.0', html_url: 'https://x.example/', linux: { file: 'p.tar.gz', size: content.length, ...s } }));
    else if (req.url === '/ssa2/p.tar.gz') res.end(served);
    else { res.statusCode = 404; res.end(); }
  });
  await new Promise((r) => { web.listen(0, '127.0.0.1', r); });
  t.after(() => web.close());
  const dir = tempDir(t);
  const inbox = path.join(dir, 'update');
  fs.mkdirSync(inbox);
  fs.writeFileSync(path.join(inbox, 'result.json'), JSON.stringify({ version: '0.1.0', ok: false, message: 'went back', at: 'x' }));
  const app = await createApp({ dataDir: dir, log: () => {}, releaseUrl: `http://127.0.0.1:${web.address().port}/ssa2/latest.json`, selfUpdate: true, updateKey: PUB });
  t.after(() => app.close());
  const base = `http://127.0.0.1:${await app.listen(0)}`;
  const admin = client(base);
  await admin.call('POST', '/api/auth/setup', { name: 'admin', password: 'geheim123' });
  await admin.call('POST', '/api/users', { name: 'op', password: 'bediener1', role: 'operator' });
  const op = client(base);
  await op.call('POST', '/api/auth/login', { name: 'op', password: 'bediener1' });
  assert.strictEqual((await op.call('POST', '/api/update/install')).status, 403);
  const st = (await admin.call('POST', '/api/update/check')).data;
  assert.deepStrictEqual([st.newer, st.canInstall, st.lastInstall.message], [true, true, 'went back']);
  served = Buffer.concat([content, content]);
  assert.notStrictEqual((await admin.call('POST', '/api/update/install')).status, 202, 'larger than announced');
  assert.ok(!fs.existsSync(path.join(inbox, 'request.json')));
  served = content;
  const r = await admin.call('POST', '/api/update/install');
  assert.deepStrictEqual([r.status, r.data], [202, { version: '9.0.0' }]);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(inbox, 'request.json'))), s);
  assert.deepStrictEqual(fs.readFileSync(path.join(inbox, 'package.tar.gz')), content);
  assert.strictEqual(new UpdateInbox(inbox).result(), null, 'the old result is gone');
});

/** /opt + /var/lib in a temp folder; systemctl, tar and runuser are played. */
function machine(t, { starts = () => true, onStop = () => {}, restoreFails = false } = {}) {
  const root = tempDir(t);
  const appDir = path.join(root, 'opt', 'app');
  const dataDir = path.join(root, 'data');
  const inbox = path.join(dataDir, 'update');
  fs.mkdirSync(appDir, { recursive: true });
  fs.mkdirSync(inbox, { recursive: true });
  const put = (dir, v) => fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: v }));
  const cfg = path.join(dataDir, 'config.json');
  put(appDir, '0.1.2');
  fs.writeFileSync(cfg, JSON.stringify(validConfig()));
  const original = fs.readFileSync(cfg, 'utf8');
  const events = [];
  let running = '0.1.2';
  const version = () => JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8')).version;
  const ops = {
    stop: () => { events.push('stop'); running = null; onStop(events.filter((e) => e === 'stop').length); },
    start: () => {
      events.push(`start ${version()}`);
      running = starts(version()) ? version() : null;
      if (version() !== '0.1.2') fs.writeFileSync(cfg, '{"schemaVersion":99}'); // the new version migrated the data
    },
    asUser: (script, [dir], input) => {
      const keep = path.join(dataDir, 'update', 'keep.json');
      if (script === SAVE) fs.copyFileSync(cfg, keep);
      else if (script === RESTORE) {
        if (restoreFails) throw new Error('No space left on device');
        fs.copyFileSync(keep, cfg);
      } else if (input !== undefined) {
        if (script.includes('rm -rf keep')) fs.rmSync(keep, { force: true });
        fs.writeFileSync(path.join(dir, 'result.json'), input);
      }
      else fs.rmSync(path.join(dir, 'request.json'), { force: true });
    },
    unpack: (file, dir) => put(dir, fs.readFileSync(file, 'utf8')), // the "package" is just its version text
    version: async () => running,
    sleep: async () => {},
  };
  const request = (r, pkg) => {
    fs.writeFileSync(path.join(inbox, 'request.json'), typeof r === 'string' ? r : JSON.stringify(r));
    fs.writeFileSync(path.join(inbox, 'package.tar.gz'), pkg);
  };
  const go = () => applyUpdate({ appDir, dataDir, ops, publicKey: PUB, waitS: 3, log: () => {} });
  return { appDir, dataDir, inbox, cfg, original, events, request, go, version, left: () => fs.readdirSync(path.dirname(appDir)) };
}

test('helper: swaps the program, leaves no copies, reports the result', async (t) => {
  const m = machine(t);
  m.request(signed('0.2.0', '0.2.0'), '0.2.0');
  assert.deepStrictEqual(await m.go(), { version: '0.2.0', ok: true, message: 'Updated from 0.1.2 to 0.2.0.' });
  assert.strictEqual(m.version(), '0.2.0');
  assert.deepStrictEqual(m.events, ['stop', 'start 0.2.0']);
  assert.deepStrictEqual(m.left(), ['app']);
  assert.strictEqual(new UpdateInbox(m.inbox).result().ok, true);
  assert.ok(!fs.existsSync(path.join(m.inbox, 'request.json')));
});

test('helper: a version that does not start is taken back together with the JSON data', async (t) => {
  const m = machine(t, { starts: (v) => v === '0.1.2' });
  m.request(signed('0.2.0', '0.2.0'), '0.2.0');
  const r = await m.go();
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.message, 'version 0.2.0 did not start; version 0.1.2 was started again');
  assert.ok(!fs.existsSync(path.join(m.inbox, 'keep.json')), 'the saved data are not needed any more');
  assert.strictEqual(m.version(), '0.1.2');
  assert.strictEqual(fs.readFileSync(m.cfg, 'utf8'), m.original);
  assert.deepStrictEqual(m.events, ['stop', 'start 0.2.0', 'stop', 'start 0.1.2']);
  assert.deepStrictEqual(m.left(), ['app']);
});

test('helper: when the old program cannot be put back, nothing is started and the result says where it lies', async (t) => {
  let work = null;
  const m = machine(t, {
    starts: (v) => v === '0.1.2',
    onStop: (n) => { // the stop of the way back: the failed version cannot be moved aside (its place is taken)
      if (n !== 2) return;
      work = path.join(path.dirname(m.appDir), m.left().find((f) => f.startsWith('.update-')));
      fs.mkdirSync(path.join(work, 'failed', 'x'), { recursive: true });
    },
  });
  m.request(signed('0.2.0', '0.2.0'), '0.2.0');
  const r = await m.go();
  const old = path.join(work, 'old');
  assert.strictEqual(r.ok, false);
  assert.match(r.message, /0\.2\.0 did not start; going back to 0\.1\.2 failed \(.+\)\. SSA² is stopped; the old program/);
  // the failed version still lies in the program folder: moving the old one "to" it would only put it inside
  assert.ok(r.message.includes(`the old program is in ${old}: move ${m.appDir} away first, then move ${old} to ${m.appDir} and start the service`), r.message);
  assert.strictEqual(m.version(), '0.2.0');
  assert.deepStrictEqual(m.events, ['stop', 'start 0.2.0', 'stop'], 'no start: the old program is not in its place');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(old, 'package.json'), 'utf8')).version, '0.1.2', 'the old program is kept');
  assert.strictEqual(fs.readFileSync(m.cfg, 'utf8'), m.original, 'the JSON data fit the old program again');
  assert.deepStrictEqual(new UpdateInbox(m.inbox).result().message, r.message);
});

test('helper: JSON data that cannot be put back stay in update/keep and the result says so', async (t) => {
  const m = machine(t, { starts: (v) => v === '0.1.2', restoreFails: true });
  m.request(signed('0.2.0', '0.2.0'), '0.2.0');
  const r = await m.go();
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.message, `version 0.2.0 did not start; version 0.1.2 was started again; the JSON data of before the update could not be put back (No space left on device): they are kept in ${path.join(m.inbox, 'keep')}`);
  assert.deepStrictEqual(m.events, ['stop', 'start 0.2.0', 'stop', 'start 0.1.2']);
  assert.strictEqual(fs.readFileSync(path.join(m.inbox, 'keep.json'), 'utf8'), m.original, 'the only saved copy is kept');
  assert.strictEqual(new UpdateInbox(m.inbox).result().message, r.message);
});

test('helper: the result stays true when the failed version cannot be stopped or the old one cannot be started', async (t) => {
  const a = machine(t, { starts: (v) => v === '0.1.2', onStop: (n) => { if (n === 2) throw new Error('stop timed out'); } });
  a.request(signed('0.2.0', '0.2.0'), '0.2.0');
  const ra = await a.go();
  assert.strictEqual(ra.message, 'version 0.2.0 did not start; the failed version could not be stopped (stop timed out); version 0.1.2 was started again');
  assert.strictEqual(a.version(), '0.1.2');
  assert.strictEqual(fs.readFileSync(a.cfg, 'utf8'), a.original);

  const b = machine(t, { starts: (v) => { if (v === '0.1.2') throw new Error('unit is masked'); return false; } });
  b.request(signed('0.2.0', '0.2.0'), '0.2.0');
  const rb = await b.go();
  assert.strictEqual(rb.ok, false);
  assert.strictEqual(rb.message, `version 0.2.0 did not start; version 0.1.2 is back in ${b.appDir} but could not be started (unit is masked)`);
  assert.strictEqual(b.version(), '0.1.2');
  assert.strictEqual(fs.readFileSync(b.cfg, 'utf8'), b.original);
  assert.deepStrictEqual(b.left(), ['app']);
  assert.strictEqual(new UpdateInbox(b.inbox).result().message, rb.message);
});

test('helper: refuses forged, swapped, older, mislabelled and broken requests without stopping SSA²', async (t) => {
  for (const [req, pkg, re] of [
    [{ ...signed('0.2.0', '0.2.0'), version: '0.3.0' }, '0.2.0', /signature is not valid/],
    [signed('0.2.0', '0.2.0'), 'evil', /does not match its signature/],
    [signed('0.1.2', '0.1.2'), '0.1.2', /not newer/],
    [signed('0.1.1', '0.1.1'), '0.1.1', /not newer/],
    [signed('0.2.0', '0.1.0'), '0.1.0', /another version/],
    ['{broken', 'x', /JSON/],
  ]) {
    const m = machine(t);
    m.request(req, pkg);
    const r = await m.go();
    assert.strictEqual(r.ok, false);
    assert.match(r.message, re);
    assert.deepStrictEqual([m.events, m.version(), m.left()], [[], '0.1.2', ['app']]);
    assert.ok(!fs.existsSync(path.join(m.inbox, 'request.json')), 'does not run again and again');
  }
});

const sh = spawnSync('sh', ['-c', 'exit 0']).status === 0;
test('helper: the real shell commands keep and bring back JSON files and snapshots', { skip: sh ? false : 'no sh here' }, (t) => {
  const dir = tempDir(t).replace(/\\/g, '/');
  fs.mkdirSync(`${dir}/snapshots`);
  fs.mkdirSync(`${dir}/log`);
  fs.writeFileSync(`${dir}/config.json`, 'old');
  fs.writeFileSync(`${dir}/snapshots/a b.json`, 'snap');
  fs.writeFileSync(`${dir}/log/x.jsonl`, '1');
  const run = (s) => assert.strictEqual(spawnSync('sh', ['-c', s, 'sh', dir], { encoding: 'utf8' }).status, 0);
  run(SAVE);
  fs.writeFileSync(`${dir}/config.json`, 'new');
  fs.rmSync(`${dir}/snapshots/a b.json`);
  fs.writeFileSync(`${dir}/log/x.jsonl`, '2');
  run(RESTORE);
  assert.deepStrictEqual(fs.readdirSync(dir).filter((f) => f.startsWith('.')), [], 'no temporary copy left');
  assert.strictEqual(fs.readFileSync(`${dir}/config.json`, 'utf8'), 'old');
  assert.strictEqual(fs.readFileSync(`${dir}/snapshots/a b.json`, 'utf8'), 'snap');
  assert.strictEqual(fs.readFileSync(`${dir}/log/x.jsonl`, 'utf8'), '2', 'the log goes on');
});
