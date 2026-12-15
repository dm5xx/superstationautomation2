'use strict';
// Phase 9: DeviceWatch (outages, offline/online chains, HTTP fallback notice) and WebhookNotifier.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { DeviceWatch } = require('../src/core/exec/DeviceWatch');
const { WebhookNotifier } = require('../src/core/WebhookNotifier');
const { dev, pin, btn, engineHarness } = require('./harness');
const { fakeClock, fakeTimer, flush, validConfig } = require('./fixtures');

function watchHarness(devices, buttons) {
  const h = engineHarness(devices, buttons);
  const watch = new DeviceWatch({ devices: h.registry, config: { get: () => h.cfg }, engine: h.engine, timer: h.timer, clock: h.clock, log: { append: async (e) => { h.log.push(e); } } });
  const said = [];
  watch.on('warning', (w) => said.push(`warn: ${w}`));
  watch.on('notice', (w) => said.push(`note: ${w}`));
  for (const d of h.registry.list()) h.registry.emit('device', h.registry.info(d.id)); // first sight: online
  const events = () => h.log.filter((e) => e.event.startsWith('device-') || e.event === 'start').map((e) => (e.event === 'start' ? `start ${e.title} (${e.user})` : `${e.event} ${e.device}`));
  return { ...h, watch, said, events };
}

const outage = { offlineAfterMs: 30000, offlineButtonId: 'safe', onlineButtonId: 'back' };
const chains = () => [btn('safe', [pin('n', 0, 0, true)]), btn('back', [pin('n', 0, 0, false)])];

test('offline: logged + warning; offline chain once after offlineAfterMs; online chain only after it ran', async () => {
  const h = watchHarness([dev('a', { txSource: 'none', ...outage }), dev('n', { txSource: 'none' })], chains());
  h.conns.a.setLink(false);
  await h.timer.advance(29000);
  assert.deepStrictEqual(h.events(), ['device-offline a']);
  assert.match(h.said[0], /^warn: A is offline: link lost/);
  await h.timer.advance(2000);
  assert.deepStrictEqual(h.events(), ['device-offline a', 'start safe (A offline)']);
  assert.strictEqual(h.log.find((e) => e.event === 'start').source, 'offline');
  await h.timer.advance(60000);
  assert.strictEqual(h.events().filter((e) => e.startsWith('start')).length, 1, 'once per outage');
  assert.deepStrictEqual(h.watch.info('a').offlineChainRan, true);
  h.conns.a.setLink(true);
  await h.timer.advance(1000);
  assert.deepStrictEqual(h.events().slice(2), ['device-online a', 'start back (A back online)']);
  const online = h.log.find((e) => e.event === 'device-online');
  assert.strictEqual(online.ms, 91000);
  assert.deepStrictEqual(h.watch.info('a'), { reach: 'online', since: new Date(h.clock.now() - 1000).toISOString(), offlineChainRan: false });
});

test('short outage (back before offlineAfterMs): no chains; the next outage counts again', async () => {
  const h = watchHarness([dev('a', { txSource: 'none', ...outage }), dev('n', { txSource: 'none' })], chains());
  h.conns.a.setLink(false);
  await h.timer.advance(10000);
  h.conns.a.setLink(true);
  await h.timer.advance(60000);
  assert.deepStrictEqual(h.events(), ['device-offline a', 'device-online a']);
  h.conns.a.setLink(false);
  await h.timer.advance(31000);
  assert.deepStrictEqual(h.events().slice(2), ['device-offline a', 'start safe (A offline)']);
});

test('unreachable since the start counts as an outage; no online chain without offline chain; first contact is silent', async () => {
  const h = engineHarness([dev('a', { txSource: 'none', ...outage, onlineButtonId: 'back', offlineButtonId: null }), dev('n', { txSource: 'none' })], chains());
  h.conns.a.online = false;
  h.conns.a.checked = false;
  const watch = new DeviceWatch({ devices: h.registry, config: { get: () => h.cfg }, engine: h.engine, timer: h.timer, clock: h.clock, log: { append: async (e) => { h.log.push(e); } } });
  h.registry.emit('device', h.registry.info('a')); // connecting: nothing
  h.registry.emit('device', h.registry.info('n')); // online at first sight: nothing
  assert.strictEqual(watch.info('a').reach, 'connecting');
  h.conns.a.checked = true;
  h.conns.a.emit('online', false);
  assert.strictEqual(h.log[0].reason, 'not reachable since the start');
  h.conns.a.setLink(true);
  await h.timer.advance(1000);
  assert.deepStrictEqual(h.log.map((e) => e.event), ['device-offline', 'device-online'], 'online chain needs a run offline chain');
});

test('offline chain configured during an outage arms with the remaining time; removed again disarms', async () => {
  const h = watchHarness([dev('a', { txSource: 'none' }), dev('n', { txSource: 'none' })], chains());
  h.conns.a.setLink(false);
  await h.timer.advance(20000);
  Object.assign(h.cfg.devices[0], outage);
  h.watch.configure();
  await h.timer.advance(9000);
  assert.ok(!h.events().some((e) => e.startsWith('start')));
  h.cfg.devices[0].offlineButtonId = null;
  h.watch.configure();
  await h.timer.advance(5000);
  assert.ok(!h.events().some((e) => e.startsWith('start')), 'disarmed');
  h.cfg.devices[0].offlineButtonId = 'safe';
  h.watch.configure(); // overdue: fires at once
  await h.timer.advance(1);
  assert.ok(h.events().includes('start safe (A offline)'));
});

test('a chain that cannot start is reported, not thrown; a removed device is forgotten', async () => {
  const h = watchHarness([dev('a', { txSource: 'none', ...outage }), dev('n', { txSource: 'none' })], chains());
  h.cfg.buttons = []; // engine.fire -> button does not exist
  h.conns.a.setLink(false);
  await h.timer.advance(31000);
  assert.ok(h.said.some((w) => /offline chain for "A offline" could not start: button "safe" does not exist/.test(w)), h.said.join('\n'));
  h.registry.configure([h.cfg.devices[1]]);
  assert.strictEqual(h.watch.info('a'), null);
  h.watch.close();
});

test('HTTP fallback: logged and shown when the WebSocket drops while HTTP answers, and when it returns', async () => {
  const h = watchHarness([dev('a', { txSource: 'none' })], []);
  h.conns.a.setFallback();
  h.conns.a.setLink(true);
  assert.deepStrictEqual(h.log.map((e) => `${e.event} ${e.via}`), ['device-transport http-fallback', 'device-transport ws']);
  assert.deepStrictEqual(h.said, ['warn: A: WebSocket down, commands go via HTTP fallback', 'note: A: WebSocket back']);
});

test('a run step that went over the HTTP fallback says so in its detail', async () => {
  const h = engineHarness([dev('a', { txSource: 'none' })], [btn('x', [pin('a', 0, 1, true)])]);
  h.conns.a.setFallback();
  const run = h.engine.fire('x', { user: 'op' });
  await h.result(run.id);
  assert.strictEqual(h.log.find((e) => e.event === 'step').detail, 'via HTTP fallback (WebSocket down)');
});

// ---- webhooks ----

function notifierHarness(webhooks) {
  const clock = fakeClock();
  const timer = fakeTimer(clock);
  const cfg = validConfig();
  cfg.settings.notifications.webhooks = webhooks;
  const calls = [];
  const answers = [];
  const httpFake = {
    async request(r) {
      calls.push({ url: r.url, body: JSON.parse(r.body), headers: r.headers, method: r.method });
      const a = answers.length ? answers.shift() : { status: 204 };
      if (a.error) throw new Error(a.error);
      return { text: '', ms: 2, ...a };
    },
  };
  const errors = [];
  const n = new WebhookNotifier({ config: { get: () => cfg }, http: httpFake, clock, timer, app: { name: 'ssa2', version: '1.2.3' }, onError: (m) => errors.push(m) });
  return { n, calls, answers, timer, errors, cfg };
}

const hook = (id, events, extra = {}) => ({ id, name: id.toUpperCase(), url: `http://hooks.example/${id}`, enabled: true, events, ...extra });

test('webhooks: log entries map to events; only enabled hooks with that event get the generic JSON + text/content', async () => {
  const h = notifierHarness([hook('all', ['device-offline', 'device-online', 'run-failed', 'override', 'restore']), hook('runs', ['run-failed']), hook('off', ['device-offline'], { enabled: false })]);
  const t = '2026-12-15T10:00:00.000Z';
  h.n.observe({ t, event: 'device-offline', device: 'remotius', title: 'REMOTIUS', reason: 'link lost' });
  h.n.observe({ t, event: 'device-online', device: 'remotius', title: 'REMOTIUS', ms: 61400 });
  h.n.observe({ t, event: 'end', run: 'r1', button: 'b40', title: '40 m', user: 'op', result: 'failed', reason: 'step 2: timeout' });
  h.n.observe({ t, event: 'end', run: 'r2', button: 'b40', title: '40 m', result: 'failed', dry: true }); // test run: no
  h.n.observe({ t, event: 'end', run: 'r3', button: 'b40', title: '40 m', result: 'replaced' }); // not a failure
  h.n.observe({ t, event: 'end', run: 'r4', button: 'b40', title: '40 m', result: 'cancelled' });
  h.n.observe({ t, event: 'override', run: 'r5', button: 'b40', title: '40 m', device: 'remotius', by: 'admin' });
  h.n.observe({ t, event: 'override', title: 'Bank view', user: 'op', device: 'wt32', reason: 'bank view: S/0/1' });
  h.n.observe({ t, event: 'restore', user: 'admin', title: 'Backup restore', from: '2026-12-01T00:00:00.000Z' });
  h.n.observe({ t, event: 'step', run: 'r1' }); // no event
  await flush();
  assert.deepStrictEqual(h.calls.map((c) => `${c.url} ${c.body.event}`), [
    'http://hooks.example/all device-offline', 'http://hooks.example/all device-online',
    'http://hooks.example/all run-failed', 'http://hooks.example/runs run-failed',
    'http://hooks.example/all override', 'http://hooks.example/all override', 'http://hooks.example/all restore',
  ]);
  assert.deepStrictEqual(h.calls[0].body, {
    event: 'device-offline', time: t, text: 'REMOTIUS is offline: link lost', content: 'REMOTIUS is offline: link lost',
    app: 'ssa2 1.2.3', device: { id: 'remotius', name: 'REMOTIUS' },
  });
  assert.deepStrictEqual([h.calls[0].method, h.calls[0].headers['Content-Type']], ['POST', 'application/json']);
  assert.strictEqual(h.calls[1].body.text, 'REMOTIUS is back online after 61 s');
  assert.deepStrictEqual([h.calls[2].body.text, h.calls[2].body.user, h.calls[2].body.run], ['"40 m" failed: step 2: timeout', 'op', { id: 'r1', buttonId: 'b40', title: '40 m' }]);
  assert.strictEqual(h.calls[4].body.text, 'admin overrode the unknown TX state of REMOTIUS in "40 m"');
  assert.strictEqual(h.calls[5].body.text, 'op overrode the unknown TX state of WT32 (bank view: S/0/1)');
  assert.strictEqual(h.calls[6].body.text, 'Backup restored by admin (backup from 2026-12-01T00:00:00.000Z)');
});

test('webhooks: non-2xx and network errors are retried twice (2 s, 10 s), then kept as the last result', async () => {
  const h = notifierHarness([hook('w', ['restore'])]);
  const states = [];
  h.n.on('state', (id, r) => states.push(`${id} ${r.ok}`));
  h.answers.push({ status: 500 }, { error: 'down' }, { status: 200 });
  h.n.observe({ t: 'x', event: 'restore', user: 'a' });
  await h.timer.advance(1999);
  assert.strictEqual(h.calls.length, 2 - 1);
  await h.timer.advance(1);
  assert.strictEqual(h.calls.length, 2);
  await h.timer.advance(10000);
  assert.strictEqual(h.calls.length, 3);
  assert.deepStrictEqual(states, ['w true']);
  h.answers.push({ status: 404 }, { status: 404 }, { error: 'gone' });
  h.n.observe({ t: 'x', event: 'restore', user: 'a' });
  await h.timer.advance(12000);
  assert.strictEqual(h.calls.length, 6);
  assert.deepStrictEqual({ ok: h.n.state().w.ok, error: h.n.state().w.error }, { ok: false, error: 'gone' });
  assert.match(h.errors[0], /webhook "W" failed for restore: gone/);
  h.answers.push({ status: 500 });
  h.n.observe({ t: 'x', event: 'restore', user: 'a' });
  await flush();
  h.n.close(); // server stops: the pending retry ends
  await h.timer.advance(20000);
  assert.strictEqual(h.calls.length, 7);
});

test('webhook test sends one "test" event and reports the HTTP status', async () => {
  const h = notifierHarness([]);
  h.answers.push({ status: 403 });
  assert.deepStrictEqual(await h.n.test({ url: 'http://x.example/h' }, { user: 'admin' }), { ok: false, status: 403, ms: 2 });
  assert.strictEqual(h.calls[0].body.text, 'Test notification from SSA² (sent by admin)');
});

test('API: webhook test against a real endpoint, last results, outage state; operators get 403', async (t) => {
  const { createApp } = require('../src/app/App');
  const { tempDir, client } = require('./fixtures');
  const got = [];
  const sink = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => { got.push(JSON.parse(b)); res.writeHead(204); res.end(); });
  });
  await new Promise((r) => sink.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => sink.close(r)));
  const app = await createApp({ dataDir: tempDir(t), log: () => {}, scanner: { scan: async () => [] } });
  t.after(() => app.close());
  const port = await app.listen(0);
  const c = client(`http://127.0.0.1:${port}`);
  await c.call('POST', '/api/auth/setup', { name: 'admin', password: 'geheim123' });
  const url = `http://127.0.0.1:${sink.address().port}/hook`;
  const ok = await c.call('POST', '/api/notifications/test', { url });
  assert.deepStrictEqual([ok.status, ok.data.ok, ok.data.status, got[0].event], [200, true, 204, 'test']);
  const bad = await c.call('POST', '/api/notifications/test', { url: 'ftp://x' });
  assert.strictEqual(bad.status, 400);
  const down = await c.call('POST', '/api/notifications/test', { url: 'http://127.0.0.1:1/x' });
  assert.deepStrictEqual([down.status, down.data.ok], [200, false]);
  assert.match(down.data.error, /not reachable/);
  assert.deepStrictEqual((await c.call('GET', '/api/notifications')).data, { results: {} });
  assert.deepStrictEqual((await c.call('GET', '/api/watch')).data, {});
  await c.call('POST', '/api/users', { name: 'op', password: 'bediener1', role: 'operator' });
  const op = client(`http://127.0.0.1:${port}`);
  await op.call('POST', '/api/auth/login', { name: 'op', password: 'bediener1' });
  assert.strictEqual((await op.call('POST', '/api/notifications/test', { url })).status, 403);
  assert.strictEqual((await op.call('GET', '/api/watch')).status, 200);
});
