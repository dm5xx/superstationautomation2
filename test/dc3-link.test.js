'use strict';
// Phase 9: heartbeat, HTTP fallback and offline verdict of Dc3Connection against a small DC3 server on real sockets
// (station-sim cannot drop only the WebSocket or keep it open without answers).
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { WebSocketServer } = require('ws');
const { Dc3Connection } = require('../src/adapters/Dc3Connection');
const { bankCommand } = require('../src/core/exec/CommandBuilder');

/** DC3-like device: HTTP Get/ + /Set<b>/<v>, WebSocket /xxws. ws: 'ok' | 'silent' (open, never answers) | 'refuse'. */
async function fakeDc3(t) {
  const dev = { values: [0, 0], ws: 'ok', http: true, received: [], sockets: new Set(), locked: false };
  const status = () => JSON.stringify({ B0: dev.values[0], B1: dev.values[1], LockStatus: dev.locked });
  const server = http.createServer((req, res) => {
    dev.received.push(`http ${req.url}`);
    if (!dev.http) { req.socket.destroy(); return; }
    const m = /^\/Set(\d+)\/(\d+)$/.exec(req.url);
    if (m) dev.values[Number(m[1])] = Number(m[2]);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(status());
  });
  const wss = new WebSocketServer({ noServer: true, handleProtocols: (p) => [...p][0] });
  server.on('upgrade', (req, socket, head) => {
    if (dev.ws === 'refuse' || !dev.http) { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      dev.sockets.add(ws);
      dev.opened = (dev.opened || 0) + 1;
      if (dev.ws === 'drop') { ws.terminate(); return; } // accepts the WebSocket and drops it at once
      ws.on('close', () => dev.sockets.delete(ws));
      ws.on('message', (d) => {
        const text = d.toString();
        dev.received.push(`ws ${text}`);
        if (dev.ws !== 'ok' && !(dev.ws === 'mute' && text === 'G')) return; // mute: heartbeats yes, commands no
        if (dev.ws === 'mute' || dev.locked) { ws.send(status()); return; }
        const m = /^S\/(\d+)\/(\d+)$/.exec(text);
        if (m) dev.values[Number(m[1])] = Number(m[2]);
        ws.send(status());
      });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  dev.port = server.address().port;
  dev.dropWs = () => { for (const ws of dev.sockets) ws.terminate(); };
  t.after(() => { for (const ws of dev.sockets) ws.terminate(); server.closeAllConnections(); return new Promise((r) => server.close(r)); });
  return dev;
}

const device = (port, extra = {}) => ({
  id: 'd', name: 'DEV', kind: 'dc3', host: '127.0.0.1', port, transport: 'ws', banks: 2, txSource: 'none', holdMs: 0,
  heartbeatMs: 100, failLimit: 3, ...extra,
});

function connect(t, dev, extra) {
  const c = new Dc3Connection(device(dev.port, extra), { confirmMs: 500, backoffMs: [0, 50] });
  const events = [];
  c.on('online', (on) => events.push(`online:${on}`));
  c.on('link', (on) => events.push(`link:${on}`));
  c.events = events;
  c.start();
  t.after(() => c.close());
  return c;
}

const until = async (fn, ms = 3000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('condition not reached');
    await new Promise((r) => setTimeout(r, 5));
  }
};

test('heartbeat: "G" every heartbeatMs over the WebSocket, latency from the answer', async (t) => {
  const dev = await fakeDc3(t);
  const c = connect(t, dev);
  await until(() => c.linked && c.latencyMs !== null);
  assert.strictEqual(c.via, 'ws');
  const start = Date.now();
  const beats = () => dev.received.filter((x) => x === 'ws G').length;
  await until(() => beats() >= 4); // a loaded machine may be slow: wait for the beats, then check the rate
  const ms = Date.now() - start;
  assert.ok(beats() <= ms / 100 + 3, `not more than about one G per 100 ms: ${beats()} in ${ms} ms`);
  assert.ok(c.latencyMs >= 0 && c.latencyMs < 100);
  assert.ok(c.linked, 'answered beats keep the link');
});

test('silent WebSocket: failLimit missed beats drop the link; HTTP answers -> online via HTTP fallback, commands over HTTP', async (t) => {
  const dev = await fakeDc3(t);
  const c = connect(t, dev);
  await until(() => c.linked);
  dev.ws = 'silent';
  await until(() => !c.linked, 1000); // 3 beats * 100 ms
  dev.ws = 'refuse'; // reconnects fail, HTTP still answers
  await until(() => c.via === 'http-fallback');
  assert.strictEqual(c.online, true);
  assert.ok(!c.events.includes('online:false'), `never offline: ${c.events}`);
  const r = await c.switch(bankCommand(1, 7));
  assert.deepStrictEqual([r.via, r.status.values[1]], ['http-fallback', 7]);
  assert.ok(dev.received.includes('http /Set1/7'));
  dev.ws = 'ok'; // WebSocket back: commands take it again
  await until(() => c.linked, 2000);
  assert.strictEqual((await c.switch(bankCommand(0, 1))).via, 'ws');
});

test('offline only when WebSocket and HTTP Get/ both fail; after a heartbeat loss one failed Get/ decides', async (t) => {
  const dev = await fakeDc3(t);
  const c = connect(t, dev);
  await until(() => c.linked);
  dev.ws = 'silent';
  dev.http = false;
  const t0 = Date.now();
  await until(() => !c.online, 2000);
  const ms = Date.now() - t0;
  assert.ok(ms < 700, `3 missed beats + 1 failed Get/ (${ms} ms)`);
  assert.deepStrictEqual([c.checked, c.via, c.latencyMs], [true, null, null]);
  await assert.rejects(c.switch(bankCommand(0, 1)), /DEV not reachable/);
  dev.http = true;
  dev.ws = 'ok';
  await until(() => c.online && c.linked, 2000);
});

test('WebSocket closed by the device (reboot): online until failLimit Get/ fail', async (t) => {
  const dev = await fakeDc3(t);
  const c = connect(t, dev, { failLimit: 2 });
  await until(() => c.linked);
  dev.http = false;
  dev.dropWs();
  await until(() => !c.linked);
  assert.strictEqual(c.online, true, 'still online right after the WebSocket closed');
  await until(() => !c.online, 1000);
  assert.ok(dev.received.filter((x) => x === 'http /Get/').length <= 3, 'failed reconnects do not add Get/ polls');
});

test('device unreachable at start: "connecting" until failLimit Get/ fail, then offline; HTTP transport polls', async (t) => {
  const dev = await fakeDc3(t);
  dev.http = false;
  const c = connect(t, dev, { transport: 'http' });
  assert.deepStrictEqual([c.online, c.checked], [false, false]);
  await until(() => c.checked, 1000);
  assert.strictEqual(c.online, false);
  assert.deepStrictEqual(c.events, ['online:false']);
  dev.http = true;
  await until(() => c.online, 1000);
  assert.strictEqual(c.via, 'http');
});

test('an address the URL parser refuses: start() does not throw, the device ends offline and the reason is logged', async (t) => {
  const logs = [];
  const c = new Dc3Connection(device(5901, { host: '192.168.1.300' }), { backoffMs: [0, 50], log: (m) => logs.push(m) });
  t.after(() => c.close());
  c.start();
  assert.strictEqual(c.linked, false);
  assert.strictEqual(c.checked, false, 'connecting until failLimit Get/ failed');
  await until(() => c.checked);
  assert.strictEqual(c.online, false);
  assert.strictEqual(c.via, null);
  assert.strictEqual(logs.length, 1, 'said once, not at every retry');
  assert.match(logs[0], /DEV: .*192\.168\.1\.300.*Invalid URL/);
  await assert.rejects(c.switch(bankCommand(0, 1)), /DEV not reachable/);
});

test('a device that accepts the WebSocket and drops it at once is reconnected with backoff, not in a tight loop', async (t) => {
  const dev = await fakeDc3(t);
  dev.ws = 'drop';
  const c = new Dc3Connection(device(dev.port), { confirmMs: 500, backoffMs: [0, 100, 200] });
  c.start();
  t.after(() => c.close());
  await new Promise((r) => setTimeout(r, 700));
  // 0 + 100 + 200 + 200 ... -> about 4-5 connections in 700 ms (a reset on every open would give hundreds)
  assert.ok(dev.opened >= 2 && dev.opened <= 7, `opened ${dev.opened} times`);
});

test('FetchHttpClient reads at most maxText bytes of an endless answer and cancels the rest', async (t) => {
  const { FetchHttpClient } = require('../src/adapters/FetchHttpClient');
  let written = 0;
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    const chunk = Buffer.alloc(64 * 1024, 'a');
    const pump = () => { while (written < 200 * 1024 * 1024 && res.write(chunk)) written += chunk.length; };
    res.on('drain', pump);
    pump();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); return new Promise((r) => server.close(r)); });
  const r = await new FetchHttpClient().request({ method: 'GET', url: `http://127.0.0.1:${server.address().port}/`, timeoutMs: 5000, maxText: 1000 });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.text.length, 1000);
  assert.ok(written < 50 * 1024 * 1024, `server wrote ${written} bytes before the cancel`);
});

test('a command waiting for its confirmation fails at once when the WebSocket drops; the next one goes via HTTP', async (t) => {
  const dev = await fakeDc3(t);
  const c = connect(t, dev, { heartbeatMs: 5000 });
  await until(() => c.linked);
  dev.ws = 'mute';
  const started = Date.now();
  const p = c.switch(bankCommand(1, 5));
  await until(() => dev.received.includes('ws S/1/5'));
  dev.ws = 'refuse';
  dev.dropWs();
  await assert.rejects(p, /connection lost/);
  assert.ok(Date.now() - started < 400, 'not after the 500 ms confirm time');
  await until(() => c.via === 'http-fallback');
  const r = await c.switch(bankCommand(1, 6));
  assert.deepStrictEqual([r.via, r.status.values[1]], ['http-fallback', 6]);
  assert.strictEqual(dev.received.filter((x) => x.endsWith('S/1/5') || x.endsWith('Set1/5')).length, 1, 'the lost command is not sent again');
});

test('a locked device: a waiting command fails with "is locked"', async (t) => {
  const dev = await fakeDc3(t);
  const c = connect(t, dev, { heartbeatMs: 5000 });
  await until(() => c.linked);
  dev.locked = true;
  await assert.rejects(c.switch(bankCommand(0, 1)), /is locked/);
});
