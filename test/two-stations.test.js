'use strict';
// Conditional relay steps, and the band buttons of two radios on one relay board (never take anything from the other).
const test = require('node:test');
const assert = require('node:assert');
const StepText = require('../src/core/shared/StepText');
const { ConfigValidator } = require('../src/core/model/ConfigValidator');
const { validConfig } = require('./fixtures');
const { dev, pin, btn, engineHarness } = require('./harness');
const { builder, BANDS } = require('./fixtures-data/two-stations');

const off = (deviceId, bank, pins, extra = {}) => ({ type: 'dc3', deviceId, action: 'off', bank, pins, delayMs: 0, ...extra });

test('onlyIf: a relay step whose condition does not hold is skipped without its delay; "off" switches only what is on', async () => {
  const h = engineHarness([dev('a')], [btn('x', [
    { ...pin('a', 0, 1, true, 5000), onlyIf: [{ bank: 1, pin: 3, on: true }] },
    { ...pin('a', 0, 2, true), onlyIf: [{ bank: 1, pin: 3, on: false }, { bank: 0, pin: 1, on: false }] },
    off('a', 1, [0, 1, 2]), off('a', 1, [0, 1, 2]),
  ])]);
  h.conns.a.status.values = [0, 0b10101];
  const r = await h.result(h.engine.fire('x', { user: 'op' }).id, 1000);
  assert.strictEqual(r.state, 'done');
  assert.deepStrictEqual(h.conns.a.sent, ['s/0/2/1', 's/1/0/0', 's/1/2/0']);
  assert.deepStrictEqual([r.steps[1].state, r.steps[1].reason], ['skipped', 'not needed: only if bank 1 pin 3 is on']);
  assert.deepStrictEqual([r.steps[3].detail, r.steps[4].detail], ['switched off: 0, 2', 'already off']);
});

test('onlyIf: a device that is offline fails the step, it is not taken as "off"', async () => {
  const h = engineHarness([dev('a', { txSource: 'none' })], [btn('x', [{ ...pin('a', 0, 1, true), onlyIf: [{ bank: 1, pin: 3, on: false }] }])]);
  h.conns.a.setLink(false);
  const r = await h.result(h.engine.fire('x', { user: 'op' }).id);
  assert.strictEqual(r.state, 'failed');
  assert.match(r.reason, /not connected/);
  assert.deepStrictEqual(h.conns.a.sent, []);
});

test('texts and validation of onlyIf and "off"', () => {
  const s = off('r', 1, [6, 7], { onlyIf: [{ bank: 2, pin: 6, on: false }] });
  assert.strictEqual(StepText.summarize(s, { device: () => 'Board', pinLabel: (_, b, p) => (b === 2 && p === 6 ? 'Flex to B' : '') }),
    'Only if bank 2 pin 6 (Flex to B) is off: Bank 1 of Board: pins 6, 7 off');
  assert.strictEqual(StepText.describe(s, { bankTitle: () => 'Antennas', pinLabel: () => '' }), 'Antennas: pin 6, pin 7 → off');
  assert.strictEqual(StepText.commandOf(s), '');
  const cfg = validConfig();
  const { deviceId } = cfg.buttons[0].steps.find((x) => x.type === 'dc3');
  const errors = (step) => {
    const c = structuredClone(cfg);
    c.buttons[0].steps = [{ ...step, deviceId }];
    return JSON.stringify(new ConfigValidator().validate(c));
  };
  const good = errors(off('', 0, [1, 2], { onlyIf: [{ bank: 0, pin: 1, on: true }] }));
  assert.doesNotMatch(good, /steps\[0\]/);
  for (const [step, path] of [
    [off('', 0, []), 'pins'], [off('', 0, [1, 1]), 'pins'], [off('', 0, [16]), 'pins[0]'], [off('', 0, 3), 'pins'],
    [off('', 0, [1], { onlyIf: [{ bank: 0, pin: 16, on: true }] }), 'onlyIf[0].pin'], [off('', 0, [1], { onlyIf: [{ bank: 63, pin: 1, on: true }] }), 'onlyIf[0].bank'],
    [off('', 0, [1], { onlyIf: [{ bank: 0, pin: 1 }] }), 'onlyIf[0].on'], [off('', 0, [1], { onlyIf: 'x' }), 'onlyIf'],
  ]) assert.ok(errors(step).includes(`steps[0].${path}`), `${path}: ${errors(step)}`);
});

// ---- two radios, every state they can reach x every button ----

const RADIOS = { r1: { a: 0, b: 6, ptt: 2 }, r2: { a: 2, b: 8, ptt: 1 } };
const GROUPS = { 1: [63, 4032], 2: [15, 960], 3: [6] };
/** The board's own rules: a group switches its other relays off, an inner lock (0-6 ... 5-11 of bank 1) refuses. */
function firmware(values, ws) {
  const [cmd, bank, x, on] = ws.split('/').map((t, i) => (i ? Number(t) : t));
  const next = [...values];
  if (cmd === 'S') next[bank] = x;
  else if (!on) next[bank] &= ~(1 << x);
  else {
    if (bank === 1 && x < 12 && values[1] & (1 << ((x + 6) % 12))) return null;
    for (const g of GROUPS[bank] || []) if (g & (1 << x)) next[bank] &= ~g;
    next[bank] |= 1 << x;
  }
  return next;
}
/** What a radio uses: amplifier, antenna relay, and WARC when its antenna needs it. */
function route(v, r) {
  const amp = v[2] & (1 << r.a) ? 'a' : v[2] & (1 << r.b) ? 'b' : null;
  if (!amp) return 'free';
  const ant = v[1] & (amp === 'a' ? 63 : 4032);
  return `${amp}:${Math.log2(ant)}${ant & (1 << 3 | 1 << 9) ? `:warc${v[3] & 1}` : ''}${amp === 'b' ? `:ptt${v[3] & 6}` : ''}`;
}

test('two radios: from every state no button changes what the other radio uses; refused = nothing changed', async () => {
  const b = builder('a');
  const buttons = [];
  for (const [id, r] of Object.entries(RADIOS)) {
    for (const amp of ['a', 'b']) for (const band of Object.keys(BANDS)) buttons.push({ id, amp, band, btn: btn(`${id}-${amp}-${band.toLowerCase()}`, b.band(r, amp, band)) });
    buttons.push({ id, btn: btn(`${id}-free`, b.free(r)) });
  }
  const h = engineHarness([dev('a', { banks: 4, txSource: 'none' })], buttons.map((x) => x.btn));
  const c = h.conns.a;
  c.switch = async (cmd) => {
    const next = firmware(c.status.values, cmd.ws);
    if (!next) throw new Error('refused by the lock');
    c.status = { ...c.status, values: next };
    c.emit('status', c.status);
    return { status: c.status, via: 'ws' };
  };
  const seen = new Map([['0,0,0,0', [0, 0, 0, 0]]]);
  let refused = 0;
  for (const start of seen.values()) { // grows while it runs
    for (const x of buttons) {
      c.status = { ...c.status, values: [...start] };
      const other = RADIOS[x.id === 'r1' ? 'r2' : 'r1'];
      const run = await h.result(h.engine.fire(x.btn.id, { user: 'op' }).id, 3000);
      const end = c.status.values;
      const what = `${x.btn.id} from ${start} to ${end}: ${run.reason}`;
      assert.strictEqual(route(end, other), route(start, other), `the other radio lost something: ${what}`);
      const busy = x.amp && (route(start, other).startsWith(x.amp)
        || (!BANDS[x.band].shared && route(start, other).split(':')[1] === String(BANDS[x.band][x.amp === 'a' ? 'b' : 'a'])));
      assert.strictEqual(run.state, busy ? 'failed' : 'done', what);
      if (busy) {
        refused += 1;
        assert.deepStrictEqual(end, start, what);
      } else if (x.amp) {
        const nr = BANDS[x.band][x.amp];
        assert.strictEqual(route(end, RADIOS[x.id]), `${x.amp}:${nr}${x.band === 'WARC' ? ':warc1' : ''}${x.amp === 'b' ? `:ptt${1 << RADIOS[x.id].ptt}` : ''}`, what);
      } else assert.strictEqual(route(end, RADIOS[x.id]), 'free', what);
      if (!seen.has(String(end))) seen.set(String(end), [...end]);
    }
  }
  assert.ok(seen.size > 50 && refused > 100, `${seen.size} states, ${refused} refused`);
});
