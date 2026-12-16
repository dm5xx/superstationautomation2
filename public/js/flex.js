'use strict';
// Flex tab: state of each FlexRadio (connection, TX slice, interlock), the on/off switch of its automatic frequency
// rules (admin + operator) and, for the admin, the radio settings and the rule list. Writes go through
// mutateConfig (settings.js); the switch through PUT /api/flex/:id/rules (logged on the server).

const INTERLOCK_TEXT = {
  READY: 'ready', RECEIVE: 'receive', NOT_READY: 'not ready', PTT_REQUESTED: 'PTT requested (held back)',
  TRANSMITTING: 'transmitting', UNKEY_REQUESTED: 'unkeying', TX_FAULT: 'TX fault', TIMEOUT: 'TX timeout', STUCK_INPUT: 'stuck input',
};

const usesRadio = (b, id) => JSON.stringify([b.steps, b.errorSteps]).includes(`"radioId":${JSON.stringify(id)}`);

/** The button whose title names the band ("20 m", "20m", "Band 20 m"), or null. */
function bandButton(buttons, bandName) {
  const re = new RegExp(`(^|[^0-9])${parseInt(bandName, 10)}\\s*m($|[^a-z0-9])`, 'i');
  return buttons.find((b) => re.test(b.title)) || null;
}

class FlexView {
  constructor(shell, live) {
    this.shell = shell;
    this.live = live;
    this.visible = false;
    $('flexAdd').addEventListener('click', () => this.addRadio());
    live.on('radios', () => this.visible && this.render());
    live.on('devices', () => this.visible && this.render());
    live.on('config', () => this.visible && this.render());
  }

  show() {
    this.visible = true;
    this.render();
  }

  hide() {
    this.visible = false;
  }

  render() {
    const cfg = this.live.config;
    const radios = cfg ? cfg.flexRadios : [];
    $('flexEmpty').hidden = radios.length > 0;
    $('flexList').replaceChildren(...radios.map((r) => this.#radio(r, cfg)));
  }

  #radio(r, cfg) {
    const info = this.live.radios.get(r.id);
    const online = Boolean(info && info.online);
    const state = !info || !info.usable ? 'unknown' : info.transmitting ? 'tx' : 'idle';
    const admin = this.shell.can('config.write');
    const head = el('h2', {},
      el('span', { textContent: r.name }),
      simTag(r),
      el('span', { className: `b ${online ? 'connected' : 'disconnected'}`, textContent: online ? 'online' : 'offline' }),
      el('span', { className: `b txs ${state}` }, el('span', { className: `ptt ${state}` }),
        state === 'unknown' ? 'TX unknown' : state === 'tx' ? 'transmitting' : 'TX idle'),
      el('span', { className: 'l addr', textContent: `${r.host}:${r.port}` }));
    const tx = info && info.tx;
    const facts = el('div', { className: 'form facts' },
      ...field('TX slice', el('span', { className: 'fq', textContent: tx ? `${tx.letter || tx.index} · ${fmtMHz(tx.hz)} MHz · ${tx.mode || '?'}` : '–' })),
      ...field('Radio interlock', el('span', { textContent: info && info.interlock ? INTERLOCK_TEXT[info.interlock] || info.interlock : '–' })),
      ...field('SSA² interlock', el('span', {
        className: info && info.ssaReady === false ? 'warn' : '',
        textContent: !info || info.ssaReady === null ? 'not created (offline)' : info.ssaReady ? 'ready' : 'not ready (switching)',
      })),
      ...field('Timing', el('span', { className: 'l', textContent: `settle ${r.settleMs} ms after switching · rules fire after ${r.quietMs} ms in range` })));

    const toggle = el('input', { type: 'checkbox', checked: r.rulesEnabled, className: 'rulesOn' });
    toggle.disabled = !this.shell.can('flex.rules');
    toggle.addEventListener('change', () => this.#setRules(r, toggle));
    const ruleHead = el('h3', {}, el('span', { textContent: 'Frequency rules' }),
      el('label', { className: 'chk' }, toggle, 'automatic'),
      admin ? this.#btn('New rule', 'x mini', () => this.editRule(r, null)) : null);
    const titles = new Map(cfg.buttons.map((b) => [b.id, b.title]));
    const fired = info && info.rule ? info.rule.fired : null;
    const pending = info && info.rule ? info.rule.pending : null;
    const rows = r.rules.map((rule) => {
      const mark = rule.id === pending ? el('span', { className: 'b pend', textContent: 'entering…' })
        : rule.id === fired ? el('span', { className: 'b connected', textContent: 'active' }) : null;
      const row = el('tr', {}, el('td', { textContent: rule.name }),
        el('td', { className: 'br', textContent: `${fmtMHz(rule.minHz)} – ${fmtMHz(rule.maxHz)} MHz` }),
        el('td', { textContent: titles.get(rule.buttonId) || rule.buttonId }), el('td', {}, mark),
        admin ? el('td', { className: 'w1' }, this.#btn('Edit', 'x', () => this.editRule(r, rule))) : null,
        admin ? el('td', { className: 'w1' }, this.#btn('Delete', 'x d', () => this.removeRule(r, rule))) : null);
      row.dataset.rule = rule.id;
      return row;
    });
    const table = r.rules.length
      ? el('table', {}, el('thead', {}, el('tr', {}, el('th', { textContent: 'Rule' }), el('th', { textContent: 'TX frequency' }),
        el('th', { textContent: 'Button' }), el('th', {}), admin ? el('th', { className: 'w1' }) : null, admin ? el('th', { className: 'w1' }) : null)),
      el('tbody', {}, ...rows))
      : el('p', { className: 'l', textContent: 'No rules: the radio is only watched (TX state, Flex steps and checks).' });
    const note = el('p', { className: 'l', textContent: 'A rule fires its button when the TX slice enters its range (also on connect) and stays there; first matching rule wins. Devices switched by a rule button get this radio as TX source and are blocked while it transmits.' });
    const tools = admin ? el('div', { className: 'row' }, this.#btn('Edit radio', 'x', () => this.editRadio(r)),
      r.simulated ? this.#btn('Make real', 'x mkreal', () => MakeReal.open(this.live, 'flex', r)) : null,
      this.#btn('Delete radio', 'x d', () => this.removeRadio(r))) : null;
    const box = el('div', { className: 'card devblock' }, head, facts, ruleHead, table, note, tools);
    box.dataset.radio = r.id;
    box.dataset.tx = state;
    return box;
  }

  #btn(text, className, fn) {
    const b = el('button', { className, type: 'button', textContent: text });
    b.addEventListener('click', fn);
    return b;
  }

  async #setRules(r, toggle) {
    toggle.disabled = true;
    try {
      await Api.put(`/api/flex/${encodeURIComponent(r.id)}/rules`, { enabled: toggle.checked });
      Toast.show(`Automatic rules of ${r.name} ${toggle.checked ? 'on' : 'off'}.`);
    } catch (e) {
      toggle.checked = !toggle.checked;
      Toast.show(e.message, 'err', 7000);
    } finally {
      toggle.disabled = false;
    }
  }

  /** New radio: the wizard (phase 12); `preset` {name, host, port} from "Find devices". */
  addRadio(preset = null) {
    return FlexWizard.open(this.live, this, preset);
  }

  /** Stores a new or changed radio; rules, their on/off state and the Overview place stay as they are now. */
  async saveRadio(r) {
    await mutateConfig(this.live, (c) => {
      const i = c.flexRadios.findIndex((x) => x.id === r.id);
      if (i >= 0) c.flexRadios[i] = { ...c.flexRadios[i], ...r, rules: c.flexRadios[i].rules, rulesEnabled: c.flexRadios[i].rulesEnabled, pos: c.flexRadios[i].pos };
      else c.flexRadios.push(r);
    });
    Toast.show(`${r.name} saved.`);
  }

  /** Plain form; `preset` (new radio only): values from "Find devices" or the wizard. */
  editRadio(radio, preset = null) {
    const cfg = this.live.config;
    const r = radio ? clone(radio) : { id: '', name: '', host: '', port: 4992, settleMs: 200, quietMs: 500, rulesEnabled: true, simulated: false, pos: null, rules: [], ...(preset || {}) };
    const name = el('input', { id: 'fName', value: r.name, required: true, maxLength: 60 });
    const id = el('input', { id: 'fId', value: r.id, readOnly: true, className: 'pv' });
    const newId = () => { id.value = idFrom(name.value, cfg.flexRadios.map((x) => x.id), 'flex'); };
    if (!radio) name.addEventListener('input', newId);
    if (!radio && r.name) newId();
    const host = el('input', { id: 'fHost', value: r.host, required: true, placeholder: 'IP address or host name' });
    const port = el('input', { id: 'fPort', type: 'number', min: 1, max: 65535, value: r.port, required: true });
    const settle = el('input', { id: 'fSettle', type: 'number', min: 0, max: 10000, value: r.settleMs, required: true });
    const quiet = el('input', { id: 'fQuiet', type: 'number', min: 0, max: 60000, value: r.quietMs, required: true });
    const sim = el('input', { id: 'fSim', type: 'checkbox', checked: r.simulated });
    const real = { host: r.simulated ? '' : r.host, port: r.simulated ? 4992 : r.port };
    const applySim = async () => {
      host.readOnly = sim.checked;
      port.readOnly = sim.checked;
      if (sim.checked) {
        host.value = '127.0.0.1';
        port.value = r.simulated ? r.port : (await Api.get('/api/simulator')).nextPort;
      } else {
        host.value = real.host;
        port.value = real.port;
      }
    };
    sim.addEventListener('change', () => applySim().catch((e) => Toast.show(e.message, 'err')));
    applySim().catch(() => {});
    formDialog({
      title: radio ? `FlexRadio ${radio.name}` : 'New FlexRadio',
      rows: [...field('Name', name), ...field('Id', id),
        ...field('Simulated', el('label', { className: 'chk' }, sim, ' Run this radio in the built-in simulator (tune it on the simulator page)')),
        ...field('Host', host, 'flex.host'), ...field('Port (TCP)', port),
        ...field('Settle (ms)', settle, 'flex.settle'), ...field('Rule quiet time (ms)', quiet, 'flex.quiet'),
        el('span'), el('p', { className: 'l', textContent: 'SmartSDR API, TCP 4992. Settle: the SSA² interlock stays "not ready" this long after the last switching command. Quiet time: how long the TX frequency must stay in a rule before it fires.' })],
      onOk: async () => {
        Object.assign(r, {
          id: id.value, name: name.value.trim(), host: host.value.trim(), port: port.valueAsNumber,
          settleMs: settle.valueAsNumber, quietMs: quiet.valueAsNumber, simulated: sim.checked,
        });
        await this.saveRadio(r);
      },
    });
  }

  async removeRadio(r) {
    const users = this.live.config.buttons.filter((b) => usesRadio(b, r.id)).map((b) => b.title);
    if (users.length) {
      Toast.show(`${r.name} is used by: ${users.join(', ')}. Change those buttons first.`, 'warn', 7000);
      return;
    }
    if (!confirm(`Delete FlexRadio ${r.name} with its ${r.rules.length} rule(s)?`)) return;
    try {
      await mutateConfig(this.live, (c) => { c.flexRadios = c.flexRadios.filter((x) => x.id !== r.id); });
      Toast.show(`${r.name} deleted.`);
    } catch (e) {
      Toast.show(e.message, 'err', 7000);
    }
  }

  editRule(radio, rule) {
    const cfg = this.live.config;
    if (!cfg.buttons.length) {
      Toast.show('Create a button first (Settings › Buttons): a rule fires a button.', 'warn');
      return;
    }
    const x = rule ? clone(rule) : { id: '', name: '', minHz: 0, maxHz: 0, buttonId: cfg.buttons[0].id };
    const name = el('input', { id: 'rName', value: x.name, required: true, maxLength: 60, placeholder: '20 m' });
    const mhz = (hz, idName) => el('input', { id: idName, type: 'number', min: 0, max: 100, step: 0.000001, value: hz ? hz / 1e6 : '', required: true, placeholder: 'MHz' });
    const min = mhz(x.minHz, 'rMin');
    const max = mhz(x.maxHz, 'rMax');
    const button = el('select', { id: 'rButton' }, ...cfg.buttons.map((b) => opt(b.id, b.title, b.id === x.buttonId)));
    // band presets (IARU Region 1): fill name, range and, if a button carries the band name, that button
    const band = el('select', { id: 'rBand' }, opt('', 'Choose a band to fill in …'), ...ChainTemplates.BANDS.map((b, i) => opt(String(i), b.name)));
    band.addEventListener('change', () => {
      const b = ChainTemplates.BANDS[Number(band.value)];
      if (!b) return;
      if (!name.value.trim() || ChainTemplates.BANDS.some((y) => y.name === name.value.trim())) name.value = b.name;
      min.value = b.minHz / 1e6;
      max.value = b.maxHz / 1e6;
      const hit = bandButton(cfg.buttons, b.name);
      if (hit) button.value = hit.id;
    });
    formDialog({
      title: rule ? `Rule ${rule.name} (${radio.name})` : `New rule (${radio.name})`,
      rows: [...field('Band', band, 'flex.rule'), ...field('Name', name), ...field('From (MHz)', min), ...field('To (MHz)', max), ...field('Fires button', button)],
      onOk: async () => {
        const minHz = Math.round(min.valueAsNumber * 1e6);
        const maxHz = Math.round(max.valueAsNumber * 1e6);
        if (!(maxHz > minHz)) throw new Error('"To" must be above "From".');
        Object.assign(x, { name: name.value.trim(), minHz, maxHz, buttonId: button.value });
        if (!rule) x.id = idFrom(x.name, radio.rules.map((y) => y.id), 'rule');
        await mutateConfig(this.live, (c) => {
          const rr = c.flexRadios.find((y) => y.id === radio.id);
          if (!rr) throw new Error(`${radio.name} was deleted meanwhile.`);
          const i = rr.rules.findIndex((y) => y.id === x.id);
          if (i >= 0) rr.rules[i] = x;
          else rr.rules.push(x);
        });
        Toast.show(`Rule ${x.name} saved.`);
      },
    });
  }

  async removeRule(radio, rule) {
    if (!confirm(`Delete rule ${rule.name}?`)) return;
    try {
      await mutateConfig(this.live, (c) => {
        const rr = c.flexRadios.find((y) => y.id === radio.id);
        if (rr) rr.rules = rr.rules.filter((y) => y.id !== rule.id);
      });
      Toast.show(`Rule ${rule.name} deleted.`);
    } catch (e) {
      Toast.show(e.message, 'err', 7000);
    }
  }
}
