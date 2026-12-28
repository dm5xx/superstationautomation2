'use strict';
// Phase 5: API tokens + /execute, backup/restore, update notice, device discovery.
const test = require('node:test');
const assert = require('node:assert');
const dgram = require('node:dgram');
const { EventEmitter } = require('node:events');
const { TokenService } = require('../src/core/auth/TokenService');
const { UpdateChecker, parseVersion } = require('../src/core/UpdateChecker');
const { DiscoveryService } = require('../src/core/DiscoveryService');
const { UdpDiscovery, parseFlexPacket } = require('../src/adapters/UdpDiscovery');
const { validConfig, fakeClock, fakeTimer, flush, client } = require('./fixtures');
const { appHarness } = require('./harness');

function memStore() {
  const docs = new Map();
  return {
    docs,
    async read(n) { return docs.has(n) ? structuredClone(docs.get(n)) : null; },
    async write(n, d) { docs.set(n, structuredClone(d)); },
    async list(dir) { return [...docs.keys()].filter((k) => k.startsWith(`${dir}/`)).map((k) => k.slice(dir.length + 1)); },
    async remove(n) { docs.delete(n); },
  };
}

let seq = 0;
const random = { token: (bytes) => `tok${String(++seq).padStart(4, '0')}`.padEnd(Math.ceil((bytes * 4) / 3), 'x') };

test('tokens: create (plain text), disabled, validity period, weekly windows incl. over midnight, regenerate', async () => {
  const clock = fakeClock(Date.parse('2026-12-14T10:00:00Z')); // a Monday
  // local time = UTC here, so the test does not depend on the machine's time zone
  const localParts = (ms) => { const d = new Date(ms); return { day: d.getUTCDay(), minute: d.getUTCHours() * 60 + d.getUTCMinutes() }; };
  const svc = new TokenService(memStore(), random, clock, { localParts });
  const t = await svc.create({ name: 'StreamDeck', enabled: true, validFrom: null, validUntil: null, windows: [] });
  assert.match(t.token, /^tok\d{4}x+$/);
  assert.deepStrictEqual(await svc.use(t.token, '1.2.3.4'), { id: t.id, name: 'StreamDeck' });
  assert.strictEqual(svc.list()[0].lastUsedIp, '1.2.3.4');
  await assert.rejects(svc.use('tok9999xxxxxxxxxxxxxxxxxxxxxxxxxx'), { status: 401 });
  await assert.rejects(svc.create({ name: 'streamdeck', enabled: true, windows: [] }), /used already/);
  await assert.rejects(svc.create({ name: 'x', enabled: 'yes', windows: [{ days: [], from: '25:00', to: '10:00' }] }),
    (e) => ['enabled', 'windows[0].days', 'windows[0].from'].every((p) => e.issues.some((i) => i.path === p)));

  await svc.update(t.id, { enabled: false });
  await assert.rejects(svc.use(t.token), { status: 403, message: 'token "StreamDeck" is disabled' });
  await svc.update(t.id, { enabled: true, validFrom: '2026-12-15T00:00:00Z' });
  await assert.rejects(svc.use(t.token), /is not valid before/);
  await svc.update(t.id, { validFrom: null, validUntil: '2026-12-14T09:00:00Z' });
  await assert.rejects(svc.use(t.token), /expired/);
  await assert.rejects(svc.update(t.id, { validFrom: '2026-12-15T00:00:00Z', validUntil: '2026-12-14T00:00:00Z' }), /must be after/);

  // Mon 10:00: window Mon-Fri 08:00-12:00 fits, Sat-Sun does not; 22:00-02:00 from Sunday covers Monday 01:00
  await svc.update(t.id, { validUntil: null, windows: [{ days: [6, 0], from: '08:00', to: '12:00' }] });
  await assert.rejects(svc.use(t.token), /may only be used Sun\/Sat 08:00-12:00/);
  await svc.update(t.id, { windows: [{ days: [1, 2, 3, 4, 5], from: '08:00', to: '12:00' }] });
  await svc.use(t.token);
  await svc.update(t.id, { windows: [{ days: [0], from: '22:00', to: '02:00' }] });
  await assert.rejects(svc.use(t.token), { status: 403 });
  clock.t = Date.parse('2026-12-14T01:00:00Z');
  await svc.use(t.token);
  clock.t = Date.parse('2026-12-14T02:00:00Z');
  await assert.rejects(svc.use(t.token), { status: 403 });

  const old = t.token;
  const fresh = await svc.update(t.id, { windows: [], regenerate: true });
  assert.notStrictEqual(fresh.token, old);
  await assert.rejects(svc.use(old), { status: 401 });
  await svc.use(fresh.token);
  await svc.remove(t.id);
  assert.deepStrictEqual(svc.list(), []);
});

const startApp = (t, opts = {}) => appHarness(t, opts);

test('/execute: fires a button by title or id with a token (query or Bearer), 202; refusals and throttle', async (t) => {
  const { app, base, admin } = await startApp(t);
  const cfg = validConfig();
  cfg.flexRadios = [];
  cfg.rules = [];
  cfg.buttons[0].steps = [{ type: 'dc3', deviceId: 'remotius', action: 'pin', bank: 0, pin: 1, on: true, delayMs: 0 }];
  cfg.buttons[0].errorSteps = [];
  assert.strictEqual((await admin.call('PUT', '/api/config', { revision: 1, config: cfg })).status, 200);
  await admin.call('POST', '/api/users', { name: 'op', password: 'bediener1', role: 'operator' });
  const op = client(base);
  await op.call('POST', '/api/auth/login', { name: 'op', password: 'bediener1' });
  assert.strictEqual((await op.call('GET', '/api/tokens')).status, 403, 'tokens are admin only');

  const created = await admin.call('POST', '/api/tokens', { name: 'StreamDeck', enabled: true, validFrom: null, validUntil: null, windows: [] });
  assert.strictEqual(created.status, 200);
  const tok = created.data.token;
  const list = await admin.call('GET', '/api/tokens');
  assert.strictEqual(list.data.tokens[0].token, tok, 'admin can read the token again');
  assert.ok(list.data.server.timeZone);

  const anon = client(base);
  const title = encodeURIComponent(cfg.buttons[0].title);
  let r = await anon.call('GET', `/execute?command=${title}&token=${tok}`);
  assert.strictEqual(r.status, 202);
  assert.strictEqual(r.data.button, cfg.buttons[0].id);
  r = await anon.call('GET', `/execute?command=${cfg.buttons[0].id}`, undefined, { Authorization: `Bearer ${tok}` });
  assert.strictEqual(r.status, 202);
  assert.strictEqual((await anon.call('GET', `/execute?command=nope&token=${tok}`)).status, 404);
  assert.strictEqual((await anon.call('GET', `/execute?token=${tok}`)).status, 400);
  assert.strictEqual((await anon.call('GET', '/execute?command=x')).status, 401);
  assert.strictEqual((await anon.call('POST', '/execute?command=x', {})).status, 405);

  await admin.call('PUT', `/api/tokens/${created.data.id}`, { enabled: false });
  r = await anon.call('GET', `/execute?command=${title}&token=${tok}`);
  assert.deepStrictEqual([r.status, r.data.error], [403, 'token "StreamDeck" is disabled']);

  for (let i = 0; i < 5; i++) assert.strictEqual((await anon.call('GET', '/execute?command=x&token=wrongwrongwrongwrong')).status, 401);
  r = await anon.call('GET', `/execute?command=${title}&token=${tok}`);
  assert.strictEqual(r.status, 429, 'locked after 5 wrong tokens');

  await app.runLog.queue;
  const day = (await app.runLog.days())[0];
  const entries = await app.runLog.read(day);
  assert.ok(entries.some((e) => e.event === 'start' && e.user === 'token "StreamDeck"' && e.source === 'execute'));
});

test('backup: export, preview, restore replaces config/users/tokens/snapshots and ends every session', async (t) => {
  const { app, base, admin } = await startApp(t);
  const cfg = validConfig();
  Object.assign(cfg.flexRadios[0], { host: '127.0.0.1', port: 9 }); // nothing listens there
  assert.strictEqual((await admin.call('PUT', '/api/config', { revision: 1, config: cfg })).status, 200);
  await admin.call('POST', '/api/users', { name: 'op', password: 'bediener1', role: 'operator' });
  await admin.call('POST', '/api/tokens', { name: 'Deck', enabled: true, validFrom: null, validUntil: null, windows: [] });
  const r0 = await admin.call('POST', '/api/snapshots', { name: 'keep', devices: ['remotius'] });
  assert.strictEqual(r0.status, 200, JSON.stringify(r0.data));

  const ex = await admin.call('GET', '/api/backup');
  assert.strictEqual(ex.status, 200);
  assert.match(ex.headers.get('content-disposition'), /attachment; filename="ssa2-backup-.+\.json"/);
  const backup = ex.data;
  assert.strictEqual(backup.ssaBackup, 1);
  assert.deepStrictEqual(backup.users.users.map((u) => u.name), ['admin', 'op']);
  assert.ok(backup.users.users[0].hash.startsWith('scrypt$'));
  assert.strictEqual(backup.tokens.tokens[0].name, 'Deck');
  assert.deepStrictEqual(backup.snapshots.map((s) => s.name), ['keep']);

  // change everything, then restore
  const cur = (await admin.call('GET', '/api/config')).data;
  await admin.call('PUT', '/api/config', { revision: cur.revision, config: { ...cur.config, groups: [], buttons: [] } });
  await admin.call('DELETE', '/api/users/op');
  await admin.call('POST', '/api/snapshots', { name: 'later', devices: ['remotius'] });
  const op2 = client(base);

  const bad = await admin.call('POST', '/api/backup/preview', { backup: { ...backup, users: { schemaVersion: 1, users: [] } } });
  assert.deepStrictEqual([bad.status, bad.data.issues[0].path], [400, 'users users']);
  assert.strictEqual((await admin.call('POST', '/api/backup/preview', { backup: { ssaBackup: 9 } })).data.issues[0].message,
    'was written by a newer SSA²; update first');
  const old = structuredClone(backup);
  old.config.schemaVersion = 2;
  delete old.config.settings;
  const pre = await admin.call('POST', '/api/backup/preview', { backup: old });
  assert.strictEqual(pre.status, 200, 'an older config version is migrated');
  assert.deepStrictEqual([pre.data.buttons, pre.data.tokens, pre.data.snapshots], [cfg.buttons.length, 1, ['keep']]);

  const res = await admin.call('POST', '/api/backup/restore', { backup: old });
  assert.strictEqual(res.status, 200);
  assert.strictEqual((await admin.call('GET', '/api/config')).status, 401, 'the session ended');
  assert.strictEqual((await op2.call('POST', '/api/auth/login', { name: 'op', password: 'bediener1' })).status, 200, 'restored user');
  assert.strictEqual(app.config.get().buttons.length, cfg.buttons.length);
  assert.deepStrictEqual(app.config.get().settings, { updateCheck: true, logger: { enabled: false, port: 12060 }, simulator: { controlPort: 15900 }, notifications: { webhooks: [] } });
  assert.deepStrictEqual((await op2.call('GET', '/api/snapshots')).data.snapshots.map((s) => s.name), ['keep']);
  assert.strictEqual(app.tokens.list()[0].token, backup.tokens.tokens[0].token);
});

test('backup restore is refused while a live chain runs (one waiting for TX); chains are refused while it runs', async (t) => {
  const { app, admin, conns } = await startApp(t);
  const cfg = validConfig();
  cfg.flexRadios = [];
  cfg.rules = [];
  cfg.buttons = [{ ...cfg.buttons[0], steps: [{ type: 'dc3', deviceId: 'remotius', action: 'pin', bank: 0, pin: 1, on: true, delayMs: 0 }], errorSteps: [] }];
  cfg.groups = [];
  cfg.devices.forEach((d) => { d.offlineButtonId = null; d.onlineButtonId = null; });
  assert.strictEqual((await admin.call('PUT', '/api/config', { revision: app.config.revision, config: cfg })).status, 200);
  const backup = await app.backup.export();
  conns.remotius.ptt(0, true); // the run waits (queued) for the TX to end
  const run = app.engine.fire(cfg.buttons[0].id);
  await assert.rejects(app.backup.restore(backup), (e) => e.name === 'RefusedError' && e.extra.code === 'busy');
  const r = await admin.call('POST', '/api/backup/restore', { backup });
  assert.deepStrictEqual([r.status, r.data.code], [409, 'busy']);
  app.engine.cancel(run.id);
  await new Promise((res) => setTimeout(res, 50));
  // while a restore runs, a chain cannot start (maintenance gate)
  let refused = null;
  const restoring = app.engine.maintenance('restore', async () => {
    try { app.engine.fire(cfg.buttons[0].id); } catch (e) { refused = e; }
  });
  await restoring;
  assert.strictEqual(refused && refused.extra.code, 'maintenance');
});

test('backup preview refuses broken parts with their path', async (t) => {
  const { app, admin } = await startApp(t);
  const backup = await app.backup.export();
  const bad = async (mutate, path, re) => {
    const b = structuredClone(backup);
    mutate(b);
    const r = await admin.call('POST', '/api/backup/preview', { backup: b });
    assert.strictEqual(r.status, 400, JSON.stringify(r.data));
    const hit = r.data.issues.find((i) => i.path.startsWith(path));
    assert.ok(hit, `${path}: ${JSON.stringify(r.data.issues)}`);
    if (re) assert.match(hit.message, re);
  };
  await bad((b) => { b.config.schemaVersion = 99; }, 'config', /newer/);
  await bad((b) => { b.users.schemaVersion = 99; }, 'users', /newer/);
  await bad((b) => { delete b.config; }, 'config', /missing/);
  await bad((b) => { b.snapshots = [{ schemaVersion: 1, name: '../x', createdAt: 'x', devices: [] }]; }, 'snapshots');
  await bad((b) => { b.tokens.tokens = [{ ...structuredClone(b.tokens.tokens[0] || {}), id: 't1', name: 'X', token: 'x'.repeat(32), enabled: true, clone: false, rights: ['launch'], validFrom: null, validUntil: null, windows: [], createdAt: '2026-01-01T00:00:00.000Z', lastUsedAt: null, lastUsedIp: null }]; }, 'tokens');
});

function fakeHttp(answers) {
  const calls = [];
  return {
    calls,
    async request(req) {
      calls.push(req);
      const a = typeof answers === 'function' ? answers(req) : answers.shift();
      if (a instanceof Error) throw a;
      return { ms: 1, ...a };
    },
  };
}

function configStub(settings) {
  const e = new EventEmitter();
  let cfg = { settings };
  return { get: () => cfg, onChange: (fn) => e.on('c', fn), set(s) { cfg = { settings: s }; e.emit('c'); } };
}

test('update check: at start and daily, newer/older/no release, errors kept, switch off and on', async () => {
  const clock = fakeClock();
  const timer = fakeTimer(clock);
  const http = fakeHttp([
    { status: 200, text: JSON.stringify({ tag_name: 'v0.2.0', html_url: 'https://github.com/x/releases/tag/v0.2.0' }) },
    { status: 200, text: JSON.stringify({ tag_name: 'v0.1.0', html_url: 'u' }) },
    new Error('not reachable'),
    { status: 404, text: '{}' },
  ]);
  const config = configStub({ updateCheck: true });
  const states = [];
  const u = new UpdateChecker({ http, clock, timer, config, current: '0.1.0', url: 'https://api.example/latest' });
  u.on('state', (s) => states.push(s));
  u.start();
  await flush();
  assert.deepStrictEqual([u.state().latest, u.state().newer, u.state().url], ['0.2.0', true, 'https://github.com/x/releases/tag/v0.2.0']);
  assert.strictEqual(http.calls[0].headers['User-Agent'], 'superstationautomation2');
  await timer.advance(24 * 3600 * 1000);
  assert.deepStrictEqual([u.state().latest, u.state().newer], ['0.1.0', false]);
  await timer.advance(24 * 3600 * 1000);
  assert.match(u.state().error, /update check: not reachable/);
  assert.strictEqual(u.state().latest, '0.1.0', 'the last result stays after an error');
  config.set({ updateCheck: false });
  assert.strictEqual(u.state().enabled, false);
  await timer.advance(48 * 3600 * 1000);
  assert.strictEqual(http.calls.length, 3, 'no checks while off');
  config.set({ updateCheck: true });
  await flush();
  assert.deepStrictEqual([u.state().latest, u.state().error], [null, null], '404 = no release');
  u.stop();
  assert.deepStrictEqual(parseVersion('v1.2.3-beta'), [1, 2, 3]);
  assert.strictEqual(parseVersion('latest'), null);
  const none = new UpdateChecker({ http, clock, timer, config, current: '0.1.0', url: null });
  none.start();
  assert.strictEqual((await none.check()).available, false);
  assert.strictEqual(http.calls.length, 4);
});

test('discovery service: DC3 verified via /Get/, beacon joins its mDNS hit, other web servers dropped, configured marked', async () => {
  const cfg = validConfig();
  const dev = cfg.devices[0];
  const scanner = {
    async scan({ flex }) {
      assert.strictEqual(flex, true);
      return {
        mdns: [{ name: 'impero', address: '10.0.0.5', port: 59 }, { name: 'printer', address: '10.0.0.9', port: 80 },
          { name: 'known', address: dev.host, port: dev.port }],
        beacons: [{ address: '10.0.0.5', src: 'impero5', status: { src: 'impero5', B0: 1, B1: 0 } },
          { address: '10.0.0.7', src: 'oli7', status: { src: 'oli7', B0: 0 } }],
        flex: [{ nickname: 'FLEX-6600', model: 'FLEX-6600', serial: '1234', ip: '10.0.0.20', port: '4992' }],
        errors: ['FlexRadio discovery (UDP 4992): EADDRINUSE'],
      };
    },
  };
  const http = fakeHttp((req) => {
    if (req.url === 'http://10.0.0.5:59/Get/') return { status: 200, text: '{"B0":1,"B1":0,"B2":0,"LockStatus":false}' };
    if (req.url === `http://${dev.host}:${dev.port}/Get/`) return { status: 200, text: '{"B0":0}' };
    if (req.url === 'http://10.0.0.9:80/Get/') return { status: 200, text: '<html>' };
    return new Error('not reachable');
  });
  const svc = new DiscoveryService({ scanner, http, config: { get: () => cfg }, scanMs: 1 });
  const res = await svc.scan({ flex: true });
  assert.deepStrictEqual(res.dc3.map((d) => [d.name, d.host, d.port, d.via.join('+'), d.verified, d.banks, d.configured && d.configured.id]), [
    ['impero', '10.0.0.5', 59, 'mdns+beacon', true, 3, null],
    ['known', dev.host, dev.port, 'mdns', true, 1, dev.id],
    ['oli7', '10.0.0.7', 59, 'beacon', false, 1, null],
  ]);
  assert.deepStrictEqual(res.flex.map((f) => [f.name, f.host, f.port, f.serial]), [['FLEX-6600', '10.0.0.20', 4992, '1234']]);
  assert.deepStrictEqual(res.errors, ['FlexRadio discovery (UDP 4992): EADDRINUSE']);
});

test('discovery probe ("Test connection"): DC3 status with bank count, other answers, unreachable, bad input', async (t) => {
  const http = fakeHttp((req) => {
    if (req.url === 'http://10.0.0.5:59/Get/') return { status: 200, text: '{"B0":1,"B1":0,"B2":0,"B3":7}' };
    if (req.url === 'http://printer:80/Get/') return { status: 404, text: 'not found' };
    if (req.url === 'http://[fe80::1]:80/Get/') return { status: 200, text: 'not json' };
    return new Error('connect ECONNREFUSED');
  });
  const svc = new DiscoveryService({ scanner: {}, http, config: { get: () => validConfig() } });
  assert.deepStrictEqual(await svc.probe({ host: ' 10.0.0.5 ', port: 59 }), { reachable: true, verified: true, banks: 4, error: null });
  assert.deepStrictEqual(await svc.probe({ host: 'printer', port: 80 }), { reachable: true, verified: false, banks: null, error: 'answers (HTTP 404), but not like a DC3 device' });
  assert.strictEqual((await svc.probe({ host: 'fe80::1', port: 80 })).verified, false);
  assert.deepStrictEqual(await svc.probe({ host: '10.0.0.6', port: 59 }), { reachable: false, verified: false, banks: null, error: 'connect ECONNREFUSED' });
  await assert.rejects(svc.probe({ host: 'a/b@evil', port: 80 }), { status: 400 });
  await assert.rejects(svc.probe({ host: '', port: 80 }), { status: 400 });
  await assert.rejects(svc.probe({ host: 'x', port: 70000 }), { status: 400 });

  // over the API with a real socket: admin only
  const board = require('node:http').createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(req.url === '/Get/' ? '{"B0":0,"B1":5}' : '{}');
  });
  await new Promise((r) => board.listen(0, '127.0.0.1', r));
  t.after(() => board.close());
  const { base, admin } = await startApp(t);
  const r = await admin.call('POST', '/api/discovery/probe', { host: '127.0.0.1', port: board.address().port });
  assert.deepStrictEqual([r.status, r.data.verified, r.data.banks], [200, true, 2]);
  assert.strictEqual((await admin.call('POST', '/api/discovery/probe', { host: 'x y', port: 80 })).status, 400);
  assert.strictEqual((await client(base).call('POST', '/api/discovery/probe', { host: '127.0.0.1', port: 80 })).status, 401);
});

function freeUdpPort() {
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4');
    s.bind(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

test('UdpDiscovery: station-sim beacon (UDP) and Flex discovery packets, mDNS answers resolved', async (t) => {
  const { startStation, loadConfig } = require('station-sim');
  const beaconPort = await freeUdpPort();
  const flexPort = await freeUdpPort();
  const cfg = loadConfig();
  cfg.dc3 = cfg.dc3.filter((d) => d.name === 'REMOTIUS').map((d) => ({ ...d, port: 0, beacon: { enabled: true, address: '127.0.0.1', port: beaconPort, heartbeatS: 1 } }));
  cfg.flex.radios = cfg.flex.radios.slice(0, 1).map((r) => ({ ...r, port: 0 }));
  cfg.flex.discovery = { enabled: true, address: '127.0.0.1', port: flexPort, intervalMs: 200 };
  cfg.web = null;
  cfg.control = null;
  const station = await startStation(cfg, { control: false });
  t.after(() => station.stop());

  const fakeMdns = new EventEmitter();
  fakeMdns.queries = [];
  fakeMdns.query = (q) => {
    fakeMdns.queries.push(q[0]);
    if (q[0].type === 'PTR') {
      setImmediate(() => fakeMdns.emit('response', { answers: [{ type: 'PTR', name: '_http._tcp.local', data: 'impero._http._tcp.local' }] }));
    } else if (q[0].type === 'SRV') {
      setImmediate(() => fakeMdns.emit('response', { answers: [{ type: 'SRV', name: 'impero._http._tcp.local', data: { port: 59, target: 'impero.local' } }],
        additionals: [{ type: 'A', name: 'impero.local', data: '10.0.0.5' }] }));
    }
  };
  fakeMdns.destroy = () => { fakeMdns.destroyed = true; };
  const scanner = new UdpDiscovery({ beaconPort, flexPort, mdns: () => fakeMdns });
  const radiosOnly = await scanner.scan({ durationMs: 1200, flex: true, dc3: false });
  assert.deepStrictEqual([radiosOnly.beacons, radiosOnly.mdns], [[], []]);
  assert.ok(radiosOnly.flex.length > 0, 'radio form: only the radios');
  const res = await scanner.scan({ durationMs: 1500, flex: true });
  assert.deepStrictEqual(res.errors, []);
  assert.strictEqual(res.beacons.length, 1);
  assert.strictEqual(res.beacons[0].address, '127.0.0.1');
  assert.match(res.beacons[0].src, /^remotius1$/);
  assert.ok(Number.isInteger(res.beacons[0].status.B4));
  assert.strictEqual(res.flex.length, 1);
  assert.strictEqual(res.flex[0].ip, '127.0.0.1');
  assert.strictEqual(Number(res.flex[0].port), station.radios[0].port);
  assert.deepStrictEqual(res.mdns, [{ name: 'impero', address: '10.0.0.5', port: 59, host: 'impero.local' }]);
  assert.ok(fakeMdns.destroyed);
  assert.strictEqual(parseFlexPacket(Buffer.alloc(10)), null);
});

test('/api/chains/test: validates the draft inside the config (path "button"), dry run sends nothing, saves nothing', async (t) => {
  const { app, admin, conns } = await startApp(t);
  const cfg = validConfig();
  assert.strictEqual((await admin.call('PUT', '/api/config', { revision: app.config.revision, config: cfg })).status, 200);
  const rev = app.config.revision;
  const step = (bank) => ({ type: 'dc3', deviceId: 'remotius', action: 'pin', bank, pin: 0, on: true, delayMs: 0 });
  const draft = { ...structuredClone(cfg.buttons[0]), id: 'draft', title: 'Draft', steps: [step(99)], errorSteps: [] };
  let r = await admin.call('POST', '/api/chains/test', { button: draft });
  assert.strictEqual(r.status, 400);
  assert.strictEqual(r.data.issues[0].path, 'button.steps[0].bank');
  r = await admin.call('POST', '/api/chains/test', { button: { ...draft, steps: [step(0)] } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(r.data.dryRun, true);
  // an existing id: the draft is checked, not the stored button
  r = await admin.call('POST', '/api/chains/test', { button: { ...structuredClone(cfg.buttons[0]), steps: [step(99)] } });
  assert.strictEqual(r.status, 400);
  assert.strictEqual((await admin.call('POST', '/api/chains/test', {})).status, 400);
  await new Promise((res) => setTimeout(res, 50));
  assert.deepStrictEqual(Object.values(conns).flatMap((c) => c.sent), [], 'a test switches nothing');
  assert.strictEqual(app.config.revision, rev, 'nothing saved');
  assert.strictEqual((await admin.call('GET', '/api/log/2026-1-1')).status, 400);
  assert.strictEqual((await admin.call('GET', '/api/devices/nope/labels')).status, 404);
});
