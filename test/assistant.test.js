'use strict';
// AI assistant by copy and paste (user decision 2026-12-30): the text holds no addresses, the answer is checked completely.
const test = require('node:test');
const assert = require('node:assert');
const { AddressMask } = require('../src/core/assistant/AddressMask');
const { AssistantService } = require('../src/core/assistant/AssistantService');
const { RULES, EXAMPLE } = require('../src/core/assistant/briefFormat');
const { cryptoDigest } = require('../src/adapters/ScryptHasher');
const { flexMembership } = require('../src/core/flex/FrequencyRuleEngine');
const D = require('../src/core/shared/Dashboards');
const { validConfig } = require('./fixtures');
const { appHarness, btn, pin } = require('./harness');

const SECRET = 'http://10.1.2.3:8099/shutdown?key=s3cret';

function secretConfig() {
  const c = validConfig();
  const check = { mode: 'once', timeoutMs: 1000, fireAndForget: false, skipInTest: false, delayMs: 0 };
  c.buttons.push({
    ...btn('pc', [
      { type: 'http', url: SECRET, delayMs: 0 },
      { type: 'sub', delayMs: 0, checks: [
        { ...check, source: { kind: 'ping', host: '10.1.2.3' }, conditions: [{ kind: 'reply', on: false }] },
        { ...check, source: { kind: 'post', url: 'http://10.1.2.4/', body: 'pw=hidden', headers: { Authorization: 'Bearer tok' } }, conditions: [{ kind: 'status', op: '2xx' }] },
      ] },
      pin('wt32', 0, 1, false),
    ]),
    title: 'PC off',
  });
  c.groups[0].buttonIds.push('pc');
  c.settings.stationRules = '- Never connect both amplifiers to one antenna.';
  return c;
}

const labels = {
  titles: ['Antennas', ''], labels: [[['Yagi', '20m'], ['Dipole']], []],
  virtual: [[{ label: ['Yagi', 'Preamp'] }], []], bcd: [[], [{ group: 1, title: 'RX', codes: [[3, 'Beverage', 'EU']] }]],
};

async function station(t, cfg = secretConfig()) {
  const h = await appHarness(t);
  const r = await h.admin.call('PUT', '/api/config', { revision: h.app.config.revision, config: cfg });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  h.conns.wt32.labels = async () => labels;
  h.conns.remotius.labels = async () => { throw new Error('offline'); };
  h.brief = (b) => h.admin.call('POST', '/api/assistant/brief', b);
  h.answer = (text) => h.admin.call('POST', '/api/assistant/answer', { text });
  return h;
}

const lastJson = (text) => JSON.parse([...text.matchAll(/```json\n([\s\S]*?)\n```/g)].at(-1)[1]);
const fence = (doc) => `Here it is:\n\n\`\`\`json\n${JSON.stringify(doc, null, 2)}\n\`\`\`\n\nI changed one button.`;

test('AddressMask: hides and restores; the same address has the same value; an unknown one is refused', () => {
  const { buttons } = secretConfig();
  const m = new AddressMask(cryptoDigest());
  const hidden = m.hide(buttons);
  assert.doesNotMatch(JSON.stringify(hidden), /https?:|10\.1\.2|s3cret|hidden|tok|local/);
  assert.deepStrictEqual(m.restore(hidden, buttons), buttons);
  assert.throws(() => m.restore([{ steps: [{ type: 'http', url: 'kept:0000' }] }], buttons), (e) => e.issues[0].path === 'buttons[0].steps[0]');
  const asCheck = [{ steps: [{ type: 'sub', checks: [{ source: { kind: 'get', url: hidden[1].steps[0].url } }] }] }];
  assert.deepStrictEqual(m.restore(asCheck, buttons)[0].steps[0].checks[0].source, { kind: 'get', url: SECRET });
  // GET and POST of one address are two things; another start of SSA² has other fingerprints; a new kind never goes out unmasked
  const both = [{ id: 'x', steps: [{ type: 'sub', checks: [{ source: { kind: 'get', url: SECRET } }, { source: { kind: 'post', url: SECRET, body: '', headers: {} } }] }] }];
  assert.deepStrictEqual(m.restore(m.hide(both), both), both);
  assert.throws(() => new AddressMask(cryptoDigest()).restore(hidden, buttons), /restarted|not an address/);
  assert.throws(() => m.hide([{ steps: [{ type: 'sub', checks: [{ source: { kind: 'telnet', host: 'h' } }] }] }]), /telnet/);
});

test('brief: task, station with the names of the relays, rules of the station, wish; no address anywhere', async (t) => {
  const h = await station(t);
  const r = await h.brief({ mode: 'change', dashboardId: 'main', wish: 'Bitte nur 20 m' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  const { text } = r.data;
  assert.ok(text.startsWith(RULES));
  assert.match(text, /deviceId `wt32`: WT32, banks 0 to 1, TX [^\n]*\n {2}- bank 0 "Antennas": pins 0 = Yagi 20m, 1 = Dipole\n {4}- virtual buttons: 0 = Yagi Preamp\n {2}- bank 1: pins without names\n {4}- BCD group 1 "RX": codes 3 = Beverage EU/);
  assert.match(text, /deviceId `remotius`: REMOTIUS, banks 0 to 4, TX [^\n]* \(names of the relays not known: ask the owner\)/);
  assert.match(text, /radioId `flex`: FLEX-6600/);
  assert.match(text, /id `pc1`: Contest PC/);
  assert.match(text, /Never connect both amplifiers/);
  assert.match(text, /Change the dashboard "Main"[\s\S]*Bitte nur 20 m/);
  const station1 = text.slice(RULES.length);
  assert.doesNotMatch(station1, /https?:|10\.1\.2|127\.0\.0\.1|192\.168|s3cret|Bearer|\.local|CONTEST-PC1/);
});

test('brief: new dashboard with and without an example; wrong input is refused', async (t) => {
  const h = await station(t);
  const a = (await h.brief({ mode: 'new', dashboardId: null, wish: 'x' })).data.text;
  assert.match(a, /Make a new dashboard\. Give it a name that is not in this list: "Main"/);
  assert.doesNotMatch(a, /An existing dashboard/);
  assert.match((await h.brief({ mode: 'new', dashboardId: 'main', wish: 'x' })).data.text, /An existing dashboard as an example/);
  const path = async (b) => (await h.brief(b)).data.issues[0].path;
  assert.strictEqual(await path({ mode: 'other', wish: 'x' }), 'mode');
  assert.strictEqual(await path({ mode: 'new', wish: ' ' }), 'wish');
  assert.strictEqual(await path({ mode: 'change', wish: 'x' }), 'dashboardId');
  assert.strictEqual(await path({ mode: 'new', dashboardId: 'gone', wish: 'x' }), 'dashboardId');
});

test('the unchanged dashboard from the text comes back identical (addresses, ids, rules)', async (t) => {
  const h = await station(t);
  const before = h.app.config.get();
  const doc = lastJson((await h.brief({ mode: 'change', dashboardId: 'main', wish: 'x' })).data.text);
  const { file } = (await h.answer(fence(doc))).data;
  const r = await h.admin.call('POST', '/api/import', {
    file, mapping: { devices: { remotius: 'remotius', wt32: 'wt32' }, radios: { flex: 'flex' } }, decisions: { 'dashboard:main': 'replace' },
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  const now = h.app.config.get();
  assert.deepStrictEqual(now.buttons, before.buttons);
  assert.deepStrictEqual(now.rules, before.rules, 'a rule that did not change stays switched on');
  assert.deepStrictEqual(D.sections(now, 'main').map((s) => [s.name, s.buttons.length]), D.sections(before, 'main').map((s) => [s.name, s.buttons.length]));
});

test('the example of the text is a valid answer; what may be left out is filled in; new addresses are pointed out', async (t) => {
  const h = await station(t);
  const doc = structuredClone(EXAMPLE);
  doc.buttons[0].steps[0].deviceId = 'wt32';
  delete doc.buttons[0].style;
  doc.buttons[0].steps.push({ type: 'http', url: 'http://new.example/', delayMs: 0 });
  doc.rules = [{ id: 'r', name: '20', source: 'flex', radioIds: null, slices: 'tx', minHz: 1, maxHz: 2, onButtonId: 'ex-20m' }];
  const r = await h.answer(JSON.stringify(doc));
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(r.data.file.rules[0].enabled, false);
  const p = (await h.admin.call('POST', '/api/import/preview', { file: r.data.file })).data;
  assert.deepStrictEqual([p.conflicts, p.addresses], [[], ['http://new.example/']]);
  const i = await h.admin.call('POST', '/api/import', { file: r.data.file, mapping: { devices: { wt32: 'wt32' } } });
  assert.deepStrictEqual(i.data.added, ['Dashboard "Example"', 'Rule "20" (switched off)']);
});

test('every step, check and rule form shown in the text passes the validator', async (t) => {
  const h = await station(t);
  const forms = [...RULES.matchAll(/`(\{"[^`]*\})`/g)].map((m) => m[1].replace(/\[\.\.\]/g, '[]').replace(/"checks":\[\]/, '"checks":[]')).filter((x) => !x.includes('{..}')).map((x) => JSON.parse(x));
  const conditions = { dc3: ['pin', 'bankValue'], flex: ['txOff', 'mode', 'txFreq'], get: ['status', 'json', 'text'], ping: ['reply'] };
  const source = (kind) => ({ ...forms.find((f) => f.kind === kind && !f.op), ...(kind === 'dc3' ? { deviceId: 'wt32' } : kind === 'flex' ? { radioId: 'flex' } : kind === 'get' ? { url: 'http://x/' } : {}) });
  const steps = forms.filter((f) => ['dc3', 'flex', 'http'].includes(f.type)).map((f) => ({ ...f, ...(f.deviceId ? { deviceId: 'wt32' } : {}), ...(f.radioId ? { radioId: 'flex' } : {}), ...(f.url ? { url: 'http://x/' } : {}) }));
  assert.strictEqual(steps.length, 7);
  const checks = Object.entries(conditions).map(([kind, list]) => ({
    source: source(kind), mode: 'repeat', intervalMs: 500, timeoutMs: 5000, fireAndForget: false, skipInTest: false, delayMs: 0,
    conditions: list.map((k) => forms.find((f) => f.kind === k)),
  }));
  assert.ok(checks.every((c) => c.conditions.every(Boolean)));
  const rule = { ...forms.find((f) => f.source === 'flex'), onButtonId: 'a' };
  const r = await h.answer(JSON.stringify({
    dashboard: { name: 'All' }, groups: [{ name: 'G', buttonIds: ['a'] }], buttons: [{ id: 'a', title: 'A', errorSteps: [], steps: [...steps, { type: 'sub', delayMs: 0, checks }] }], rules: [rule],
  }));
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
});

test('answers with mistakes: every one is named, nothing is changed', async (t) => {
  const h = await station(t);
  const rev = h.app.config.revision;
  const issues = async (text) => { const r = await h.answer(text); assert.strictEqual(r.status, 400); return r.data.issues; };
  assert.match((await issues('Which antenna do you mean?'))[0].message, /asked a question/);
  assert.match((await issues('```json\n{"dashboard": {\n```'))[0].message, /damaged or not complete/);
  assert.match((await issues(''))[0].message, /paste the answer/);
  assert.strictEqual((await issues('{"groups":[],"buttons":[]}'))[0].path, 'dashboard.name');
  assert.strictEqual((await issues('{"dashboard":{"name":"x"},"groups":[]}'))[0].path, 'buttons');
  assert.strictEqual((await issues('{"dashboard":{"name":"x"},"groups":[],"buttons":[],"rules":{}}'))[0].path, 'rules');
  assert.strictEqual((await issues('{"dashboard":{"name":"x"},"groups":[1],"buttons":[]}'))[0].path, 'groups[0]');
  assert.strictEqual((await issues('{"dashboard":{"name":"x"},"groups":[{"name":"g"}],"buttons":[]}'))[0].path, 'groups[0]');
  const doc = structuredClone(EXAMPLE);
  doc.buttons[0].steps[0].bank = 7;
  doc.buttons.push({ id: 'b', title: 'B', errorSteps: [], steps: [{ type: 'dc3', deviceId: 'wt32', action: 'pin', bank: 9, pin: 99, on: true, delayMs: 0 }] });
  doc.rules = [{ id: 'r', name: 'R', source: 'logger', radioIds: ['ghost'], slices: 'tx', minHz: 1, maxHz: 2, onButtonId: 'nobody' }];
  assert.deepStrictEqual((await issues(fence(doc))).map((i) => i.path).sort(), [
    'buttons[0].steps[0].deviceId', 'buttons[1]', 'buttons[1].steps[0].bank', 'buttons[1].steps[0].pin', 'rules[0].onButtonId', 'rules[0].radioIds[0]',
  ]);
  assert.strictEqual(h.app.config.revision, rev);
});

test('read takes the last JSON block; a station without devices still gets a text', async () => {
  const cfg = { ...validConfig(), devices: [], flexRadios: [], loggers: [] };
  const s = new AssistantService({ config: { get: () => cfg }, devices: { labels: async () => null }, transfer: { assertDashboard() {} }, digest: cryptoDigest() });
  assert.strictEqual(s.read('```json\n{"old":1}\n```\n```\n{"dashboard":{"name":"N"},"groups":[],"buttons":[]}\n```').file.dashboards[0].name, 'N');
  assert.match((await s.brief({ mode: 'new', wish: 'x' })).text, /Relay boards and antenna switches \(type "dc3"\)\n\nnone[\s\S]*The owner has not written any rules/);
});

test('brief: says for every device whether SSA2 knows when it transmits; addresses in names are hidden', async (t) => {
  const c = secretConfig();
  c.devices[0].txSource = 'ptt';
  c.devices[1].txSource = 'none';
  c.rules = [];
  c.loggers[0].name = 'ip 192.168.7.8';
  assert.strictEqual(flexMembership(c).size, 0);
  const h = await station(t, c);
  let { text } = (await h.brief({ mode: 'new', wish: 'x' })).data;
  assert.match(text, /`remotius`: [^\n]*TX known from its own PTT input/);
  assert.match(text, /`wt32`: [^\n]*TX unknown/);
  assert.match(text, /id `pc1`: ip \(address\)/);
  assert.doesNotMatch(text, /192\.168\.7\.8|never switches while/);
  c.rules = [{ ...validConfig().rules[0], onButtonId: 'pc', offButtonId: null }];
  assert.strictEqual((await h.admin.call('PUT', '/api/config', { revision: h.app.config.revision, config: c })).status, 200);
  ({ text } = (await h.brief({ mode: 'new', wish: 'x' })).data);
  assert.match(text, /`wt32`: [^\n]*TX known from FlexRadio "FLEX-6600"/);
});

test('answer: misspelled fields, a missing safe state, buttons left out and endless lists are refused', async (t) => {
  const h = await station(t);
  const step = { type: 'dc3', deviceId: 'wt32', action: 'pin', bank: 0, pin: 1, on: true, delayMs: 0 };
  const doc = (button, more = {}) => ({ dashboard: { name: 'N' }, groups: [{ name: 'G', buttonIds: ['n1'] }], buttons: [{ id: 'n1', title: 'N1', steps: [step], errorSteps: [], ...button }], ...more });
  const paths = async (d) => { const r = await h.answer(JSON.stringify(d)); return r.status === 200 ? [] : r.data.issues.map((i) => i.path); };
  assert.deepStrictEqual(await paths(doc({})), []);
  assert.deepStrictEqual(await paths(doc({ steps: [{ ...step, onlyif: [] }] })), ['buttons[0].steps[0].onlyif']);
  assert.deepStrictEqual(await paths(doc({ steps: [{ ...step, onlyIf: [{ device: 'remotius', bank: 0, pin: 1, on: true }] }] })), ['buttons[0].steps[0].onlyIf[0].device']);
  assert.deepStrictEqual(await paths(doc({ errorSteps: undefined })), ['buttons[0].errorSteps']);
  assert.deepStrictEqual(await paths(doc({}, { rule: [] })), ['rule']);
  assert.deepStrictEqual(await paths(doc({ steps: [{ type: 'sub', delayMs: 0, checks: [{ source: { kind: 'ping', host: '10.0.0.1', port: 1 }, conditions: [{ kind: 'reply', on: true, not: 1 }], wait: 1 }] }] })), [
    'buttons[0].steps[0].checks[0].wait', 'buttons[0].steps[0].checks[0].source.port', 'buttons[0].steps[0].checks[0].conditions[0].not',
  ]);
  assert.deepStrictEqual(await paths(doc({}, { groups: [{ name: 'G', buttonIds: ['n1', 'b20'] }] })), ['groups[0].buttonIds[1]'], 'b20 exists here but is not in the answer');
  assert.deepStrictEqual(await paths(doc({}, { groups: Array.from({ length: 1001 }, () => ({ name: 'same', buttonIds: [] })) })), ['groups']);
  assert.deepStrictEqual(await paths(doc({ steps: [7] })), ['buttons[0]']);
});
