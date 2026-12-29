'use strict';
// Conditional relay steps, and the band buttons of two radios on one relay board (never take anything from the other).
const test = require('node:test');
const assert = require('node:assert');
const StepText = require('../src/core/shared/StepText');
const { ConfigValidator } = require('../src/core/model/ConfigValidator');
const { validConfig } = require('./fixtures');
const { dev, pin, btn, engineHarness } = require('./harness');
const { ChainForecast } = require('../src/core/exec/ChainForecast');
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

test('onlyIf: a condition may ask a relay of another device', async () => {
  const cond = (on) => ({ onlyIf: [{ deviceId: 'b', bank: 1, pin: 3, on }] });
  const h = engineHarness([dev('a'), dev('b')], [btn('x', [{ ...pin('a', 0, 1, true), ...cond(true) }, { ...pin('a', 0, 2, true), ...cond(false) }])]);
  h.conns.a.status.values = [0, 0];
  h.conns.b.status.values = [0, 8];
  const r = await h.result(h.engine.fire('x', { user: 'op' }).id);
  assert.deepStrictEqual([r.state, h.conns.a.sent, h.conns.b.sent], ['done', ['s/0/1/1'], []]);
  assert.strictEqual(r.steps[2].reason, 'not needed: only if B bank 1 pin 3 is off');
  assert.strictEqual(StepText.summarize({ ...pin('a', 0, 1, true), ...cond(true) }, { device: (id) => `Dev ${id}`, pinLabel: (id) => id }),
    'Only if Dev b bank 1 pin 3 (b) is on: Bank 0 of Dev a: pin 1 (a) on');
});

test('texts and validation of onlyIf and "off"', () => {
  const s = off('r', 1, [6, 7], { onlyIf: [{ bank: 2, pin: 6, on: false }] });
  assert.strictEqual(StepText.summarize(s, { device: () => 'Board', pinLabel: (_, b, p) => (b === 2 && p === 6 ? 'Flex to B' : '') }),
    'Only if bank 2 pin 6 (Flex to B) is off: Bank 1 of Board: pins 6, 7 off');
  assert.strictEqual(StepText.describe(s, { bankTitle: () => 'Antennas', pinLabel: () => '' }), 'Antennas: pin 6, pin 7 → off');
  assert.strictEqual(StepText.commandOf(s), '');
  assert.strictEqual(StepText.summarize({ ...pin('r', 3, 1, true, 50), ignoreState: true }), 'Bank 3 of r: pin 1 on (does not count for the glow), then wait 50 ms');
  const cfg = validConfig();
  const { deviceId } = cfg.buttons[0].steps.find((x) => x.type === 'dc3');
  const errors = (step) => {
    const c = structuredClone(cfg);
    c.buttons[0].steps = [{ ...step, deviceId }];
    return JSON.stringify(new ConfigValidator().validate(c));
  };
  const good = errors(off('', 0, [1, 2], { onlyIf: [{ bank: 0, pin: 1, on: true }] }));
  assert.doesNotMatch(good, /steps\[0\]/);
  assert.doesNotMatch(errors(off('', 0, [1], { ignoreState: true })), /steps\[0\]/);
  for (const [step, path] of [
    [off('', 0, []), 'pins'], [off('', 0, [1, 1]), 'pins'], [off('', 0, [16]), 'pins[0]'], [off('', 0, 3), 'pins'],
    [off('', 0, [1], { onlyIf: [{ bank: 0, pin: 16, on: true }] }), 'onlyIf[0].pin'], [off('', 0, [1], { onlyIf: [{ bank: 63, pin: 1, on: true }] }), 'onlyIf[0].bank'],
    [off('', 0, [1], { onlyIf: [{ bank: 0, pin: 1 }] }), 'onlyIf[0].on'], [off('', 0, [1], { onlyIf: 'x' }), 'onlyIf'],
    [off('', 0, [1], { ignoreState: 'yes' }), 'ignoreState'],
    [off('', 0, [1], { onlyIf: [{ deviceId: 'nope', bank: 0, pin: 1, on: true }] }), 'onlyIf[0].deviceId'],
  ]) assert.ok(errors(step).includes(`steps[0].${path}`), `${path}: ${errors(step)}`);
});

// ---- two radios, every state they can reach x every button ----

const RADIOS = { r1: { a: 0, b: 6, ptt: 2 }, r2: { a: 2, b: 8, ptt: 1 } };
const GROUPS = { a: { 1: [63, 4032], 2: [15, 960], 3: [6, 3840] }, s: { 0: [64543, 992], 1: [65535] } };
/**
 * The boards' own rules (BankModel::applyPin): ANY command for a relay of a group switches the others of the group off,
 * "off" for a relay that is off already too. Refused: inner lock (board a, 0-6 ... 5-11 of bank 1), slot lock (board s,
 * pins 0-4 in one bank only).
 */
function firmware(id, values, ws) {
  const [cmd, bank, x, on] = ws.split('/').map((t, i) => (i ? Number(t) : t));
  const next = [...values];
  if (cmd === 'S') next[bank] = x;
  else {
    if (on && id === 'a' && bank === 1 && x < 12 && values[1] & (1 << ((x + 6) % 12))) return null;
    if (on && id === 's' && x < 5 && values[1 - bank] & (1 << x)) return null;
    for (const g of GROUPS[id][bank] || []) if (g & (1 << x)) next[bank] &= ~g;
    if (on) next[bank] |= 1 << x;
    else next[bank] &= ~(1 << x);
  }
  return next;
}
const LINE = { '10m': 'high', '15m': 'high', '20m': 'high', WARC: 'warc' };
const HIGH = 0b000111000111; // relays of 10/15/20 m, both amplifiers
const WARC = 0b001000001000;
/** What a radio uses: amplifier, antenna relay, WARC when its antenna needs it, the second board on 40 m. v = [...a, ...s] */
function route(v, r) {
  const amp = v[2] & (1 << r.a) ? 'a' : v[2] & (1 << r.b) ? 'b' : null;
  if (!amp) return 'free';
  const ant = v[1] & (amp === 'a' ? 63 : 4032);
  const warc = ant & (1 << 3 | 1 << 9) ? `:warc${v[3] & 1}` : '';
  const port = ant & (1 << 4 | 1 << 11) ? `:port${v[amp === 'a' ? 4 : 5]}${v[amp === 'a' ? 4 : 5] & 8 ? `/tune${v[3] & 3840}` : ''}` : '';
  return `${amp}:${Math.log2(ant)}${warc}${port}${amp === 'b' ? `:ptt${v[3] & 6}` : ''}`;
}

function twoBoards() {
  const b = builder('a', 's');
  const buttons = [];
  for (const [id, r] of Object.entries(RADIOS)) {
    for (const amp of ['a', 'b']) for (const band of Object.keys(BANDS)) buttons.push({ id, amp, band, btn: btn(`${id}-${amp}-${band.toLowerCase()}`, b.band(r, amp, band)) });
    buttons.push({ id, btn: btn(`${id}-free`, b.free(r)) });
  }
  const h = engineHarness([dev('a', { banks: 4, txSource: 'none' }), dev('s', { txSource: 'none' })], buttons.map((x) => x.btn));
  // thousands of runs: one frozen configuration instead of a copy for every question
  const freeze = (o) => { Object.values(o).forEach((x) => { if (x && typeof x === 'object') freeze(x); }); return Object.freeze(o); };
  const cfg = freeze(structuredClone(h.cfg));
  h.engine.config = { get: () => cfg };
  for (const id of ['a', 's']) {
    const c = h.conns[id];
    c.switch = async (cmd) => {
      const next = firmware(id, c.status.values, cmd.ws);
      if (!next) throw new Error('refused by the lock');
      c.status = { ...c.status, values: next };
      c.emit('status', c.status);
      return { status: c.status, via: 'ws' };
    };
  }
  const set = (v) => {
    h.conns.a.status = { ...h.conns.a.status, values: v.slice(0, 4) };
    h.conns.s.status = { ...h.conns.s.status, values: v.slice(4) };
  };
  const get = () => [...h.conns.a.status.values, ...h.conns.s.status.values];
  const press = async (id) => h.result(h.engine.fire(id, { user: 'op' }).id, 3000);
  return { ...h, buttons, set, get, press };
}

test('two radios: from every state no button changes what the other radio uses; refused = nothing changed', async () => {
  const { buttons, set, get, press, registry, guard } = twoBoards();
  const forecast = new ChainForecast({ devices: registry, guard });
  // everything off, and a forgotten relay of the second board for either amplifier
  const seen = new Map([[0, 0], [1, 0], [0, 1], [2, 0], [0, 4]].map((s) => [0, 0, 0, 0, ...s]).map((v) => [String(v), v]));
  let refused = 0;
  const lineRefused = new Set();
  for (const start of seen.values()) { // grows while it runs
    for (const x of buttons) {
      set(start);
      const other = RADIOS[x.id === 'r1' ? 'r2' : 'r1'];
      const gray = forecast.blocker(x.btn.steps);
      const run = await press(x.btn.id);
      const end = get();
      const what = `${x.btn.id} from ${start} to ${end}: ${run.reason}`;
      assert.strictEqual(route(end, other), route(start, other), `the other radio lost something: ${what}`);
      assert.ok(!(end[4] & end[5]), `one antenna of the second board on both amplifiers: ${what}`);
      const [otherAmp, otherAnt, otherPort] = route(start, other).split(':');
      const band = BANDS[x.band];
      const port = band && band.port !== undefined ? `port${1 << band.port}` : '';
      // 10/15/20 m and WARC share one feed line: while one radio is on it, the other radio cannot have the other side of it
      const otherBand = Object.keys(LINE).find((k) => otherAmp !== 'free' && String(BANDS[k][otherAmp]) === otherAnt);
      const line = Boolean(x.band && otherBand && LINE[x.band] && LINE[x.band] !== LINE[otherBand]);
      const busy = x.amp && (otherAmp === x.amp || line || (otherAnt === String(band[x.amp === 'a' ? 'b' : 'a']) && (!port || otherPort.split('/')[0] === port)));
      if (line && otherAmp !== x.amp) lineRefused.add(`${x.id} ${x.amp} ${x.band} while ${otherBand}`);
      assert.ok(!(end[1] & HIGH && end[1] & WARC), `WARC and 10/15/20 m at the same time: ${what}`);
      assert.strictEqual(run.state, busy ? 'failed' : 'done', what);
      assert.strictEqual(Boolean(gray), Boolean(busy), `gray exactly when the chain is refused: ${what}, forecast ${JSON.stringify(gray)}`);
      if (busy) {
        refused += 1;
        assert.deepStrictEqual(end, start, what);
      } else if (x.amp) {
        const extra = x.band === 'WARC' ? ':warc1' : port && `:${port}${band.tune === undefined ? '' : `/tune${1 << band.tune}`}`;
        assert.strictEqual(route(end, RADIOS[x.id]), `${x.amp}:${BANDS[x.band][x.amp]}${extra}${x.amp === 'b' ? `:ptt${1 << RADIOS[x.id].ptt}` : ''}`, what);
      } else assert.strictEqual(route(end, RADIOS[x.id]), 'free', what);
      // lit = exactly the button of what each radio uses now
      for (const [id, r] of Object.entries(RADIOS)) {
        const lit = buttons.filter((y) => y.id === id && forecast.active(y.btn.steps)).map((y) => y.btn.id);
        const own = id === x.id && !busy ? [x.btn.id] : null;
        if (own) assert.deepStrictEqual(lit, own, `lit after ${what}`);
        else assert.strictEqual(lit.length, 1, `lit of ${id} (${route(end, r)}): ${lit} after ${what}`);
      }
      // the tuning relays mean nothing while nobody has the 80/160 m antenna: such states count as one
      const key = String((end[4] | end[5]) & 8 ? end : end.map((v, i) => (i === 3 ? v & ~3840 : v)));
      if (!seen.has(key)) seen.set(key, end);
    }
  }
  assert.strictEqual(lineRefused.size, 24, [...lineRefused].join(', ')); // 2 radios x 2 amplifiers x (3 bands against WARC + WARC against 3 bands)
  assert.ok(seen.size > 50 && refused > 100, `${seen.size} states, ${refused} refused`);
});

test('two radios: the second board offline stops only its antennas', async () => {
  const { conns, get, press } = twoBoards();
  conns.s.setLink(false);
  assert.strictEqual((await press('r1-a-20m')).state, 'done');
  assert.strictEqual((await press('r2-b-15m')).state, 'done');
  const before = get();
  const r = await press('r1-a-40m');
  assert.strictEqual(r.state, 'failed');
  assert.match(r.reason, /not connected/);
  assert.deepStrictEqual(get(), before);
  assert.strictEqual((await press('r1-free')).state, 'done');
});
