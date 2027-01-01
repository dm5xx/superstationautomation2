'use strict';
const { ValidationError } = require('../model/Issues');
const { CONFIG_VERSION } = require('../model/Migrations');
const { dashboardParts } = require('../backup/DashboardTransfer');
const { freeId } = require('../shared/Dashboards');
const { flexMembership } = require('../flex/FrequencyRuleEngine');
const { AddressMask } = require('./AddressMask');
const { RULES, unknownFields } = require('./briefFormat');

const MODES = ['new', 'change'];
const MAX_ITEMS = 1000; // groups, buttons and rules in an answer, each
const STYLE = Object.freeze({ accent: '#32cd32', bg: '#24272d', fg: '#ffffff' });
const fail = (path, message) => { throw new ValidationError([{ path, message }]); };
const isObject = (x) => Boolean(x) && typeof x === 'object' && !Array.isArray(x);
const one = (text) => String(text).replace(/\s+/g, ' ').trim();
/** Name of a thing for the text; a logger without a station name is called "ip 192.168.1.5". */
const nameOf = (x) => one(x.name).replace(/\b\d{1,3}(\.\d{1,3}){3}\b/g, '(address)');
const labelOf = (l) => one(Array.isArray(l) ? l.filter(Boolean).join(' ') : typeof l === 'string' ? l : '');

/**
 * AI assistant by copy and paste (user decision 2026-12-30: no service, no key, any free chat). brief() writes a Markdown
 * text with the task, the format, the station (devices with the names of their relays, radios, loggers), the station's own
 * rules and a dashboard; the user pastes it into a chat. read() turns the answer into a dashboard file, checked against
 * this station; it is imported like any other file (preview, backup, rules off). SSA² sends nothing to anybody.
 */
class AssistantService {
  /**
   * @param {{config:import('../ConfigService').ConfigService, devices:{labels:(id:string)=>Promise<object|null>},
   *          transfer:import('../backup/TransferService').TransferService, digest:(text:string)=>string}} deps
   */
  constructor({ config, devices, transfer, digest }) {
    Object.assign(this, { config, devices, transfer });
    this.mask = new AddressMask(digest);
  }

  /**
   * @param {{mode:'new'|'change', dashboardId:string|null, wish:string}} opts  'change' = the dashboard to change, 'new' = an example
   * @returns {Promise<{text:string}>}
   */
  async brief({ mode, dashboardId = null, wish }) {
    if (!MODES.includes(mode)) fail('mode', `must be one of ${MODES.join(', ')}`);
    if (typeof wish !== 'string' || !wish.trim()) fail('wish', 'describe what the dashboard should do');
    const cfg = this.config.get();
    const d = dashboardId === null ? null : cfg.dashboards.find((x) => x.id === dashboardId);
    if (dashboardId !== null && !d) fail('dashboardId', `dashboard "${dashboardId}" does not exist`);
    if (mode === 'change' && !d) fail('dashboardId', 'choose the dashboard to change');
    const task = mode === 'change'
      ? `Change the dashboard "${d.name}" below and answer with the complete dashboard. Keep its name.`
      : `Make a new dashboard. Give it a name that is not in this list: ${cfg.dashboards.map((x) => `"${x.name}"`).join(', ')}.`;
    const parts = [
      RULES,
      `## The station\n\n${await this.#station(cfg)}`,
      `## Rules of this station\n\n${cfg.settings.stationRules.trim() || '(The owner has not written any rules. Ask before you combine relays that could disturb each other.)'}`,
    ];
    if (d) parts.push(`## ${mode === 'change' ? 'The dashboard to change' : 'An existing dashboard as an example'}\n\n\`\`\`json\n${JSON.stringify(this.#example(cfg, d))}\n\`\`\``);
    parts.push(`## Your task\n\n${task}\n\nThe wish of the owner:\n\n${wish.trim()}\n`);
    return { text: parts.join('\n\n') };
  }

  /** The dashboard in the format of the answer, addresses hidden. */
  #example(cfg, d) {
    const p = dashboardParts(cfg, d.id);
    return {
      dashboard: { name: d.name },
      groups: p.groups.map(({ name, buttonIds }) => ({ name, buttonIds })),
      buttons: this.mask.hide(p.buttons),
      rules: p.rules.map(({ enabled: _on, ...r }) => r),
    };
  }

  /** Devices, radios and loggers without addresses. */
  async #station(cfg) {
    const flexOf = flexMembership(cfg);
    const radio = (id) => `FlexRadio "${nameOf(cfg.flexRadios.find((r) => r.id === id))}"`;
    const devices = await Promise.all(cfg.devices.map(async (d) => {
      const tx = [...(d.txSource === 'ptt' ? ['its own PTT input'] : []), ...[...(flexOf.get(d.id) || [])].map(radio)];
      return this.#device(d, await this.#labels(d.id), tx.length ? `TX known from ${tx.join(' and ')}` : 'TX unknown');
    }));
    const list = (title, items) => `### ${title}\n\n${items.length ? items.join('\n') : 'none'}`;
    return [
      list('Relay boards and antenna switches (type "dc3")', devices),
      list('FlexRadios', cfg.flexRadios.map((r) => `- radioId \`${r.id}\`: ${nameOf(r)}`)),
      list('Contest loggers', cfg.loggers.map((l) => `- id \`${l.id}\`: ${nameOf(l)}`)),
    ].join('\n\n');
  }

  /** Names stored in the board; null when it has none, is offline or does not answer in time. */
  async #labels(id) {
    try {
      return await this.devices.labels(id);
    } catch {
      return null;
    }
  }

  #device(d, labels, tx) {
    const lines = [`- deviceId \`${d.id}\`: ${nameOf(d)}, ${d.kind === 'ag' ? `port ${d.agPort === 2 ? 'B' : 'A'} of an Antenna Genius: bank 0, pin = number of the antenna, one antenna at a time (a pin that goes on puts the others off), all pins off = no antenna` : `banks 0 to ${d.banks - 1}`}, ${tx}${labels ? '' : ' (names of the relays not known: ask the owner)'}`];
    if (!labels) return lines[0];
    for (let b = 0; b < d.banks; b++) {
      const pins = Array.from({ length: 16 }, (_, p) => [p, labelOf((labels.labels[b] || [])[p])]).filter(([, t]) => t).map(([p, t]) => `${p} = ${t}`);
      lines.push(`  - bank ${b}${labelOf(labels.titles[b]) ? ` "${labelOf(labels.titles[b])}"` : ''}: pins ${pins.join(', ') || 'without names'}`);
      const virtual = ((labels.virtual || [])[b] || []).map((v, i) => `${i} = ${labelOf(v.label) || 'without a name'}`);
      if (virtual.length) lines.push(`    - virtual buttons: ${virtual.join(', ')}`);
      for (const g of (labels.bcd || [])[b] || []) {
        lines.push(`    - BCD group ${g.group}${g.title ? ` "${one(g.title)}"` : ''}: codes ${g.codes.map(([code, ...text]) => `${code} = ${labelOf(text)}`).join(', ')}`);
      }
    }
    return lines.join('\n');
  }

  /**
   * Finds the JSON in the answer of the chat and makes a dashboard file of it. What the format allows to leave out is
   * filled in; everything else must be right. Throws ValidationError. @returns {{file:object}}
   */
  read(text) {
    const a = this.#json(text);
    if (!isObject(a.dashboard) || typeof a.dashboard.name !== 'string' || !a.dashboard.name.trim()) fail('dashboard.name', 'is required (text)');
    for (const k of ['groups', 'buttons']) if (!Array.isArray(a[k])) fail(k, 'must be a list');
    if (a.rules !== undefined && !Array.isArray(a.rules)) fail('rules', 'must be a list');
    const lists = { groups: a.groups, buttons: a.buttons, rules: a.rules || [] };
    const bad = Object.entries(lists).flatMap(([k, list]) => list.map((x, i) => (isObject(x) ? null : { path: `${k}[${i}]`, message: 'must be an object' })).filter(Boolean));
    if (bad.length) throw new ValidationError(bad);
    for (const [k, list] of Object.entries(lists)) if (list.length > MAX_ITEMS) fail(k, `at most ${MAX_ITEMS}`);
    const unknown = unknownFields(a);
    if (unknown.length) throw new ValidationError(unknown);
    // a forgotten list would silently take away the way into a safe state
    const missing = lists.buttons.map((b, i) => (b.errorSteps === undefined ? { path: `buttons[${i}].errorSteps`, message: 'is missing; write [] when nothing shall run after an error' } : null)).filter(Boolean);
    if (missing.length) throw new ValidationError(missing);
    const ids = new Set();
    const id = (name) => { const x = freeId(name || 'item', ids); ids.add(x); return x; };
    const file = {
      ssaExport: 1, kind: 'dashboard', schemaVersion: CONFIG_VERSION, createdAt: null, createdBy: 'AI assistant', app: null,
      dashboards: [{ id: 'dashboard', name: a.dashboard.name.trim() }],
      groups: lists.groups.map((g) => ({ id: id(g.name), dashboardId: 'dashboard', name: g.name, collapsed: g.collapsed === true, buttonIds: g.buttonIds })),
      buttons: this.mask.restore(lists.buttons, this.config.get().buttons).map((b) => ({ ...b, alt: b.alt ?? '', style: b.style ?? { ...STYLE } })),
      rules: lists.rules.map((r) => ({ run: '', role: '', rxAnt: '', txAnt: '', offButtonId: null, ...r, enabled: false })),
      refs: {},
    };
    this.transfer.assertDashboard(file);
    return { file };
  }

  /** The last code block that is a JSON object, else the text from the first "{" to the last "}". */
  #json(text) {
    if (typeof text !== 'string' || !text.trim()) fail('answer', 'paste the answer of the chat');
    const blocks = [...text.matchAll(/```[a-z]*\s*([\s\S]*?)```/gi)].map((m) => m[1]).reverse();
    let error = null;
    for (const t of [...blocks, text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)]) {
      if (!t.trim().startsWith('{')) continue;
      try {
        const doc = JSON.parse(t);
        if (isObject(doc)) return doc;
      } catch (e) {
        error = error || e.message;
      }
    }
    return fail('answer', error ? `the JSON is damaged or not complete: ${error}` : 'has no JSON; if the chat asked a question, answer it there first');
  }
}

module.exports = { AssistantService };
