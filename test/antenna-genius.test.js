'use strict';
// 4O3A Antenna Genius (user decision 2027-01-01: firmware 4 and the old 3; no real device at hand): one port = one device.
const test = require('node:test');
const assert = require('node:assert');
const { AntennaGeniusConnection } = require('../src/adapters/AntennaGeniusConnection');
const { encode, decode } = require('../src/adapters/antennaGenius/V3Session');
const { pinCommand, bankCommand, buttonCommand, codeCommand } = require('../src/core/exec/CommandBuilder');
const { ConfigValidator } = require('../src/core/model/ConfigValidator');
const { DiscoveryService } = require('../src/core/DiscoveryService');
const { parseAgPacket } = require('../src/adapters/UdpDiscovery');
const BankLabels = require('../src/core/shared/BankLabels');
const { appHarness, btn, pin, dev } = require('./harness');
const { validConfig } = require('./fixtures');
const { AgSim } = require('../tools/ag-sim');

const wait = async (fn, what, ms = 4000) => {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (fn()) return;
    await new Promise((r) => { setTimeout(r, 10); });
  }
  assert.fail(`timeout: ${what}`);
};

async function harness(t, { sim: simOptions = {}, agPort = 1, link = true, device = {}, ...options } = {}) {
  const sim = new AgSim(simOptions);
  const port = await sim.listen();
  t.after(() => sim.close());
  const logs = [];
  const make = (n) => {
    const c = new AntennaGeniusConnection({ id: 'ag', name: 'AG', host: '127.0.0.1', port, agPort: n, heartbeatMs: 1000, failLimit: 2, txSource: 'none', ...device }, { log: (m) => logs.push(m), confirmMs: 400, backoffMs: [20], greetingMs: 50, ...options });
    t.after(() => c.close());
    c.events = [];
    for (const e of ['link', 'online', 'ptt']) c.on(e, (v) => c.events.push(e === 'ptt' ? `ptt ${v.on}` : `${e} ${v}`));
    c.start();
    return c;
  };
  const c = make(agPort);
  if (link) await wait(() => c.linked, 'link');
  return { sim, c, logs, make };
}

for (const [name, sim] of [['firmware 4', {}], ['firmware 4 without pushes and without answer to sub', { noPush: true, silentSub: true }], ['firmware 4 without greeting', { greet: false }], ['old firmware 3', { v3: true }]]) {
  test(`${name}: names, antenna on and off, change from outside, TX`, async (t) => {
    const h = await harness(t, { sim });
    assert.strictEqual(h.c.api.version, sim.v3 ? '3.x' : '4.1.16');
    const labels = await h.c.labels();
    assert.deepStrictEqual([labels.titles, labels.pins, labels.labels[0][1]], [['Port A'], [1, 2, 3, 4, 5, 6], ['Yagi 20m']]);
    assert.deepStrictEqual(h.c.status.values, [0]);
    const r = await h.c.switch(pinCommand(0, 3, true));
    assert.deepStrictEqual([r.status.values, r.via], [[1 << 3], 'tcp']);
    assert.strictEqual(h.sim.ports[1].rx, 3);
    await h.c.switch(pinCommand(0, 2, false));
    assert.strictEqual(h.sim.ports[1].rx, 3, 'another antenna off: nothing to do');
    await h.c.switch(pinCommand(0, 3, false));
    assert.deepStrictEqual([h.sim.ports[1].rx, h.c.status.values], [0, [0]]);
    await h.c.switch(bankCommand(0, 1 << 5));
    assert.strictEqual(h.sim.ports[1].rx, 5);
    h.sim.set(1, { rx: 2, tx: 2, sending: 1 });
    await wait(() => h.c.events.includes('ptt true') && h.c.status.values[0] === 4, 'push or poll');
    h.sim.set(1, { sending: 0 });
    await wait(() => h.c.events.at(-1) === 'ptt false', 'end of TX');
    assert.ok(!h.sim.commands.some((x) => /source|auto|band=/.test(x)), 'the band source of the port is never touched');
  });
}

test('what cannot be switched says why', async (t) => {
  const h = await harness(t);
  h.sim.set(2, { rx: 1, tx: 1 });
  await wait(() => h.c.ports.get(2).rx === 1, 'state of port B');
  assert.deepStrictEqual(h.c.taken, { port: 'B', antennas: [1] });
  const before = h.sim.commands.filter((c) => c.startsWith('port set')).length;
  await assert.rejects(h.c.switch(pinCommand(0, 1, true)), /antenna 1 \(Yagi 20m\) is in use on port B/);
  await assert.rejects(h.c.switch(bankCommand(0, 6)), /one antenna at a time, not 1 and 2/);
  await assert.rejects(h.c.switch(pinCommand(0, 0, true)), /start with 1/);
  await assert.rejects(h.c.switch(pinCommand(0, 12, true)), /no antenna 12/);
  await assert.rejects(h.c.switch(buttonCommand(0, 1, true)), /no virtual buttons/);
  await assert.rejects(h.c.switch(codeCommand(0, 1, 1, true)), /no virtual buttons and no BCD/);
  assert.strictEqual(h.sim.commands.filter((c) => c.startsWith('port set')).length, before, 'nothing was sent');
  await assert.rejects(h.c.switch(pinCommand(0, 7, true)), /antenna 7 \(Antenna 7\) refused: not allowed/);
  await h.c.switch(pinCommand(0, 4, true)); // for receiving only: no TX antenna is sent
  assert.strictEqual(h.sim.commands.filter((c) => c.startsWith('port set')).at(-1), 'port set 1 rxant=4');
});

test('accepted but not done: fails after the confirm time', async (t) => {
  const h = await harness(t, { sim: { v3: true } });
  h.sim.set = () => {};
  await assert.rejects(h.c.switch(pinCommand(0, 2, true)), /did not switch to antenna 2 \(Dipole 40m\) within 400 ms/);
});

test('TX before the link is known as TX; both ports work side by side', async (t) => {
  const h = await harness(t, { link: false });
  h.sim.ports[1].sending = 1;
  await wait(() => h.c.linked, 'link');
  assert.deepStrictEqual(h.c.events, ['ptt true', 'link true', 'online true']);
  const b = h.make(2);
  await wait(() => b.linked, 'port B');
  assert.strictEqual((await b.labels()).titles[0], 'Port B');
  assert.strictEqual(b.events[0], 'ptt false', 'port B does not transmit');
  await b.switch(pinCommand(0, 2, true));
  assert.deepStrictEqual([h.sim.ports[2].rx, h.sim.ports[1].rx], [2, 0]);
});

test('link lost and back; remote access with a code; nobody there; not an Antenna Genius', async (t) => {
  const h = await harness(t);
  for (const s of h.sim.sockets.keys()) s.destroy();
  await wait(() => h.c.events.includes('link false'), 'link lost');
  await wait(() => h.c.linked, 'back');
  const auth = await harness(t, { sim: { auth: true }, link: false });
  await wait(() => auth.c.checked, 'verdict');
  assert.strictEqual(auth.c.online, false);
  assert.deepStrictEqual(auth.logs, ['AG: asks for a code (remote access): SSA² has to be in the same network'], 'said once');
  const sim = new AgSim();
  const port = await sim.listen();
  assert.deepStrictEqual(await AntennaGeniusConnection.probe({ host: '127.0.0.1', port }), { version: '4.1.16', antennas: 8 });
  await sim.close();
  await assert.rejects(AntennaGeniusConnection.probe({ host: '127.0.0.1', port }), /ECONNREFUSED/);
});

test('frames of firmware 3: split, joined, with other bytes between', () => {
  assert.strictEqual(encode(415, '1;3'), '!000a!00cf80!1;3');
  const a = encode(401, '1;2');
  const two = decode(`\r\n${a}${encode(412, '1;A!B;3;FFFF')}!00`);
  assert.deepStrictEqual(two.frames.map((f) => [f.command, f.payload]), [[401, '1;2'], [412, '1;A!B;3;FFFF']]);
  const part = decode(a.slice(0, 9));
  assert.deepStrictEqual(part.frames, []);
  assert.strictEqual(decode(part.rest + a.slice(9)).frames[0].payload, '1;2');
});

// Review 2027-01-01: what the switch said last must hold at the moment the command leaves.
const sets = (sim) => sim.commands.filter((c) => /^(port set|415)/.test(c));
const pttPort = { txSource: 'ptt' };

test('TX that begins while the command waits for its turn: nothing is switched', async (t) => {
  for (const v3 of [false, true]) {
    const h = await harness(t, { sim: { v3 }, device: pttPort });
    let held = null;
    h.sim.tap = (cmd, text, send) => { if (!held && /^(port get 1|401)/.test(cmd)) held = () => send(text); else send(text); };
    await wait(() => held, 'a poll is open');
    const r = assert.rejects(h.c.switch(pinCommand(0, 2, true)), /transmits/);
    h.sim.set(1, { sending: 1 });
    held();
    await r;
    assert.deepStrictEqual(sets(h.sim), []);
  }
});

test('TX that was never pushed is seen before switching; "none" as TX source means: do not look', async (t) => {
  const h = await harness(t, { device: { ...pttPort, heartbeatMs: 60000 } });
  h.sim.ports[1].sending = 1; // no push
  await assert.rejects(h.c.switch(pinCommand(0, 2, true)), /transmits/);
  assert.deepStrictEqual(sets(h.sim), []);
  const none = await harness(t, { device: { txSource: 'none' } });
  none.sim.set(1, { sending: 1 });
  await none.c.switch(pinCommand(0, 2, true));
  assert.strictEqual(none.sim.ports[1].rx, 2);
});

test('no answer: a command behind it is not sent any more', async (t) => {
  for (const v3 of [false, true]) {
    const h = await harness(t, { sim: { v3 }, device: pttPort });
    let held = false;
    h.sim.tap = (cmd, text, send) => { if (held) return; if (/^(port get 1|401)/.test(cmd)) held = true; else send(text); };
    await wait(() => held, 'a poll is open');
    await assert.rejects(h.c.switch(pinCommand(0, 2, true)), /connection closed|does not answer/);
    await new Promise((r) => { setTimeout(r, 50); });
    assert.deepStrictEqual(sets(h.sim), []);
  }
});

test('RX and TX antenna must both be right', async (t) => {
  const h = await harness(t);
  h.sim.set(1, { rx: 3, tx: 5 });
  await h.c.switch(pinCommand(0, 3, true));
  assert.deepStrictEqual([h.sim.ports[1].rx, h.sim.ports[1].tx], [3, 3]);
  h.sim.set(1, { rx: 0, tx: 5 });
  await h.c.switch(bankCommand(0, 0));
  assert.deepStrictEqual([h.sim.ports[1].rx, h.sim.ports[1].tx], [0, 0]);
  const real = h.sim.set.bind(h.sim);
  h.sim.set = (port, { rx }) => real(port, { rx }); // takes the RX antenna only
  await assert.rejects(h.c.switch(pinCommand(0, 2, true)), /did not switch to antenna 2/);
});

test('a status without a usable TX state is not "idle"', async (t) => {
  const h = await harness(t, { device: pttPort });
  h.sim.tap = (cmd, text, send) => send(/^port get/.test(cmd) ? text.replace(/ tx=\d/, '') : text);
  await wait(() => h.c.events.includes('link false'), 'link dropped');
  const refused = await harness(t, { device: pttPort });
  refused.sim.tap = (cmd, text, send) => send(/^port get/.test(cmd) ? text.replace(/\|0\|.*/, '|20|') : text);
  await wait(() => refused.c.events.includes('link false'), 'link dropped');
  const none = await harness(t, { device: { txSource: 'none' }, link: false });
  none.sim.tap = (cmd, text, send) => send(text.replace(/ tx=\d/, ''));
  await wait(() => none.c.linked, 'the TX state does not matter here');
});

test('both ports ask for one antenna at the same time and the switch accepts it: not two successes', async (t) => {
  const h = await harness(t, { sim: { permissive: true } });
  const b = h.make(2);
  await wait(() => b.linked, 'port B');
  const r = await Promise.allSettled([h.c.switch(pinCommand(0, 2, true)), b.switch(pinCommand(0, 2, true))]);
  const bad = r.filter((x) => x.status === 'rejected');
  assert.ok(bad.length >= 1);
  assert.match(bad[0].reason.message, /in use on port/);
});

test('firmware 3: a late answer does not pass for the next one', async (t) => {
  const h = await harness(t, { sim: { v3: true }, device: pttPort });
  let held = null;
  h.sim.tap = (cmd, text, send) => { if (sets(h.sim).length && !held && cmd === '401') held = () => send(text); else send(text); };
  await assert.rejects(h.c.switch(pinCommand(0, 2, true)));
  assert.ok(h.c.events.includes('link false'), 'the link starts anew');
});

test('firmware 4 that greets late and wants a code is never spoken to like firmware 3', async (t) => {
  const h = await harness(t, { sim: { auth: true, greetAfterMs: 120 }, link: false });
  await wait(() => h.c.checked, 'verdict');
  assert.match(h.logs[0], /asks for a code/);
  assert.ok(!h.sim.raw.includes('!'), 'no frame of firmware 3');
});

test('an antenna that a bank cannot show is unknown, not "none"', async (t) => {
  const h = await harness(t);
  h.sim.set(1, { rx: 16, tx: 16 });
  await wait(() => h.c.status.values[0] === null, 'unknown');
});

const agDev = (id, agPort, port) => dev(id, { kind: 'ag', agPort, transport: 'tcp', host: '127.0.0.1', port, banks: 1, holdMs: 0, heartbeatMs: 1000 });

test('config: a port of an Antenna Genius has one bank, TCP, a port number, and is never simulated', () => {
  const issues = (d) => new ConfigValidator().validate({ ...validConfig(), devices: [...validConfig().devices, d] }).map((i) => i.path.replace(/^devices\[\d+\]\./, ''));
  const good = agDev('ag', 2, 9007);
  assert.deepStrictEqual(issues(good), []);
  assert.deepStrictEqual(issues({ ...good, agPort: 3 }), ['agPort']);
  const two = (b) => new ConfigValidator().validate({ ...validConfig(), devices: [...validConfig().devices, good, { ...good, id: 'ag2', name: 'AG 2', ...b }] }).map((i) => i.message);
  assert.match(two({})[0], /port B of this Antenna Genius is "AG" already/);
  assert.deepStrictEqual(two({ agPort: 1 }), []);
  assert.deepStrictEqual(issues({ ...good, banks: 2 }), ['banks']);
  assert.deepStrictEqual(issues({ ...good, transport: 'ws' }), ['transport']);
  assert.deepStrictEqual(issues({ ...good, simulated: true }), ['simulated']);
  assert.deepStrictEqual(issues({ ...good, kind: 'dc3' }), ['transport', 'agPort']);
});

test('discovery: each port is offered, also which one is configured; "Test connection"', async () => {
  const packet = 'AG ip=192.168.1.39 port=9007 v=4.0.22 serial=9A-3A-DC name=Ranko_4O3A ports=2 antennas=8 mode=master uptime=3034\r\n';
  const a = parseAgPacket(Buffer.from(packet));
  assert.deepStrictEqual(a, { port: 9007, version: '4.0.22', serial: '9A-3A-DC', name: 'Ranko 4O3A', ports: 2 });
  for (const bad of ['', 'PG ip=1.2.3.4 port=9008', 'AG port=x', '{"src":"x"}']) assert.strictEqual(parseAgPacket(Buffer.from(bad)), null);
  const svc = new DiscoveryService({
    scanner: { scan: async () => ({ ag: [{ ...a, address: '10.0.0.5' }] }) }, http: {}, config: { get: () => ({ devices: [{ ...agDev('second', 2, 9007), host: '10.0.0.5' }], flexRadios: [] }) }, scanMs: 1,
    probeAg: async ({ host }) => { if (host === 'x') throw new Error('ECONNREFUSED'); return { version: '4.1.16', antennas: 8 }; },
  });
  const found = (await svc.scan()).ag;
  assert.deepStrictEqual(found.map((x) => [x.name, x.host, x.agPort, x.configured && x.configured.id]), [['Ranko 4O3A A', '10.0.0.5', 1, null], ['Ranko 4O3A B', '10.0.0.5', 2, 'second']]);
  assert.deepStrictEqual(await svc.probe({ kind: 'ag', host: '10.0.0.5', port: 9007 }), { reachable: true, verified: true, banks: 1, error: null, version: '4.1.16', antennas: 8 });
  assert.strictEqual((await svc.probe({ kind: 'ag', host: 'x', port: 9007 })).error, 'ECONNREFUSED');
});

test('labels: only the antennas that exist are offered', () => {
  const labels = { titles: ['Port A'], labels: [[[], ['Yagi'], ['Loop']]], pins: [1, 2] };
  assert.deepStrictEqual(BankLabels.singlePins(labels, 0, 16), [1, 2]);
  assert.strictEqual(BankLabels.singlePins(null, 0, 16).length, 16);
});

test('whole SSA²: a button switches port A, waits for the PTT of port A only, a failure sets the antenna back', async (t) => {
  const sim = new AgSim();
  const port = await sim.listen();
  t.after(() => sim.close());
  const { app, admin } = await appHarness(t, { createConnection: undefined });
  const cfg = structuredClone(app.config.get());
  cfg.devices = [agDev('a', 1, port), agDev('b', 2, port)];
  cfg.buttons = [btn('yagi', [pin('a', 0, 1, true)]), btn('dipole', [pin('a', 0, 2, true)]), btn('b5', [pin('b', 0, 5, true)]), btn('bad', [pin('a', 0, 3, true), pin('a', 0, 5, true)])];
  const r = await admin.call('PUT', '/api/config', { revision: app.config.revision, config: cfg });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  await wait(() => app.devices.list().every((d) => d.online), 'both ports online');
  const run = async (id) => app.engine.whenDone((await admin.call('POST', `/api/buttons/${id}/fire`)).data.id);
  assert.strictEqual(await run('yagi'), 'done');
  assert.strictEqual(sim.ports[1].rx, 1);
  sim.set(1, { sending: 1 });
  await wait(() => app.guard.state('a') === 'tx', 'TX of port A');
  assert.strictEqual(await run('b5'), 'done', 'port B is free while port A transmits');
  const waiting = run('dipole');
  await wait(() => app.engine.queued === 1, 'the chain waits');
  assert.strictEqual(sim.ports[1].rx, 1, 'not switched while transmitting');
  sim.set(1, { sending: 0 });
  assert.strictEqual(await waiting, 'done');
  assert.strictEqual(sim.ports[1].rx, 2);
  assert.strictEqual(await run('bad'), 'failed', 'antenna 5 is in use on port B');
  assert.strictEqual(sim.ports[1].rx, 2, 'set back');
  const labels = (await admin.call('GET', '/api/devices/b/labels')).data.labels;
  assert.deepStrictEqual([labels.titles, labels.pins], [['Port B'], [1, 2, 3, 4, 5, 6]]);
  const refused = await admin.call('POST', '/api/devices/a/switch', { bank: 0, button: 1, on: true });
  assert.match(refused.data.error, /no virtual buttons/);
});
