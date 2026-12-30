'use strict';
// "Shut a computer down, then switch its mains off": ping probe, ping check, independent chains.
const test = require('node:test');
const assert = require('node:assert');
const { PingProbe } = require('../src/adapters/PingProbe');
const { ConditionEvaluator } = require('../src/core/exec/ConditionEvaluator');
const { independence } = require('../src/core/exec/Independence');
const { ConfigValidator } = require('../src/core/model/ConfigValidator');
const StepText = require('../src/core/shared/StepText');
const { validConfig, flush } = require('./fixtures');
const { dev, pin, bankStep, btn, engineHarness } = require('./harness');

const fakeExec = (error, stdout, stderr = '') => (cmd, args, options, done) => done(error, stdout, stderr);
const probe = (platform, error, stdout, stderr) => new PingProbe({ platform, exec: fakeExec(error, stdout, stderr) }).ping('10.0.0.1', { timeoutMs: 5000 });

test('PingProbe: "no answer" only when the summary proves that the requests were sent', async () => {
  const sum = (got) => `--- 10.0.0.1 ping statistics ---\n3 packets transmitted, ${got} received, 0% packet loss`;
  assert.deepStrictEqual(await probe('linux', null, sum(3)), { reply: true });
  assert.deepStrictEqual(await probe('linux', { code: 1 }, sum(0)), { reply: false });
  assert.deepStrictEqual(await probe('linux', { code: 1 }, '3 packets transmitted, 0 packets received, 100% packet loss'), { reply: false });
  await assert.rejects(probe('linux', { code: 2 }, '', 'ping: socket: Operation not permitted'), /Operation not permitted/);
  await assert.rejects(probe('linux', { code: 'ENOENT', message: 'spawn ping ENOENT' }, ''), /ENOENT/);
  await assert.rejects(probe('linux', { killed: true }, ''), /not finished/);
  assert.deepStrictEqual(await probe('win32', null, 'Antwort von 10.0.0.1: Bytes=32 Zeit<1ms TTL=128'), { reply: true });
  assert.deepStrictEqual(await probe('win32', { code: 1 }, 'Pakete: Gesendet = 3, Empfangen = 0, Verloren = 3'), { reply: false });
  await assert.rejects(probe('win32', { code: 1 }, 'PING: Fehler bei der Übertragung. Allgemeiner Fehler.\nGesendet = 3,'), /failed/);
});

test('PingProbe: the real ping of this system reaches the loopback address', async () => {
  assert.deepStrictEqual(await new PingProbe().ping('127.0.0.1', { timeoutMs: 15000 }), { reply: true });
});

test('ping check: condition, texts, validation', () => {
  const ev = new ConditionEvaluator();
  const gone = [{ kind: 'reply', on: false }];
  assert.ok(ev.evaluate(gone, { reply: false }).ok);
  assert.strictEqual(ev.evaluate(gone, { reply: true }).reason, 'still answers ping');
  assert.ok(!ev.evaluate(gone, {}).ok, 'unknown is never "gone"');
  const check = { source: { kind: 'ping', host: '192.168.0.10' }, conditions: gone, mode: 'repeat', intervalMs: 1000, timeoutMs: 180000, delayMs: 20000, fireAndForget: false, skipInTest: true };
  assert.match(StepText.summarizeCheck(check), /Check ping 192\.168\.0\.10: no answer/);
  const cfg = validConfig();
  cfg.buttons[0].steps[4].checks = [check];
  assert.deepStrictEqual(new ConfigValidator().validate(cfg), []);
  for (const host of ['pc1', '300.1.1.1', '10.0.0.1 -x', '']) {
    cfg.buttons[0].steps[4].checks = [{ ...check, source: { kind: 'ping', host } }];
    assert.ok(new ConfigValidator().validate(cfg).length, host);
  }
});

const waitOff = (host) => ({
  type: 'sub', delayMs: 0, checks: [{
    source: { kind: 'ping', host }, conditions: [{ kind: 'reply', on: false }], mode: 'repeat', intervalMs: 1000, timeoutMs: 60000, delayMs: 2000,
    fireAndForget: false, skipInTest: false,
  }],
});
const pcOff = (id, host, p) => btn(id, [waitOff(host), pin('power', 0, p, false)]);

async function station(buttons) {
  const h = engineHarness([dev('power', { txSource: 'none' })], buttons);
  const c = h.conns.power;
  c.status = { values: [(1 << 8) | (1 << 9), 0], locked: false };
  c.emit('status', c.status);
  await flush();
  return h;
}

test('two computers: both chains wait at the same time, each switches only its own relay', async () => {
  const h = await station([pcOff('flex', '10.0.0.4', 8), pcOff('ftdx', '10.0.0.3', 9)]);
  h.ping.up = new Set(['10.0.0.4', '10.0.0.3']);
  const a = h.engine.fire('flex').id;
  const b = h.engine.fire('ftdx').id;
  await h.timer.advance(5000);
  assert.strictEqual(h.engine.busy, 2, 'the second click did not replace the first run');
  assert.strictEqual(h.registry.bankValue('power', 0), 768, 'nothing is switched while the computers answer');
  h.ping.up.delete('10.0.0.3');
  assert.strictEqual((await h.result(b, 10000)).state, 'done');
  assert.strictEqual(h.registry.bankValue('power', 0), 1 << 8, 'only the mains of the FTDX computer');
  h.ping.up.delete('10.0.0.4');
  assert.strictEqual((await h.result(a, 10000)).state, 'done');
  assert.strictEqual(h.registry.bankValue('power', 0), 0);
});

test('computer still answers when the time is over: the mains stay on', async () => {
  const h = await station([pcOff('flex', '10.0.0.4', 8)]);
  h.ping.up = new Set(['10.0.0.4']);
  const r = await h.result(h.engine.fire('flex').id, 70000);
  assert.strictEqual(r.state, 'failed');
  assert.strictEqual(h.registry.bankValue('power', 0), 768);
});

test('conflicts stay for the same relay, a whole-bank chain and chains without a ping', async () => {
  const on = btn('flex-on', [pin('power', 0, 8, true)]);
  const all = btn('all', [bankStep('power', 0, 0)]);
  for (const other of [on, all]) {
    const h = await station([pcOff('flex', '10.0.0.4', 8), other]);
    h.ping.up = new Set(['10.0.0.4']);
    const first = h.engine.fire('flex').id;
    await h.timer.advance(1500);
    h.engine.fire(other.id);
    assert.strictEqual((await h.result(first, 1000)).state, 'replaced', other.id);
  }
  assert.strictEqual(independence(all).relays, null);
  assert.strictEqual(independence(on).waitsForPing, false);
  assert.deepStrictEqual([...independence(btn('x', [{ type: 'dc3', deviceId: 'd', bank: 1, action: 'off', pins: [1, 2] }])).relays], ['d:1:1', 'd:1:2']);
});

test('rollback of a chain that shared the bank restores only its own relays', async () => {
  const h = await station([pcOff('flex', '10.0.0.4', 8), btn('ftdx', [pin('power', 0, 9, false), waitOff('10.0.0.3')])]);
  h.ping.up = new Set(['10.0.0.4', '10.0.0.3']);
  const b = h.engine.fire('ftdx').id;
  await h.timer.advance(500);
  const a = h.engine.fire('flex').id;
  h.ping.up.delete('10.0.0.4');
  assert.strictEqual((await h.result(a, 10000)).state, 'done');
  assert.strictEqual((await h.result(b, 70000)).state, 'failed');
  assert.strictEqual(h.registry.bankValue('power', 0), 1 << 9, 'relay 9 back on, relay 8 stays off');
});

test('the exemption is only for a chain that switches relays off after a ping, without conditions on relays', () => {
  const off = pcOff('flex', '10.0.0.4', 8);
  assert.ok(independence(off).waitsForPing && independence(off).relays);
  const switchesOn = btn('a', [waitOff('10.0.0.4'), pin('power', 0, 4, true)]);
  assert.strictEqual(independence(switchesOn).waitsForPing, false, 'switching on keeps the old conflict rule');
  const onlyIf = btn('b', [waitOff('10.0.0.4'), { ...pin('power', 0, 4, false), onlyIf: [{ bank: 0, pin: 5, on: false }] }]);
  assert.strictEqual(independence(onlyIf).relays, null, 'reads another relay');
  const relayCheck = btn('c', [{ type: 'sub', delayMs: 0, checks: [{ source: { kind: 'dc3', deviceId: 'power', bank: 0 }, conditions: [{ kind: 'pin', pin: 5, on: false }] }] }, pin('power', 0, 4, false)]);
  assert.strictEqual(independence(relayCheck).relays, null, 'reads another relay');
  const up = btn('d', [{ ...waitOff('10.0.0.4'), checks: [{ ...waitOff('10.0.0.4').checks[0], conditions: [{ kind: 'reply', on: true }] }] }, pin('power', 0, 4, false)]);
  assert.strictEqual(independence(up).waitsForPing, false, '"answers" does not wait for a computer to go off');
});

test('a run that already rolls back the whole bank is waited for, not run beside', async () => {
  const h = await station([btn('plain', [pin('power', 0, 9, false), { type: 'http', url: 'http://x/fail', delayMs: 0 }]), pcOff('flex', '10.0.0.4', 8)]);
  h.ping.up = new Set(['10.0.0.4']);
  const engine = h.engine;
  let shared = null;
  engine.on('run', (r) => { if (r.buttonId === 'plain' && r.phase === 'rollback' && shared === null) { shared = false; shared = engine.fire('flex').id; } });
  const a = engine.fire('plain').id;
  await h.timer.advance(2000);
  assert.ok(h.log.some((e) => e.event === 'warning' && /was replaced by "flex"/.test(e.reason)), 'counted as a conflict');
  assert.strictEqual((await h.result(a, 0)).final, true);
});

// the recipe of the manual (docs/manual/wizards.md): proof that the computer was there and took the command
const check = (source, condition, extra = {}) => ({ source, conditions: [condition], mode: 'once', timeoutMs: 10000, delayMs: 0, fireAndForget: false, skipInTest: false, ...extra });
const recipe = (host) => {
  const gone = { kind: 'reply', on: false };
  const ping = { kind: 'ping', host };
  return btn('pc-off', [{
    type: 'sub', delayMs: 0, checks: [
      check(ping, { kind: 'reply', on: true }),
      check({ kind: 'get', url: `http://${host}:8765/shutdown?key=k` }, { kind: 'status', op: '2xx' }, { skipInTest: true }),
      check(ping, gone, { mode: 'repeat', intervalMs: 1000, timeoutMs: 60000, delayMs: 20000, skipInTest: true }),
      check(ping, gone, { skipInTest: true }),
    ],
  }, pin('power', 0, 8, false)]);
};

test('recipe: no agent answer or a computer that was never seen leaves the mains on; a test run never calls the agent', async () => {
  for (const up of [[], ['10.0.0.4']]) { // never answers / answers ping but the agent does not
    const h = await station([recipe('10.0.0.4')]);
    h.ping.up = new Set(up);
    assert.strictEqual((await h.result(h.engine.fire('pc-off').id, 5000)).state, 'failed');
    assert.strictEqual(h.registry.bankValue('power', 0), 768);
  }
  const h = await station([recipe('10.0.0.4')]);
  h.ping.up = new Set(['10.0.0.4']);
  h.http.answers['http://10.0.0.4:8765/shutdown?key=k'] = { status: 200 };
  assert.strictEqual((await h.result(h.engine.fire('pc-off', { dryRun: true }).id, 5000)).state, 'done');
  assert.deepStrictEqual(h.http.calls, [], 'the test run does not shut the computer down');
  const id = h.engine.fire('pc-off').id;
  await h.timer.advance(3000);
  h.ping.up.clear();
  assert.strictEqual((await h.result(id, 30000)).state, 'done');
  assert.strictEqual(h.registry.bankValue('power', 0), 1 << 9);
});
