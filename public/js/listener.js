'use strict';
// Listener tab (user decisions 2026-12-28): the FlexRadios SSA² listens to (up to 8), the contest loggers (loggers.js) and
// one list of frequency rules for all of them. A rule fires a button of this station when a slice, or a radio of a
// logger, enters its range. Matching, overlap hints and the
// filter are shared with the server (/shared/FlexRules.js). Rule changes go through mutateConfig (settings.js); the
// switches per radio through PUT /api/flex/:id/rules|enabled (admin + operator, logged).

const RULE_PAGE = 200; // rows drawn at once; "Show more" adds the next block

/** The button whose title names the band ("20 m", "20m", "Band 20 m"), or null. */
function bandButton(buttons, bandName) {
  const re = new RegExp(`(^|[^0-9])${parseInt(bandName, 10)}\\s*m($|[^a-z0-9])`, 'i');
  return buttons.find((b) => re.test(b.title)) || null;
}

/** Texts of the two sources a rule can listen to. */
const RULE_SOURCES = {
  flex: { items: 'flexRadios', all: 'All radios', one: 'radio', text: 'FlexRadio' },
  logger: { items: 'loggers', all: 'All loggers', one: 'logger', text: 'Contest logger (N1MM, DXLog, OpsLog)' },
};

/** New listener rule: where you transmit, any antenna; `taken` = ids in use (extended). */
function newRule(taken, { name, minHz, maxHz, onButtonId, radioIds = null, source = 'flex' }) {
  const id = idFrom(name, taken, 'rule');
  taken.push(id);
  return { id, name, enabled: true, source, radioIds, slices: 'tx', rxAnt: '', txAnt: '', run: '', role: '', minHz, maxHz, onButtonId, offButtonId: null };
}

/** "All radios" (loggers) or ticked ones; value(): null = all, else ids. */
function radioPicker(radios, radioIds, source = 'flex') {
  const text = RULE_SOURCES[source];
  const all = el('input', { type: 'checkbox', id: source === 'flex' ? 'rAllRadios' : 'rAllLoggers', checked: radioIds === null });
  const boxes = radios.map((r) => {
    const box = el('input', { type: 'checkbox', checked: radioIds !== null && radioIds.includes(r.id) });
    box.dataset.radio = r.id;
    return box;
  });
  const sync = () => boxes.forEach((b) => { b.disabled = all.checked; });
  all.addEventListener('change', sync);
  sync();
  return {
    node: el('div', { className: 'chips' }, el('label', { className: 'chk' }, all, text.all),
      ...radios.map((r, i) => el('label', { className: 'chk' }, boxes[i], r.name))),
    value: () => {
      if (all.checked) return null;
      const ids = boxes.filter((b) => b.checked).map((b) => b.dataset.radio);
      if (!ids.length) throw new Error(`Tick at least one ${text.one}, or "${text.all}".`);
      return ids;
    },
  };
}

class ListenerView {
  constructor(shell, live) {
    this.shell = shell;
    this.live = live;
    this.visible = false;
    this.fires = [];
    this.limit = RULE_PAGE;
    this.boxes = new Map(); // radio id -> {box, head, switches, slices}
    this.filter = ListenerView.#stored();
    this.loggers = new LoggersCard(shell, live);
    this.#buildFilter();
    $('ruleAdd').addEventListener('click', () => this.editRule(null));
    $('ruleBands').addEventListener('click', () => this.bandRules());
    $('ruleMore').addEventListener('click', () => { this.limit += RULE_PAGE; this.render(); });
    live.on('config', () => this.visible && this.render());
    live.on('radios', () => this.visible && this.#renderLive());
    live.on('loggers', () => this.visible && this.#renderLive());
    live.on('run', (run) => {
      if (this.visible && ['flex-rule', 'logger-rule'].includes(run.source)) this.#loadFires();
    });
  }

  static #stored() {
    try {
      return JSON.parse(localStorage.getItem('ssa.ruleFilter')) || {};
    } catch {
      return {};
    }
  }

  show() {
    this.visible = true;
    this.loggers.show();
    this.render();
    this.#loadFires();
  }

  hide() {
    this.visible = false;
    this.loggers.hide();
  }

  /** The last fired buttons; at most one request every 300 ms. */
  #loadFires() {
    if (this.firesTimer) return;
    this.firesTimer = setTimeout(async () => {
      this.firesTimer = null;
      try {
        const [flex, loggers] = await Promise.all([Api.get('/api/flex'), Api.get('/api/loggers')]);
        this.fires = [...flex.fires, ...loggers.fires].sort((a, b) => (a.t < b.t ? 1 : a.t > b.t ? -1 : 0)).slice(0, 10);
        if (this.visible) this.#renderFires();
      } catch { /* logged out or offline: the next event loads again */ }
    }, this.fires.length ? 300 : 0);
  }

  // ---------------------------------------------------------------- filter

  #buildFilter() {
    const f = this.filter;
    const set = (key, value) => {
      if (value === '' || value === null) delete f[key];
      else f[key] = value;
      localStorage.setItem('ssa.ruleFilter', JSON.stringify(f));
      this.limit = RULE_PAGE;
      this.render();
    };
    const mhz = (id, key) => {
      const i = $(id);
      i.value = Number.isFinite(f[key]) ? f[key] / 1e6 : '';
      i.addEventListener('input', () => set(key, Number.isFinite(i.valueAsNumber) ? Math.round(i.valueAsNumber * 1e6) : null));
      return i;
    };
    const min = mhz('rfMin', 'minHz');
    const max = mhz('rfMax', 'maxHz');
    const band = $('rfBand');
    band.append(opt('', 'any band'), ...ChainTemplates.BANDS.map((b, i) => opt(String(i), b.name)));
    band.addEventListener('change', () => {
      const b = ChainTemplates.BANDS[Number(band.value)];
      const range = band.value === '' ? { minHz: null, maxHz: null } : b;
      min.value = range.minHz === null ? '' : range.minHz / 1e6;
      max.value = range.maxHz === null ? '' : range.maxHz / 1e6;
      set('minHz', range.minHz);
      set('maxHz', range.maxHz);
    });
    for (const i of [min, max]) i.addEventListener('input', () => { band.value = ''; });
    $('rfSlice').append(opt('', 'any slice'), opt('tx', 'TX slice / TX radio'), ...FlexRules.SLICES.map((s) => opt(s, `slice ${s}`)), opt('R1', 'logger radio 1'), opt('R2', 'logger radio 2'));
    for (const [id, key, event] of [['rfRadio', 'radioId', 'change'], ['rfSlice', 'slice', 'change'], ['rfButton', 'buttonId', 'change'],
      ['rfState', 'state', 'change'], ['rfText', 'text', 'input'], ['rfSort', 'sort', 'change']]) {
      const x = $(id);
      if (f[key]) x.value = f[key];
      x.addEventListener(event, () => set(key, x.value));
    }
    $('rfReset').addEventListener('click', () => {
      for (const k of Object.keys(f)) if (k !== 'sort') delete f[k];
      for (const id of ['rfRadio', 'rfMin', 'rfMax', 'rfBand', 'rfSlice', 'rfButton', 'rfState', 'rfText']) $(id).value = '';
      set('text', '');
    });
  }

  /** Radio and button lists of the filter follow the configuration; a deleted choice falls back to "any". */
  #filterChoices(cfg) {
    for (const [id, key, any, list] of [['rfRadio', 'radioId', 'any radio', [...cfg.flexRadios.map((r) => [`flex:${r.id}`, r.name]), ...cfg.loggers.map((l) => [`logger:${l.id}`, l.name])]],
      ['rfButton', 'buttonId', 'any button', cfg.buttons.map((b) => [b.id, Dashboards.buttonLabel(cfg, b)])]]) {
      if (this.filter[key] && !list.some(([v]) => v === this.filter[key])) delete this.filter[key];
      if (patchChildren($(id), [opt('', any), ...list.map(([v, t]) => opt(v, t))], JSON.stringify(list))) $(id).value = this.filter[key] || '';
    }
  }

  // ---------------------------------------------------------------- drawing

  render() {
    const cfg = this.live.config;
    if (!cfg) return;
    const admin = this.shell.can('config.write');
    $('lsnCount').textContent = `${cfg.flexRadios.length} of ${FlexRules.MAX_RADIOS}`;
    $('lsnEmpty').hidden = cfg.flexRadios.length > 0;
    this.#renderRadios(cfg);
    this.loggers.render();
    this.#filterChoices(cfg);
    this.#renderRules(cfg, admin);
  }

  /** A radio reported something (many times a second while tuning): rules only when another one is active now. */
  #renderLive() {
    const cfg = this.live.config;
    if (!cfg) return;
    this.#renderRadios(cfg);
    this.loggers.render();
    if ([...this.#activeIds()].sort().join() !== this.activeKey) this.#renderRules(cfg, this.shell.can('config.write'));
  }

  #renderRadios(cfg) {
    if (this.namesRevision !== this.live.revision) {
      this.names = new Map(cfg.rules.map((r) => [r.id, r.name]));
      this.namesRevision = this.live.revision;
    }
    for (const id of this.boxes.keys()) if (!cfg.flexRadios.some((r) => r.id === id)) this.boxes.delete(id);
    const boxes = cfg.flexRadios.map((r) => this.#radio(r, this.names));
    const host = $('lsnRadios');
    if (host.children.length !== boxes.length || boxes.some((b, i) => host.children[i] !== b)) host.replaceChildren(...boxes);
  }

  /** The box stays, its parts are redrawn on their own: a click on a switch must survive a slice that is tuned. */
  #radio(r, names) {
    const info = this.live.radios.get(r.id);
    const online = Boolean(info && info.online);
    const state = !info || !info.usable ? 'unknown' : info.transmitting ? 'tx' : 'idle';
    const may = this.shell.can('flex.rules');
    const inService = this.#switch('inService', 'in service', r.enabled, may, (on) => this.#put(r, 'enabled', on, `${r.name} ${on ? 'in service' : 'out of service'}.`));
    const auto = this.#switch('rulesOn', 'rules automatic', r.rulesEnabled, may && r.enabled,
      (on) => this.#put(r, 'rules', on, `Automatic rules of ${r.name} ${on ? 'on' : 'off'}.`));
    const many = Boolean(info && info.programs && info.programs.length > 1);
    const perSlice = (info && info.rule && info.rule.slices) || {};
    const slices = ((info && info.slices) || []).map((s) => {
      const at = perSlice[s.index] || {};
      const rule = at.pending || at.active;
      const ant = s.rxAnt === s.txAnt ? s.rxAnt : `RX ${s.rxAnt || '?'} / TX ${s.txAnt || '?'}`;
      const row = el('tr', {},
        el('td', {}, el('b', { textContent: FlexRules.letterOf(s) || s.index }), s.tx ? el('span', { className: 'b txmark', textContent: 'TX' }) : null),
        el('td', { className: 'fq', textContent: `${fmtMHz(s.hz)} MHz` }), el('td', { textContent: s.mode || '?' }), el('td', { textContent: ant || '–' }),
        many ? el('td', { className: 'l', textContent: s.station || '?' }) : null,
        el('td', {}, rule ? el('span', { className: `b ${at.pending ? 'pend' : 'connected'}`, textContent: `${names.get(rule) || rule}${at.pending ? ' entering…' : ''}` }) : null));
      row.dataset.slice = FlexRules.letterOf(s) || s.index;
      return row;
    });
    if (!this.boxes.has(r.id)) {
      const p = { head: el('h3'), switches: el('div', { className: 'row' }), program: el('div'), slices: el('div') };
      this.boxes.set(r.id, { ...p, box: el('div', { className: 'lsnradio' }, p.head, p.switches, p.program, p.slices) });
    }
    const { box, head, switches, program, slices: list } = this.boxes.get(r.id);
    patchChildren(head, [el('span', { className: `ptt ${state}` }), el('span', { textContent: r.name }), simTag(r),
      el('span', { className: `b ${online ? 'connected' : r.enabled ? 'disconnected' : ''}`, textContent: online ? 'online' : r.enabled ? 'offline' : 'out of service' })].filter(Boolean));
    patchChildren(switches, [inService, auto], this.live.revision);
    patchChildren(program, this.#program(r, info, may), this.live.revision);
    patchChildren(list, [slices.length ? el('table', {}, el('tbody', {}, ...slices)) : el('p', { className: 'l', textContent: r.enabled ? 'No slice open.' : 'Not connected; it blocks no device.' })]);
    box.dataset.radio = r.id;
    box.dataset.tx = state;
    return box;
  }

  /** multiFLEX: which operating program the rules follow. Shown once the radio has reported a program. */
  #program(r, info, may) {
    const known = [...((info && info.known) || [])];
    if (r.program && !known.some((p) => p.clientId === r.program.clientId)) known.push(r.program);
    if (!known.length) return [];
    const here = new Set(((info && info.programs) || []).map((p) => p.clientId));
    const chosen = r.program ? r.program.clientId : '';
    const select = el('select', { className: 'program', disabled: !may }, opt('', 'all programs', !chosen),
      ...known.map((p) => opt(p.clientId, `${p.name}${here.has(p.clientId) ? '' : ' (not connected)'}`, p.clientId === chosen)));
    select.addEventListener('change', async () => {
      try {
        await Api.put(`/api/flex/${encodeURIComponent(r.id)}/program`, { clientId: select.value || null });
        Toast.show(`${r.name}: rules follow ${select.value ? select.selectedOptions[0].textContent : 'all programs'}.`);
      } catch (e) {
        select.value = chosen;
        Toast.show(e.message, 'err', 7000);
      }
    });
    return [el('label', { className: 'chk' }, 'Rules follow', Help.icon('listener.program'), select)];
  }

  #switch(className, text, checked, enabled, fn) {
    const box = el('input', { type: 'checkbox', checked, className, disabled: !enabled });
    box.addEventListener('change', async () => {
      box.disabled = true;
      try {
        await fn(box.checked);
      } catch (e) {
        box.checked = !box.checked;
        Toast.show(e.message, 'err', 7000);
      } finally {
        box.disabled = !enabled;
      }
    });
    return el('label', { className: 'chk' }, box, text);
  }

  async #put(r, what, enabled, text) {
    await Api.put(`/api/flex/${encodeURIComponent(r.id)}/${what}`, { enabled });
    Toast.show(text);
  }

  /** Rules a slice is in right now, on any radio or logger. */
  #activeIds() {
    const ids = new Set();
    const { state } = this.live.loggers;
    for (const info of [...this.live.radios.values(), ...(state ? state.loggers : [])]) {
      for (const s of Object.values((info.rule && info.rule.slices) || {})) if (s.active) ids.add(s.active);
    }
    return ids;
  }

  #radiosText(rule) {
    return rule.radioIds === null ? RULE_SOURCES[rule.source].all.toLowerCase() : rule.radioIds.map((id) => this.live.sourceName(id, rule.source)).join(', ');
  }

  /** "TX slice · TX ANT1", "radio 1, radio 2 · Run · role M" */
  #listensText(r) {
    const logger = r.source === 'logger';
    const where = r.slices === 'tx' ? (logger ? 'TX radio' : 'TX slice') : logger ? r.slices.map((s) => `radio ${s[1]}`).join(', ') : r.slices.join(', ');
    const antennas = [r.rxAnt ? `${logger ? 'antenna' : 'RX'} ${r.rxAnt}` : '', r.txAnt ? `TX ${r.txAnt}` : ''].filter(Boolean).join(', ');
    return [where, antennas, { run: 'Run', sp: 'S&P' }[r.run], r.role ? `role ${r.role}` : ''].filter(Boolean).join(' · ');
  }

  #renderRules(cfg, admin) {
    const activeIds = this.#activeIds();
    this.activeKey = [...activeIds].sort().join();
    const titles = new Map(cfg.buttons.map((b) => [b.id, Dashboards.buttonLabel(cfg, b)]));
    const buttonTitle = (id) => titles.get(id) || id;
    const shown = FlexRules.filter(cfg.rules, this.filter, { activeIds, buttonTitle, radioName: (id, source) => this.live.sourceName(id, source) });
    const sort = this.filter.sort || 'order';
    const by = { freq: (r) => r.minHz, name: (r) => r.name.toLowerCase(), radio: (r) => this.#radiosText(r).toLowerCase() }[sort];
    if (by) shown.sort((a, b) => (by(a) < by(b) ? -1 : by(a) > by(b) ? 1 : 0));
    $('ruleHits').textContent = shown.length === cfg.rules.length ? `${shown.length} rule(s)` : `${shown.length} of ${cfg.rules.length} rules`;
    $('ruleEmpty').hidden = shown.length > 0;
    $('ruleEmpty').textContent = cfg.rules.length ? 'No rule fits the filter.' : 'No rules yet: the radios are only watched.';
    $('ruleMore').hidden = shown.length <= this.limit;
    $('ruleMore').textContent = `Show more (${shown.length - this.limit})`;
    if (this.shadowRevision !== this.live.revision) {
      this.shadows = FlexRules.shadowedBy(cfg.rules);
      this.unguarded = FlexRules.unguarded(cfg);
      this.shadowRevision = this.live.revision;
    }
    const place = new Map(cfg.rules.map((r, i) => [r.id, i + 1]));
    const page = shown.slice(0, this.limit);
    patchChildren($('ruleRows'), page.map((r, i) => {
      const upper = r.enabled && this.shadows.get(r.id);
      const open = this.unguarded.get(r.id);
      const on = el('input', { type: 'checkbox', className: 'ruleOn', checked: r.enabled, disabled: !admin, title: 'Rule on or off' });
      on.addEventListener('change', () => this.#toggle(r, on));
      const row = el('tr', { className: r.enabled ? '' : 'off' }, el('td', { className: 'w1 l', textContent: place.get(r.id) }), el('td', { className: 'w1' }, on),
        el('td', {}, r.name, activeIds.has(r.id) ? el('span', { className: 'b connected', textContent: 'active' }) : null,
          upper ? el('span', { className: 'b pend', textContent: 'overlaps', title: `Where both fit, the rule higher in the list wins: ${upper.slice(0, 5).join(', ')}` }) : null,
          open ? el('span', { className: 'b pend', textContent: 'no TX protection', title: `SSA² cannot see whether you transmit when it switches ${open.join(', ')}: a logger does not report it reliably. Give the device a PTT input.` }) : null),
        el('td', { className: 'br', textContent: `${fmtMHz(r.minHz)} – ${fmtMHz(r.maxHz)} MHz` }), el('td', { textContent: this.#radiosText(r) }),
        el('td', { textContent: this.#listensText(r) }),
        el('td', { textContent: buttonTitle(r.onButtonId) }), el('td', { textContent: r.offButtonId ? buttonTitle(r.offButtonId) : '–' }),
        el('td', { className: 'w1' }, admin ? el('div', { className: 'row tight' },
          sort === 'order' ? this.#btn('↑', 'x mini', () => this.#move(r, page[i - 1], false), { title: 'Higher priority', disabled: i === 0 }) : null,
          sort === 'order' ? this.#btn('↓', 'x mini', () => this.#move(r, shown[i + 1], true), { title: 'Lower priority', disabled: i === shown.length - 1 }) : null,
          this.#btn('Edit', 'x mini', () => this.editRule(r)), this.#btn('Copy', 'x mini', () => this.editRule(null, r)),
          this.#btn('Delete', 'x d mini', () => this.removeRule(r))) : null));
      row.dataset.rule = r.id;
      return row;
    }), this.live.revision);
  }

  #renderFires() {
    $('firesEmpty').hidden = this.fires.length > 0;
    patchChildren($('fireRows'), this.fires.map((f) => el('tr', {}, el('td', { textContent: fmtTime(f.t) }), el('td', { textContent: f.radio }),
      el('td', { textContent: `${f.slice.replace(/^R([12])$/, 'radio $1')} · ${fmtMHz(f.hz)} MHz` }), el('td', { textContent: f.rule }), el('td', { textContent: f.action.toUpperCase() }),
      el('td', { textContent: f.button }), el('td', { className: ['done', 'running'].includes(f.result) ? '' : 'warn', textContent: f.result }))));
  }

  #btn(text, className, fn, props = {}) {
    const b = el('button', { className, type: 'button', textContent: text, ...props });
    b.addEventListener('click', fn);
    return b;
  }

  // ---------------------------------------------------------------- changes (admin)

  async #save(fn, text) {
    try {
      await mutateConfig(this.live, fn);
      if (text) Toast.show(text);
      return true;
    } catch (e) {
      Toast.show(e.message, 'err', 7000);
      return false;
    }
  }

  async #toggle(rule, box) {
    const on = box.checked;
    const ok = await this.#save((c) => putItem(c.rules, { ...clone(rule), enabled: on }, rule, { what: 'rule' }), `Rule ${rule.name} ${on ? 'on' : 'off'}.`);
    if (!ok) box.checked = !on;
  }

  /** Puts the rule directly before / after its neighbour in the list as shown (rules hidden by the filter keep their order). */
  #move(rule, neighbour, after) {
    if (!neighbour) return;
    this.#save((c) => {
      const i = c.rules.findIndex((x) => x.id === rule.id);
      if (i < 0 || !c.rules.some((x) => x.id === neighbour.id)) throw new Error('The rule was deleted by someone else meanwhile.');
      const [r] = c.rules.splice(i, 1);
      c.rules.splice(c.rules.findIndex((x) => x.id === neighbour.id) + (after ? 1 : 0), 0, r);
    });
  }

  removeRule(rule) {
    if (confirm(`Delete rule ${rule.name}?`)) this.#save((c) => { c.rules = c.rules.filter((x) => x.id !== rule.id); }, `Rule ${rule.name} deleted.`);
  }

  /** What a rule needs first; shows a hint and returns false when it is missing. */
  #ready(cfg) {
    if (!cfg.flexRadios.length && !cfg.loggers.length) Toast.show('Add a FlexRadio (Flex tab) or a contest logger first: a rule listens to one of them.', 'warn');
    else if (!cfg.buttons.length) Toast.show('Create a button first (Settings › Buttons): a rule fires a button.', 'warn');
    else return true;
    return false;
  }

  /** Select of the source; only shown where there is a choice. `rows` = nodes with dataset.source, shown for their source. */
  #sourcePicker(cfg, source) {
    const has = Object.keys(RULE_SOURCES).filter((k) => k === source || cfg[RULE_SOURCES[k].items].length);
    const select = el('select', { id: 'rSource' }, ...has.map((k) => opt(k, RULE_SOURCES[k].text, k === source)));
    const only = (k, nodes) => nodes.map((n) => { n.dataset.source = k; return n; });
    const rows = field('Source', select, 'listener.source');
    for (const n of rows) n.hidden = has.length < 2;
    const bind = (nodes) => {
      const sync = () => nodes.forEach((n) => { if (n.dataset && n.dataset.source) n.hidden = n.dataset.source !== select.value; });
      select.addEventListener('change', sync);
      sync();
      return nodes;
    };
    return { rows, only, bind, value: () => select.value };
  }

  /** `rule` null = new; `from` prefills a new one (Copy: it goes directly below the original). */
  editRule(rule, from = null) {
    const cfg = this.live.config;
    if (!this.#ready(cfg)) return;
    const x = clone(rule || from || newRule([], { name: '', minHz: 0, maxHz: 0, onButtonId: cfg.buttons[0].id, source: cfg.flexRadios.length ? 'flex' : 'logger' }));
    const source = this.#sourcePicker(cfg, x.source);
    const logger = x.source === 'logger';
    const name = el('input', { id: 'rName', value: x.name, required: true, maxLength: 60, placeholder: '20 m' });
    const mhz = (hz, id) => el('input', { id, type: 'number', min: 0, max: 100, step: 0.000001, value: hz ? hz / 1e6 : '', required: true, placeholder: 'MHz' });
    const min = mhz(x.minHz, 'rMin');
    const max = mhz(x.maxHz, 'rMax');
    const button = el('select', { id: 'rButton' }, ...cfg.buttons.map((b) => opt(b.id, Dashboards.buttonLabel(cfg, b), b.id === x.onButtonId)));
    const off = el('select', { id: 'rOff' }, opt('', 'none'), ...cfg.buttons.map((b) => opt(b.id, Dashboards.buttonLabel(cfg, b), b.id === x.offButtonId)));
    // band presets (IARU Region 1): fill name, range and, if a button carries the band name, that button
    const band = el('select', { id: 'rBand' }, opt('', 'Choose a band to fill in …'), ...ChainTemplates.BANDS.map((b, i) => opt(String(i), b.name)));
    band.addEventListener('change', () => {
      const b = ChainTemplates.BANDS[Number(band.value)];
      if (band.value === '') return;
      if (!name.value.trim() || ChainTemplates.BANDS.some((y) => y.name === name.value.trim())) name.value = b.name;
      min.value = b.minHz / 1e6;
      max.value = b.maxHz / 1e6;
      const hit = bandButton(cfg.buttons, b.name);
      if (hit) button.value = hit.id;
    });
    // the select names the band the range is
    const syncBand = () => {
      const [a, b] = [min, max].map((i) => Math.round(i.valueAsNumber * 1e6));
      const i = ChainTemplates.BANDS.findIndex((y) => a >= y.minHz && b <= y.maxHz && a < b);
      band.value = i < 0 ? '' : String(i);
    };
    for (const i of [min, max]) i.addEventListener('input', syncBand);
    syncBand();
    const radios = radioPicker(cfg.flexRadios, logger ? null : x.radioIds);
    const loggers = radioPicker(cfg.loggers, logger ? x.radioIds : null, 'logger');
    const channel = el('select', { id: 'rChannel' }, ...[['tx', 'the radio you transmit on'], ['R1', 'radio 1'], ['R2', 'radio 2'], ['R1,R2', 'radio 1 and radio 2']]
      .map(([v, t]) => opt(v, t, logger && v === String(x.slices))));
    const run = el('select', { id: 'rRun' }, ...[['', 'any'], ['run', 'Run'], ['sp', 'S&P (search and pounce)']].map(([v, t]) => opt(v, t, v === x.run)));
    const role = el('input', { id: 'rRole', value: x.role, maxLength: 15, placeholder: 'any', autocomplete: 'off' });
    role.setAttribute('list', 'rRoles');
    const antNr = el('input', { id: 'rAntNr', type: 'number', min: 0, max: 63, step: 1, value: logger ? x.rxAnt : '', placeholder: 'any' });
    const mode = el('select', { id: 'rSlices' }, opt('tx', 'the TX slice (where you transmit)', logger || x.slices === 'tx'), opt('list', 'these slices:', !logger && x.slices !== 'tx'));
    const letters = FlexRules.SLICES.map((s) => {
      const box = el('input', { type: 'checkbox', checked: x.slices !== 'tx' && x.slices.includes(s) });
      box.dataset.slice = s;
      return box;
    });
    const letterRow = el('div', { className: 'chips', id: 'rLetters' }, ...letters.map((b) => el('label', { className: 'chk' }, b, b.dataset.slice)));
    const syncSlices = () => { letterRow.hidden = mode.value === 'tx'; };
    mode.addEventListener('change', syncSlices);
    syncSlices();
    // suggestions: the antennas the radios report right now
    const seen = [...new Set([...this.live.radios.values()].flatMap((i) => (i.slices || []).flatMap((s) => [s.rxAnt, s.txAnt])).filter(Boolean))].sort();
    const ant = (id, value) => {
      const i = el('input', { id, value, maxLength: 15, placeholder: 'any', autocomplete: 'off' });
      i.setAttribute('list', 'rAntennas');
      return i;
    };
    const rxAnt = ant('rRxAnt', logger ? '' : x.rxAnt);
    const txAnt = ant('rTxAnt', x.txAnt);
    formDialog({
      title: rule ? `Rule ${rule.name}` : 'New rule',
      rows: source.bind([...source.rows, ...field('Band', band, 'listener.rule'), ...field('Name', name), ...field('From (MHz)', min), ...field('To (MHz)', max),
        ...source.only('flex', [...field('Radios', radios.node), ...field('Listens to', el('div', {}, mode, letterRow), 'listener.slices'),
          ...field('RX antenna', rxAnt, 'listener.antenna'), ...field('TX antenna', txAnt)]),
        ...source.only('logger', [...field('Loggers', loggers.node), ...field('Listens to', channel, 'logger.channel'),
          ...field('Run or S&P', run, 'logger.run'), ...field('Role (DXLog)', role), ...field('Antenna number', antNr)]),
        ...field('ON button', button), ...field('OFF button', off, 'listener.off'),
        el('datalist', { id: 'rAntennas' }, ...seen.map((s) => opt(s, s))),
        el('datalist', { id: 'rRoles' }, ...FlexRules.ROLES.map((s) => opt(s, s)))]),
      onOk: async () => {
        const minHz = Math.round(min.valueAsNumber * 1e6);
        const maxHz = Math.round(max.valueAsNumber * 1e6);
        if (!(maxHz > minHz)) throw new Error('"To" must be above "From".');
        if (source.value() === 'logger') {
          Object.assign(x, {
            source: 'logger', radioIds: loggers.value(), slices: channel.value === 'tx' ? 'tx' : channel.value.split(','),
            run: run.value, role: role.value.trim(), rxAnt: antNr.value === '' ? '' : String(antNr.valueAsNumber), txAnt: '',
          });
        } else {
          const slices = mode.value === 'tx' ? 'tx' : letters.filter((b) => b.checked).map((b) => b.dataset.slice);
          if (!slices.length) throw new Error('Tick at least one slice, or choose the TX slice.');
          Object.assign(x, { source: 'flex', radioIds: radios.value(), slices, run: '', role: '', rxAnt: rxAnt.value.trim(), txAnt: txAnt.value.trim() });
        }
        Object.assign(x, {
          name: name.value.trim(), minHz, maxHz,
          onButtonId: button.value, offButtonId: off.value || null,
        });
        if (!rule) x.id = idFrom(x.name, this.live.config.rules.map((y) => y.id), 'rule');
        await mutateConfig(this.live, (c) => {
          putItem(c.rules, x, rule, { what: 'rule' });
          const at = from ? c.rules.findIndex((y) => y.id === from.id) : -1;
          if (at >= 0) c.rules.splice(at + 1, 0, c.rules.pop());
        });
        const open = FlexRules.unguarded(this.live.config).get(x.id);
        if (open) Toast.show(`Rule ${x.name} saved. SSA² cannot see whether you transmit when it switches ${open.join(', ')}.`, 'warn', 7000);
        else Toast.show(`Rule ${x.name} saved.`);
      },
    });
  }

  /** One rule per band: choose the button of each band, all rules are added at once. */
  bandRules() {
    const cfg = this.live.config;
    if (!this.#ready(cfg)) return;
    const source = this.#sourcePicker(cfg, cfg.flexRadios.length ? 'flex' : 'logger');
    const pickers = { flex: radioPicker(cfg.flexRadios, null), logger: radioPicker(cfg.loggers, null, 'logger') };
    const picks = ChainTemplates.BANDS.map((b) => {
      const hit = bandButton(cfg.buttons, b.name);
      const sel = el('select', {}, opt('', 'no rule'), ...cfg.buttons.map((x) => opt(x.id, Dashboards.buttonLabel(cfg, x), Boolean(hit) && hit.id === x.id)));
      sel.dataset.band = b.name;
      return sel;
    });
    formDialog({
      title: 'One rule per band',
      okText: 'Add rules',
      rows: source.bind([...source.rows, ...source.only('flex', field('Radios', pickers.flex.node)), ...source.only('logger', field('Loggers', pickers.logger.node)), ...ChainTemplates.BANDS.flatMap((b, i) => field(`${b.name} (${b.minHz / 1e6}-${b.maxHz / 1e6})`, picks[i])),
        el('p', { className: 'l full', textContent: 'IARU Region 1 band plan; check your own licence. The rules follow the slice or radio you transmit on; change them later with "Edit".' })]),
      onOk: async () => {
        const radioIds = pickers[source.value()].value();
        const chosen = ChainTemplates.BANDS.map((b, i) => ({ ...b, onButtonId: picks[i].value })).filter((b) => b.onButtonId);
        if (!chosen.length) throw new Error('Choose a button for at least one band.');
        await mutateConfig(this.live, (c) => {
          const taken = c.rules.map((r) => r.id);
          c.rules.push(...chosen.map((b) => newRule(taken, { ...b, radioIds, source: source.value() })));
        });
        Toast.show(`${chosen.length} rule(s) added.`);
      },
    });
  }
}
