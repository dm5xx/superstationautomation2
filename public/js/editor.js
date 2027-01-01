'use strict';
/** Icons of a StreamDeck key (DeckArt.ICONS) with their names in the editor. */
const DECK_ICONS = [['', 'Icon: by itself'], ['none', 'No icon'], ['ant', 'Antenna'], ['beam', 'Beam'], ['amp', 'Amplifier'], ['filter', 'Filter'], ['rotor', 'Rotator'],
  ['radio', 'Radio'], ['power', 'Power'], ['light', 'Light'], ['ear', 'Receive'], ['off', 'Off']];
// Button editor (admin): title, colors, step cards (dc3 guided with relay tiles / ShiftHelper / free text, http,
// flex, sub-chain checks), error chain, Save (validated by the server) and Test (dry run of the unsaved button).

const STEP_TYPES = [['dc3', 'DC3 relay'], ['http', 'HTTP GET'], ['sub', 'Sub-chain (checks)'], ['flex', 'FlexRadio command']];
const SOURCE_KINDS = [['get', 'HTTP GET'], ['post', 'HTTP POST'], ['dc3', 'DC3 bank'], ['flex', 'FlexRadio'], ['ping', 'Ping']];
const COND_KINDS = {
  get: [['status', 'HTTP status'], ['json', 'JSON value'], ['text', 'Text']],
  post: [['status', 'HTTP status'], ['json', 'JSON value'], ['text', 'Text']],
  dc3: [['pin', 'Pin'], ['bankValue', 'Bank value']],
  flex: [['txFreq', 'TX frequency'], ['mode', 'Mode'], ['txOff', 'TX off']],
  ping: [['reply', 'Ping']],
};
const CMP_OPS = [['eq', '='], ['ne', '≠'], ['lt', '<'], ['gt', '>'], ['le', '≤'], ['ge', '≥']];

class ButtonEditor {
  constructor(live) {
    this.live = live;
    this.dlg = null;
    live.on('run', (r) => { if (this.dlg && r.id === this.testRunId) this.#showTest(r); });
  }

  // ---------- dialog ----------

  open(button) {
    const cfg = this.live.config;
    this.orig = button && button.id ? button : null;
    this.draft = button ? clone(button) : {
      id: '', title: '', alt: '', style: { accent: '#32cd32', bg: '#24272d', fg: '#ffffff' }, steps: [], errorSteps: [],
    };
    this.expanded = new Set();
    this.testRunId = null;
    const inGroup = cfg.groups.find((g) => this.orig && g.buttonIds.includes(this.orig.id));
    this.groupBefore = inGroup ? inGroup.id : '';

    const title = el('input', { id: 'eTitle', value: this.draft.title, maxLength: 60, required: true });
    title.addEventListener('input', () => { this.draft.title = title.value; this.#refresh(); });
    const alt = el('input', { id: 'eAlt', value: this.draft.alt, maxLength: 200, placeholder: 'second line, also the tooltip' });
    alt.addEventListener('input', () => { this.draft.alt = alt.value; this.#refresh(); });
    const deck = (key, value) => { this.draft.deck = { text: '', icon: '', ...this.draft.deck, [key]: value }; if (!this.draft.deck.text && !this.draft.deck.icon) delete this.draft.deck; this.#refresh(); };
    const deckNow = this.draft.deck || { text: '', icon: '' };
    const deckText = el('input', { id: 'eDeckText', value: deckNow.text, maxLength: 24, placeholder: 'short text, empty = the title', ariaLabel: 'Short text on the StreamDeck' });
    deckText.addEventListener('input', () => deck('text', deckText.value.trim()));
    const deckIcon = el('select', { id: 'eDeckIcon', ariaLabel: 'Icon on the StreamDeck' }, ...DECK_ICONS.map(([v, t]) => opt(v, t, v === deckNow.icon)));
    deckIcon.addEventListener('change', () => deck('icon', deckIcon.value));
    this.deckKey = el('img', { className: 'dkeypic', alt: 'The key on a StreamDeck', id: 'eDeckKey' });
    this.group = el('select', { id: 'eGroup' }, opt('', '(no group)'), ...cfg.groups.map((g) => opt(g.id, Dashboards.groupLabel(cfg, g), g.id === this.groupBefore)));
    this.preview = el('span', { className: 'mbtn ssa' });
    this.contrast = el('p', { className: 'l warn' });

    this.lists = { steps: el('ol', { className: 'elist', id: 'eSteps' }), errorSteps: el('ol', { className: 'elist', id: 'eErr' }) };
    this.issues = el('ul', { className: 'issues err', id: 'eIssues' });
    this.testBox = el('div', { className: 'testres', id: 'eTest' });
    const save = el('button', { className: 'x p', id: 'eSave', textContent: 'Save' });
    const test = el('button', { className: 'x', id: 'eTestBtn', type: 'button', textContent: 'Test (dry run)' });
    const cancel = el('button', { className: 'x', type: 'button', textContent: 'Close' });

    const form = el('form', {},
      el('h2', { textContent: this.orig ? `Button ${this.orig.title}` : 'New button' }),
      el('div', { className: 'ecols' },
        el('div', { className: 'form' }, ...field('Title', title), ...field('Second line', alt), ...field('Group', this.group),
          ...field('StreamDeck', el('div', { className: 'deckrow' }, deckText, deckIcon, this.deckKey), 'editor.deck')),
        el('div', { className: 'colors' }, this.#colorRow('Accent', 'accent', Color.PALETTE), this.#colorRow('Background', 'bg', Color.BG),
          this.#colorRow('Text', 'fg', ['#ffffff', '#000000', '#d4af37', '#32cd32']), el('div', { className: 'row' }, this.preview), this.contrast)),
      el('h3', {}, 'Steps (run in this order; the delay is waited after the step)', Help.icon('editor.steps')), this.lists.steps, this.#addRow('steps'),
      el('h3', {}, 'Error chain (runs after a failed step, e.g. to reach a safe state; optional)', Help.icon('editor.errorChain')), this.lists.errorSteps, this.#addRow('errorSteps'),
      this.issues, this.testBox,
      el('div', { className: 'row savebar' }, save, test, cancel));
    const dlg = el('dialog', { className: 'wide editor', id: 'btnEditor' }, form);
    this.dlg = dlg;
    document.body.append(dlg);
    cancel.addEventListener('click', () => dlg.close());
    dlg.addEventListener('close', () => { dlg.remove(); this.dlg = null; });
    test.addEventListener('click', () => this.#test());
    form.addEventListener('submit', (e) => { e.preventDefault(); this.#save(); });
    this.#renderSteps();
    dlg.showModal();
    title.focus();
  }

  /** The button as it would be saved (a new one gets its id from the title). */
  #final() {
    const b = clone(this.draft);
    if (!this.orig) b.id = idFrom(b.title, this.live.config.buttons.map((x) => x.id), 'button');
    b.title = b.title.trim();
    return b;
  }

  async #save() {
    this.#issues([]);
    const b = this.#final();
    const target = this.group.value;
    try {
      await mutateConfig(this.live, (c) => {
        putItem(c.buttons, b, this.orig, { what: 'button' });
        if (target !== this.groupBefore) {
          const old = c.groups.find((g) => g.id === this.groupBefore);
          if (old) old.buttonIds = old.buttonIds.filter((id) => id !== b.id);
          const g = c.groups.find((x) => x.id === target);
          if (g && !g.buttonIds.includes(b.id)) g.buttonIds.push(b.id);
        }
      });
      Toast.show(`${b.title} saved.`);
      this.dlg.close();
    } catch (e) {
      this.#issues(e.issues && e.issues.length ? e.issues : [{ path: '', message: e.message }]);
    }
  }

  async #test() {
    this.#issues([]);
    this.testBox.replaceChildren(el('p', { className: 'l', textContent: 'Test starts…' }));
    try {
      const run = await Api.post('/api/chains/test', { button: this.#final() });
      this.testRunId = run.id;
      this.#showTest(this.live.runs.get(run.id) || run);
    } catch (e) {
      this.testBox.replaceChildren();
      this.#issues(e.issues && e.issues.length ? e.issues : [{ path: '', message: e.message }]);
    }
  }

  #showTest(run) {
    const head = el('div', { className: 'row' }, el('b', { textContent: 'Test result' }),
      el('span', { className: `rs ${RunView.stateClass(run)}`, textContent: RunView.stateText(run, this.live) }),
      run.reason ? el('span', { className: 'l', textContent: run.reason }) : null);
    this.testBox.replaceChildren(head, RunView.steps(run));
  }

  /** Issue list; also marks the step cards the issues point to. */
  #issues(list) {
    this.issues.replaceChildren(...list.map((i) => el('li', { textContent: i.path ? `${humanPath(i.path)}: ${i.message}` : i.message })));
    this.dlg.querySelectorAll('.ecard.bad').forEach((n) => n.classList.remove('bad'));
    for (const i of list) {
      const m = /(?:^|\.)(steps|errorSteps)\[(\d+)\]/.exec(i.path);
      const card = m && this.lists[m[1]].children[Number(m[2])];
      if (card) card.classList.add('bad');
    }
  }

  // ---------- colors ----------

  #colorRow(label, key, swatches) {
    const input = el('input', { type: 'color', value: this.draft.style[key], className: 'cpick', title: 'Own color' });
    input.dataset.key = key;
    input.addEventListener('input', () => { this.draft.style[key] = input.value; this.#refresh(); });
    const sw = swatches.map((c) => {
      const b = el('button', { type: 'button', className: 'sw', title: c });
      b.style.setProperty('--sw', c);
      b.addEventListener('click', () => { this.draft.style[key] = c; input.value = c; this.#refresh(); });
      return b;
    });
    return el('div', { className: 'crow' }, el('span', { className: 'cl', textContent: label }), ...sw, input);
  }

  // ---------- step lists ----------

  #addRow(listKey) {
    const type = el('select', { className: 'eType' }, ...STEP_TYPES.map(([v, t]) => opt(v, t, false, listKey === 'errorSteps' && v === 'sub')));
    const add = el('button', { className: 'x', type: 'button', textContent: 'Add step' });
    add.dataset.list = listKey;
    type.dataset.list = listKey;
    add.addEventListener('click', () => {
      const s = this.#newStep(type.value);
      if (!s) return;
      this.draft[listKey].push(s);
      this.expanded.add(s);
      this.#renderSteps();
    });
    if (listKey === 'errorSteps') return el('div', { className: 'row' }, type, add);
    // phase 12: a sub-chain with one check from the check wizard
    const guided = el('button', { className: 'x', type: 'button', id: 'eGuidedCheck', textContent: 'Add a check (guided) …' });
    guided.addEventListener('click', async () => {
      const c = await CheckWizard.open(this.live);
      if (!c) return;
      const s = { type: 'sub', delayMs: 0, checks: [c] };
      this.draft.steps.push(s);
      this.expanded.add(s);
      this.#renderSteps();
    });
    return el('div', { className: 'row' }, type, add, guided, Help.icon('editor.sub'));
  }

  #newStep(type) {
    const dev = this.live.config.devices[0];
    switch (type) {
      case 'dc3':
        if (!dev) {
          Toast.show('Add a device first (Settings › Devices).', 'warn');
          return null;
        }
        return { type: 'dc3', deviceId: dev.id, action: 'pin', bank: 0, pin: 0, on: true, delayMs: 0 };
      case 'http': return { type: 'http', url: '', delayMs: 0 };
      case 'sub': return { type: 'sub', delayMs: 0, checks: [this.#newCheck()] };
      case 'flex': {
        const radio = this.live.config.flexRadios[0];
        if (!radio) {
          Toast.show('Add a FlexRadio first (Flex tab).', 'warn');
          return null;
        }
        return { type: 'flex', radioId: radio.id, command: '', delayMs: 0 };
      }
      default: return null;
    }
  }

  #newCheck() {
    return { source: { kind: 'get', url: '' }, mode: 'once', timeoutMs: 2000, fireAndForget: false, skipInTest: false, delayMs: 0, conditions: [{ kind: 'status', op: '2xx' }] };
  }

  #renderSteps() {
    this.sums = [];
    for (const key of ['steps', 'errorSteps']) {
      const arr = this.draft[key];
      this.lists[key].replaceChildren(...arr.map((s, i) => this.#card(arr, i, key === 'errorSteps' ? 'E' : '')));
      if (!arr.length) this.lists[key].append(el('li', { className: 'l empty', textContent: key === 'steps' ? 'No step yet.' : 'No error chain.' }));
    }
    this.#refresh();
  }

  #refresh() {
    for (const f of this.sums) f();
    this.preview.replaceChildren(el('span', { className: 'tt', textContent: this.draft.title || 'Title' }), this.draft.alt ? el('small', { textContent: this.draft.alt }) : '');
    Color.apply(this.preview, this.draft.style);
    this.deckKey.src = DeckArt.dataUrl(DeckArt.draw(DeckArt.buttonFace({ ...this.draft, title: this.draft.title || 'Title' })));
    const { fg, bg } = this.draft.style;
    const used = Color.readable(fg, bg);
    this.contrast.textContent = used === fg ? '' : `The text color is hard to read on this background; ${used === '#000000' ? 'black' : 'white'} is used instead.`;
  }

  #names() {
    return stationNames(this.live);
  }

  #tool(text, title, fn, disabled = false) {
    const b = el('button', { className: 'x t', type: 'button', textContent: text, title, disabled });
    b.addEventListener('click', fn);
    return b;
  }

  #card(arr, i, prefix) {
    const s = arr[i];
    const sum = el('span', { className: 'sum' });
    this.sums.push(() => {
      sum.textContent = StepText.summarize(s, this.#names());
      sum.title = StepText.describe(s, this.#names());
    });
    if (s.type === 'dc3') { // names for text and tooltip
      for (const id of new Set([s.deviceId, ...(s.onlyIf || []).map((c) => c.deviceId)])) if (id) this.#labelsOf(id, () => this.#refresh());
    }
    const move = (d) => { [arr[i], arr[i + d]] = [arr[i + d], arr[i]]; this.#renderSteps(); };
    const open = this.expanded.has(s);
    const body = el('div', { className: 'ebody' });
    const redo = () => { body.replaceChildren(...this.#stepForm(s, redo)); this.#refresh(); };
    if (open) body.append(...this.#stepForm(s, redo));
    const head = el('div', { className: 'ehead' },
      el('span', { className: 'no', textContent: `${prefix}${i + 1}` }), sum,
      this.#tool('▲', 'Move up', () => move(-1), i === 0),
      this.#tool('▼', 'Move down', () => move(1), i === arr.length - 1),
      this.#tool(open ? 'Done' : 'Edit', open ? 'Close the form' : 'Edit this step', () => {
        if (open) this.expanded.delete(s); else this.expanded.add(s);
        this.#renderSteps();
      }),
      this.#tool('✕', 'Delete step', () => { arr.splice(i, 1); this.#renderSteps(); }));
    const card = el('li', { className: `ecard ${s.type}${open ? ' open' : ''}` }, head, open ? body : null);
    card.dataset.type = s.type;
    return card;
  }

  #stepForm(s, redo) {
    const rows = [];
    if (s.type === 'dc3') rows.push(...this.#dc3Form(s, redo));
    else if (s.type === 'http') rows.push(...field('URL', this.#text(s, 'url', { placeholder: 'http://host/path', cls: 'eUrl' })));
    else if (s.type === 'flex') rows.push(...this.#flexForm(s));
    else if (s.type === 'sub') return [this.#subForm(s, redo), el('div', { className: 'form' }, ...field('Delay after (ms)', this.#num(s, 'delayMs', { max: 600000 })))];
    rows.push(...field('Delay after (ms)', this.#num(s, 'delayMs', { max: 600000 })));
    return [el('div', { className: 'form' }, ...rows)];
  }

  // ---------- inputs ----------

  #num(obj, key, { min = 0, max, cls = '' } = {}) {
    const i = el('input', { type: 'number', min, max, value: obj[key] ?? '', className: cls });
    i.addEventListener('input', () => { obj[key] = Number.isNaN(i.valueAsNumber) ? null : i.valueAsNumber; this.#refresh(); });
    return i;
  }

  #text(obj, key, { placeholder = '', cls = '', area = false } = {}) {
    const i = el(area ? 'textarea' : 'input', { value: obj[key] ?? '', placeholder, className: cls });
    i.addEventListener('input', () => { obj[key] = i.value; this.#refresh(); });
    return i;
  }

  #select(obj, key, options, onChange) {
    const s = el('select', {}, ...options.map(([v, t]) => opt(v, t, String(obj[key]) === String(v))));
    s.addEventListener('change', () => { obj[key] = s.value; if (onChange) onChange(s.value); this.#refresh(); });
    return s;
  }

  /** A port of an Antenna Genius: relay n is antenna n, one at a time. */
  #isAg(id) {
    return (this.live.config.devices.find((d) => d.id === id) || {}).kind === 'ag';
  }

  #deviceSelect(obj, redo) {
    const devs = this.live.config.devices;
    const known = devs.some((d) => d.id === obj.deviceId);
    return this.#select(obj, 'deviceId', [...(known ? [] : [[obj.deviceId || '', `(missing: ${obj.deviceId || 'none'})`]]), ...devs.map((d) => [d.id, d.name])], () => {
      const d = devs.find((x) => x.id === obj.deviceId);
      if (d && obj.bank >= d.banks) obj.bank = 0;
      redo();
    });
  }

  #bankSelect(obj, redo) {
    const d = this.live.config.devices.find((x) => x.id === obj.deviceId);
    const labels = this.#labelsOf(obj.deviceId, redo);
    const n = d ? d.banks : 0;
    const opts = Array.from({ length: n }, (_, b) => {
      const t = labels && Array.isArray(labels.titles) && labels.titles[b] ? ` – ${labels.titles[b]}` : '';
      return [b, `Bank ${b}${t}`];
    });
    if (!(obj.bank < n)) opts.unshift([obj.bank, `Bank ${obj.bank} (not on the device)`]);
    const s = el('select', { className: 'eBank' }, ...opts.map(([v, t]) => opt(v, t, v === obj.bank)));
    s.addEventListener('change', () => { obj.bank = Number(s.value); redo(); });
    return s;
  }

  /** Labels of a device (cached; loads once and redraws the form when they arrive). */
  #labelsOf(id, redo) {
    return DeviceLabels.get(id, () => { if (this.dlg) redo(); });
  }

  // ---------- DC3 step: guided (relay tiles = ShiftHelper) and free text ----------

  #dc3Form(s, redo) {
    const action = el('select', { className: 'eAction' }, opt('pin', 'One relay (pin on/off)', s.action === 'pin'), opt('off', 'Several relays off', s.action === 'off'), opt('bank', 'Whole bank (value)', s.action === 'bank'),
      ...(this.#isAg(s.deviceId) ? [] : [opt('button', 'Virtual button', s.action === 'button'), opt('code', 'BCD code', s.action === 'code')]));
    action.addEventListener('change', () => {
      const pins = s.action === 'pin' ? [s.pin] : s.action === 'off' ? s.pins : StepText.pinsOf(s.value || 0);
      const lit = s.action !== 'off' && (s.action === 'bank' || s.on);
      const group = bcdGroups(DeviceLabels.peek(s.deviceId), s.bank)[0];
      this.#clearAction(s);
      if (action.value === 'button') Object.assign(s, { button: 0, on: true });
      else if (action.value === 'code') Object.assign(s, { group: group ? group.group : 0, code: group ? group.codes[0].code : 1, on: true });
      else if (action.value === 'bank') s.value = lit ? pins.reduce((v, p) => v | (1 << p), 0) : 0;
      else if (action.value === 'off') s.pins = pins;
      else Object.assign(s, { pin: pins.length ? pins[0] : 0, on: true });
      s.action = action.value;
      redo();
    });
    const labels = this.#labelsOf(s.deviceId, redo);
    const extra = s.action === 'button' || s.action === 'code';
    const tiles = extra ? this.#keyTiles(s, labels, redo) : el('div', { className: 'keys tiles' }, ...this.#pins(labels, StepText.pinsOf(s.action === 'bank' ? s.value || 0 : 0), s.action === 'pin' ? [s.pin] : s.pins).map((p) => {
      const on = s.action === 'pin' ? (p === s.pin && s.on) : s.action === 'off' ? s.pins.includes(p) : Boolean((s.value || 0) & (1 << p));
      const t = el('button', { type: 'button', className: `key${on ? ' on' : ''}${s.action === 'pin' && p === s.pin ? ' sel' : ''}` },
        el('span', { textContent: `${p}` }), el('span', { className: 'l2', textContent: pinLabelText(labels, s.bank, p) }));
      t.dataset.pin = String(p);
      t.addEventListener('click', () => {
        if (s.action === 'pin') {
          if (s.pin === p) s.on = !s.on; else s.pin = p;
        } else if (s.action === 'off') {
          s.pins = s.pins.includes(p) ? s.pins.filter((x) => x !== p) : [...s.pins, p].sort((a, b) => a - b);
        } else {
          s.value = (s.value || 0) ^ (1 << p);
        }
        redo();
      });
      return t;
    }));
    const rows = [...field('Device', this.#deviceSelect(s, redo)), ...field('Bank', this.#bankSelect(s, redo)), ...field('Switch', action),
      el('span', { className: 'l', textContent: this.#isAg(s.deviceId) ? 'Antenna Genius: pin = antenna. One antenna at a time: switching one on puts the other one off. "Whole bank" with "All off" = no antenna.' : extra ? this.#keyHint(s, labels) : s.action === 'pin' ? 'Click a relay to pick it, again to toggle on/off.' : s.action === 'off' ? 'Click the relays that go off; the others stay as they are.' : 'Click relays to set the bank value.' }), tiles];
    if (s.action === 'pin') {
      const onOff = el('select', { className: 'eOn' }, opt('1', 'on', s.on), opt('0', 'off', !s.on));
      onOff.addEventListener('change', () => { s.on = onOff.value === '1'; redo(); });
      rows.push(...field('Relay', el('span', { className: 'row tight' }, el('b', { textContent: `pin ${s.pin}` }), onOff)));
    } else if (extra) {
      const onOff = el('select', { className: 'eOn' }, opt('1', 'on', s.on), opt('0', 'off', !s.on));
      onOff.addEventListener('change', () => { s.on = onOff.value === '1'; redo(); });
      rows.push(...field('State', el('span', { className: 'row tight' }, el('b', { textContent: StepText.keyText(s) }), onOff)));
    } else if (s.action === 'bank') {
      const value = el('input', { type: 'number', min: 0, max: 65535, value: s.value ?? '', className: 'eValue' });
      value.addEventListener('change', () => { s.value = Number.isNaN(value.valueAsNumber) ? null : value.valueAsNumber; redo(); });
      const off = el('button', { className: 'x', type: 'button', textContent: 'All off' });
      off.addEventListener('click', () => { s.value = 0; redo(); });
      rows.push(...field('Bank value', el('span', { className: 'row tight' }, value, off)));
    }
    const free = el('input', { className: 'pv eFree', value: StepText.commandOf(s), placeholder: 's/3/2/1 or S/3/12' });
    const freeMsg = el('span', { className: 'l err' });
    free.addEventListener('change', () => {
      const r = StepText.parseCommand(free.value);
      if (!r.ok) {
        freeMsg.textContent = r.error;
        return;
      }
      const { ok: _ok, ...step } = r;
      Object.assign(this.#clearAction(s), step);
      redo();
    });
    if (s.action !== 'off') rows.push(...field('Free text', el('span', { className: 'row tight' }, free, freeMsg)));
    rows.push(...field('Only if', this.#onlyIf(s, redo), 'editor.onlyIf'));
    const counts = el('select', { className: 'eGlow' }, opt('1', 'counts', !s.ignoreState), opt('0', 'does not count', Boolean(s.ignoreState)));
    counts.addEventListener('change', () => { if (counts.value === '1') delete s.ignoreState; else s.ignoreState = true; redo(); });
    rows.push(...field('Button glow', counts, 'editor.glow'));
    return rows;
  }

  /** Relays to choose from: those of the device, and what is chosen already. */
  #pins(labels, ...chosen) {
    const list = BankLabels.pinList(labels, StepText.PINS);
    return [...new Set([...list, ...chosen.flat().filter(Number.isInteger)])].sort((a, b) => a - b);
  }

  /** Removes what belongs to the action of a relay step. */
  #clearAction(s) {
    for (const k of ['pin', 'on', 'value', 'pins', 'button', 'group', 'code']) delete s[k];
    return s;
  }

  /** Tiles of a virtual button or BCD step: those the device has, all numbers when it is not known (offline). */
  #keyTiles(s, labels, redo) {
    const numbers = (n) => Array.from({ length: n }, (_, i) => i);
    const tile = (top, text, sel, pick) => {
      const t = el('button', { type: 'button', className: `key${sel ? ' sel' : ''}${sel && s.on ? ' on' : ''}` }, el('span', { textContent: top }), el('span', { className: 'l2', textContent: text }));
      t.addEventListener('click', () => { if (sel) s.on = !s.on; else pick(); redo(); });
      return t;
    };
    if (s.action === 'button') {
      const known = virtualButtons(labels, s.bank);
      return el('div', { className: 'keys tiles' }, ...(known.length ? known : numbers(StepText.BUTTONS).map((index) => ({ index, text: '' }))).map((v) => {
        const t = tile(`V${v.index}`, v.text, v.index === s.button, () => { s.button = v.index; });
        t.dataset.button = String(v.index);
        return t;
      }));
    }
    const known = bcdGroups(labels, s.bank);
    const groups = known.length ? known : numbers(StepText.BCD_GROUPS).map((group) => ({ group, title: `BCD group ${group}`, codes: numbers(StepText.BCD_CODES).map((code) => ({ code, text: '' })) }));
    const own = groups.find((g) => g.group === s.group);
    const pickGroup = el('select', { className: 'eGroupNo' }, ...(own ? [] : [opt(s.group, `BCD group ${s.group} (not on the device)`, true)]), ...groups.map((g) => opt(g.group, g.title, g === own)));
    pickGroup.addEventListener('change', () => {
      s.group = Number(pickGroup.value);
      const g = groups.find((x) => x.group === s.group);
      if (g && !g.codes.some((c) => c.code === s.code)) s.code = g.codes[0].code;
      redo();
    });
    return el('div', { className: 'tiles' }, pickGroup, el('div', { className: 'keys tiles' }, ...(own ? own.codes : []).map((c) => {
      const t = tile(`${c.code}`, c.text, c.code === s.code, () => { s.code = c.code; });
      t.dataset.code = String(c.code);
      return t;
    })));
  }

  #keyHint(s, labels) {
    const has = s.action === 'button' ? virtualButtons(labels, s.bank).length : bcdGroups(labels, s.bank).length;
    if (!has) return `This device reports no ${s.action === 'button' ? 'virtual buttons' : 'BCD groups'} for the bank (DC3 firmware with API 1.1 needed, set up in its web page).`;
    return s.action === 'button' ? 'Click a virtual button to pick it, again to toggle on/off. The device switches all its relays or none.' : 'Click a code to pick it, again to toggle on/off. A new code replaces the old one.';
  }

  /** Relay conditions of a step (all must hold, else the step is skipped). */
  #onlyIf(s, redo) {
    const list = s.onlyIf || [];
    const rows = list.map((c, i) => {
      // without a deviceId of its own the condition follows the device of the step
      const ref = {
        get deviceId() { return c.deviceId || s.deviceId; },
        set deviceId(v) { if (v === s.deviceId) delete c.deviceId; else c.deviceId = v; },
        get bank() { return c.bank; },
        set bank(v) { c.bank = v; },
      };
      const labels = this.#labelsOf(ref.deviceId, redo);
      const pin = el('select', { className: 'oiPin' }, ...this.#pins(labels, [c.pin]).map((p) => {
        const l = pinLabelText(labels, c.bank, p);
        return opt(p, `pin ${p}${l ? ` (${l})` : ''}`, p === c.pin);
      }));
      pin.addEventListener('change', () => { c.pin = Number(pin.value); this.#refresh(); });
      const on = el('select', { className: 'oiOn' }, opt('1', 'is on', c.on), opt('0', 'is off', !c.on));
      on.addEventListener('change', () => { c.on = on.value === '1'; this.#refresh(); });
      return el('span', { className: 'row tight' }, this.#deviceSelect(ref, redo), this.#bankSelect(ref, redo), pin, on, this.#tool('✕', 'Delete condition', () => {
        list.splice(i, 1);
        if (!list.length) delete s.onlyIf;
        redo();
      }));
    });
    const add = el('button', { className: 'x oiAdd', type: 'button', textContent: list.length ? '+ and' : '+ Condition' });
    add.addEventListener('click', () => { (s.onlyIf ||= []).push({ bank: s.bank, pin: 0, on: true }); redo(); });
    return el('span', { className: 'onlyif' }, ...rows, add);
  }

  #flexForm(s) {
    const radios = this.live.config.flexRadios;
    return [...field('Radio', this.#select(s, 'radioId', radios.map((r) => [r.id, r.name]))),
      ...field('Command', this.#text(s, 'command', { placeholder: 'slice tune 0 14.200' })),
      el('span'), el('p', { className: 'l', textContent: 'One SmartSDR API command, e.g. "slice tune 0 14.200" or "slice set 0 mode=CW". The step fails unless the radio answers with code 0. Test: only checks that the radio is connected.' })];
  }

  // ---------- sub-chain ----------

  #subForm(s, redo) {
    const items = s.checks.map((c, j) => {
      const move = (d) => { [s.checks[j], s.checks[j + d]] = [s.checks[j + d], s.checks[j]]; redo(); };
      const sum = el('span', { className: 'sum' });
      this.sums.push(() => { sum.textContent = StepText.summarizeCheck(c, this.#names()); });
      return el('li', { className: 'ecard check open' },
        el('div', { className: 'ehead' }, el('span', { className: 'no', textContent: `${j + 1}` }), sum,
          this.#tool('▲', 'Move up', () => move(-1), j === 0), this.#tool('▼', 'Move down', () => move(1), j === s.checks.length - 1),
          this.#tool('✕', 'Delete check', () => { s.checks.splice(j, 1); redo(); }, s.checks.length === 1)),
        el('div', { className: 'ebody' }, this.#checkForm(c, redo)));
    });
    const add = el('button', { className: 'x', type: 'button', textContent: 'Add check' });
    add.addEventListener('click', () => { s.checks.push(this.#newCheck()); redo(); });
    const guided = el('button', { className: 'x', type: 'button', textContent: 'Add check (guided) …' });
    guided.addEventListener('click', async () => {
      const c = await CheckWizard.open(this.live);
      if (c) { s.checks.push(c); redo(); }
    });
    return el('div', { className: 'sub' }, el('p', { className: 'l', textContent: 'Checks run one after the other; the first failing check aborts the chain.' }),
      el('ol', { className: 'elist' }, ...items), el('div', { className: 'row' }, add, guided, Help.icon('editor.sub')));
  }

  #checkForm(c, redo) {
    const src = c.source;
    const kind = el('select', {}, ...SOURCE_KINDS.map(([v, t]) => opt(v, t, src.kind === v)));
    kind.addEventListener('change', () => {
      const k = kind.value;
      const devs = this.live.config.devices;
      if (k === 'get') c.source = { kind: k, url: src.url || '' };
      if (k === 'post') c.source = { kind: k, url: src.url || '', body: '', headers: {} };
      if (k === 'dc3') c.source = { kind: k, deviceId: devs[0] ? devs[0].id : '', bank: 0 };
      if (k === 'flex') c.source = { kind: k, radioId: this.live.config.flexRadios[0] ? this.live.config.flexRadios[0].id : '' };
      if (k === 'ping') c.source = { kind: k, host: '' };
      if (k !== 'get' && k !== 'post') c.fireAndForget = false;
      if (!c.fireAndForget) {
        if (!c.mode) Object.assign(c, { mode: 'once', timeoutMs: 2000 });
        c.conditions = [this.#newCondition(k)];
      }
      redo();
    });
    const rows = [...field('Source', kind)];
    if (src.kind === 'get' || src.kind === 'post') rows.push(...field('URL', this.#text(src, 'url', { placeholder: 'http://host/path' })));
    if (src.kind === 'ping') rows.push(...field('IP address', this.#text(src, 'host', { placeholder: '192.168.0.10' })));
    if (src.kind === 'post') {
      rows.push(...field('Body', this.#text(src, 'body', { area: true })));
      const headers = el('textarea', { value: Object.entries(src.headers || {}).map(([k, v]) => `${k}: ${v}`).join('\n'), placeholder: 'Content-Type: application/json' });
      headers.addEventListener('input', () => {
        src.headers = {};
        for (const line of headers.value.split('\n')) {
          const m = /^\s*([^:]+?)\s*:\s*(.*)$/.exec(line);
          if (m) src.headers[m[1]] = m[2];
        }
      });
      rows.push(...field('Headers (one per line)', headers));
    }
    if (src.kind === 'dc3') rows.push(...field('Device', this.#deviceSelect(src, redo)), ...field('Bank', this.#bankSelect(src, redo)));
    if (src.kind === 'flex') rows.push(...field('Radio', this.#select(src, 'radioId', this.live.config.flexRadios.map((r) => [r.id, r.name]))));
    const http = src.kind === 'get' || src.kind === 'post';
    if (http) {
      const ff = el('input', { type: 'checkbox', checked: c.fireAndForget });
      ff.addEventListener('change', () => {
        c.fireAndForget = ff.checked;
        if (ff.checked) {
          delete c.mode; delete c.timeoutMs; delete c.intervalMs;
          c.conditions = [];
        } else {
          Object.assign(c, { mode: 'once', timeoutMs: 2000, conditions: [this.#newCondition(src.kind)] });
        }
        redo();
      });
      rows.push(el('span'), el('label', { className: 'chk' }, ff, 'Fire and forget (call it, do not wait, no conditions)', Help.icon('check.options')));
    }
    if (!c.fireAndForget) {
      const mode = this.#select(c, 'mode', [['once', 'once'], ['repeat', 'repeat until true']], (v) => {
        if (v === 'repeat' && !c.intervalMs) c.intervalMs = 500;
        if (v === 'once') delete c.intervalMs;
        redo();
      });
      rows.push(...field('Check', mode, 'check.mode'));
      if (c.mode === 'repeat') rows.push(...field('Interval (ms)', this.#num(c, 'intervalMs', { min: 100 })));
      rows.push(...field('Timeout (ms)', this.#num(c, 'timeoutMs', { min: 1 })));
      rows.push(...field('Conditions (all)', this.#conditions(c, redo), 'check.conditions'));
    }
    const skip = el('input', { type: 'checkbox', checked: c.skipInTest });
    skip.addEventListener('change', () => { c.skipInTest = skip.checked; this.#refresh(); });
    rows.push(el('span'), el('label', { className: 'chk' }, skip, 'Not called in a test run'));
    rows.push(...field('Delay after (ms)', this.#num(c, 'delayMs', { max: 600000 })));
    return el('div', { className: 'form' }, ...rows);
  }

  #newCondition(sourceKind) {
    return {
      get: { kind: 'status', op: '2xx' }, post: { kind: 'status', op: '2xx' }, dc3: { kind: 'pin', pin: 0, on: true }, flex: { kind: 'txOff' },
      ping: { kind: 'reply', on: false },
    }[sourceKind];
  }

  #conditions(c, redo) {
    const kinds = COND_KINDS[c.source.kind];
    const rows = c.conditions.map((cond, k) => {
      const kind = el('select', {}, ...kinds.map(([v, t]) => opt(v, t, cond.kind === v)));
      kind.addEventListener('change', () => {
        const fresh = { status: { kind: 'status', op: '2xx' }, json: { kind: 'json', path: '', op: 'eq', value: '' }, text: { kind: 'text', op: 'contains', value: '' },
          pin: { kind: 'pin', pin: 0, on: true }, bankValue: { kind: 'bankValue', op: 'eq', value: 0 }, txFreq: { kind: 'txFreq', minHz: 0, maxHz: 0 },
          mode: { kind: 'mode', value: '' }, txOff: { kind: 'txOff' } }[kind.value];
        c.conditions[k] = fresh;
        redo();
      });
      const del = this.#tool('✕', 'Delete condition', () => { c.conditions.splice(k, 1); redo(); }, c.conditions.length === 1);
      return el('div', { className: 'row tight cond' }, kind, ...this.#condFields(cond, c.source, redo), del);
    });
    const add = el('button', { className: 'x', type: 'button', textContent: 'Add condition' });
    add.addEventListener('click', () => { c.conditions.push(this.#newCondition(c.source.kind)); redo(); });
    return el('div', { className: 'conds' }, ...rows, add);
  }

  #condFields(cond, src, redo) {
    switch (cond.kind) {
      case 'status': {
        const f = [this.#select(cond, 'op', [['2xx', 'is 2xx'], ['eq', 'equals']], (v) => { if (v === 'eq') cond.value = 200; else delete cond.value; redo(); })];
        if (cond.op === 'eq') f.push(this.#num(cond, 'value', { min: 100, max: 599 }));
        return f;
      }
      case 'json': {
        const asNum = typeof cond.value === 'number';
        const value = el('input', { value: cond.value ?? '', placeholder: 'value' });
        const type = el('select', { title: 'compare as' }, opt('text', 'text', !asNum), opt('num', 'number', asNum));
        const sync = () => {
          const numeric = !['eq', 'ne'].includes(cond.op) || type.value === 'num';
          cond.value = numeric && value.value.trim() !== '' && !Number.isNaN(Number(value.value)) ? Number(value.value) : value.value;
          this.#refresh();
        };
        value.addEventListener('input', sync);
        type.addEventListener('change', sync);
        return [this.#text(cond, 'path', { placeholder: 'a.b[0] or $.a' }), this.#select(cond, 'op', CMP_OPS, () => { sync(); redo(); }), value,
          ['eq', 'ne'].includes(cond.op) ? type : null].filter(Boolean);
      }
      case 'text':
        return [this.#select(cond, 'op', [['contains', 'contains'], ['equals', 'equals'], ['regex', 'matches regex']]), this.#text(cond, 'value')];
      case 'pin': {
        const labels = this.#labelsOf(src.deviceId, redo);
        const pin = el('select', {}, ...this.#pins(labels, [cond.pin]).map((p) => {
          const l = pinLabelText(labels, src.bank, p);
          return opt(p, `pin ${p}${l ? ` (${l})` : ''}`, p === cond.pin);
        }));
        pin.addEventListener('change', () => { cond.pin = Number(pin.value); this.#refresh(); });
        const on = el('select', {}, opt('1', 'is on', cond.on), opt('0', 'is off', !cond.on));
        on.addEventListener('change', () => { cond.on = on.value === '1'; this.#refresh(); });
        return [pin, on];
      }
      case 'bankValue':
        return [this.#select(cond, 'op', CMP_OPS), this.#num(cond, 'value', { max: 65535 })];
      case 'txFreq':
        return [this.#num(cond, 'minHz'), el('span', { textContent: '–' }), this.#num(cond, 'maxHz'), el('span', { className: 'l', textContent: 'Hz' })];
      case 'reply': {
        const on = el('select', {}, opt('0', 'no answer', !cond.on), opt('1', 'answers', cond.on));
        on.addEventListener('change', () => { cond.on = on.value === '1'; this.#refresh(); });
        return [on];
      }
      case 'mode':
        return [this.#text(cond, 'value', { placeholder: 'USB' })];
      default:
        return [];
    }
  }
}
