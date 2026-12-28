'use strict';
// Phase 11: emergency stop, status API + counters, Overview positions, token rights, /execute actions.
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { createApp } = require('../src/app/App');
const { StatusService } = require('../src/core/StatusService');
const { TokenService } = require('../src/core/auth/TokenService');
const { validConfig, tempDir, fakeClock, client, fakeConnection } = require('./fixtures');
const { dev, pin, btn, engineHarness } = require('./harness');

test('emergency stop: running and queued runs are cancelled and rolled back, no error chain, logged once', async () => {
  const h = engineHarness([dev('a'), dev('b')], [
    btn('long', [pin('a', 0, 1, true, 60000)], [pin('a', 1, 0, true)]),
    btn('wait', [pin('b', 0, 2, true)]),
  ]);
  const long = h.engine.fire('long', { user: 'op' });
  await h.timer.advance(10);
  assert.deepStrictEqual(h.conns.a.sent, ['s/0/1/1']);
  h.conns.b.ptt(0, true);
  const wait = h.engine.fire('wait', { user: 'op' });
  await h.timer.advance(10);
  assert.strictEqual(h.engine.queued, 1);

  const { stopped } = h.engine.stopAll({ user: 'admin' });
  assert.deepStrictEqual(stopped.map((r) => r.title), ['long', 'wait']);
  const a = await h.result(long.id, 1000);
  const b = await h.result(wait.id, 1000);
  assert.deepStrictEqual([a.state, a.reason, b.state], ['cancelled', 'emergency stop by admin', 'cancelled']);
  assert.deepStrictEqual(h.conns.a.sent, ['s/0/1/1', 'S/0/0'], 'rolled back, error chain not run');
  assert.deepStrictEqual(h.conns.b.sent, [], 'the queued run never switched');
  const e = h.log.filter((x) => x.event === 'emergency-stop');
  assert.deepStrictEqual(e.map((x) => [x.user, x.runs]), [['admin', ['long', 'wait']]]);
  assert.match(h.warnings.at(-1), /Emergency stop by admin: 2 chain\(s\) stopped/);

  assert.deepStrictEqual(h.engine.stopAll({}).stopped, [], 'nothing running');
  assert.match(h.warnings.at(-1), /no chain was running/);
});

function statusDeps() {
  const devices = new EventEmitter();
  const infos = { a: { online: true, reach: 'online', via: 'ws', latencyMs: 4, status: { values: [5, 6, 7] }, api: { version: '1.0', state: 'ok', text: 'API 1.0' } } };
  devices.info = (id) => infos[id] || null;
  const radios = new EventEmitter();
  radios.info = () => ({ online: true, usable: true, tx: { hz: 14200000, mode: 'USB' }, transmitting: true, interlock: 'TRANSMITTING', ssaReady: true });
  const cfg = validConfig();
  cfg.devices = [dev('a', { banks: 2, host: 'secret.host' })];
  cfg.flexRadios[0].host = '10.9.8.7';
  return {
    devices, radios, infos,
    guard: { state: () => 'tx', activeSources: () => ({ ptt: [0], flex: ['flex'] }) },
    engine: { runs: () => [
      { id: 'r1', title: 'x', source: 'ui', user: 'op', state: 'running', phase: 'main', final: false, reason: '', waiting: null, startedAt: 0, endedAt: null, dryRun: false },
      { id: 'r0', title: 'y', source: 'ui', user: 'op', state: 'done', phase: 'end', final: true, reason: '', waiting: null, startedAt: 0, endedAt: 5, dryRun: false },
      { id: 'rc', title: 'c', source: 'execute', user: 'token "Deck"', state: 'cancelled', phase: 'end', final: true, reason: 'stopped by op', waiting: null, startedAt: 0, endedAt: 4, dryRun: false },
      { id: 're', title: 'e', source: 'ui', user: 'op', state: 'cancelled', phase: 'end', final: true, reason: 'emergency stop by admin', waiting: null, startedAt: 0, endedAt: 3, dryRun: false },
      { id: 'rt', title: 'z', dryRun: true, startedAt: 0 }], queued: 0 },
    rules: { current: () => ({ fired: 'r20', pending: null }) },
    config: { get: () => structuredClone(cfg) },
  };
}

test('status service: devices, Flex, runs, counters since start and today; no hosts', () => {
  const clock = fakeClock(Date.parse('2026-12-15T22:00:00Z'));
  const d = statusDeps();
  const s = new StatusService({ ...d, clock, app: { name: 'ssa', version: '1.2.3' }, dayOf: (ms) => new Date(ms).toISOString().slice(0, 10) });
  s.observe({ event: 'start' });
  s.observe({ event: 'start', dry: true });
  s.observe({ event: 'end', result: 'failed' });
  s.observe({ event: 'end', result: 'done' });
  s.observe({ event: 'override' });
  s.observe(null);
  d.devices.emit('device', { id: 'a', online: true });
  d.devices.emit('device', { id: 'a', online: true });
  assert.strictEqual(s.status().counters.sinceStart.reconnects, 0, 'first online is no reconnect');
  d.devices.emit('device', { id: 'a', online: false });
  d.devices.emit('device', { id: 'a', online: true });
  d.radios.emit('radio', { id: 'flex', online: false });
  d.radios.emit('radio', { id: 'flex', online: true });
  d.radios.emit('radio', null);
  clock.t += 65000;
  const st = s.status();
  assert.deepStrictEqual(st.app, { name: 'ssa', version: '1.2.3' });
  assert.strictEqual(st.uptimeS, 65);
  assert.deepStrictEqual(st.counters.sinceStart, { runs: 1, errors: 1, overrides: 1, reconnects: 1 });
  assert.deepStrictEqual(st.devices[0], {
    id: 'a', name: 'A', simulated: false, reach: 'online', online: true, transport: 'ws', via: 'ws', latencyMs: 4,
    apiVersion: '1.0', apiState: 'ok', banks: [5, 6], tx: 'tx', ptt: { active: true, pttBanks: [0], flex: ['flex'] },
  });
  assert.deepStrictEqual(st.flex[0], {
    id: 'flex', name: 'FLEX-6600', simulated: false, enabled: true, online: true, usable: true, txHz: 14200000, mode: 'USB',
    transmitting: true, interlock: 'TRANSMITTING', ssaReady: true, rulesEnabled: true, rule: { fired: 'r20', pending: null },
  });
  assert.deepStrictEqual([st.runs.active.map((r) => r.id), st.runs.last.map((r) => r.id)], [['r1'], ['r0', 'rc', 're']], 'test runs are left out');
  const pub = JSON.stringify(st.runs);
  assert.ok(!/"user"|"op"|Deck|admin/.test(pub), 'no login or token names in the public status');
  assert.deepStrictEqual(st.runs.last.slice(1).map((r) => r.reason), ['stopped by a user', 'emergency stop']);
  assert.ok(!JSON.stringify(st).includes('secret.host') && !JSON.stringify(st).includes('10.9.8.7'), 'no hosts');

  clock.t = Date.parse('2026-12-16T00:00:01Z'); // next day: today starts at zero, since start stays
  assert.deepStrictEqual(s.status().counters.today, { day: '2026-12-16', runs: 0, errors: 0, overrides: 0, reconnects: 0 });
  s.observe({ event: 'start' });
  assert.deepStrictEqual([s.status().counters.today.runs, s.status().counters.sinceStart.runs], [1, 2]);
  d.infos.a = undefined; // a device without a connection yet
  assert.deepStrictEqual([s.status().devices[0].reach, s.status().devices[0].banks], ['connecting', null]);
});

test('tokens v3: rights per token, checked on use; new tokens default to "fire"', async () => {
  const docs = new Map();
  const store = { async read(n) { return docs.get(n) ?? null; }, async write(n, d) { docs.set(n, structuredClone(d)); } };
  let n = 0;
  const svc = new TokenService(store, { token: () => `tokentokentoken${++n}` }, fakeClock());
  const t = await svc.create({ name: 'Deck', enabled: true, windows: [] });
  assert.deepStrictEqual(t.rights, ['fire']);
  await svc.use(t.token, '', { right: 'fire' });
  await assert.rejects(svc.use(t.token, '', { right: 'stop' }), { status: 403, message: 'token "Deck" may not press the emergency stop' });
  const u = await svc.update(t.id, { rights: ['stop', 'switch'] });
  assert.deepStrictEqual(u.rights, ['switch', 'stop'], 'kept in the fixed order');
  await assert.rejects(svc.update(t.id, { rights: ['fly', 'stop', 'stop'] }), (e) => e.issues.map((i) => i.path).join() === 'rights[0],rights');
  await assert.rejects(svc.update(t.id, { rights: 'all' }), (e) => e.issues[0].path === 'rights');
  assert.deepStrictEqual(TokenService.validateDoc({ schemaVersion: 3, tokens: [{ ...u, rights: undefined }] }).map((i) => i.path), ['tokens[0].rights']);
  const none = await svc.create({ name: 'None', enabled: true, windows: [], rights: [] });
  await assert.rejects(svc.use(none.token, '', { right: 'fire' }), { status: 403 });
});

const offlineRadio = (radio) => Object.assign(new EventEmitter(), {
  radio, online: false, interlock: null, tx: null, sliceList: [], programs: [], start() {}, async close() {},
  async command() { throw new Error('not connected'); }, async setInterlockReady() { throw new Error('not connected'); },
});

async function station(t) {
  const conns = {};
  const app = await createApp({
    dataDir: tempDir(t), log: () => {}, createConnection: (d) => { conns[d.id] = fakeConnection(d); return conns[d.id]; },
    createRadio: offlineRadio,
  });
  const port = await app.listen(0);
  t.after(() => app.close());
  const base = `http://127.0.0.1:${port}`;
  const admin = client(base);
  await admin.call('POST', '/api/auth/setup', { name: 'admin', password: 'geheim123' });
  const cfg = validConfig();
  cfg.buttons[0].steps = [pin('remotius', 0, 1, true, 60000)];
  cfg.buttons[0].errorSteps = [];
  cfg.rules = []; // the radio is offline here: as a TX source it would make remotius "unknown"
  assert.strictEqual((await admin.call('PUT', '/api/config', { revision: 1, config: cfg })).status, 200);
  await admin.call('POST', '/api/users', { name: 'op', password: 'bediener1', role: 'operator' });
  const op = client(base);
  await op.call('POST', '/api/auth/login', { name: 'op', password: 'bediener1' });
  return { app, base, admin, op, conns, anon: client(base) };
}

test('API: open status with CORS, emergency stop, Overview positions (operator), snapshot preview + file load', async (t) => {
  const { app, admin, op, anon, conns } = await station(t);
  let r = await anon.call('GET', '/api/status');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.headers.get('access-control-allow-origin'), '*');
  assert.deepStrictEqual(r.data.devices.map((d) => d.id), ['remotius', 'wt32']);
  assert.ok(!JSON.stringify(r.data).includes('wt32.local'), 'no hosts');
  assert.strictEqual((await anon.call('GET', '/api/config')).headers.get('access-control-allow-origin'), null, 'only the status route');

  const run = (await op.call('POST', '/api/buttons/b20/fire')).data;
  assert.strictEqual((await anon.call('POST', '/api/emergency-stop')).status, 401);
  r = await op.call('POST', '/api/emergency-stop');
  assert.deepStrictEqual([r.status, r.data.stopped.map((x) => x.id)], [200, [run.id]]);
  await app.engine.runs().find((x) => x.id === run.id);
  r = await anon.call('GET', '/api/status');
  assert.strictEqual(r.data.counters.sinceStart.runs, 1);

  r = await op.call('PUT', '/api/overview/positions', { positions: { 'device:remotius': { x: 0.25, y: 0.123456 }, 'flex:flex': { x: 1, y: 0 } } });
  assert.strictEqual(r.status, 200);
  const cfg = (await admin.call('GET', '/api/config')).data.config;
  assert.deepStrictEqual([cfg.devices[0].pos, cfg.flexRadios[0].pos], [{ x: 0.25, y: 0.1235 }, { x: 1, y: 0 }]);
  const rev = r.data.revision;
  assert.strictEqual((await op.call('PUT', '/api/overview/positions', { positions: { 'device:remotius': { x: 0.25, y: 0.1235 } } })).data.revision, rev, 'unchanged = not saved');
  r = await op.call('PUT', '/api/overview/positions', { positions: { 'device:nope': { x: 0, y: 0 }, 'x:y': null } });
  assert.deepStrictEqual([r.status, r.data.issues.map((i) => i.path)], [400, ['positions.device:nope', 'positions.x:y']]);
  assert.strictEqual((await op.call('PUT', '/api/overview/positions', { positions: { 'device:remotius': { x: 2, y: 0 } } })).status, 400);
  assert.strictEqual((await op.call('PUT', '/api/overview/positions', { positions: [] })).status, 400);
  assert.strictEqual((await op.call('PUT', '/api/overview/positions', { positions: { 'device:remotius': null } })).status, 200);
  await app.audit.queue;

  // snapshot preview + load from a file (not saved), offline device refused unless reachable only
  conns.remotius.status.values = [1, 2, 0, 0, 0];
  conns.wt32.status.values = [3, 0];
  assert.strictEqual((await op.call('POST', '/api/snapshots', { name: 's1', devices: ['remotius', 'wt32'] })).status, 200);
  conns.remotius.status.values = [0, 2, 0, 0, 0];
  r = await op.call('GET', '/api/snapshots/s1/preview');
  assert.deepStrictEqual([r.data.changes, r.data.devices[0].banks[0]], [1, { bank: 0, stored: 1, now: 0, changed: true }]);
  const file = (await admin.call('GET', '/api/export/snapshot?name=s1')).data; // export = config.write
  conns.wt32.setLink(false);
  r = await op.call('POST', '/api/snapshot-file/preview', { file });
  assert.deepStrictEqual([r.status, r.data.snapshot.name, r.data.preview.unreachable], [200, 's1', ['WT32 (offline)']]);
  r = await op.call('POST', '/api/snapshot-file/load', { file });
  assert.deepStrictEqual([r.status, r.data.code], [409, 'unreachable']);
  r = await op.call('POST', '/api/snapshot-file/load', { file, reachableOnly: true });
  assert.deepStrictEqual([r.status, r.data.run.title, r.data.skipped], [200, 'Snapshot s1 (file)', ['WT32 (offline)']]);
  r = await op.call('POST', '/api/snapshots/s1/load', {});
  assert.deepStrictEqual([r.status, r.data.code], [409, 'unreachable']);
  r = await op.call('POST', '/api/snapshot-file/preview', { file: { ...file, kind: 'chain', buttons: [] } });
  assert.strictEqual(r.status, 400);
  r = await op.call('POST', '/api/snapshot-file/preview', { file: file.snapshot });
  assert.deepStrictEqual([r.status, r.data.snapshot.name], [200, 's1'], 'a bare snapshot document works too');
  r = await op.call('POST', '/api/snapshot-file/preview', { file: { devices: [] } });
  assert.strictEqual(r.status, 400);
});

test('/execute: one action per call, each needs its token right; relay sync, flex rules, snapshot, stop', async (t) => {
  const { app, admin, anon, conns } = await station(t);
  const tok = (await admin.call('POST', '/api/tokens', { name: 'Deck', enabled: true, validFrom: null, validUntil: null, windows: [] })).data;
  const ex = (q) => anon.call('GET', `/execute?${q}&token=${tok.token}`);
  let r = await ex('stop=all');
  assert.deepStrictEqual([r.status, r.data.error], [403, 'token "Deck" may not press the emergency stop']);
  r = await ex('device=wt32&bank=1&value=3');
  assert.deepStrictEqual([r.status, r.data.error], [403, 'token "Deck" may not switch relays and banks']);
  assert.strictEqual((await ex('command=b20&stop=all')).status, 400, 'two actions');
  assert.strictEqual((await anon.call('GET', '/execute?token=x')).status, 400);
  await admin.call('PUT', `/api/tokens/${tok.id}`, { rights: ['fire', 'snapshot', 'flex', 'switch', 'stop'] });

  r = await ex('device=REMOTIUS&bank=0&pin=2&on=1');
  assert.deepStrictEqual([r.status, r.data], [200, { device: 'remotius', bank: 0, value: 4 }], 'by name, synchronous');
  r = await ex('device=wt32&bank=1&value=3');
  assert.deepStrictEqual([r.status, r.data.value], [200, 3]);
  for (const [q, status] of [['device=wt32&bank=1', 400], ['device=wt32&bank=1&pin=0&on=2', 400], ['device=wt32&bank=x&value=1', 400],
    ['device=nope&bank=0&value=1', 404], ['device=wt32&bank=9&value=1', 400], ['device=', 400]]) {
    assert.strictEqual((await ex(q)).status, status, q);
  }
  conns.remotius.ptt(0, true);
  r = await ex('device=remotius&bank=1&pin=0&on=1');
  assert.deepStrictEqual([r.status, r.data.code], [409, 'tx'], 'never queued');
  conns.remotius.ptt(0, false);

  r = await ex('flex=flex-6600&rules=off');
  assert.deepStrictEqual([r.status, r.data.rulesEnabled], [200, false]);
  assert.strictEqual(app.config.get().flexRadios[0].rulesEnabled, false);
  assert.strictEqual((await ex('flex=flex&rules=maybe')).status, 400);
  assert.strictEqual((await ex('flex=nope&rules=on')).status, 404);

  conns.wt32.status.values = [0, 3];
  await admin.call('POST', '/api/snapshots', { name: 's1', devices: ['wt32'] });
  conns.wt32.setLink(false);
  r = await ex('snapshot=s1');
  assert.deepStrictEqual([r.status, r.data.code, r.data.unreachable], [409, 'unreachable', ['WT32 (offline)']]);
  conns.wt32.setLink(true);
  r = await ex('snapshot=s1');
  assert.deepStrictEqual([r.status, r.data.title, r.data.skipped], [202, 'Snapshot s1', []]);

  const fired = await ex('command=b20');
  assert.strictEqual(fired.status, 202);
  assert.strictEqual((await ex('stop=now')).status, 400);
  r = await ex('stop=all');
  assert.ok(r.data.stopped.some((x) => x.id === fired.data.run));
  await app.runLog.queue;
  const entries = await app.runLog.read((await app.runLog.days())[0]);
  assert.ok(entries.some((e) => e.event === 'emergency-stop' && e.user === 'token "Deck"' && e.source === 'execute'));
  assert.ok(entries.some((e) => e.event === 'bank' && e.user === 'token "Deck"'));
  assert.ok(entries.some((e) => e.event === 'start' && e.source === 'execute' && e.title === 'Snapshot s1'));
});

test('/execute rights matrix: every action refused without its right; clone-only and outside the window refuse all', async (t) => {
  const { admin, anon } = await station(t);
  const mk = async (name, extra) => (await admin.call('POST', '/api/tokens', { name, enabled: true, validFrom: null, validUntil: null, windows: [], ...extra })).data;
  const fire = await mk('FireOnly', { rights: ['fire'] });
  const snap = await mk('SnapOnly', { rights: ['snapshot'] });
  const cloneOnly = await mk('CloneOnly', { rights: [], clone: true });
  const later = await mk('Later', { rights: ['fire', 'snapshot', 'flex', 'switch', 'stop'], validFrom: '2099-01-01T00:00:00.000Z' });
  const ex = (tk, q) => anon.call('GET', `/execute?${q}&token=${tk.token}`);
  const actions = { fire: 'command=b20', snapshot: 'snapshot=s1', flex: 'flex=flex&rules=on', switch: 'device=wt32&bank=1&value=3', stop: 'stop=all' };
  for (const [right, q] of Object.entries(actions)) {
    if (right !== 'fire') assert.strictEqual((await ex(fire, q)).status, 403, `fire-only: ${q}`);
    if (right !== 'snapshot') assert.strictEqual((await ex(snap, q)).status, 403, `snapshot-only: ${q}`);
    assert.strictEqual((await ex(cloneOnly, q)).status, 403, `clone-only: ${q}`);
    assert.strictEqual((await ex(later, q)).status, 403, `not valid yet: ${q}`);
  }
  assert.strictEqual((await ex(fire, actions.fire)).status, 202);
});
