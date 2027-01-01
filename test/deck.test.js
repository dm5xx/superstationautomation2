'use strict';
// StreamDeck (user decision 2027-01-01): the picture of a key, the layout for every size, pages and presses, the
// WebSocket /deck with its access rules, and what a deck sees when somebody switches elsewhere.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const WebSocket = require('ws');
const DeckArt = require('../src/core/shared/DeckArt');
const { DeckLayout } = require('../src/core/deck/DeckLayout');
const { DeckPages, DONE_MS } = require('../src/core/deck/DeckPages');
const { DeckSession, SETTLE_MS, NOTE_MS } = require('../src/core/deck/DeckSession');
const { BankSwitcher } = require('../src/core/exec/BankSwitcher');
const { BoardNames } = require('../src/core/deck/BoardNames');
const BankLabels = require('../src/core/shared/BankLabels');
const net = require('node:net');
const { RefusedError } = require('../src/core/exec/RefusedError');
const { validateConfig } = require('./deck-helpers');
const { appHarness, btn, bankStep, dev } = require('./harness');
const { fakeClock } = require('./fixtures');

const SIZES = { mini: [3, 2], neo: [4, 2], standard: [5, 3], xl: [8, 4], plusXl: [9, 4], studio: [16, 2] };
const style = { accent: '#32cd32', bg: '#24272d', fg: '#ffffff' };

// ---------- picture
test('art: every state has a sign of its own, not only a color; names are escaped', () => {
  const face = { kind: 'action', text: '40 m', icon: 'ant', style };
  const plain = (s) => s.replace(/#[0-9a-f]{6}/gi, '#');
  const all = [null, 'run', 'wait', 'ask', 'blocked', 'dead', 'done', 'fail'].map((mark) => plain(DeckArt.draw({ ...face, mark })));
  all.push(plain(DeckArt.draw({ ...face, on: true })));
  // "done" and "on" both show a tick: the relays are as the button wants them
  assert.strictEqual(new Set(all).size, all.length - 1, 'shapes without the colors');
  assert.match(DeckArt.draw({ ...face, text: 'A&B <x>' }), /A&amp;B/);
  assert.doesNotMatch(DeckArt.draw({ ...face, text: '<x>' }), /<x>/);
  assert.strictEqual(DeckArt.describe({ ...face, on: true }), '40 m, active');
});

test('art: background and accent of the button; an unreadable text color is replaced', () => {
  const white = { accent: '#1f51ff', bg: '#ffffff', fg: '#ffffff' };
  const off = DeckArt.draw({ kind: 'action', text: 'X', style: white });
  assert.match(off, /fill="#ffffff" stroke="#1f51ff"/);
  assert.match(off, /fill="#000000" text-anchor/);
  assert.match(DeckArt.draw({ kind: 'action', text: 'X', style: white, on: true }), /fill="#1f51ff" stroke="#ffffff"/);
});

test('art: text takes the largest size that fits and never leaves the key', () => {
  for (const text of ['STOP', '40 m', 'Dummy', 'Amplifier', 'Beverage North East 2', 'Remote-Antennenumschalter', 'one two three four five six seven eight nine ten', 'ÄÖÜ ß 漢字', '']) {
    const { size, lines } = DeckArt.fit(text, { height: 56 });
    assert.ok(lines.length * size * 1.12 <= 57, text);
    for (const l of lines) assert.ok(DeckArt.textWidth(l, size) <= 81, `${text}: ${l}`);
  }
  assert.ok(DeckArt.fit('40 m', { height: 56 }).size > DeckArt.fit('Amplifier', { height: 56 }).size);
  assert.match(DeckArt.fit('Remote-Antennenumschalter', { height: 56 }).lines[0], /…$/);
});

test('art: icon from the title', () => {
  for (const [t, i] of [['20 m', 'ant'], ['Yagi north', 'beam'], ['Amp on', 'amp'], ['All off', 'off'], ['BPF 40', 'filter'], ['Beverage NE', 'ear'], ['Coffee', null]]) assert.strictEqual(DeckArt.guessIcon(t), i, t);
});

// ---------- layout
test('layout: no place is used twice, everything is on the deck, for every size and depth', () => {
  for (const [name, [columns, rows]] of Object.entries(SIZES)) {
    const l = new DeckLayout({ columns, rows });
    for (const depth of [0, 1, 2]) for (const count of [0, 1, 3, 4, 5, 24, 200]) {
      for (let page = 0, pages = 1; page < pages; page++) {
        const p = l.plan({ depth, count, page });
        pages = p.pages;
        const used = [...p.content, ...Object.values(p.at)];
        assert.strictEqual(new Set(used).size, used.length, `${name} depth ${depth}`);
        assert.ok(used.every((c) => c >= 0 && c < columns * rows), name);
        assert.strictEqual(p.at.stop, columns * rows - 1, `${name}: STOP is always the last key`);
        assert.ok(p.pages * p.content.length >= count, 'room for all');
        assert.strictEqual('next' in p.at || 'prev' in p.at, pages > 1, 'a key to turn the page only when there is one');
        if (depth > 0) assert.ok('back' in p.at || 'home' in p.at, 'a way out');
      }
    }
  }
  const room = (columns, rows, depth, count) => new DeckLayout({ columns, rows }).plan({ depth, count, page: 0 }).content.length;
  assert.deepStrictEqual([room(8, 4, 0, 99), room(5, 3, 1, 99), room(3, 2, 0, 5), room(3, 2, 0, 6), room(3, 2, 1, 4), room(3, 2, 1, 5)], [24, 10, 5, 4, 4, 3]);
});

test('layout: the owner keeps some keys; with fewer than four a text explains it', () => {
  const l = new DeckLayout({ columns: 5, rows: 3, cells: [0, 1, 2, 5, 6, 7, 99] });
  const { content, at } = l.plan({ depth: 0, count: 9, page: 0 });
  assert.deepStrictEqual([content, at, l.tooSmall], [[0, 1, 2, 5], { next: 6, stop: 7 }, false]);
  assert.strictEqual(new DeckLayout({ columns: 5, rows: 3, cells: [1, 2] }).tooSmall, true);
});

// ---------- pages and presses, without a server
const LABELS = { titles: ['Antennas'], labels: [[['Yagi'], ['Dipole']]], virtual: [[{ label: ['Both', ''] }]], bcd: [[{ group: 3, title: 'TRX1', codes: [[1, 'Loop'], [2, 'GP']] }]] };

function deskHarness(size, { dashboards = 1, buttons = 3 } = {}) {
  const clock = fakeClock();
  const list = Array.from({ length: buttons }, (_, i) => btn(`b${i}`, [bankStep('ant', 0, i)]));
  const cfg = {
    dashboards: Array.from({ length: dashboards }, (_, i) => ({ id: `d${i}`, name: `Dash ${i}` })),
    groups: [{ id: 'g0', dashboardId: 'd0', name: 'Bands', buttonIds: list.slice(0, -1).map((b) => b.id) }, { id: 'g1', dashboardId: 'd0', name: 'Amp', buttonIds: [list.at(-1).id] }, { id: 'empty', dashboardId: 'd0', name: 'Empty', buttonIds: [] }],
    buttons: list, devices: [dev('ant', { banks: 1 }), dev('two', { banks: 2 })],
  };
  const st = { blocked: {}, active: [], runs: [], online: { ant: true, two: true }, tx: {}, values: { ant: [1], two: [0, 5] }, labels: {} };
  const calls = [];
  const deps = {
    clock,
    engine: { fire: (id, o) => { calls.push(['fire', id, o]); }, stopAll: (o) => { calls.push(['stop', o]); return { stopped: st.runs.filter((x) => !x.final) }; } },
    switcher: { switch: async (id, req, o) => { calls.push(['switch', id, req, o]); if (st.refuse) throw st.refuse; } },
  };
  const info = (id) => ({ online: st.online[id], status: { values: st.values[id], buttons: st.buttons && st.buttons[id] } });
  const tx = (id) => st.tx[id] || 'idle';
  const rules = new BankSwitcher({ // the real rules decide what is shown as refused
    config: { get: () => cfg }, devices: { info }, guard: { state: tx }, log: null, clock,
    engine: { runOn: (id) => { const x = st.runs.find((y) => !y.final && y.plan.devices.includes(id)); return x ? x.buttonId : null; }, maintenanceReason: () => st.maintenance || null },
  });
  const session = new DeckSession({ columns: size[0], rows: size[1] }, deps);
  const draw = () => session.render(new DeckPages({
    cfg, buttons: { blocked: st.blocked, active: st.active }, runs: st.runs, now: clock.now(),
    devices: { info }, labels: (id) => st.labels[id] || null, tx, refusal: (id) => rules.refusal(id),
  }));
  const at = (text) => {
    const hit = [...draw().faces].find(([, { face }]) => face.kind === 'stop' ? text === 'STOP' : face.text === text);
    return hit ? { cell: hit[0], ...hit[1] } : null;
  };
  const press = async (text, { wait = SETTLE_MS } = {}) => {
    const k = at(text);
    assert.ok(k, `no key "${text}"`);
    clock.advance(wait);
    await session.press(k.cell, draw().rev, { user: 'op' });
  };
  const texts = () => [...draw().faces.values()].map(({ face }) => face.text).filter(Boolean);
  return { clock, cfg, st, calls, session, draw, at, press, texts };
}

test('session: groups and devices, into a group, fire, back; a key that was just changed does not switch', async () => {
  const h = deskHarness(SIZES.standard);
  assert.deepStrictEqual(h.texts(), ['Bands', 'Amp', 'ANT', 'TWO']);
  await h.press('Bands');
  assert.deepStrictEqual(h.texts(), ['b0', 'b1', 'Home']);
  const cell = h.at('b0').cell;
  await h.session.press(cell, h.draw().rev, { user: 'op' }); // the second half of a double press on "Bands"
  assert.deepStrictEqual(h.calls, []);
  await h.press('b0');
  assert.deepStrictEqual(h.calls, [['fire', 'b0', { user: 'op', source: 'streamdeck' }]]);
  await h.press('Home');
  assert.deepStrictEqual(h.texts(), ['Bands', 'Amp', 'ANT', 'TWO']);
  await h.press('STOP', { wait: 0 });
  assert.match(h.draw().faces.get(h.at('STOP').cell).face.note, /nothing/, 'STOP answers also when nothing runs');
  h.st.runs = [{ buttonId: 'b0', final: false, plan: { devices: [] } }];
  await h.press('STOP', { wait: 0 });
  assert.match(DeckArt.describe(h.at('STOP').face), /^STOP, stopped/);
  assert.match(DeckArt.draw(h.at('STOP').face), />stopped</);
  assert.strictEqual(h.calls.at(-1)[0], 'stop', 'the emergency stop never waits');
});

test('session: a second press right after the key has changed does not switch back or fire again', async () => {
  const h = deskHarness(SIZES.xl);
  await h.press('ANT');
  await h.press('3');
  h.st.values.ant = [0b1001]; // the board confirms within 100 ms
  h.draw();
  await h.press('3', { wait: 250 }); // the finger bounces
  assert.deepStrictEqual(h.calls.map((c) => c[2].on), [true]);
  await h.press('3');
  assert.deepStrictEqual(h.calls.map((c) => c[2].on), [true, false], 'later it is meant');
  await h.press('Home');
  await h.press('Bands');
  h.calls.length = 0;
  await h.press('b0');
  h.st.runs = [{ buttonId: 'b0', final: false, plan: { devices: ['ant'] } }];
  h.draw();
  h.clock.advance(100);
  h.st.runs = [{ buttonId: 'b0', final: true, state: 'done', endedAt: h.clock.now(), plan: { devices: ['ant'] } }];
  h.draw();
  await h.press('b0', { wait: 150 });
  assert.strictEqual(h.calls.length, 1, 'a fast chain is not fired twice');
});

test('session: a chain that waits in the unknown TX state asks for SSA², it does not say TX', async () => {
  const h = deskHarness(SIZES.standard);
  h.st.runs = [{ buttonId: 'b0', dryRun: false, final: false, waiting: { deviceId: 'ant', txState: 'unknown' }, plan: { devices: ['ant'] } }];
  assert.strictEqual(h.at('Bands').face.mark, 'ask');
  await h.press('Bands');
  assert.strictEqual(h.at('b0').face.mark, 'ask');
  assert.doesNotMatch(DeckArt.draw(h.at('b0').face), />TX</);
  await h.press('b0');
  assert.match(h.at('b0').face.note, /confirm in SSA²/);
});

test('session: a device that transmits says so; the frame of a waiting chain is not used for it', () => {
  const h = deskHarness(SIZES.standard);
  h.st.tx.ant = 'tx';
  const { face } = h.at('ANT');
  assert.strictEqual(DeckArt.describe(face), 'ANT, transmitting');
  assert.match(DeckArt.draw(face), />TX</);
  assert.doesNotMatch(DeckArt.draw(face), /#ffb347/);
});

test('session: a press made for an older picture does nothing', async () => {
  const h = deskHarness(SIZES.standard);
  await h.press('Bands');
  const { rev } = h.draw();
  const cell = h.at('b0').cell;
  h.cfg.groups[0].buttonIds.shift(); // on another PC: b0 leaves the group, b1 takes its place
  h.draw();
  h.clock.advance(5000);
  await h.session.press(cell, rev, { user: 'op' });
  assert.deepStrictEqual(h.calls, []);
});

test('session: pages on the small ones wrap, on the large ones there is a way in both directions', async () => {
  for (const name of ['mini', 'standard', 'xl']) {
    const h = deskHarness(SIZES[name], { buttons: 60 });
    await h.press('Bands');
    const seen = new Set();
    for (let i = 0; i < 20 && seen.size < 59; i++) {
      for (const t of h.texts()) if (/^b\d/.test(t)) seen.add(t);
      const next = [...h.draw().faces].find(([, { face }]) => face.icon === 'next');
      if (!next) break;
      await h.session.press(next[0], h.draw().rev, { user: 'op' });
    }
    assert.strictEqual(seen.size, 59, `${name}: every button can be reached`);
    const faces = [...h.draw().faces.values()].map((x) => x.face);
    if (name !== 'mini') assert.ok(faces.some((f) => f.icon === 'prev') && !faces.some((f) => f.icon === 'next'), name);
  }
});

test('session: states of a button; running and blocked ones do not fire but say why', async () => {
  const h = deskHarness(SIZES.standard);
  await h.press('Bands');
  const run = (extra) => ({ buttonId: 'b0', dryRun: false, final: false, waiting: null, plan: { devices: ['ant'] }, ...extra });
  h.st.active = ['b0'];
  assert.strictEqual(h.at('b0').face.on, true);
  h.st.runs = [run({ dryRun: true })];
  assert.strictEqual(h.at('b0').face.mark, null, 'a test run switches nothing');
  h.st.runs = [run()];
  assert.deepStrictEqual([h.at('b0').face.mark, h.at('b0').face.on], ['run', false]);
  h.st.runs = [run({ waiting: { deviceId: 'ant' } })];
  assert.strictEqual(h.at('b0').face.mark, 'wait');
  await h.press('b0');
  assert.match(h.at('b0').face.note, /end of TX/);
  const end = h.clock.now();
  h.st.runs = [run({ final: true, state: 'done', endedAt: end })];
  h.clock.advance(1);
  assert.strictEqual(h.at('b0').face.mark, 'wait', 'the note is still there');
  h.clock.advance(NOTE_MS);
  h.st.runs = [run({ final: true, state: 'done', endedAt: h.clock.now() })];
  assert.strictEqual(h.at('b0').face.mark, 'done');
  assert.strictEqual(h.draw().changesAt, h.clock.now() + DONE_MS, 'drawn again when the tick ends');
  h.st.runs.unshift(run({ buttonId: 'b1', final: true, state: 'done', endedAt: h.clock.now() }));
  assert.deepStrictEqual([h.at('b1').face.mark, h.at('b0').face.mark], ['done', null], 'only the newest one');
  h.st.runs.shift();
  h.clock.advance(DONE_MS);
  assert.strictEqual(h.at('b0').face.mark, null);
  h.st.runs = [run({ final: true, state: 'failed', endedAt: h.clock.now() })];
  assert.strictEqual(h.at('b0').face.mark, 'fail');
  h.st.runs = [];
  h.st.labels.ant = LABELS;
  h.st.blocked = { b0: { text: 'x', pin: { deviceId: 'ant', bank: 0, pin: 1, on: true } } };
  assert.strictEqual(h.at('b0').face.mark, 'blocked');
  await h.press('b0');
  assert.strictEqual(h.at('b0').face.note, 'Dipole is on');
  assert.deepStrictEqual(h.calls, []);
});

test('session: a group shows its active button and that something runs inside', async () => {
  const h = deskHarness(SIZES.standard);
  h.st.active = ['b1'];
  assert.strictEqual(h.at('Bands').face.sub, 'b1');
  h.cfg.buttons[1].deck = { text: '40', icon: 'none' };
  assert.strictEqual(h.at('Bands').face.sub, '40');
  h.st.runs = [{ buttonId: 'b0', dryRun: false, final: false, waiting: null, plan: { devices: ['ant'] } }];
  assert.strictEqual(h.at('Bands').face.mark, 'run');
});

test('session: banks: one bank opens at once; virtual buttons, BCD codes, relays; a press toggles what is shown', async () => {
  const h = deskHarness(SIZES.xl);
  h.st.labels.ant = LABELS;
  h.st.values.ant = [0x1001];
  await h.press('ANT');
  const faces = [...h.draw().faces.values()].map((x) => x.face).filter((f) => f.kind === 'action');
  assert.deepStrictEqual(faces.slice(0, 5).map((f) => [f.text, f.on]), [['Both', false], ['Loop', true], ['GP', false], ['Yagi', true], ['Dipole', false]]);
  assert.strictEqual(faces.length, 3 + 12, 'the relays of the BCD group are not shown one by one');
  await h.press('Yagi');
  await h.press('GP');
  await h.press('Both');
  assert.deepStrictEqual(h.calls.map((c) => c[2]), [{ bank: 0, pin: 0, on: false }, { bank: 0, group: 3, code: 2, on: true }, { bank: 0, button: 0, on: true }]);
  assert.ok(h.calls.every((c) => c[3].override === false), 'never switches over an unknown TX state');
  await h.press('Home');
  await h.press('TWO');
  assert.ok(h.texts().includes('Bank 1'));
  await h.press('Bank 1');
  assert.deepStrictEqual([...h.draw().faces.values()].filter(({ face }) => face.on).map(({ face }) => face.text), ['0', '2']);
  await h.press('Back');
  assert.ok(h.texts().includes('Bank 0'));
});

test('session: relays cannot be switched while transmitting, while a chain runs, offline; a refusal is shown', async () => {
  const h = deskHarness(SIZES.xl);
  await h.press('ANT');
  for (const [set, mark] of [[() => { h.st.tx.ant = 'tx'; }, 'tx'], [() => { h.st.tx.ant = 'hold'; }, 'tx'], [() => { h.st.tx.ant = 'idle'; h.st.runs = [{ buttonId: 'x', final: false, plan: { devices: ['ant'] } }]; }, 'blocked'],
    [() => { h.st.runs = []; h.st.maintenance = 'restore is in progress'; }, 'blocked'], [() => { h.st.maintenance = null; h.st.values.ant = []; }, 'blocked'], [() => { h.st.online.ant = false; }, 'dead']]) {
    set();
    assert.strictEqual(h.at('3').face.mark, mark);
    await h.press('3');
    assert.ok(h.at('3').face.note);
    h.clock.advance(NOTE_MS);
  }
  assert.deepStrictEqual(h.calls, []);
  h.st.online.ant = true;
  h.st.values.ant = [0];
  h.st.refuse = new RefusedError('ANT is in an unknown TX state', { code: 'override', state: 'unknown' });
  await h.press('3');
  assert.match(h.at('3').face.note, /confirm in SSA²/);
  h.clock.advance(NOTE_MS);
  h.st.refuse = new Error('bug');
  await assert.rejects(h.press('3'), /bug/, 'other errors are not hidden');
});

test('session: a deleted group or device leads back; several dashboards can be chosen; one group shows its buttons at once', async () => {
  const h = deskHarness(SIZES.standard, { dashboards: 2 });
  await h.press('Bands');
  h.cfg.groups.shift();
  assert.ok(!h.texts().includes('Home'), 'back on the first place');
  await h.press('Dashboards');
  assert.ok(h.at('Dash 0').face.on);
  await h.press('Dash 1');
  assert.strictEqual(h.session.dashboard, 'd1');
  assert.deepStrictEqual(h.texts(), ['ANT', 'TWO', 'Dashboards']);
  h.cfg.groups = [{ id: 'g', dashboardId: 'd1', name: 'One', buttonIds: ['b0'] }];
  assert.strictEqual(h.texts()[0], 'b0');
  h.cfg.dashboards.pop();
  h.draw();
  assert.strictEqual(h.session.dashboard, 'd0');
  const mini = deskHarness(SIZES.mini, { dashboards: 2 });
  mini.cfg.devices = [];
  assert.ok(mini.texts().includes('Dashboards'));
  mini.cfg.groups = []; mini.cfg.buttons = []; mini.cfg.dashboards.pop();
  assert.deepStrictEqual(mini.texts(), ['No buttons yet']);
  mini.session.resize({ columns: 3, rows: 2, cells: [0, 1] });
  assert.match(mini.texts()[0], /4 keys/);
});

// ---------- configuration
test('config: button.deck is optional and checked', () => {
  const issues = (deck) => validateConfig((c) => { c.buttons[0].deck = deck; }).map((i) => i.path);
  assert.deepStrictEqual(issues({ text: '20', icon: 'ant' }), []);
  assert.deepStrictEqual(issues({ text: '', icon: '' }), []);
  assert.deepStrictEqual(issues({ text: 'x'.repeat(25), icon: 'cat' }), ['buttons[0].deck.text', 'buttons[0].deck.icon']);
  assert.deepStrictEqual(issues('x'), ['buttons[0].deck']);
});

// ---------- WebSocket /deck
function connect(port, { headers = {}, hello = { columns: 5, rows: 3 } } = {}) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/deck`, { headers });
    const d = { ws, keys: {}, rev: 0, dashboard: null, closed: new Promise((r) => ws.on('close', r)) };
    d.find = (re) => Object.entries(d.keys).find(([, k]) => re.test(k.text));
    d.press = (re) => ws.send(JSON.stringify({ type: 'press', key: Number(d.find(re)[0]), rev: d.rev }));
    d.until = async (fn, what) => {
      for (let i = 0; i < 300; i++) { if (fn(d)) return; await new Promise((r) => setTimeout(r, 10)); }
      assert.fail(`${what || fn}: ${JSON.stringify(Object.values(d.keys).map((k) => k.text))}`);
    };
    ws.on('unexpected-response', (_q, res) => resolve({ status: res.statusCode }));
    ws.on('error', () => {});
    ws.on('open', () => { ws.send(JSON.stringify({ type: 'hello', ...hello })); resolve(d); });
    ws.on('message', (data) => {
      const m = JSON.parse(data);
      if (m.type === 'keys') { Object.assign(d.keys, m.keys); d.rev = m.rev; }
      if (m.type === 'place') d.dashboard = m.dashboard;
    });
  });
}

const station = async (t) => {
  const h = await appHarness(t);
  const cfg = structuredClone(h.app.config.get());
  cfg.devices = [dev('ant', { banks: 1, txSource: 'none' })];
  cfg.buttons = [btn('b1', [bankStep('ant', 0, 1)]), btn('b2', [bankStep('ant', 0, 2)])];
  cfg.groups = [{ id: 'g', dashboardId: cfg.dashboards[0].id, name: 'Bands', collapsed: false, buttonIds: ['b1', 'b2'] }];
  const r = await h.admin.call('PUT', '/api/config', { revision: h.app.config.revision, config: cfg });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  return h;
};

test('/deck: who may connect', async (t) => {
  const { port, base, admin } = await station(t);
  assert.strictEqual((await connect(port, { headers: { origin: 'http://evil.example' } })).status, 403, 'foreign web page');
  assert.strictEqual((await connect(port, { headers: { 'x-forwarded-for': '8.8.8.8' } })).status, 403, 'from the internet');
  assert.strictEqual((await connect(port, { headers: { origin: base } })).status, 401, 'a web page needs the login, also under a name that was pointed here (DNS rebinding)');
  const lan = await connect(port);
  await lan.until((d) => d.find(/^b1/), 'a program in the LAN needs no login');
  lan.ws.terminate();
  const page = await connect(port, { headers: { cookie: admin.cookie, origin: base } });
  await page.until((d) => d.find(/^b1/));
  assert.strictEqual(page.dashboard, 'main');
  await admin.call('POST', '/api/auth/logout');
  page.press(/^b1/);
  assert.strictEqual(await page.closed, 4001, 'logged out');
});

test('/deck: bad messages end the line; at most 20 decks', async (t) => {
  const { port } = await station(t);
  for (const hello of [{ columns: 0, rows: 3 }, { columns: 16, rows: 16 }, { columns: 5, rows: 3, cells: [-1] }]) assert.strictEqual(await (await connect(port, { hello })).closed, 1008);
  const d = await connect(port);
  d.ws.send('{');
  assert.strictEqual(await d.closed, 1008);
  const all = await Promise.all(Array.from({ length: 20 }, () => connect(port)));
  assert.strictEqual((await connect(port)).status, 503);
  for (const x of all) x.ws.terminate();
});

test('/deck: a press switches; another deck and the browser see it, and the other way round', async (t) => {
  const { port, app, admin } = await station(t);
  const a = await connect(port);
  const b = await connect(port, { hello: { columns: 3, rows: 2 } });
  await a.until((d) => d.find(/^b1/));
  await new Promise((r) => setTimeout(r, SETTLE_MS + 50));
  a.press(/^b1/);
  for (const d of [a, b]) await d.until((x) => x.find(/^b1, active/), 'active on every deck');
  assert.strictEqual(app.engine.runs()[0].source, 'streamdeck');
  await admin.call('POST', '/api/buttons/b2/fire');
  for (const d of [a, b]) await d.until((x) => x.find(/^b2, active/) && !x.find(/^b1, active/), 'switched in the browser');
  await a.until((d) => d.find(/^b2, active$/), 'the tick "done" ends by itself');
  a.ws.send(JSON.stringify({ type: 'hello', columns: 5, rows: 3, cells: [0, 1, 2, 3] })); // another page in the Elgato software
  a.keys = {};
  await a.until((d) => d.find(/^STOP/));
  assert.deepStrictEqual(Object.keys(a.keys), ['0', '1', '2', '3']);
  for (const d of [a, b]) d.ws.terminate();
});

test('a broken address at the upgrade ends that line only, SSA² goes on', async (t) => {
  const { port, base } = await station(t);
  for (const url of ['//', '//[', '/other']) {
    await new Promise((resolve) => {
      const s = net.connect(port, '127.0.0.1', () => s.write(`GET ${url} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: x\r\nSec-WebSocket-Version: 13\r\n\r\n`));
      s.on('close', resolve).on('error', () => {});
    });
  }
  assert.strictEqual((await fetch(`${base}/api/status`)).status, 200);
});

test('/deck shows the names stored in the board', async (t) => {
  const { port, app } = await station(t);
  app.devices.labels = async () => LABELS;
  const d = await connect(port);
  await d.until((x) => x.find(/^ANT/));
  await new Promise((r) => setTimeout(r, SETTLE_MS + 50));
  d.press(/^ANT/);
  await d.until((x) => x.find(/^Yagi/));
  d.ws.terminate();
});

test('/deck: a StreamDeck that says nothing any more is dropped', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { port } = await station(t);
  const good = await connect(port);
  const gone = await connect(port);
  gone.ws.pong = () => {}; // the line is dead, nobody closes it
  for (const d of [good, gone]) await d.until((x) => x.find(/^Bands|^b1/));
  for (let i = 0; i < 2; i++) { t.mock.timers.tick(10000); await new Promise((r) => setTimeout(r, 100)); }
  await gone.closed;
  assert.strictEqual(good.ws.readyState, WebSocket.OPEN);
  good.ws.terminate();
});

test('board names: asked again after a failure and after every new connection', async () => {
  const clock = fakeClock();
  const answers = [null, LABELS, { ...LABELS, titles: ['New'] }];
  let asked = 0;
  let changes = 0;
  const names = new BoardNames({ devices: { labels: async () => answers[asked++] }, clock, onChange: () => { changes += 1; } });
  const learn = async (online = true) => { names.learn({ id: 'a', online }); await new Promise((r) => setImmediate(r)); };
  await learn(false);
  assert.strictEqual(asked, 0, 'nothing to ask while offline');
  await learn(); await learn();
  assert.deepStrictEqual([asked, names.of('a')], [1, null], 'not again at once');
  clock.advance(30000);
  await learn(); await learn();
  assert.deepStrictEqual([asked, names.of('a').titles[0], changes], [2, 'Antennas', 1]);
  clock.advance(30000);
  await learn(); await learn(false);
  assert.strictEqual(names.of('a').titles[0], 'Antennas', 'offline keeps the known names');
  await learn();
  assert.deepStrictEqual([asked, names.of('a').titles[0]], [3, 'New']);
  names.forget('a');
  assert.strictEqual(names.of('a'), null);
});

test('labels: what a board sends in a wrong form is left out', () => {
  const ok = { titles: ['A'], labels: [[['x']]] };
  assert.strictEqual(BankLabels.checked({ titles: 1 }), null);
  assert.deepStrictEqual(BankLabels.checked({ ...ok, more: 1, virtual: [[null]], bcd: [[{ group: 0 }]] }), ok);
  const bcd = [[{ group: 3, title: 'T', codes: [[1, 'L']] }], []];
  const virtual = [[{ label: ['a'] }], []];
  assert.deepStrictEqual(BankLabels.checked({ ...ok, virtual, bcd }), { ...ok, virtual, bcd });
});

test('art: text and icon of a button: its own ones or those of the title', () => {
  const f = (deck) => { const { text, icon } = DeckArt.buttonFace({ title: '20 m', style, deck }); return [text, icon]; };
  assert.deepStrictEqual([f(), f({ text: '', icon: '' }), f({ text: 'x', icon: 'none' }), f({ text: '', icon: 'amp' })], [['20 m', 'ant'], ['20 m', 'ant'], ['x', null], ['20 m', 'amp']]);
});

test('/deck over the portal needs a login at SSA²', async (t) => {
  const { app, port } = await station(t);
  const { TUNNEL_HEADERS } = require('../src/core/relay/RelayService');
  const headers = { [TUNNEL_HEADERS.key]: app.server.tunnelKey, [TUNNEL_HEADERS.ip]: '192.168.1.5', [TUNNEL_HEADERS.user]: 'x' };
  assert.strictEqual((await connect(port, { headers })).status, 401);
});

test('plugin download: address inside, login needed, bad addresses refused', async (t) => {
  const { port, admin } = await station(t);
  const get = (query, cookie) => new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port, path: `/api/streamdeck/plugin?${query}`, headers: cookie ? { cookie } : {} }, (res) => {
      const parts = [];
      res.on('data', (c) => parts.push(c)).on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
    });
  });
  const query = `address=${encodeURIComponent('http://10.0.0.5:3000/#x')}&dashboard=main`;
  assert.strictEqual((await get(query)).status, 401);
  assert.strictEqual((await get('address=javascript:1', admin.cookie)).status, 400);
  assert.strictEqual((await get('', admin.cookie)).status, 400);
  const r = await get(query, admin.cookie);
  assert.strictEqual(r.status, 200);
  assert.match(r.headers['content-disposition'], /SSA2\.streamDeckPlugin/);
  const { unzip } = require('./deck-helpers');
  const files = unzip(r.body);
  const own = JSON.parse(files['com.dm5xx.ssa2.sdPlugin/ssa2.json']);
  assert.deepStrictEqual([own.address, own.dashboard], ['http://10.0.0.5:3000', 'main']);
});
