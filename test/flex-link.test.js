'use strict';
// Phase 15: FlexConnection failure paths against a tiny TCP radio: interlock refused (backoff, no interlock),
// a command without an answer (timeout).
const test = require('node:test');
const assert = require('node:assert');
const net = require('node:net');
const { EventEmitter } = require('node:events');
const { FlexConnection } = require('../src/adapters/FlexConnection');
const { ProgramMemory, MAX_PER_RADIO } = require('../src/core/flex/ProgramMemory');
const { validConfig } = require('./fixtures');
const { appHarness } = require('./harness');
const { multiFlex, A, B } = require('./fake-multiflex');

/** Radio: greets V/H, answers every command with code 0, except "interlock create" when refuseInterlock is set
 * and commands in `silent` (no answer). */
async function fakeRadio(t) {
  const radio = { connects: 0, refuseInterlock: false, silent: new Set(), received: [] };
  const server = net.createServer((s) => {
    radio.connects += 1;
    s.write('V1.4.0.0\nH1234ABCD\n');
    let buf = '';
    s.on('data', (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        const m = /^C(\d+)\|(.*)$/.exec(line);
        if (!m) continue;
        radio.received.push(m[2]);
        if ([...radio.silent].some((x) => m[2].startsWith(x))) continue;
        if (m[2].startsWith('interlock create')) s.write(radio.refuseInterlock ? `R${m[1]}|50000016|\n` : `R${m[1]}|0|7\n`);
        else s.write(`R${m[1]}|0|\n`);
      }
    });
    s.on('error', () => {});
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  radio.port = server.address().port;
  t.after(() => new Promise((r) => { server.close(r); for (const c of radio.sockets || []) c.destroy(); }));
  server.on('connection', (c) => { (radio.sockets = radio.sockets || []).push(c); });
  return radio;
}

const until = async (fn, ms = 3000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('condition not reached');
    await new Promise((r) => setTimeout(r, 5));
  }
};

test('interlock refused: no interlock, reconnects with growing backoff (not every 1 s for ever)', async (t) => {
  const radio = await fakeRadio(t);
  radio.refuseInterlock = true;
  const logs = [];
  const c = new FlexConnection({ id: 'f', name: 'F', host: '127.0.0.1', port: radio.port }, { backoffMs: [50, 150, 400], log: (m) => logs.push(m) });
  c.start();
  t.after(() => c.close());
  await new Promise((r) => setTimeout(r, 700));
  assert.strictEqual(c.interlockId, null);
  await assert.rejects(c.setInterlockReady(false), /interlock does not exist/);
  assert.ok(radio.connects >= 2 && radio.connects <= 4, `connects ${radio.connects}: 50 + 150 + 400 ms backoff`);
  assert.ok(logs.some((m) => /interlock create refused/.test(m)));
});

test('a command without an answer rejects after its timeout; the connection stays usable', async (t) => {
  const radio = await fakeRadio(t);
  const c = new FlexConnection({ id: 'f', name: 'F', host: '127.0.0.1', port: radio.port }, { commandTimeoutMs: 150 });
  c.start();
  t.after(() => c.close());
  await until(() => c.interlockId === 7);
  radio.silent.add('slice tune');
  await assert.rejects(c.command('slice tune 0 14.2'), /did not answer "slice tune 0 14.2" within 150 ms/);
  assert.deepStrictEqual(await c.command('info'), { code: 0, hex: '0', message: '' });
  await c.setInterlockReady(false);
  assert.ok(radio.received.includes('interlock not_ready 7'));
});

test('a radio that no longer answers the ping is dropped and reconnected (dead link without FIN/RST)', async (t) => {
  const radio = await fakeRadio(t);
  const logs = [];
  const c = new FlexConnection({ id: 'f', name: 'F', host: '127.0.0.1', port: radio.port },
    { pingMs: 20, commandTimeoutMs: 150, pingTimeoutMs: 150, backoffMs: [20], log: (m) => logs.push(m) });
  const online = [];
  c.on('online', (on) => online.push(on));
  c.start();
  t.after(() => c.close());
  await until(() => c.interlockId === 7);
  await new Promise((r) => setTimeout(r, 300)); // answered pings keep the link (longer than the command timeout)
  assert.strictEqual(radio.connects, 1);
  assert.deepStrictEqual(online, [true]);

  radio.silent.add('ping'); // the socket stays open, nothing comes back
  await until(() => online.includes(false));
  assert.ok(logs.some((m) => /no answer to ping/.test(m)), 'the log names the reason');
  radio.silent.delete('ping');
  await until(() => radio.connects === 2 && c.interlockId === 7);
  assert.deepStrictEqual(online, [true, false, true]);
});

// A reconnect is not free: the new connection removes the old interlock and creates a new one, which starts READY
// until the coordinator blocks it again. So a link that only stalls (WLAN, VPN) must not be dropped while the radio
// itself still holds the client (it drops it after 15 s without ping): the ping limit lies above that, not at the
// command timeout.
test('a link that stalls for less than the ping limit keeps its connection and its interlock', async (t) => {
  const radio = await fakeRadio(t);
  const c = new FlexConnection({ id: 'f', name: 'F', host: '127.0.0.1', port: radio.port },
    { pingMs: 20, commandTimeoutMs: 100, pingTimeoutMs: 2000, backoffMs: [20] });
  const online = [];
  c.on('online', (on) => online.push(on));
  c.start();
  t.after(() => c.close());
  await until(() => c.interlockId === 7);
  await c.setInterlockReady(false);
  radio.silent.add('ping');
  await new Promise((r) => setTimeout(r, 400)); // four command timeouts without a ping answer
  radio.silent.delete('ping');
  await new Promise((r) => setTimeout(r, 100));
  assert.strictEqual(radio.connects, 1, 'no reconnect');
  assert.deepStrictEqual(online, [true]);
  assert.ok(!radio.received.some((x) => x.startsWith('interlock remove')), 'the blocking interlock was not removed');
  const { FlexConnection: F } = require('../src/adapters/FlexConnection');
  assert.ok(new F({ id: 'x', name: 'X', host: '127.0.0.1', port: 1 }).pingTimeoutMs > 15000, 'default above the radio\'s 15 s');
});

test('multiFLEX: slices know their program, the TX slice moved last counts, or the one of the chosen program', async (t) => {
  const radio = await multiFlex();
  const c = new FlexConnection({ id: 'f', name: 'F', host: '127.0.0.1', port: radio.port, program: null });
  c.start();
  t.after(async () => { await c.close(); await radio.close(); });
  await until(() => c.sliceList.length === 2);
  assert.deepStrictEqual(c.programs, [{ clientId: A.id, name: 'Shack' }, { clientId: B.id, name: 'Laptop 2' }]);
  assert.deepStrictEqual(c.sliceList.map((s) => [s.index, s.letter, s.tx, s.owner, s.station]),
    [[0, 'A', true, A.id, 'Shack'], [1, 'A', true, B.id, 'Laptop 2']]);
  assert.strictEqual(c.tx.index, 1);
  radio.send('slice 0 RF_frequency=14.200000');
  await until(() => c.tx.hz === 14200000);
  radio.send('slice 1 mode=CW tx=1'); // no move
  await until(() => c.sliceList[1].mode === 'CW');
  assert.strictEqual(c.tx.index, 0);
  c.radio = { ...c.radio, program: { clientId: B.id, name: 'Laptop 2' } };
  assert.strictEqual(c.tx.index, 1);
  radio.send('slice 1 in_use=0');
  radio.send(`client ${B.handle} disconnected forced=0`);
  await until(() => c.programs.length === 1);
  assert.strictEqual(c.tx, null, 'the chosen program is gone');
});

test('API: programs seen on the radio are remembered, one can be chosen while it is away, null = all', async (t) => {
  const radio = await multiFlex();
  t.after(() => radio.close());
  const { app, admin } = await appHarness(t, { createRadio: (r) => new FlexConnection(r, { backoffMs: [50] }) });
  const cfg = validConfig();
  Object.assign(cfg.flexRadios[0], { host: '127.0.0.1', port: radio.port });
  assert.strictEqual((await admin.call('PUT', '/api/config', { revision: 1, config: cfg })).status, 200);
  const known = () => app.radios.info('flex').programs.length;
  await until(() => known() === 2);
  radio.send('slice 1 in_use=0');
  radio.send(`client ${B.handle} disconnected forced=0`);
  await until(() => known() === 1);
  const info = (await admin.call('GET', '/api/flex')).data.radios[0];
  assert.deepStrictEqual(info.known.map((p) => p.name).sort(), ['Laptop 2', 'Shack']);
  const put = (clientId) => admin.call('PUT', '/api/flex/flex/program', { clientId });
  assert.deepStrictEqual((await put(B.id)).data, { id: 'flex', program: { clientId: B.id, name: 'Laptop 2' } });
  assert.deepStrictEqual(app.config.get().flexRadios[0].program, { clientId: B.id, name: 'Laptop 2' });
  assert.strictEqual((await put('never-seen')).status, 404);
  assert.strictEqual((await put(5)).status, 400);
  assert.strictEqual((await put(B.id)).status, 200);
  assert.strictEqual((await put(null)).data.program, null);
  assert.strictEqual((await admin.call('PUT', '/api/flex/nope/program', { clientId: null })).status, 404);
});

test('ProgramMemory: stored names come back, a rename replaces the old name, at most 16, broken files are ignored', async () => {
  const radios = new EventEmitter();
  const errors = [];
  let file = null;
  const store = { read: async () => file, write: async (_n, doc) => { file = structuredClone(doc); } };
  const make = async () => { const m = new ProgramMemory({ store, radios, onError: (e) => errors.push(e) }); await m.load(); return m; };
  const m = await make();
  const see = (...programs) => radios.emit('radio', { id: 'r', programs });
  see({ clientId: 'a', name: 'Old' });
  see({ clientId: 'a', name: 'New' });
  await m.queue;
  assert.deepStrictEqual((await make()).of('r'), [{ clientId: 'a', name: 'New' }]);
  for (let i = 0; i < 20; i++) see({ clientId: `x${i}`, name: 'X' });
  assert.strictEqual(m.of('r').length, MAX_PER_RADIO);
  radios.emit('removed', 'r');
  assert.deepStrictEqual(m.of('r'), []);
  await m.queue;
  for (const bad of [{ schemaVersion: 9 }, { schemaVersion: 1, radios: { r: 'x' } }, { schemaVersion: 1, radios: { r: [null, { clientId: 1 }] } }]) {
    file = bad;
    assert.deepStrictEqual((await make()).of('r'), []);
  }
  store.read = async () => { throw new Error('not JSON'); };
  await make();
  store.write = async () => { throw new Error('disk full'); };
  see({ clientId: 'b', name: 'B' });
  await m.queue;
  assert.ok(errors.some((e) => /not JSON/.test(e)) && errors.some((e) => /disk full/.test(e)));
});
