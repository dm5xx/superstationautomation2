'use strict';
// Flex tab: state of each FlexRadio (connection, TX slice, interlock) and, for the admin, the radio settings. The
// frequency rules and the switches per radio are on the Listener tab (listener.js). Writes go through mutateConfig.

const INTERLOCK_TEXT = {
  READY: 'ready', RECEIVE: 'receive', NOT_READY: 'not ready', PTT_REQUESTED: 'PTT requested (held back)',
  TRANSMITTING: 'transmitting', UNKEY_REQUESTED: 'unkeying', TX_FAULT: 'TX fault', TIMEOUT: 'TX timeout', STUCK_INPUT: 'stuck input',
};

const usesRadio = (b, id) => JSON.stringify([b.steps, b.errorSteps]).includes(`"radioId":${JSON.stringify(id)}`);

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
    patchChildren($('flexList'), radios.map((r) => this.#radio(r, cfg)), this.live.revision);
  }

  #radio(r, cfg) {
    const info = this.live.radios.get(r.id);
    const online = Boolean(info && info.online);
    const state = !info || !info.usable ? 'unknown' : info.transmitting ? 'tx' : 'idle';
    const admin = this.shell.can('config.write');
    const head = el('h2', {},
      el('span', { textContent: r.name }),
      simTag(r),
      el('span', { className: `b ${online ? 'connected' : 'disconnected'}`, textContent: online ? 'online' : r.enabled ? 'offline' : 'out of service' }),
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

    const rules = cfg.rules.filter((x) => FlexRules.appliesTo(x, r.id)).length;
    const note = el('p', { className: 'l' }, `${rules} frequency rule(s) listen to this radio${r.rulesEnabled ? '' : ' (switched off)'}: `,
      el('a', { href: '#listener', textContent: 'Listener' }), '. Devices switched by a rule button get this radio as TX source and are blocked while it transmits.');
    const tools = admin ? el('div', { className: 'row' }, this.#btn('Edit radio', 'x', () => this.editRadio(r)),
      r.simulated ? this.#btn('Make real', 'x mkreal', () => MakeReal.open(this.live, 'flex', r)) : null,
      this.#btn('Delete radio', 'x d', () => this.removeRadio(r))) : null;
    const box = el('div', { className: 'card devblock' }, head, facts, note, tools);
    box.dataset.radio = r.id;
    box.dataset.tx = state;
    return box;
  }

  #btn(text, className, fn) {
    const b = el('button', { className, type: 'button', textContent: text });
    b.addEventListener('click', fn);
    return b;
  }

  /** New radio: the wizard (phase 12); `preset` {name, host, port} from "Find devices". */
  addRadio(preset = null) {
    if (this.live.config.flexRadios.length >= FlexRules.MAX_RADIOS) {
      Toast.show(`SSA² listens to at most ${FlexRules.MAX_RADIOS} FlexRadios. Delete one first.`, 'warn');
      return null;
    }
    return FlexWizard.open(this.live, this, preset);
  }

  /**
   * Stores a new or changed radio; its switches (in service, rules) and the Overview place stay as they are now.
   * `bands`: rules to add for this radio (wizard), {name, minHz, maxHz, onButtonId}.
   */
  async saveRadio(r, original = null, bands = []) {
    await mutateConfig(this.live, (c) => {
      putItem(c.flexRadios, r, original, { what: 'Flex radio', keep: ['enabled', 'rulesEnabled', 'program', 'pos'] });
      const taken = c.rules.map((x) => x.id);
      c.rules.push(...bands.map((b) => newRule(taken, { ...b, radioIds: [r.id] })));
    });
    Toast.show(`${r.name} saved.`);
  }

  /** Plain form; `preset` (new radio only): values from "Find devices" or the wizard. */
  editRadio(radio, preset = null) {
    const cfg = this.live.config;
    const r = radio ? clone(radio) : { id: '', name: '', host: '', port: 4992, settleMs: 200, quietMs: 500, enabled: true, rulesEnabled: true, program: null, simulated: false, pos: null, ...(preset || {}) };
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
    const pick = (f) => {
      sim.checked = false;
      Object.assign(real, { host: f.host, port: f.port });
      host.readOnly = false;
      port.readOnly = false;
      host.value = f.host;
      port.value = f.port;
      name.value = f.name;
      newId();
    };
    formDialog({
      title: radio ? `FlexRadio ${radio.name}` : 'New FlexRadio',
      rows: [...(radio || r.simulated ? [] : field('Heard in the network', Heard.radios(pick), 'flex.host')), ...field('Name', name), ...field('Id', id),
        ...field('Simulated', el('label', { className: 'chk' }, sim, ' Run this radio in the built-in simulator (tune it on the simulator page)')),
        ...field('Host', host, 'flex.host'), ...field('Port (TCP)', port),
        ...field('Settle (ms)', settle, 'flex.settle'), ...field('Rule quiet time (ms)', quiet, 'flex.quiet'),
        el('span'), el('p', { className: 'l', textContent: 'SmartSDR API, TCP 4992. Settle: the SSA² interlock stays "not ready" this long after the last switching command. Quiet time: how long the TX frequency must stay in a rule before it fires.' })],
      onOk: async () => {
        Object.assign(r, {
          id: id.value, name: name.value.trim(), host: host.value.trim(), port: port.valueAsNumber,
          settleMs: settle.valueAsNumber, quietMs: quiet.valueAsNumber, simulated: sim.checked,
        });
        await this.saveRadio(r, radio || null);
      },
    });
  }

  async removeRadio(r) {
    const users = this.live.config.buttons.filter((b) => usesRadio(b, r.id)).map((b) => b.title);
    if (users.length) {
      Toast.show(`${r.name} is used by: ${users.join(', ')}. Change those buttons first.`, 'warn', 7000);
      return;
    }
    const own = FlexRules.withoutRadio(this.live.config.rules, r.id).removed.length;
    if (!confirm(`Delete FlexRadio ${r.name}${own ? ` and the ${own} rule(s) that listen only to it` : ''}?`)) return;
    try {
      await mutateConfig(this.live, (c) => {
        c.flexRadios = c.flexRadios.filter((x) => x.id !== r.id);
        c.rules = FlexRules.withoutRadio(c.rules, r.id).rules;
      });
      Toast.show(`${r.name} deleted.`);
    } catch (e) {
      Toast.show(e.message, 'err', 7000);
    }
  }
}
