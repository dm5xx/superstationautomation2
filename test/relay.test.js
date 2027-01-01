'use strict';
// Remote access over the Caesar Portal: pairing (relay.json), tunnel protocol 2 against a small portal, LAN check of /execute.
const test = require('node:test');
const assert = require('node:assert');

const { WebSocketServer } = require('ws');
const { LanAccess } = require('../src/core/net/LanAccess');
const { RelayService, relayUrl } = require('../src/core/relay/RelayService');
const { RelayTunnel } = require('../src/adapters/RelayTunnel');
const { cryptoRandom } = require('../src/adapters/ScryptHasher');
const { tempDir, validConfig, client } = require('./fixtures');
const { appHarness } = require('./harness');

const FAST = { connect: 500, silence: 400, retryMin: 20, retryMax: 60, pairing: 30, rejected: 5000 };
const b64 = (x) => Buffer.from(x).toString('base64');

async function until(fn, what, ms = 3000) {
  for (const end = Date.now() + ms; ;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timeout: ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** The portal side of protocol 2 (caesar/relay/tunnel.js), as much as the tests need. */
async function miniPortal(t, { onHello = (ws) => ws.send(JSON.stringify({ t: 'ready', v: 2 })) } = {}) {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise((r) => wss.once('listening', r));
  const p = { hellos: [], frames: [], ws: null, url: `ws://127.0.0.1:${wss.address().port}/dev`, onHello, ping: true, nextId: 1 };
  const beat = setInterval(() => { if (p.ws && p.ping) p.ws.ping(); }, 50);
  wss.on('connection', (ws) => {
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.t === 'hello') {
        p.hellos.push(m);
        p.ws = ws;
        p.onHello(ws, m);
      } else p.frames.push(m);
    });
  });
  t.after(() => { clearInterval(beat); for (const c of wss.clients) c.terminate(); wss.close(); });
  p.send = (m) => p.ws.send(JSON.stringify(m));
  /** One browser request; `ack: false` leaves the window closed. */
  p.start = (method, u, { h = {}, body = '', user = 'mike', ip = '203.0.113.9' } = {}) => {
    const i = p.nextId++;
    p.send({ t: 'req', i, m: method, u, h, ip, user });
    const buf = Buffer.from(body);
    for (let o = 0; o < buf.length; o += 8192) p.send({ t: 'b', i, b: buf.subarray(o, o + 8192).toString('base64'), e: 0 });
    p.send({ t: 'b', i, b: '', e: 1 });
    return i;
  };
  p.answer = async (i) => {
    const mine = () => p.frames.filter((m) => m.i === i);
    let acked = 0;
    await until(() => {
      const got = mine().filter((m) => m.t === 'b').reduce((n, m) => n + Buffer.from(m.b, 'base64').length, 0);
      if (got > acked) { p.send({ t: 'ack', i, n: got - acked }); acked = got; }
      return mine().some((m) => m.t === 'x' || (m.t === 'b' && m.e === 1));
    }, `answer ${i}`);
    const head = mine().find((m) => m.t === 'res');
    if (!head) return { gaveUp: true };
    const text = Buffer.concat(mine().filter((m) => m.t === 'b').map((m) => Buffer.from(m.b, 'base64'))).toString();
    return { status: head.s, headers: head.h, text, data: /json/.test(head.h['content-type']) && text ? JSON.parse(text) : null };
  };
  p.call = (method, u, opts) => p.answer(p.start(method, u, opts));
  p.json = (method, u, doc, cookie) => p.call(method, u, { body: JSON.stringify(doc), h: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) } });
  return p;
}

const connected = (app) => until(() => app.relay.state().state === 'connected', 'connected');

test('LanAccess: private, loopback, link-local, VPN and own subnets are local; the internet and foreign pages are not', () => {
  const lan = new LanAccess({ interfaces: () => ({ eth0: [{ cidr: '2001:db8:1:2::5/64' }, { cidr: null }], x: [{ cidr: '198.51.100.3/29' }] }) });
  for (const ip of ['127.0.0.1', '::1', '192.168.1.5', '::ffff:10.1.2.3', '172.31.0.1', '169.254.1.1', '100.100.1.1', 'fe80::1%eth0', 'fd00::1', '2001:db8:1:2::77', '198.51.100.6']) {
    assert.ok(lan.isLocal(ip), ip);
  }
  for (const ip of ['203.0.113.5', '172.32.0.1', '::ffff:8.8.8.8', '2001:db8:1:3::1', '198.51.100.9', '', undefined, 'unknown', '100.128.0.1']) {
    assert.ok(!lan.isLocal(ip), String(ip));
  }
  const ok = (ip, headers) => lan.check({ ip, headers: { host: 'ssa:3000', ...headers } });
  const no = (ip, headers, re) => assert.throws(() => ok(ip, headers), (e) => e.status === 403 && re.test(e.message));
  ok('192.168.1.5', {});
  ok('192.168.1.5', { origin: 'http://ssa:3000', referer: 'http://ssa:3000/x', 'sec-fetch-site': 'same-origin' });
  ok('127.0.0.1', { 'x-forwarded-for': '192.168.1.7, 127.0.0.1' });
  no('203.0.113.5', {}, /local network only/);
  no('127.0.0.1', { 'x-forwarded-for': '203.0.113.5' }, /local network only/);
  for (const h of [{ origin: 'http://evil.example' }, { origin: 'null' }, { referer: 'https://evil.example/a' }, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }]) {
    no('192.168.1.5', h, /another web page/);
  }
});

test('portal address: wss only (ws on this computer), /dev added, nothing else in it', () => {
  assert.strictEqual(relayUrl(' wss://relay.example.org '), 'wss://relay.example.org/dev');
  assert.strictEqual(relayUrl('wss://relay.example.org:444/dev'), 'wss://relay.example.org:444/dev');
  assert.strictEqual(relayUrl('ws://127.0.0.1:8080/dev'), 'ws://127.0.0.1:8080/dev');
  for (const bad of ['', 'relay', 'ws://relay.example.org/dev', 'https://relay.example.org', 'wss://u:p@relay.example.org', 'wss://r.example/dev?x=1', null, `wss://${'a'.repeat(300)}`]) {
    assert.throws(() => relayUrl(bad), (e) => e.name === 'ValidationError', String(bad).slice(0, 40));
  }
});

test('RelayService: pairing made once, kept on later saves, new on request; broken file = off', async () => {
  const docs = new Map();
  const store = { read: async (n) => docs.get(n) ?? null, write: async (n, d) => { docs.set(n, d); }, remove: async (n) => { docs.delete(n); } };
  const cfgs = [];
  const tunnel = { configure: (c) => cfgs.push(c), state: () => ({ state: 'off', error: null }), close: async () => {} };
  const logs = [];
  const mk = () => new RelayService({ store, tunnel, random: cryptoRandom, log: (m) => logs.push(m), applyDelayMs: 10 });
  const s = mk();
  await s.load();
  assert.deepStrictEqual(s.state(), { enabled: false, url: '', id: '', tokenSet: false, state: 'off', error: null });
  await assert.rejects(s.save({ enabled: true }), { name: 'ValidationError' });
  await assert.rejects(s.save({}), { name: 'ValidationError' });
  const first = await s.save({ enabled: true, url: 'wss://p.example' });
  assert.match(first.id, /^r-[0-9a-f]{8}$/);
  assert.match(first.token, /^[0-9a-f]{32}$/);
  assert.strictEqual(cfgs.at(-1).token, first.token);
  assert.strictEqual(s.state().token, undefined, 'never shown again');
  assert.strictEqual((await s.save({ enabled: false })).token, undefined);
  const again = await s.save({ enabled: true, newToken: true });
  assert.strictEqual(again.id, first.id);
  assert.notStrictEqual(again.token, first.token);
  const s2 = mk();
  await s2.load();
  assert.deepStrictEqual([s2.state().enabled, s2.state().url, s2.state().id], [true, 'wss://p.example/dev', first.id]);
  const n = cfgs.length;
  await s2.save({ enabled: false }, { delayed: true });
  assert.strictEqual(cfgs.length, n, 'the answer goes out first');
  await until(() => cfgs.length > n, 'applied later');
  await s2.clear();
  assert.strictEqual(docs.size, 0);
  await s2.close();
  for (const bad of [{ schemaVersion: 2 }, { schemaVersion: 1, enabled: true, url: '', id: first.id, token: first.token }, { schemaVersion: 1, enabled: true, url: 'http://x', id: first.id, token: first.token }]) {
    docs.set('relay.json', bad);
    const s3 = mk();
    await s3.load();
    assert.strictEqual(s3.state().enabled, false);
    assert.match(logs.at(-1), /remote access is off/);
  }
});

test('through the portal: login, cookies, PUT with a body, /execute as the portal user, large answers, /live', async (t) => {
  const portal = await miniPortal(t);
  const { app, base, admin } = await appHarness(t, { relayTimes: { ...FAST, silence: 10000 } }); // a busy computer stalls longer than FAST.silence
  const cfg = validConfig();
  cfg.flexRadios = [];
  cfg.rules = [];
  cfg.buttons[0].steps = [{ type: 'dc3', deviceId: 'remotius', action: 'pin', bank: 0, pin: 1, on: true, delayMs: 0 }];
  cfg.buttons[0].errorSteps = [];
  const saved = await admin.call('POST', '/api/relay', { enabled: true, url: portal.url });
  assert.strictEqual(saved.status, 200, JSON.stringify(saved.data));
  await connected(app);
  assert.deepStrictEqual([portal.hellos[0].id, portal.hellos[0].token, portal.hellos[0].dev, portal.hellos[0].v], [saved.data.id, saved.data.token, 'SSA2', 2]);

  assert.strictEqual((await portal.call('GET', '/api/config')).status, 401, 'the login of SSA² is still needed');
  let r = await portal.call('GET', '/');
  assert.match(r.text, /<html/);
  assert.match(r.headers['content-security-policy'], /default-src 'self'/);
  // a browser jumps inside a film: a part comes with its place, a place outside the file is refused
  r = await portal.call('GET', '/manual/README.md', { h: { range: 'bytes=30-34' } }); // plain ASCII there
  assert.deepStrictEqual([r.status, r.text.length, r.headers['accept-ranges']], [206, 5, 'bytes']);
  assert.match(r.headers['content-range'], /^bytes 30-34\/\d+$/);
  assert.strictEqual((await portal.call('GET', '/manual/README.md', { h: { range: 'bytes=99999999-' } })).status, 416);
  assert.strictEqual((await portal.call('GET', '/manual/README.md', { h: { 'if-none-match': r.headers.etag } })).status, 304);
  // the mark "somebody uses the page" has to come through, or a reader over the portal is logged out after 14 days
  app.router.get('/api/probe-active', { public: true }, (ctx) => ({ active: ctx.req.headers['x-ssa-active'] || null }));
  assert.strictEqual(JSON.parse((await portal.call('GET', '/api/probe-active', { h: { 'x-ssa-active': '1' } })).text).active, '1');
  assert.strictEqual((await portal.json('POST', '/api/auth/login', { name: 'admin', password: 'nope' })).status, 401);
  r = await portal.json('POST', '/api/auth/login', { name: 'admin', password: 'geheim123' });
  assert.strictEqual(r.status, 200);
  const cookie = r.headers['set-cookie'][0].split(';')[0];
  r = await portal.json('PUT', '/api/config', { revision: 1, config: cfg }, cookie);
  assert.strictEqual(r.status, 200, r.text);
  assert.strictEqual((await portal.json('DELETE', '/api/users/none', {}, cookie)).status, 404);

  // /execute: the portal checked its own login, the browser there is on the internet
  r = await portal.call('GET', `/execute?command=${cfg.buttons[0].id}`);
  assert.strictEqual(r.status, 202, r.text);
  await app.runLog.queue;
  const entries = await app.runLog.read((await app.runLog.days())[0]);
  assert.ok(entries.some((e) => e.event === 'start' && e.user === 'portal "mike"'));

  // 5 MB down: SSA² stops at the window until the portal takes more; 3 MB up arrives whole
  app.router.get('/api/big', { public: true }, () => ({ pad: 'x'.repeat(5 * 1024 * 1024) }));
  app.router.post('/api/len', { public: true, maxBody: 8 * 1024 * 1024 }, (ctx) => ({ n: ctx.body.pad.length, ip: ctx.ip, user: ctx.portalUser }));
  const i = portal.start('GET', '/api/big');
  const arrived = () => portal.frames.filter((m) => m.i === i && m.t === 'b').reduce((n, m) => n + Buffer.from(m.b, 'base64').length, 0);
  await until(() => arrived() >= 256 * 1024, 'the first window', 10000);
  await new Promise((res) => setTimeout(res, 300)); // time for more, if it did not stop
  assert.ok(arrived() < 1024 * 1024, `window: ${arrived()}`);
  assert.strictEqual((await portal.answer(i)).data.pad.length, 5 * 1024 * 1024);
  r = await portal.json('POST', '/api/len', { pad: 'y'.repeat(3 * 1024 * 1024) });
  assert.deepStrictEqual(r.data, { n: 3 * 1024 * 1024, ip: '203.0.113.9', user: 'mike' });

  // /live with the cookie, and without
  const msgs = (c) => portal.frames.filter((m) => m.c === c);
  portal.send({ t: 'ws', c: 900, u: '/live', h: { cookie }, ip: '203.0.113.9', user: 'mike' });
  await until(() => msgs(900).some((m) => m.t === 'wm' && m.e === 1), 'hello of /live');
  const all = msgs(900).filter((m) => m.t === 'wm');
  const first = all.slice(0, all.findIndex((m) => m.e === 1) + 1);
  assert.strictEqual(JSON.parse(Buffer.concat(first.map((m) => Buffer.from(m.b, 'base64'))).toString()).type, 'hello');
  portal.send({ t: 'wm', c: 900, b: b64('ping'), e: 1 });
  assert.strictEqual(app.live.clients.size, 1);
  portal.send({ t: 'wx', c: 900 });
  await until(() => app.live.clients.size === 0, 'browser gone');
  portal.send({ t: 'ws', c: 901, u: '/live', h: {}, ip: '1.2.3.4', user: 'mike' });
  await until(() => msgs(901).some((m) => m.t === 'wx'), 'refused without a login');

  // nonsense and a browser that goes away do no harm
  for (const m of [{ t: 'req', i: 5000, m: 'GET', u: 'http://evil/' }, { t: 'req', i: 5001, m: 'BAD METHOD', u: '/' }, { t: 'ws', c: 902, u: 'x' }, { t: 'x', i: 1 }, { t: 'ack', i: 77 }, { t: 'zzz' }, null, 5]) portal.send(m);
  assert.deepStrictEqual([await portal.answer(5000), await portal.answer(5001)], [{ gaveUp: true }, { gaveUp: true }]);
  portal.send({ t: 'x', i: portal.start('GET', '/api/big') });
  assert.strictEqual((await portal.call('GET', '/api/health')).status, 200);

  // saved through the portal: the answer arrives, then the line goes down; the key does not leave SSA² again
  r = await portal.json('POST', '/api/relay', { enabled: false }, cookie);
  assert.deepStrictEqual([r.status, r.data.enabled, r.data.token], [200, false, undefined]);
  await until(() => app.relay.state().state === 'off', 'off');
  assert.strictEqual((await client(base).call('GET', '/api/relay')).status, 401);
});

test('tunnel: refused key, old portal, silence, lost line and nobody there are told and retried', async (t) => {
  const portal = await miniPortal(t);
  const mk = (cfg, times = {}) => {
    const x = new RelayTunnel({ target: () => ({ host: '0.0.0.0', port: 1 }), key: 'k', times: { ...FAST, ...times } });
    t.after(() => x.close());
    x.configure({ enabled: true, url: portal.url, id: 'r-00000000', token: 'x', ...cfg });
    return x;
  };
  const error = (x, re) => until(() => re.test(x.state().error || ''), String(re));
  // key refused until the owner has entered it
  portal.onHello = (ws) => ws.close(4003, 'token rejected');
  const a = mk();
  await error(a, /does not know this id and key/);
  assert.strictEqual(a.state().state === 'connected', false);
  portal.onHello = (ws) => ws.send(JSON.stringify({ t: 'ready', v: 2 }));
  await until(() => a.state().state === 'connected', 'paired');
  assert.strictEqual(a.state().error, null);
  // the line is cut: back again
  const n = portal.hellos.length;
  portal.ws.terminate();
  await until(() => portal.hellos.length > n && a.state().state === 'connected', 'back');
  // no request reaches a web server that is not there
  assert.deepStrictEqual(await portal.call('GET', '/'), { gaveUp: true });
  // half-open line: nothing comes any more
  portal.ping = false;
  await error(a, /went silent/);
  portal.ping = true;
  await a.close();
  assert.strictEqual(a.state().state, 'off');

  portal.onHello = (ws) => ws.send(JSON.stringify({ t: 'ready' }));
  const old = mk();
  await error(old, /too old/);
  await old.close();
  portal.onHello = (ws) => ws.close(4001);
  const twin = mk();
  await error(twin, /another SSA²/);
  await twin.close();
  portal.onHello = () => {};
  const mute = mk({}, { connect: 60 });
  await error(mute, /did not answer/);
  await mute.close();
  const nobody = mk({ url: 'ws://127.0.0.1:1/dev' });
  await error(nobody, /refused the connection/);
  await nobody.close();
});

test('remote access starts with SSA² and survives a restart; it is not part of a backup', async (t) => {
  const portal = await miniPortal(t);
  const dataDir = tempDir(t);
  const one = await appHarness(t, { dataDir, relayTimes: FAST });
  await one.admin.call('POST', '/api/relay', { enabled: true, url: portal.url });
  await connected(one.app);
  const { token } = portal.hellos[0];
  assert.ok(!JSON.stringify((await one.admin.call('GET', '/api/backup')).data).includes(token));
  await one.app.close();
  const two = await appHarness(t, { dataDir, relayTimes: FAST, setup: false });
  await connected(two.app);
  assert.strictEqual(portal.hellos.at(-1).token, token);
});
