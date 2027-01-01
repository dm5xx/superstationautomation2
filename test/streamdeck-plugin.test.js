'use strict';
// The plugin for the Elgato software: its package (profiles for every size) and plugin.js against a fake Elgato software
// and a fake SSA².
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { WebSocketServer } = require('ws');
const { PluginPackage, DECKS, ACTION } = require('../src/core/deck/PluginPackage');
const { readFolder } = require('../src/adapters/readFolder');
const { Plugin, startValues, socketAddress } = require('../src/streamdeck/plugin');
const { unzip } = require('./deck-helpers');

const DIR = path.join(__dirname, '..', 'src', 'streamdeck');
const ROOT = 'com.dm5xx.ssa2.sdPlugin/';
const until = async (fn, what) => {
  for (let i = 0; i < 500; i++) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 10)); }
  return assert.fail(what || String(fn));
};

test('package: every file the manifest names is there; a profile with an SSA² key on every place', async () => {
  let now = 1800000000000;
  const pack = new PluginPackage({ files: () => readFolder(DIR), version: '1.2.3-beta', clock: { now: () => now } });
  const files = unzip(await pack.build({ address: 'http://h:1', dashboard: null }));
  const m = JSON.parse(files[`${ROOT}manifest.json`]);
  assert.match(m.Version, /^1\.2\.3\.\d+$/);
  for (const f of [m.CodePath, `${m.Icon}.png`, `${m.CategoryIcon}.png`, `${m.Actions[0].Icon}.png`, `${m.Actions[0].States[0].Image}.png`, m.Actions[0].PropertyInspectorPath]) assert.ok(files[ROOT + f], f);
  assert.deepStrictEqual(m.Profiles.map((p) => p.DeviceType), [0, 1, 2, 7, 9, 13]);
  for (const [i, d] of DECKS.entries()) {
    const p = unzip(files[`${ROOT}${m.Profiles[i].Name}.streamDeckProfile`]);
    const top = Object.keys(p).find((n) => /sdProfile\/manifest\.json$/.test(n));
    const { Pages, Device } = JSON.parse(p[top]);
    assert.strictEqual(Device.Model, d.model);
    const page = JSON.parse(p[top.replace('manifest.json', `Profiles/${Pages.Pages[0].toUpperCase()}/manifest.json`)]);
    assert.ok(p[top.replace('manifest.json', `Profiles/${Pages.Default.toUpperCase()}/manifest.json`)] && Pages.Default !== Pages.Pages[0], 'an empty default page of its own');
    const actions = page.Controllers[0].Actions;
    assert.strictEqual(Object.keys(actions).length, d.columns * d.rows, d.id);
    assert.ok(actions[`${d.columns - 1},${d.rows - 1}`].UUID === ACTION && ACTION === m.Actions[0].UUID);
  }
  now += 60000;
  const later = JSON.parse(unzip(await pack.build({ address: 'http://h:1', dashboard: null }))[`${ROOT}manifest.json`]);
  assert.ok(Number(later.Version.split('.')[3]) > Number(m.Version.split('.')[3]), 'a later download is newer for the Elgato software');
});

test('plugin: start values and addresses', () => {
  const v = startValues(['node', 'plugin.js', '-port', '28196', '-pluginUUID', 'U', '-registerEvent', 'registerPlugin', '-info', '{"devices":[]}']);
  assert.deepStrictEqual(v, { port: '28196', uuid: 'U', event: 'registerPlugin', info: { devices: [] }, own: null });
  assert.strictEqual(socketAddress('http://h:3000'), 'ws://h:3000/deck');
  assert.strictEqual(socketAddress('https://h'), 'wss://h/deck');
  assert.strictEqual(socketAddress('ftp://h'), null);
  assert.strictEqual(socketAddress(null), null);
});

/** A server that keeps what it gets. */
async function fake(t) {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => wss.on('listening', r));
  t.after(() => { for (const c of wss.clients) c.terminate(); wss.close(); });
  const f = { port: wss.address().port, got: [], clients: 0, wss };
  wss.on('connection', (ws) => { f.clients += 1; f.ws = ws; ws.on('message', (d) => f.got.push(JSON.parse(d))); });
  f.send = (m) => f.ws.send(JSON.stringify(m));
  return f;
}

async function start(t, { stored = {}, own, times } = {}) {
  const host = await fake(t);
  const ssa = await fake(t);
  const address = `http://127.0.0.1:${ssa.port}`;
  const exits = [];
  const plugin = new Plugin({
    port: host.port, uuid: 'U', event: 'registerPlugin', info: { devices: [{ id: 'D', size: { columns: 3, rows: 2 } }] },
    own: own === undefined ? { address, dashboard: 'contest', madeAt: 5 } : own, exit: () => exits.push(1), times,
  });
  t.after(() => { for (const d of plugin.decks.values()) d.close(); plugin.host.close(); });
  await until(() => host.got.length >= 2);
  const key = (event, column, row, context) => host.send({ event, action: ACTION, context, device: 'D', payload: { coordinates: { column, row }, isInMultiAction: false, settings: {} } });
  for (let i = 0; i < 6; i++) key('willAppear', i % 3, Math.floor(i / 3), `c${i}`);
  host.send({ event: 'didReceiveGlobalSettings', payload: { settings: stored } });
  const image = (context) => decodeURIComponent((host.got.filter((m) => m.event === 'setImage' && m.context === context).at(-1) || { payload: { image: '' } }).payload.image);
  return { host, ssa, address, plugin, key, image, exits };
}

test('plugin: registers, connects to the address of the download, shows pictures, reports presses', async (t) => {
  const { host, ssa, key, image, address, exits } = await start(t);
  assert.deepStrictEqual(host.got.slice(0, 2), [{ event: 'registerPlugin', uuid: 'U' }, { event: 'getGlobalSettings', context: 'U' }]);
  const hello = await until(() => ssa.got.find((m) => m.type === 'hello' && m.cells.length === 6));
  assert.deepStrictEqual([hello.columns, hello.rows, hello.dashboard], [3, 2, 'contest']);
  assert.deepStrictEqual(host.got.find((m) => m.event === 'setGlobalSettings').payload, { address, dashboard: 'contest', taken: 5, dashboards: {} });
  key('keyDown', 1, 0, 'c1');
  await until(() => host.got.some((m) => m.event === 'showAlert'), 'a press without a picture is refused visibly');
  ssa.send({ type: 'keys', rev: 7, keys: { 4: { svg: '<svg>40 m</svg>', text: '40 m', press: true } } });
  await until(() => image('c4') === 'data:image/svg+xml,<svg>40 m</svg>');
  key('keyDown', 1, 1, 'c4');
  assert.deepStrictEqual(await until(() => ssa.got.find((m) => m.type === 'press')), { type: 'press', key: 4, rev: 7 });
  ssa.send({ type: 'place', dashboard: 'dx' });
  await until(() => host.got.some((m) => m.event === 'setGlobalSettings' && m.payload.dashboards.D === 'dx'), 'remembers the dashboard');
  for (let i = 0; i < 6; i++) key('willDisappear', i % 3, Math.floor(i / 3), `c${i}`);
  await until(() => ssa.ws.readyState === 3, 'no keys, no line');
  host.ws.close();
  await until(() => exits.length, 'ends with the Elgato software');
});

test('plugin: SSA² goes away: the keys say so, and it comes back by itself', async (t) => {
  const { ssa, image, host } = await start(t);
  await until(() => ssa.got.length);
  ssa.send({ type: 'keys', rev: 1, keys: { 0: { svg: '<svg>x</svg>', text: 'x', press: true } } });
  await until(() => /<svg>x/.test(image('c0')));
  ssa.ws.terminate();
  await until(() => /connected/.test(image('c0')), 'old pictures would be a lie');
  assert.doesNotMatch(image('c1'), /<text/);
  await until(() => ssa.clients === 2, 'tries again');
  host.send({ event: 'systemDidWakeUp' });
  await until(() => ssa.clients === 3, 'a new line after the PC slept');
});

test('plugin: a silent line: presses are refused, not kept for later; then the line is made again', async (t) => {
  const { ssa, host, key, image } = await start(t, { times: { stale: 300, silent: 900 } });
  await until(() => ssa.got.length);
  ssa.send({ type: 'keys', rev: 1, keys: { 0: { svg: '<svg>x</svg>', text: 'x', press: true } } });
  await until(() => /<svg>x/.test(image('c0')));
  await new Promise((r) => setTimeout(r, 400)); // the WLAN is gone: nobody closes the line, nothing is heard
  key('keyDown', 0, 0, 'c0');
  await until(() => host.got.some((m) => m.event === 'showAlert'));
  assert.ok(!ssa.got.some((m) => m.type === 'press'), 'it would switch long after the finger');
  await until(() => /connected/.test(image('c0')), 'given up');
});

test('plugin: a key that has just appeared has no meaning before its picture', async (t) => {
  const { ssa, host, key, image } = await start(t);
  await until(() => ssa.got.length);
  ssa.send({ type: 'keys', rev: 1, keys: { 0: { svg: '<svg>x</svg>', text: 'x', press: true }, 1: { svg: '<svg>y</svg>', text: 'y', press: true } } });
  await until(() => /<svg>y/.test(image('c1')));
  key('willDisappear', 0, 0, 'c0');
  key('willAppear', 0, 0, 'n0'); // another page of the Elgato software
  key('keyDown', 0, 0, 'n0');
  await until(() => host.got.some((m) => m.event === 'showAlert' && m.context === 'n0'));
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(!ssa.got.some((m) => m.type === 'press'));
  assert.doesNotMatch(image('n0'), /connected/, 'the line is there: no false alarm');
});

test('plugin: after the PC slept old pictures go at once, also when SSA² is not there yet', async (t) => {
  const { ssa, host, image } = await start(t);
  await until(() => ssa.got.length);
  ssa.send({ type: 'keys', rev: 1, keys: { 0: { svg: '<svg>x</svg>', text: 'x', press: true } } });
  await until(() => /<svg>x/.test(image('c0')));
  await new Promise((r) => setTimeout(r, 250)); // the keys are gathered
  ssa.wss.options.verifyClient = (_i, _done) => {}; // takes the line, never answers
  host.send({ event: 'systemDidWakeUp' });
  await until(() => /connected/.test(image('c0')));
});

test('plugin: an address typed in later stays until the next download; without any address the key says so', async (t) => {
  const typed = await start(t, { stored: { address: 'http://127.0.0.1:1', taken: 5, dashboards: {} } });
  await until(() => /connected/.test(typed.image('c0')));
  assert.strictEqual(typed.ssa.clients, 0);
  typed.host.send({ event: 'didReceiveGlobalSettings', payload: { settings: { address: typed.address, taken: 5, dashboards: {} } } });
  await until(() => typed.ssa.clients === 1);
  const none = await start(t, { own: null });
  await until(() => /missing/.test(none.image('c0')));
});

test('plugin: StreamDecks that are plugged in and out', async (t) => {
  const { host, ssa, plugin, key } = await start(t);
  await until(() => ssa.got.length);
  host.send({ event: 'deviceDidConnect', device: 'E', deviceInfo: { size: { columns: 8, rows: 4 } } });
  await until(() => plugin.decks.size === 2);
  key('willAppear', 0, 0, 'c9'); // keys are still being gathered when it is pulled out
  host.send({ event: 'deviceDidDisconnect', device: 'D' });
  await until(() => plugin.decks.size === 1 && ssa.ws.readyState === 3);
  const before = ssa.clients;
  await new Promise((r) => setTimeout(r, 300));
  assert.strictEqual(ssa.clients, before, 'an unplugged one does not connect again');
});

test('plugin and SSA² together: the real plugin shows the real station and switches it', async (t) => {
  const { appHarness, btn, bankStep, dev } = require('./harness');
  const { app, base, admin } = await appHarness(t);
  const cfg = structuredClone(app.config.get());
  cfg.devices = [dev('ant', { banks: 1, txSource: 'none' })];
  cfg.buttons = [btn('b1', [bankStep('ant', 0, 1)])];
  cfg.groups = [{ id: 'g', dashboardId: cfg.dashboards[0].id, name: 'Bands', collapsed: false, buttonIds: ['b1'] }];
  assert.strictEqual((await admin.call('PUT', '/api/config', { revision: app.config.revision, config: cfg })).status, 200);
  const { key, image, host } = await start(t, { own: { address: base, dashboard: null, madeAt: 1 } });
  await until(() => />b1</.test(image('c0')) && />STOP</.test(image('c5')));
  await new Promise((r) => setTimeout(r, 450));
  key('keyDown', 0, 0, 'c0');
  await until(() => app.engine.runs().some((r) => r.buttonId === 'b1' && r.state === 'done'));
  await until(() => /fill="#32cd32"/.test(image('c0')), 'filled: active');
  assert.ok(!host.got.some((m) => m.event === 'showAlert'));
});
