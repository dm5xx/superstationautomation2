'use strict';
// Phase 3: TX override of the unknown state, bank view switching, snapshots.
const test = require('node:test');
const assert = require('node:assert');
const { BankSwitcher } = require('../src/core/exec/BankSwitcher');
const { SnapshotService } = require('../src/core/SnapshotService');
const { JsonFileStore } = require('../src/adapters/JsonFileStore');
const { tempDir, flush } = require('./fixtures');
const { dev, pin, btn, engineHarness } = require('./harness');

/** Link (WebSocket) down while HTTP polling still reports the device online: TX state "unknown". */
const loseLink = (c) => {
  c.linked = false;
  c.emit('link', false);
};

function stationHarness(t, devices, buttons = []) {
  const h = engineHarness(devices, buttons);
  const config = { get: () => structuredClone(h.cfg) };
  const deps = { config, devices: h.registry, guard: h.guard, engine: h.engine, clock: h.clock, log: { append: async (e) => { h.log.push(e); } } };
  const switcher = new BankSwitcher(deps);
  const snapshots = new SnapshotService({ ...deps, store: new JsonFileStore(tempDir(t)) });
  return { ...h, switcher, snapshots };
}

const refused = (code) => (e) => e.name === 'RefusedError' && e.extra.code === code;

test('override: a run waiting for an unknown TX state goes on after the confirmed override, for the rest of the run', async () => {
  const h = engineHarness([dev('a')], [btn('x', [pin('a', 0, 1, true, 100), pin('a', 0, 2, true)])]);
  loseLink(h.conns.a);
  const run = h.engine.fire('x', { user: 'op' });
  await h.timer.advance(1000);
  assert.deepStrictEqual(h.conns.a.sent, [], 'nothing switches in state unknown');
  assert.throws(() => h.engine.override(run.id, 'b', { user: 'op' }), refused('not-waiting'));
  const after = h.engine.override(run.id, 'a', { user: 'op' });
  assert.deepStrictEqual(after.overrides, ['a']);
  const r = await h.result(run.id);
  assert.strictEqual(r.state, 'done');
  assert.deepStrictEqual(h.conns.a.sent, ['s/0/1/1', 's/0/2/1'], 'step 2 did not ask again');
  assert.ok(h.log.some((e) => e.event === 'override' && e.device === 'a' && e.by === 'op'));
  assert.ok(h.warnings.some((w) => /op overrode the unknown TX state of A/.test(w)));
});

test('override never bypasses tx or hold; it only applies to the run it was given for', async () => {
  const h = engineHarness([dev('a', { holdMs: 500 })], [btn('x', [pin('a', 0, 1, true)]), btn('y', [pin('a', 0, 3, true)])]);
  loseLink(h.conns.a);
  const run = h.engine.fire('x');
  await flush();
  h.engine.override(run.id, 'a', {});
  await flush();
  assert.deepStrictEqual(h.conns.a.sent, ['s/0/1/1']);
  // link back, PTT pressed: an overridden run must still wait
  h.conns.a.linked = true;
  h.conns.a.emit('link', true);
  h.conns.a.ptt(0, true);
  const y = h.engine.fire('y');
  await h.timer.advance(2000);
  assert.deepStrictEqual(h.conns.a.sent, ['s/0/1/1']);
  assert.throws(() => h.engine.override(y.id, 'a', {}), refused('not-waiting'), 'waiting for tx, not unknown');
  h.conns.a.ptt(0, false);
  assert.strictEqual((await h.result(y.id, 500)).state, 'done');
  assert.deepStrictEqual(h.conns.a.sent, ['s/0/1/1', 's/0/3/1']);
});

test('bank view: refused at once in tx/hold, unknown needs the override flag, busy while a chain switches the device', async (t) => {
  const h = stationHarness(t, [dev('a', { holdMs: 500 }), dev('n', { txSource: 'none' })], [btn('x', [pin('a', 1, 0, true, 5000)])]);
  const info = await h.switcher.switch('a', { bank: 0, pin: 3, on: true }, { user: 'op' });
  assert.strictEqual(info.status.values[0], 8);
  await h.switcher.switch('a', { bank: 1, value: 5 }, { user: 'op' });
  assert.deepStrictEqual(h.conns.a.sent, ['s/0/3/1', 'S/1/5']);

  h.conns.a.ptt(0, true);
  await assert.rejects(h.switcher.switch('a', { bank: 0, pin: 1, on: true }, { user: 'op', override: true }), refused('tx'));
  h.conns.a.ptt(0, false);
  await assert.rejects(h.switcher.switch('a', { bank: 0, pin: 1, on: true }, { user: 'op' }), (e) => refused('tx')(e) && e.extra.state === 'hold');
  await h.timer.advance(500);

  loseLink(h.conns.a);
  await assert.rejects(h.switcher.switch('a', { bank: 0, pin: 1, on: true }, { user: 'op' }), refused('override'));
  await h.switcher.switch('a', { bank: 0, pin: 1, on: true }, { user: 'op', override: true });
  assert.deepStrictEqual(h.conns.a.sent, ['s/0/3/1', 'S/1/5', 's/0/1/1'], 'nothing hot, one command after the override');
  const ev = h.log.map((e) => e.event);
  assert.deepStrictEqual(ev, ['bank', 'bank', 'override', 'bank']);
  assert.strictEqual(h.log[3].override, true);

  h.conns.a.linked = true;
  h.conns.a.emit('link', true);
  const run = h.engine.fire('x');
  await flush();
  await assert.rejects(h.switcher.switch('a', { bank: 0, pin: 0, on: true }, { user: 'op' }), refused('busy'));
  await h.switcher.switch('n', { bank: 0, pin: 0, on: true }, { user: 'op' });
  h.engine.cancel(run.id, {});
  await h.result(run.id);

  await assert.rejects(h.switcher.switch('a', { bank: 2, pin: 0, on: true }, { user: 'op' }), /ValidationError|bank/);
  await assert.rejects(h.switcher.switch('a', { bank: 0, pin: 16, on: true }, { user: 'op' }), (e) => e.name === 'ValidationError');
  await assert.rejects(h.switcher.switch('zz', { bank: 0, value: 1 }, { user: 'op' }), (e) => e.name === 'NotFoundError');
  h.conns.n.setLink(false);
  await assert.rejects(h.switcher.switch('n', { bank: 0, value: 1 }, { user: 'op' }), refused('offline'));
});

test('snapshots: saving is refused while a device has no status; save, list, exists, overwrite, delete', async (t) => {
  const h = stationHarness(t, [dev('a'), dev('b', { banks: 1 })]);
  h.conns.a.status.values = [3, 4];
  h.conns.b.setLink(false);
  await assert.rejects(h.snapshots.save('cq', ['a', 'b'], { user: 'op' }), (e) => refused('offline')(e) && /B/.test(e.message));
  await assert.rejects(h.snapshots.save('bad name', ['a'], { user: 'op' }), (e) => e.name === 'ValidationError');
  await assert.rejects(h.snapshots.save('cq', [], { user: 'op' }), (e) => e.name === 'ValidationError');
  await assert.rejects(h.snapshots.save('cq', ['zz'], { user: 'op' }), (e) => e.name === 'ValidationError');
  h.conns.b.setLink(true);
  const doc = await h.snapshots.save('cqww2025cw', ['a', 'b'], { user: 'op' });
  assert.deepStrictEqual(doc.devices, [{ deviceId: 'a', name: 'A', banks: [3, 4] }, { deviceId: 'b', name: 'B', banks: [0] }]);
  assert.strictEqual(doc.createdBy, 'op');
  await assert.rejects(h.snapshots.save('CQWW2025CW', ['a'], { user: 'op' }), refused('exists'), 'names are case-insensitive');
  h.clock.advance(1000);
  await h.snapshots.save('CQWW2025CW', ['a'], { user: 'op', overwrite: true });
  h.clock.advance(1000);
  await h.snapshots.save('wpx', ['b'], { user: 'op' });
  const list = await h.snapshots.list();
  assert.deepStrictEqual(list.map((s) => s.name), ['wpx', 'CQWW2025CW']);
  assert.deepStrictEqual(list[1].devices, [{ deviceId: 'a', name: 'A', banks: 2 }]);
  await h.snapshots.remove('cqww2025cw', { user: 'op' });
  assert.deepStrictEqual((await h.snapshots.list()).map((s) => s.name), ['wpx']);
  await assert.rejects(h.snapshots.get('nope'), (e) => e.name === 'NotFoundError');
  assert.deepStrictEqual(h.log.map((e) => e.event), ['snapshot-save', 'snapshot-save', 'snapshot-save', 'snapshot-delete']);
});

test('snapshots: loading runs S/<bank>/<value> per bank like a chain, 100 ms after each, TX queue and skips apply', async (t) => {
  const h = stationHarness(t, [dev('a'), dev('b'), dev('c', { banks: 1 })]);
  h.conns.a.status.values = [3, 4];
  h.conns.b.status.values = [1, 0];
  h.conns.c.status.values = [7];
  await h.snapshots.save('s1', ['a', 'b', 'c'], { user: 'op' });
  for (const k of ['a', 'b', 'c']) h.conns[k].status.values = h.conns[k].status.values.map(() => 0);
  h.cfg.devices = h.cfg.devices.filter((d) => d.id !== 'c'); // c was removed meanwhile
  h.cfg.devices[1].banks = 1; // b has fewer banks now

  const test1 = await h.snapshots.load('s1', { user: 'op', dryRun: true });
  assert.strictEqual((await h.result(test1.run.id)).state, 'done');
  assert.deepStrictEqual([...h.conns.a.sent, ...h.conns.b.sent], [], 'test switches nothing');

  h.conns.b.ptt(0, true);
  await assert.rejects(h.snapshots.load('s1', { user: 'op' }), (e) => refused('unreachable')(e)
    && /C \(not configured here\)/.test(e.message) && e.extra.unreachable.length === 1, 'a missing device: refused');
  const { run, skipped } = await h.snapshots.load('s1', { user: 'op', reachableOnly: true });
  assert.deepStrictEqual(skipped, ['C (not configured here)', 'B: banks above 0 (the device has 1 now)']);
  assert.strictEqual(run.source, 'snapshot');
  assert.deepStrictEqual(run.plan.steps.map((s) => s.summary), [
    'Bank 0 of A: value 3 (pins 0, 1 on), then wait 100 ms', 'Bank 1 of A: value 4 (pins 2 on), then wait 100 ms',
    'Bank 0 of B: value 1 (pins 0 on), then wait 100 ms']);
  await h.timer.advance(99);
  assert.deepStrictEqual(h.conns.a.sent, ['S/0/3'], '100 ms after each bank');
  await h.timer.advance(2000);
  assert.deepStrictEqual(h.conns.b.sent, [], 'B transmits: queued');
  assert.strictEqual(h.engine.queued, 1);
  h.conns.b.ptt(0, false);
  const r = await h.result(run.id, 2000);
  assert.strictEqual(r.state, 'done');
  assert.deepStrictEqual(h.conns.a.sent, ['S/0/3', 'S/1/4']);
  assert.deepStrictEqual(h.conns.b.sent, ['S/0/1']);

  h.cfg.devices = [];
  await assert.rejects(h.snapshots.load('s1', { user: 'op', reachableOnly: true }), refused('empty'));
});

test('snapshot preview: per bank now vs stored; offline device refused unless reachable only; file matched by name', async (t) => {
  const h = stationHarness(t, [dev('a'), dev('b')]);
  h.conns.a.status.values = [3, 4];
  h.conns.b.status.values = [1, 0];
  await h.snapshots.save('s2', ['a', 'b'], { user: 'op' });
  h.conns.a.status.values = [3, 0];
  const p = await h.snapshots.preview('s2');
  assert.deepStrictEqual(p.devices.map((d) => [d.name, d.state, d.banks.map((b) => [b.now, b.stored, b.changed])]), [
    ['A', 'ok', [[3, 3, false], [0, 4, true]]], ['B', 'ok', [[1, 1, false], [0, 0, false]]]]);
  assert.strictEqual(p.changes, 1);
  assert.deepStrictEqual(p.unreachable, []);

  h.conns.b.setLink(false);
  assert.deepStrictEqual((await h.snapshots.preview('s2')).unreachable, ['B (offline)']);
  await assert.rejects(h.snapshots.load('s2', { user: 'op' }), refused('unreachable'));
  const test1 = await h.snapshots.load('s2', { user: 'op', dryRun: true });
  assert.ok(test1.run.plan.steps.length === 4, 'a test run lists every device (its steps show what fails)');
  await h.result(test1.run.id, 5000);
  const { run, skipped } = await h.snapshots.load('s2', { user: 'op', reachableOnly: true });
  assert.deepStrictEqual(skipped, ['B (offline)']);
  assert.strictEqual((await h.result(run.id, 2000)).state, 'done');
  assert.deepStrictEqual(h.conns.a.sent, ['S/0/3', 'S/1/4']);
  assert.deepStrictEqual(h.conns.b.sent, []);

  // a file from another station: device ids differ, names match (case-insensitive); not saved
  const file = { schemaVersion: 1, name: 'other', createdAt: '2026-12-15T10:00:00.000Z', devices: [{ deviceId: 'x9', name: 'a', banks: [5, 6] }] };
  assert.deepStrictEqual(h.snapshots.plan(file, { byName: true }).devices[0].target, { id: 'a', name: 'A' });
  assert.strictEqual(h.snapshots.plan(file).devices[0].state, 'missing', 'stored snapshots match by id only');
  const f = h.snapshots.loadFile(file, { user: 'op' });
  assert.strictEqual(f.run.title, 'Snapshot other (file)');
  await h.result(f.run.id, 2000);
  assert.deepStrictEqual(h.conns.a.sent.slice(-2), ['S/0/5', 'S/1/6']);
  assert.deepStrictEqual((await h.snapshots.list()).map((x) => x.name), ['s2'], 'a file load saves nothing');
});

test('bank view: refused during maintenance (logged); a chain started while the click waited is not overrun', async (t) => {
  const h = stationHarness(t, [dev('a', { txSource: 'none' })], [btn('x', [pin('a', 1, 0, true, 5000)])]);
  await h.engine.maintenance('restore', async () => {
    await assert.rejects(h.switcher.switch('a', { bank: 0, pin: 0, on: true }, { user: 'op' }), refused('maintenance'));
  });
  assert.deepStrictEqual(h.conns.a.sent, []);
  // precheck runs after every await of guard.switch, right before sending
  let started = false;
  await assert.rejects(h.guard.switch('a', { ws: 's/0/0/1' }, { precheck: () => { started = true; throw new Error('busy now'); } }), /busy now/);
  assert.ok(started);
  assert.deepStrictEqual(h.conns.a.sent, []);
});
