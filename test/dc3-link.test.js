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
  const dev = { values: [0, 0], ws: 'ok', http: true, received: [], sockets: new Set() };
  const status = () => JSON.stringify({ B0: dev.values[0], B1: dev.values[1], LockStatus: false });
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
      ws.on('close', () => dev.sockets.delete(ws));
      ws.on('message', (d) => {
        const text = d.toString();
        dev.received.push(`ws ${text}`);
        if (dev.ws !== 'ok') return;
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
  await new Promise((r) => setTimeout(r, 350));
  const beats = dev.received.filter((x) => x === 'ws G').length;
  assert.ok(beats >= 3 && beats <= 6, `about one G per 100 ms, got ${beats}`);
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
