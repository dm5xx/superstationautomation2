'use strict';
// Guided wizards (phase 12, user decisions 2026-12-16): "New ..." opens a wizard with explanations and prefilled
// examples; "Use the plain form" jumps to the classic form with what was entered so far. Editing keeps the plain form.
// Templates come from /shared/ChainTemplates.js (tested with the server validator); help texts from js/help.js.

/**
 * Step dialog. A step: {key, title, text?, help?, when?(data), build(w) -> nodes, leave?(w) (throws = stay),
 * nextText?(data)}. Inputs write into `data` themselves. open() resolves with the result of onFinish, or null when
 * the wizard was cancelled or left for the plain form.
 */
class Wizard {
  constructor({ id, title, steps, data = {}, finishText = 'Save', onFinish, plain = null, extra = null }) {
    Object.assign(this, { id, title, steps, data, finishText, onFinish, plain, extra });
    this.at = 0;
  }

  open() {
    return new Promise((resolve) => {
      this.resolve = resolve;
      this.msg = el('div', { className: 'msg err' });
      this.chips = el('div', { className: 'wizsteps' });
      this.body = el('div', { className: 'wizbody' });
      this.back = el('button', { className: 'x', type: 'button', textContent: 'Back' });
      this.next = el('button', { className: 'x p', id: `${this.id}Next` });
      this.extraBtn = this.extra ? el('button', { className: 'x', type: 'button', textContent: this.extra.text }) : null;
      const cancel = el('button', { className: 'x', type: 'button', textContent: 'Cancel' });
      const plain = this.plain ? el('button', { className: 'wizplain', type: 'button', textContent: 'Use the plain form' }) : null;
      this.head = el('h2', {});
      const form = el('form', { noValidate: false }, this.head, this.chips, this.body, this.msg,
        el('div', { className: 'wizbar' }, this.back, el('span', { className: 'sp' }), plain, cancel, this.extraBtn, this.next));
      this.dlg = el('dialog', { className: 'wiz', id: this.id }, form);
      document.body.append(this.dlg);
      cancel.addEventListener('click', () => this.dlg.close());
      this.dlg.addEventListener('close', () => { this.dlg.remove(); this.#done(null); });
      this.back.addEventListener('click', () => this.#go(-1));
      if (plain) {
        plain.addEventListener('click', () => {
          this.#done(null);
          this.dlg.close();
          Promise.resolve(this.plain(this.data)).catch((e) => Toast.show(e.message, 'err', 7000));
        });
      }
      if (this.extraBtn) this.extraBtn.addEventListener('click', () => this.#finish(this.extra.run));
      form.addEventListener('submit', (e) => { e.preventDefault(); this.#forward(); });
      this.#render();
      this.dlg.showModal();
    });
  }

  /** Steps that apply with the current answers. */
  #active() {
    return this.steps.filter((s) => !s.when || s.when(this.data));
  }

  #render() {
    const steps = this.#active();
    this.at = Math.min(this.at, steps.length - 1);
    const s = steps[this.at];
    const last = this.at === steps.length - 1;
    this.head.replaceChildren(document.createTextNode(this.title), s.help ? Help.icon(s.help) : '');
    this.chips.replaceChildren(...steps.map((x, i) => el('span', { className: i === this.at ? 'on' : i < this.at ? 'done' : '', textContent: x.title })));
    this.body.replaceChildren(...(s.text ? [el('p', { className: 'l', textContent: s.text })] : []), ...s.build(this));
    this.body.dataset.step = s.key;
    this.back.disabled = this.at === 0;
    this.next.textContent = s.nextText ? s.nextText(this.data) : last ? this.finishText : 'Next';
    if (this.extraBtn) this.extraBtn.hidden = !last || (this.extra.when && !this.extra.when(this.data));
    this.msg.textContent = '';
    const first = this.body.querySelector('input:not([type=checkbox]):not([readonly]), select, textarea');
    if (first) first.focus();
  }

  /** Re-draws the current step (after a choice that changes it). */
  redraw() {
    this.#render();
  }

  #go(d) {
    this.at += d;
    this.#render();
  }

  async #forward() {
    const s = this.#active()[this.at];
    this.msg.textContent = '';
    try {
      if (s.leave) await s.leave(this);
    } catch (e) {
      this.msg.textContent = e.message;
      return;
    }
    if (s.finish) return this.#finish(s.finish);
    if (this.at < this.#active().length - 1) this.#go(1);
    else await this.#finish(this.onFinish);
  }

  async #finish(fn) {
    this.next.disabled = true;
    try {
      const r = await fn(this.data, this);
      this.#done(r === undefined ? true : r);
      this.dlg.close();
    } catch (e) {
      this.msg.textContent = e.message;
    } finally {
      this.next.disabled = false;
    }
  }

  #done(r) {
    if (this.resolve) { this.resolve(r); this.resolve = null; }
  }
}

// ---------- small form helpers (all write into an object) ----------

const W = {
  input(obj, key, props = {}) {
    const i = el('input', { value: obj[key] ?? '', ...props });
    const num = props.type === 'number';
    i.addEventListener('input', () => { obj[key] = num ? i.valueAsNumber : i.value; });
    return i;
  },
  check(obj, key, text, onChange = null) {
    const b = el('input', { type: 'checkbox', checked: Boolean(obj[key]) });
    b.addEventListener('change', () => { obj[key] = b.checked; if (onChange) onChange(); });
    if (obj[key] === undefined) obj[key] = false;
    return el('label', { className: 'chk' }, b, text);
  },
  select(obj, key, options, onChange = null) {
    const s = el('select', {}, ...options.map(([v, t]) => opt(String(v), t, String(obj[key]) === String(v))));
    if (!options.some(([v]) => String(v) === String(obj[key])) && options.length) obj[key] = options[0][0];
    s.addEventListener('change', () => {
      const o = options.find(([v]) => String(v) === s.value);
      obj[key] = o ? o[0] : s.value;
      if (onChange) onChange();
    });
    return s;
  },
  /** Big choice cards; `disabled(key)` returns a reason or ''. */
  cards(obj, key, list, onPick, disabled = () => '') {
    return el('div', { className: 'tpls' }, ...list.map((t) => {
      const why = disabled(t.key);
      const c = el('button', { type: 'button', className: `tpl${obj[key] === t.key ? ' on' : ''}`, disabled: Boolean(why), title: why },
        el('b', { textContent: t.title }), el('span', { textContent: why || t.text }));
      c.dataset.choice = t.key;
      c.addEventListener('click', () => { obj[key] = t.key; onPick(t.key); });
      return c;
    }));
  },
  /** Example chips that fill an input. */
  examples(input, obj, key, list) {
    return el('div', { className: 'chips' }, el('span', { className: 'l', textContent: 'Examples:' }), ...list.map((x) => {
      const c = el('button', { type: 'button', className: 'chip', textContent: x });
      c.addEventListener('click', () => { input.value = x; obj[key] = x; input.focus(); });
      return c;
    }));
  },
  /** Device + bank + pin pickers writing r.deviceId / r.bank / r.pin. */
  relay(live, r, { pin = true, redraw }) {
    const devs = live.config.devices;
    const dev = () => devs.find((d) => d.id === r.deviceId) || devs[0];
    const ds = W.select(r, 'deviceId', devs.map((d) => [d.id, d.name]), () => { r.bank = 0; redraw(); });
    const banks = Array.from({ length: dev() ? dev().banks : 1 }, (_, b) => [b, `Bank ${b}`]);
    const bs = W.select(r, 'bank', banks, redraw);
    const parts = [ds, bs];
    const labels = pin && dev() ? DeviceLabels.get(r.deviceId, redraw) : null;
    if (pin) parts.push(W.select(r, 'pin', BankLabels.pinList(labels, 16).map((p) => [p, `Pin ${p}${BankLabels.pinLabelText(labels, r.bank, p) ? ` (${BankLabels.pinLabelText(labels, r.bank, p)})` : ''}`])));
    return el('div', { className: 'row' }, ...parts);
  },
  /** Chips of the relays; `pins` is an array that is changed in place. `labels`: names and relays of the device, or null. */
  pins(pins, labels = null, bank = 0) {
    return el('div', { className: 'pins' }, ...BankLabels.pinList(labels, 16).map((p) => {
      const c = el('button', { type: 'button', className: `chip${pins.includes(p) ? ' on' : ''}`, textContent: String(p), title: BankLabels.pinLabelText(labels, bank, p) });
      c.dataset.pin = String(p);
      c.addEventListener('click', () => {
        const i = pins.indexOf(p);
        if (i >= 0) pins.splice(i, 1); else pins.push(p);
        c.classList.toggle('on', i < 0);
      });
      return c;
    }));
  },
  summary(rows) {
    return el('ul', { className: 'wsum' }, ...rows.filter(Boolean).map(([k, v]) => el('li', {}, el('b', { textContent: `${k}: ` }), String(v))));
  },
  form(...rows) {
    return el('div', { className: 'form' }, ...rows);
  },
};

const stepNames = (live) => ({
  device: (id) => live.deviceName(id),
  radio: (id) => { const r = live.config.flexRadios.find((x) => x.id === id); return r ? r.name : id; },
});

// ---------- device ----------

const DeviceWizard = {
  /** @returns {Promise<object|null>} the saved device */
  open(live, card, preset = null) {
    const cfg = live.config;
    const data = { kind: preset ? 'real' : '', name: '', host: '', port: 59, agPort: 1, transport: 'ws', banks: 1, txSource: 'none', holdMs: 0, probe: null, simPort: null, ...(preset || {}) };
    const sim = () => data.kind === 'sim';
    const ag = () => data.kind === 'ag'; // one port of a 4O3A Antenna Genius
    const agPortUsed = (n) => cfg.devices.some((x) => x.kind === 'ag' && x.agPort === n);
    // '' = not answered: nobody may believe in a protection that is not wired
    const useAg = () => Object.assign(data, { port: data.port === 59 ? 9007 : data.port, txSource: data.txSource === 'ptt' ? 'ptt' : '', banks: 1 });
    if (ag()) useAg();
    if (!preset && agPortUsed(1) && !agPortUsed(2)) data.agPort = 2; // the second radio
    const kindParts = () => (ag() ? { kind: 'ag', agPort: data.agPort, transport: 'tcp', banks: 1 } : { kind: 'dc3', transport: data.transport, banks: data.banks });
    const asDevice = () => ({
      id: idFrom(data.name.trim(), cfg.devices.map((x) => x.id), 'device'), name: data.name.trim(), ...kindParts(),
      host: sim() ? '127.0.0.1' : String(data.host).trim(), port: sim() ? data.simPort : data.port,
      txSource: data.txSource, holdMs: data.holdMs, simulated: sim(),
      heartbeatMs: 5000, failLimit: 3, offlineAfterMs: 30000, offlineButtonId: null, onlineButtonId: null, pos: null,
    });
    const w = new Wizard({
      id: 'devWizard',
      title: 'New device',
      data,
      plain: async (d) => {
        if (sim() && d.simPort === null) d.simPort = (await Api.get('/api/simulator')).nextPort;
        card.edit(null, d.kind ? {
          name: d.name, host: sim() ? '127.0.0.1' : d.host, port: sim() ? d.simPort : d.port, ...kindParts(),
          txSource: d.txSource || 'none', holdMs: d.holdMs, simulated: sim(),
        } : null);
      },
      steps: [
        {
          key: 'kind', title: 'Kind', help: 'devices', when: () => !preset,
          text: 'Is there a real relay board with DC3 firmware in your network, an Antenna Genius, or do you want to try SSA² with a simulated board first?',
          build: (wz) => {
            const find = el('button', { className: 'x', type: 'button', textContent: 'Find devices on the network …' });
            find.addEventListener('click', () => { wz.dlg.close(); $('devFind').click(); });
            return [W.cards(data, 'kind', [
              { key: 'real', title: 'Real board', text: 'A WT32-ETH01 or qro.cz board with DC3 firmware, reachable over the network.' },
              { key: 'ag', title: 'Antenna Genius', text: 'The antenna switch of 4O3A. Each of its two ports (A and B) is a device of its own.' },
              { key: 'sim', title: 'Simulated board', text: 'Runs in the built-in simulator on this computer. Nothing real is switched; make it real later.' },
            ], () => wz.redraw()), el('div', { className: 'row' }, find)];
          },
          leave: async () => {
            if (!data.kind) throw new Error('Choose one of them.');
            if (ag()) useAg();
            else Object.assign(data, { port: data.port === 9007 ? 59 : data.port, txSource: data.txSource || 'none' });
            if (sim() && data.simPort === null) data.simPort = (await Api.get('/api/simulator')).nextPort;
          },
        },
        {
          key: 'name', title: 'Name',
          text: 'A short name that says what the board does. It is shown on the dashboard, in the overview and in the log.',
          build: () => {
            const name = W.input(data, 'name', { id: 'wdName', required: true, maxLength: 60 });
            return [W.form(...field('Name', name)), W.examples(name, data, 'name', ag() ? ['Antennas radio 1', 'Antennas radio 2'] : ['Antenna switch', 'Band filters', 'Amplifier', 'Rotator box'])];
          },
          leave: () => {
            if (!data.name.trim()) throw new Error('Please enter a name.');
            if (cfg.devices.some((x) => x.name.toLowerCase() === data.name.trim().toLowerCase())) throw new Error(`A device named ${data.name.trim()} exists already.`);
          },
        },
        {
          key: 'address', title: 'Address', help: 'device.host', when: () => !sim(),
          get text() {
            return ag() ? 'Where SSA² finds the Antenna Genius, and which of its two ports this is.'
              : 'Where SSA² reaches the board. "Test connection" asks the board for its status and reads its number of banks.';
          },
          build: () => {
            const host = W.input(data, 'host', { id: 'wdHost', required: true, placeholder: '192.168.1.50 or relay1.local' });
            const port = W.input(data, 'port', { id: 'wdPort', type: 'number', min: 1, max: 65535, required: true });
            const transport = W.select(data, 'transport', [['ws', 'WebSocket (status pushed, recommended)'], ['http', 'HTTP (polled)']]);
            const out = el('span', { className: 'probe', id: 'wdProbe' });
            const test = el('button', { className: 'x', type: 'button', id: 'wdTest', textContent: 'Test connection' });
            const show = () => {
              const p = data.probe;
              if (!p) return;
              out.className = `probe ${p.verified ? 'ok' : 'bad'}`;
              out.textContent = p.verified && ag() ? `OK: Antenna Genius, firmware ${p.version || 'unknown'}, ${p.antennas} antennas.` : p.verified ? `OK: DC3 device with ${p.banks} bank(s). Banks set to ${p.banks}.`
                : p.reachable ? `Reached, but: ${p.error}` : `No answer: ${p.error}`;
            };
            test.addEventListener('click', async () => {
              out.className = 'probe';
              out.textContent = 'Testing …';
              try {
                data.probe = await Api.post('/api/discovery/probe', { host: String(data.host).trim(), port: data.port, kind: data.kind });
                if (data.probe.verified && data.probe.banks) data.banks = data.probe.banks;
                show();
              } catch (e) {
                out.className = 'probe bad';
                out.textContent = e.message;
              }
            });
            show();
            const last = ag() ? field('Antenna Genius', W.select(data, 'agPort', [[1, 'Port A'], [2, 'Port B']]), 'device.agPort') : field('Transport', transport, 'device.transport');
            return [W.form(...field('Host', host, 'device.host'), ...field('Port', port), ...last),
              el('div', { className: 'row' }, test, out)];
          },
          leave: () => {
            if (!String(data.host).trim()) throw new Error('Please enter the address of the board.');
            if (!Number.isInteger(data.port) || data.port < 1 || data.port > 65535) throw new Error('Port must be 1-65535.');
            const same = ag() && cfg.devices.find((x) => x.kind === 'ag' && x.agPort === data.agPort && x.port === data.port && x.host.toLowerCase() === String(data.host).trim().toLowerCase());
            if (same) throw new Error(`Port ${data.agPort === 2 ? 'B' : 'A'} of this Antenna Genius is "${same.name}" already. Choose the other port.`);
          },
        },
        {
          key: 'tx',
          get title() {
            return ag() ? 'TX' : 'Banks and TX';
          },
          get text() {
            return ag() ? 'Does the PTT line of this radio go to the Antenna Genius? Then SSA² sees when you transmit and never switches meanwhile.'
              : 'How many banks of 16 relays the board has, and whether the PTT line of your transceiver is wired to it. With PTT wired, SSA² never switches this board while you transmit.';
          },
          build: () => {
            const banks = W.input(data, 'banks', { id: 'wdBanks', type: 'number', min: 1, max: sim() ? 16 : 64, required: true });
            const tx = W.select(data, 'txSource', ag()
              ? [['', 'Please choose'], ['ptt', 'Yes: PTT or FlexRadio is connected to it'], ['none', 'No: SSA² cannot see my transmission']]
              : [['none', 'none (no PTT wired)'], ['ptt', 'PTT of the device']]);
            tx.id = 'wdTx';
            const hold = W.input(data, 'holdMs', { id: 'wdHold', type: 'number', min: 0, max: 60000, required: true });
            return [W.form(...(ag() ? [] : field('Banks', banks, 'device.banks')), ...(ag() ? field('TX source', tx, 'device.agTx') : field('TX source', tx, 'device.txSource')), ...field('TX hold (ms)', hold, 'device.hold'))];
          },
          leave: () => {
            if (!data.txSource) throw new Error('Please choose: is the PTT of this radio connected to the Antenna Genius?');
            const max = sim() ? 16 : 64;
            if (!Number.isInteger(data.banks) || data.banks < 1 || data.banks > max) throw new Error(`Banks must be 1-${max}.`);
            if (!Number.isInteger(data.holdMs) || data.holdMs < 0 || data.holdMs > 60000) throw new Error('TX hold must be 0-60000 ms.');
          },
        },
        {
          key: 'done', title: 'Check and save',
          text: 'Please check. The connection watch starts with safe defaults (status every 5 s, lost after 3 misses, no offline chain); change it later with "Edit".',
          build: () => {
            const d = asDevice();
            return [W.summary([['Name', d.name], ['Id', d.id], ['Kind', sim() ? 'simulated (built-in simulator)' : ag() ? `Antenna Genius, port ${d.agPort === 2 ? 'B' : 'A'}` : 'real DC3 board'],
              ['Address', `${d.host}:${d.port}`], ...(ag() ? [] : [['Transport', d.transport === 'ws' ? 'WebSocket' : 'HTTP'], ['Banks', d.banks]]),
              ['TX source', d.txSource === 'ptt' ? `PTT of the device, hold ${d.holdMs} ms` : 'none']])];
          },
        },
      ],
      onFinish: async () => {
        const d = asDevice();
        await card.save(d);
        return d;
      },
    });
    return w.open();
  },
};

// ---------- FlexRadio ----------

const FlexWizard = {
  open(live, view, preset = null) {
    const cfg = live.config;
    const data = { kind: preset ? 'real' : '', name: '', host: '', port: 4992, settleMs: 200, quietMs: 500, simPort: null, bands: [], ...(preset || {}) };
    const sim = () => data.kind === 'sim';
    const heard = {}; // result of the radio search, kept while the wizard is open
    const asRadio = () => ({
      id: idFrom(data.name.trim(), cfg.flexRadios.map((x) => x.id), 'flex'), name: data.name.trim(),
      host: sim() ? '127.0.0.1' : String(data.host).trim(), port: sim() ? data.simPort : data.port, settleMs: data.settleMs, quietMs: data.quietMs,
      enabled: true, rulesEnabled: true, program: null, simulated: sim(), pos: null,
    });
    const bandRules = () => data.bands.filter((b) => b.buttonId).map(({ buttonId, ...b }) => ({ ...b, onButtonId: buttonId }));
    const w = new Wizard({
      id: 'flexWizard',
      title: 'New FlexRadio',
      data,
      plain: async (d) => {
        if (sim() && d.simPort === null) d.simPort = (await Api.get('/api/simulator')).nextPort;
        view.editRadio(null, d.kind ? { name: d.name, host: sim() ? '127.0.0.1' : d.host, port: sim() ? d.simPort : d.port, settleMs: d.settleMs, quietMs: d.quietMs, simulated: sim() } : null);
      },
      steps: [
        {
          key: 'kind', title: 'Kind', help: 'flex', when: () => !preset,
          text: 'A real FLEX-6000/8000 in your network, or a simulated one to try frequency rules on this computer?',
          build: (wz) => {
            const find = el('button', { className: 'x', type: 'button', textContent: 'Find radios on the network …' });
            find.addEventListener('click', () => { wz.dlg.close(); $('devFind').click(); });
            return [W.cards(data, 'kind', [
              { key: 'real', title: 'Real radio', text: 'SSA² connects to the SmartSDR API of the radio (TCP 4992).' },
              { key: 'sim', title: 'Simulated radio', text: 'Runs in the built-in simulator; tune it on the simulator page.' },
            ], () => wz.redraw()), el('div', { className: 'row' }, find)];
          },
          leave: async () => {
            if (!data.kind) throw new Error('Choose one of the two.');
            if (sim() && data.simPort === null) data.simPort = (await Api.get('/api/simulator')).nextPort;
          },
        },
        {
          key: 'name', title: 'Name',
          build: () => {
            const name = W.input(data, 'name', { id: 'wfName', required: true, maxLength: 60 });
            const pick = (f) => {
              Object.assign(data, { name: f.name, host: f.host, port: f.port });
              name.value = f.name;
            };
            return [W.form(...(sim() || preset ? [] : field('Heard in the network', Heard.radios(pick, heard), 'flex.host')), ...field('Name', name)),
              W.examples(name, data, 'name', ['FLEX-6600', 'FLEX-8600', 'Contest radio'])];
          },
          leave: () => {
            if (!data.name.trim()) throw new Error('Please enter a name.');
            if (cfg.flexRadios.some((x) => x.name.toLowerCase() === data.name.trim().toLowerCase())) throw new Error(`A radio named ${data.name.trim()} exists already.`);
          },
        },
        {
          key: 'address', title: 'Address', help: 'flex.host', when: () => !sim(),
          build: () => [W.form(...field('Host', W.input(data, 'host', { id: 'wfHost', required: true, placeholder: '192.168.1.60' })),
            ...field('Port (TCP)', W.input(data, 'port', { id: 'wfPort', type: 'number', min: 1, max: 65535, required: true })))],
          leave: () => {
            if (!String(data.host).trim()) throw new Error('Please enter the address of the radio.');
            if (!Number.isInteger(data.port) || data.port < 1 || data.port > 65535) throw new Error('Port must be 1-65535.');
          },
        },
        {
          key: 'timing', title: 'Timing',
          text: 'If you are not sure, keep these values.',
          build: () => [W.form(...field('Settle (ms)', W.input(data, 'settleMs', { id: 'wfSettle', type: 'number', min: 0, max: 10000, required: true }), 'flex.settle'),
            ...field('Rule quiet time (ms)', W.input(data, 'quietMs', { id: 'wfQuiet', type: 'number', min: 0, max: 60000, required: true }), 'flex.quiet'))],
          leave: () => {
            if (!Number.isInteger(data.settleMs) || data.settleMs < 0 || data.settleMs > 10000) throw new Error('Settle must be 0-10000 ms.');
            if (!Number.isInteger(data.quietMs) || data.quietMs < 0 || data.quietMs > 60000) throw new Error('Quiet time must be 0-60000 ms.');
          },
        },
        {
          key: 'rules', title: 'Band rules', help: 'listener.rule',
          text: cfg.buttons.length
            ? 'Optional: tick the bands on which SSA² shall fire a button when the radio\'s TX frequency enters them (IARU Region 1 band plan). Rules can be changed and added later on the Listener tab.'
            : 'There are no buttons yet. Frequency rules fire buttons, so add rules later on the Listener tab once your band buttons exist.',
          build: (wz) => {
            if (!cfg.buttons.length) return [];
            const rows = ChainTemplates.BANDS.map((b) => {
              const chosen = data.bands.find((x) => x.name === b.name);
              const box = el('input', { type: 'checkbox', checked: Boolean(chosen) });
              box.dataset.band = b.name;
              box.addEventListener('change', () => {
                if (box.checked) {
                  const hit = bandButton(cfg.buttons, b.name);
                  data.bands.push({ ...b, buttonId: (hit || cfg.buttons[0]).id });
                } else {
                  data.bands = data.bands.filter((x) => x.name !== b.name);
                }
                wz.redraw();
              });
              const sel = chosen ? W.select(chosen, 'buttonId', cfg.buttons.map((x) => [x.id, Dashboards.buttonLabel(cfg, x)])) : el('span');
              return [el('label', { className: 'chk' }, box, `${b.name} (${b.minHz / 1e6}-${b.maxHz / 1e6} MHz)`), sel];
            });
            return [W.form(...rows.flat())];
          },
        },
        {
          key: 'done', title: 'Check and save',
          build: () => {
            const r = asRadio();
            const rules = bandRules();
            return [W.summary([['Name', r.name], ['Kind', sim() ? 'simulated' : 'real radio'], ['Address', `${r.host}:${r.port}`],
              ['Settle / quiet', `${r.settleMs} ms / ${r.quietMs} ms`],
              ['Rules', rules.length ? rules.map((x) => `${x.name} → ${cfg.buttons.find((b) => b.id === x.onButtonId).title}`).join(', ') : 'none (add them on the Listener tab)']])];
          },
        },
      ],
      onFinish: async () => {
        const r = asRadio();
        await view.saveRadio(r, null, bandRules());
        return r;
      },
    });
    return w.open();
  },
};

// ---------- chain (button) ----------

const ChainWizard = {
  /** @returns {Promise<object[]|null>} the saved buttons */
  open(live, editor) {
    const cfg = live.config;
    const dev0 = cfg.devices[0];
    const relay = () => ({ deviceId: dev0 ? dev0.id : '', bank: 0, pin: 0 });
    const data = {
      template: '', title: '', alt: '', group: '',
      switches: [{ ...relay(), pins: [] }], tune: false, flex: { radioId: cfg.flexRadios[0] ? cfg.flexRadios[0].id : '', mhz: '' },
      antenna: relay(), name: 'Amp', power: relay(), useOperate: false, operate: { ...relay(), pin: 1 }, warmupS: 3,
      useNeeds: false, needs: relay(), offDevices: cfg.devices.map((d) => d.id), built: null,
    };
    const params = () => {
      switch (data.template) {
        case 'bandSwitch': return { title: data.title, alt: data.alt, switches: data.switches, flex: data.tune ? data.flex : null };
        case 'antennaSelect': return { title: data.title, alt: data.alt, ...data.antenna };
        case 'ampOnOff': return { name: data.name, power: data.power, operate: data.useOperate ? data.operate : null, warmupMs: Math.round(Number(data.warmupS) * 1000) || 0, needs: data.useNeeds ? data.needs : null };
        case 'allOff': return { title: data.title, alt: data.alt, devices: cfg.devices.filter((d) => data.offDevices.includes(d.id)).map((d) => ({ deviceId: d.id, banks: d.banks })) };
        default: return {};
      }
    };
    const DEFAULT_TITLE = { bandSwitch: '20 m', antennaSelect: 'Yagi', allOff: 'All off' };
    const titleRow = (examples) => {
      const t = W.input(data, 'title', { id: 'wcTitle', required: true, maxLength: 60 });
      return [W.form(...field('Title', t), ...field('Second line', W.input(data, 'alt', { id: 'wcAlt', maxLength: 200, placeholder: 'optional, also the tooltip' }))),
        W.examples(t, data, 'title', examples)];
    };
    const details = {
      bandSwitch: (wz) => {
        const rows = data.switches.map((s, i) => {
          const rm = el('button', { className: 'x d mini', type: 'button', textContent: 'Remove', disabled: data.switches.length === 1 });
          rm.addEventListener('click', () => { data.switches.splice(i, 1); wz.redraw(); });
          const box = el('div', { className: 'wsw' }, el('div', { className: 'row' }, W.relay(live, s, { pin: false, redraw: () => wz.redraw() }), rm),
            el('p', { className: 'l', textContent: 'Pins ON for this band (all others of the bank go off):' }), W.pins(s.pins, DeviceLabels.get(s.deviceId, () => wz.redraw()), s.bank));
          box.dataset.sw = String(i);
          return box;
        });
        const add = el('button', { className: 'x', type: 'button', id: 'wcAddSw', textContent: 'Add device bank' });
        add.addEventListener('click', () => { data.switches.push({ ...relay(), pins: [] }); wz.redraw(); });
        const flex = cfg.flexRadios.length ? [W.check(data, 'tune', 'Also tune a FlexRadio (slice 0)', () => wz.redraw()),
          data.tune ? W.form(...field('Radio', W.select(data.flex, 'radioId', cfg.flexRadios.map((r) => [r.id, r.name]))),
            ...field('Frequency (MHz)', W.input(data.flex, 'mhz', { id: 'wcMhz', type: 'number', min: 0.001, max: 99.999999, step: 0.000001, required: true, placeholder: '14.200' }))) : null] : [];
        return [...titleRow(['160 m', '80 m', '40 m', '20 m', '15 m', '10 m']), el('h3', {}, 'Relays', Help.icon('wizard.pins')), ...rows,
          el('div', { className: 'row' }, add), ...flex.filter(Boolean)];
      },
      antennaSelect: (wz) => [...titleRow(['Yagi', 'Vertical', 'Dipole', 'Loop']),
        W.form(...field('Antenna relay', W.relay(live, data.antenna, { redraw: () => wz.redraw() })))],
      ampOnOff: (wz) => {
        const name = W.input(data, 'name', { id: 'wcName', required: true, maxLength: 50 });
        return [W.form(...field('Name', name)), W.examples(name, data, 'name', ['Amp', 'PA', 'Linear']),
          W.form(...field('Power relay', W.relay(live, data.power, { redraw: () => wz.redraw() }))),
          W.check(data, 'useOperate', 'Has an "operate" relay (switched on after a warm-up, off first)', () => wz.redraw()),
          data.useOperate ? W.form(...field('Operate relay', W.relay(live, data.operate, { redraw: () => wz.redraw() })),
            ...field('Warm-up (s)', W.input(data, 'warmupS', { id: 'wcWarm', type: 'number', min: 0, max: 600, step: 0.1, required: true }))) : null,
          W.check(data, 'useNeeds', 'Power on only when a relay is on (e.g. an antenna is selected)', () => wz.redraw()),
          data.useNeeds ? W.form(...field('Relay that must be on', W.relay(live, data.needs, { redraw: () => wz.redraw() }))) : null].filter(Boolean);
      },
      allOff: () => [...titleRow(['All off', 'Station off', 'Night']),
        el('h3', { textContent: 'Devices' }), el('div', { className: 'evts' }, ...cfg.devices.map((d) => {
          const b = el('input', { type: 'checkbox', checked: data.offDevices.includes(d.id) });
          b.addEventListener('change', () => { data.offDevices = b.checked ? [...data.offDevices, d.id] : data.offDevices.filter((x) => x !== d.id); });
          return el('label', { className: 'chk' }, b, `${d.name} (${d.banks} bank${d.banks > 1 ? 's' : ''})`);
        }))],
    };
    const build = () => {
      const p = params();
      if (data.template === 'bandSwitch' && data.tune) p.flex = { ...data.flex, mhz: Number(data.flex.mhz) };
      data.built = ChainTemplates.buildChain(data.template, p, cfg.buttons.map((b) => b.id));
    };
    const save = async (list) => {
      await mutateConfig(live, (c) => {
        for (const b of list) {
          b.id = idFrom(b.title, c.buttons.map((x) => x.id), 'button'); // fresh against the latest config
          c.buttons.push(b);
          const g = c.groups.find((x) => x.id === data.group);
          if (g) g.buttonIds.push(b.id);
        }
      });
      Toast.show(`${list.map((b) => b.title).join(' and ')} saved.`);
      return list;
    };
    const w = new Wizard({
      id: 'chainWizard',
      title: 'New button',
      data,
      plain: () => editor.open(null),
      extra: {
        text: 'Open in the editor', when: () => data.built && data.built.length === 1,
        run: () => { const b = { ...data.built[0], id: '' }; setTimeout(() => editor.open(b), 0); return b; },
      },
      steps: [
        {
          key: 'template', title: 'Template', help: 'wizard.chain',
          text: cfg.devices.length ? 'What shall the button do? A template writes the steps for you; you can change everything afterwards.'
            : 'There is no device yet: the templates switch relays, so add a device first (Settings › Devices). "Empty chain" works without.',
          build: (wz) => [W.cards(data, 'template', ChainTemplates.CHAINS, (k) => {
            if (!data.title || Object.values(DEFAULT_TITLE).includes(data.title)) data.title = DEFAULT_TITLE[k] || '';
            wz.redraw();
          }, (k) => (k !== 'empty' && !cfg.devices.length ? 'Needs a device' : ''))],
          nextText: () => (data.template === 'empty' ? 'Open the editor' : 'Next'),
          leave: () => { if (!data.template) throw new Error('Choose a template.'); },
        },
        {
          key: 'details', title: 'Details', when: () => data.template !== 'empty',
          build: (wz) => details[data.template](wz),
          leave: () => build(),
        },
        {
          key: 'group', title: 'Group', help: 'groups', when: () => data.template !== 'empty',
          text: 'Which dashboard group shall show the new button(s)?',
          build: () => [W.form(...field('Group', W.select(data, 'group', [['', '(no group)'], ...cfg.groups.map((g) => [g.id, Dashboards.groupLabel(cfg, g)])])))],
        },
        {
          key: 'done', title: 'Check and save', when: () => data.template !== 'empty',
          text: 'These steps will run in this order. "Open in the editor" lets you change details before saving.',
          build: () => data.built.map((b) => el('div', {}, el('h3', { textContent: b.title }),
            el('ol', { className: 'wsum' }, ...b.steps.map((s) => el('li', { textContent: s.type === 'sub' ? s.checks.map((c) => StepText.summarizeCheck(c, stepNames(live))).join('; ') : StepText.summarize(s, stepNames(live)) }))))),
        },
      ],
      onFinish: () => (data.template === 'empty' ? (setTimeout(() => editor.open(null), 0), []) : save(data.built)),
    });
    return w.open();
  },
};

// ---------- sub-chain check ----------

const CheckWizard = {
  /** @returns {Promise<object|null>} a check (config shape), not saved: the editor adds it to the draft */
  open(live) {
    const cfg = live.config;
    const band = ChainTemplates.BANDS.find((b) => b.name === '20 m');
    const data = {
      template: '', deviceId: cfg.devices[0] ? cfg.devices[0].id : '', bank: 0, pin: 0, on: true, waitS: 0, url: '', path: 'state', op: 'eq', value: 'ready',
      radioId: cfg.flexRadios[0] ? cfg.flexRadios[0].id : '', band: band.name, built: null,
    };
    const waitRow = () => field('Wait up to (s)', W.input(data, 'waitS', { id: 'wkWait', type: 'number', min: 0, max: 3600, step: 0.5, required: true }), 'check.mode');
    const url = (ph) => field('Address', W.input(data, 'url', { id: 'wkUrl', required: true, placeholder: ph }));
    const radio = () => field('Radio', W.select(data, 'radioId', cfg.flexRadios.map((r) => [r.id, r.name])));
    const details = {
      relay: (wz) => [W.form(...field('Relay', W.relay(live, data, { redraw: () => wz.redraw() })),
        ...field('Must be', W.select(data, 'on', [[true, 'on'], [false, 'off']])), ...waitRow())],
      httpOk: () => [W.form(...url('http://amp.local/'), ...waitRow())],
      jsonValue: () => [W.form(...url('http://amp.local/api/status'),
        ...field('JSON path', W.input(data, 'path', { id: 'wkPath', required: true, placeholder: 'state or $.amp.temp' }), 'check.conditions'),
        ...field('Compare', W.select(data, 'op', CMP_OPS)),
        ...field('Value', W.input(data, 'value', { id: 'wkValue', required: true, placeholder: 'ready or 60' })), ...waitRow())],
      flexTxOff: () => [W.form(...radio(), ...waitRow())],
      flexBand: () => [W.form(...radio(), ...field('Band', W.select(data, 'band', ChainTemplates.BANDS.map((b) => [b.name, `${b.name} (${b.minHz / 1e6}-${b.maxHz / 1e6} MHz)`]))), ...waitRow())],
      notify: () => [W.form(...url('http://node-red.local/hook'))],
    };
    const build = () => {
      const b = ChainTemplates.BANDS.find((x) => x.name === data.band);
      data.built = ChainTemplates.buildCheck(data.template, {
        deviceId: data.deviceId, bank: data.bank, pin: data.pin, on: data.on, url: String(data.url).trim(), path: data.path, op: data.op,
        value: data.value, radioId: data.radioId, minHz: b.minHz, maxHz: b.maxHz, waitMs: Math.round(Number(data.waitS) * 1000) || 0,
      });
    };
    return new Wizard({
      id: 'checkWizard',
      title: 'Add a check',
      data,
      finishText: 'Add check',
      steps: [
        {
          key: 'template', title: 'Kind', help: 'wizard.check',
          build: (wz) => [W.cards(data, 'template', ChainTemplates.CHECKS, () => wz.redraw(), (k) => {
            if (k === 'relay' && !cfg.devices.length) return 'Needs a device';
            if (k.startsWith('flex') && !cfg.flexRadios.length) return 'Needs a FlexRadio';
            return '';
          })],
          leave: () => { if (!data.template) throw new Error('Choose what to check.'); },
        },
        { key: 'details', title: 'Details', build: (wz) => details[data.template](wz), leave: () => build() },
        { key: 'done', title: 'Check', build: () => [W.summary([['Check', StepText.summarizeCheck(data.built, stepNames(live))]])] },
      ],
      onFinish: () => data.built,
    }).open();
  },
};

// ---------- first start ----------

const FirstStart = {
  /** After the first admin account: demo / guided setup / empty (user decision 2026-12-16). */
  async open(shell) {
    const data = { how: '', lan: false, port: 3000, flex: false };
    try { // what is stored now (the defaults if nothing is)
      const n = await Api.get('/api/network');
      Object.assign(data, { lan: n.lan, port: n.port });
    } catch { /* keep the defaults */ }
    const before = { lan: data.lan, port: data.port };
    return new Wizard({
      id: 'firstStart',
      title: 'Welcome to SSA²',
      data,
      steps: [
        {
          key: 'how', title: 'Start', help: 'wizard.firstStart',
          text: 'How do you want to start? Everything can be changed later.',
          build: (wz) => [W.cards(data, 'how', [
            { key: 'demo', title: 'Load demo setup', text: 'Three simulated relay boards, a simulated FlexRadio, buttons for 20 m, 40 m and an amplifier. Nothing real is switched.' },
            { key: 'guided', title: 'Guided setup', text: 'Network access, your first device, a FlexRadio if you have one, and a first button, step by step.' },
            { key: 'empty', title: 'Start empty', text: 'Set up everything yourself under Settings.' },
          ], () => wz.redraw())],
          nextText: () => ({ demo: 'Load demo setup', empty: 'Start empty' }[data.how] || 'Next'),
          leave: () => { if (!data.how) throw new Error('Choose one of the three.'); },
        },
        {
          key: 'network', title: 'Network', help: 'network', when: () => data.how === 'guided',
          text: 'Shall other computers, tablets or phones in your LAN open SSA²? Without it only this computer can. Applies after a restart of SSA².',
          build: () => [W.check(data, 'lan', 'Allow access from the LAN'),
            W.form(...field('Port', W.input(data, 'port', { id: 'wsPort', type: 'number', min: 1, max: 65535, required: true })))],
          leave: () => { if (!Number.isInteger(data.port) || data.port < 1 || data.port > 65535) throw new Error('Port must be 1-65535.'); },
        },
        {
          key: 'plan', title: 'Next', when: () => data.how === 'guided',
          text: 'Next come three short wizards: your first device, then a FlexRadio (if you have one), then your first button. Cancel any of them to skip it.',
          build: () => [W.check(data, 'flex', 'I have a FlexRadio')],
          nextText: () => 'Start',
        },
      ],
      onFinish: async () => {
        if (data.how === 'demo') return shell.simulatorCard.loadDemo();
        if (data.how !== 'guided') return true;
        if (data.lan !== before.lan || data.port !== before.port) {
          try {
            await mutateConfig(shell.live, (c) => { c.settings = { ...(c.settings || {}), network: { lan: data.lan, port: data.port } }; });
            Toast.show('Network saved. It applies after SSA² is restarted.', 'warn', 7000);
          } catch (e) {
            Toast.show(e.message, 'err', 7000);
          }
        }
        setTimeout(() => FirstStart.guided(shell, data), 0); // after this dialog has closed
        return true;
      },
    }).open();
  },

  async guided(shell, data) {
    await shell.devicesCard.add();
    if (data.flex) await shell.flexView.addRadio();
    await ChainWizard.open(shell.live, shell.editor);
    Toast.show('Setup done. Change anything later under Settings; the "?" icons explain every part.', 'ok', 7000);
    location.hash = 'dashboard';
  },
};
