'use strict';
// Contest loggers on the Listener tab (user decisions 2026-12-28): N1MM Logger+, DXLog.net and OpsLog send their radio
// status over UDP; each logger here stands for one station name. Its rules are in the common rule list (listener.js).

const LOGGER_AGE_MS = 5000; // the "heard ... ago" texts are refreshed this often while the tab is open

/** Band name of a frequency ("20 m"), or ''. */
function bandOf(hz) {
  const b = ChainTemplates.BANDS.find((x) => hz >= x.minHz && hz <= x.maxHz);
  return b ? b.name : '';
}

class LoggersCard {
  constructor(shell, live) {
    this.shell = shell;
    this.live = live;
    this.boxes = new Map(); // logger id -> {head, facts, switches, radios, box}
    $('logSetup').addEventListener('click', () => this.setup());
    $('logAdd').addEventListener('click', () => this.edit(null));
  }

  show() {
    this.hide();
    this.timer = setInterval(() => this.render(), LOGGER_AGE_MS);
  }

  hide() {
    clearInterval(this.timer);
  }

  render() {
    const cfg = this.live.config;
    if (!cfg) return;
    const { state } = this.live.loggers;
    const { enabled, port } = cfg.settings.logger;
    const listening = Boolean(state && state.listening);
    const error = state && state.error;
    $('logCount').textContent = `${cfg.loggers.length} of ${FlexRules.MAX_LOGGERS}`;
    $('logLink').className = `b ${!enabled ? '' : listening ? 'connected' : 'disconnected'}`;
    $('logLink').textContent = !enabled ? 'not listening' : listening ? `listening on UDP ${port}` : `UDP ${port} not open${error ? `: ${error}` : ''}`;
    $('logEmpty').hidden = enabled && cfg.loggers.length > 0;
    $('logEmpty').textContent = !enabled ? 'SSA² does not listen to contest loggers. The admin switches it on with "Port ...".'
      : 'No logger yet. As soon as N1MM, DXLog or OpsLog sends its radio status to this computer, it appears below.';
    this.#renderLoggers(cfg, enabled);
    this.#renderHeard((enabled && state && state.heard) || [], cfg);
  }

  #renderLoggers(cfg, enabled) {
    for (const id of this.boxes.keys()) if (!cfg.loggers.some((l) => l.id === id)) this.boxes.delete(id);
    const names = new Map(cfg.rules.map((r) => [r.id, r.name]));
    const boxes = cfg.loggers.map((l) => this.#box(l, names, enabled));
    const host = $('logList');
    if (host.children.length !== boxes.length || boxes.some((b, i) => host.children[i] !== b)) host.replaceChildren(...boxes);
  }

  /** The box stays and only its changed parts are redrawn, so a click survives a radio that is tuned. */
  #box(l, names, enabled) {
    const info = this.live.logger(l.id);
    const heard = Boolean(enabled && info && info.online);
    if (!this.boxes.has(l.id)) {
      const p = { head: el('h3'), facts: el('p', { className: 'l' }), switches: el('div', { className: 'row' }), radios: el('div') };
      this.boxes.set(l.id, { ...p, box: el('div', { className: 'lsnradio' }, p.head, p.facts, p.switches, p.radios) });
    }
    const { box, head, facts, switches, radios } = this.boxes.get(l.id);
    patchChildren(head, [el('span', { textContent: l.name }), el('span', { className: `b ${heard ? 'connected' : ''}`, textContent: heard ? info.app || 'N1MM format' : 'not heard yet' })]);
    patchChildren(facts, [`Station ${l.station}${heard ? ` · ${info.address} · heard ${this.#age(info.lastAt)}` : ''}`]);
    const auto = el('input', { type: 'checkbox', className: 'rulesOn', checked: l.rulesEnabled, disabled: !this.shell.can('flex.rules') });
    auto.addEventListener('change', () => this.#rules(l, auto));
    const admin = this.shell.can('config.write');
    patchChildren(switches, [el('label', { className: 'chk' }, auto, 'rules automatic'),
      ...(admin ? [this.#btn('Edit', 'x mini', () => this.edit(l)), this.#btn('Delete', 'x d mini', () => this.remove(l))] : [])], this.live.revision);
    const rows = heard ? info.slices.map((s) => this.#row(s, info, names)) : [];
    patchChildren(radios, rows.length ? [el('table', {}, el('tbody', {}, ...rows))] : []);
    box.dataset.logger = l.id;
    return box;
  }

  #row(s, info, names) {
    const at = (info.rule && info.rule.slices[s.index]) || {};
    const rule = at.pending || at.active;
    const more = [s.run === 'run' ? 'Run' : s.run === 'sp' ? 'S&P' : '', s.role, s.rxAnt ? `ant ${s.rxAnt}` : ''].filter(Boolean).join(' · ');
    const row = el('tr', {}, el('td', {}, s.tx ? el('span', { className: 'b txmark', textContent: `TX = radio ${info.active}` }) : el('b', { textContent: `Radio ${s.index + 1}` })),
      el('td', { className: 'fq', textContent: s.hz ? `${fmtMHz(s.hz)} MHz` : '?' }), el('td', { textContent: bandOf(s.hz) }),
      el('td', { textContent: s.mode || '?' }), el('td', { className: 'l', textContent: more }),
      el('td', {}, rule ? el('span', { className: `b ${at.pending ? 'pend' : 'connected'}`, textContent: `${names.get(rule) || rule}${at.pending ? ' entering…' : ''}` }) : null));
    row.dataset.channel = s.letter;
    return row;
  }

  /** Stations that send but have no logger here; the admin adds them with one click. */
  #renderHeard(heard, cfg) {
    $('logHeard').hidden = !heard.length;
    const may = this.shell.can('config.write') && cfg.loggers.length < FlexRules.MAX_LOGGERS;
    patchChildren($('logHeardRows'), heard.map((h) => {
      const row = el('tr', {}, el('td', { textContent: h.station }), el('td', { textContent: h.app || 'N1MM format' }), el('td', { textContent: h.address }),
        el('td', { className: 'l', textContent: `heard ${this.#age(h.lastAt)}` }),
        el('td', {}, h.refused ? el('span', { className: 'b pend', textContent: 'name used twice', title: 'Another computer sends the same station name. SSA² listens to the first one until it has been silent for 30 seconds.' })
          : may ? this.#btn('Add', 'x p mini', () => this.edit(null, h)) : null));
      row.dataset.station = h.station;
      return row;
    }), this.live.revision);
  }

  /** Time since `t` (server clock), in steps, so that the text does not change all the time. */
  #age(t) {
    const { state, at } = this.live.loggers;
    const s = Math.max(0, (state.now - t + Date.now() - at) / 1000);
    if (s < 15) return 'just now';
    if (s < 60) return `${Math.floor(s / 15) * 15} s ago`;
    return s < 3600 ? `${Math.floor(s / 60)} min ago` : `${Math.floor(s / 3600)} h ago`;
  }

  #btn(text, className, fn) {
    const b = el('button', { className, type: 'button', textContent: text });
    b.addEventListener('click', fn);
    return b;
  }

  async #rules(l, box) {
    box.disabled = true;
    try {
      await Api.put(`/api/loggers/${encodeURIComponent(l.id)}/rules`, { enabled: box.checked });
      Toast.show(`Automatic rules of ${l.name} ${box.checked ? 'on' : 'off'}.`);
    } catch (e) {
      box.checked = !box.checked;
      Toast.show(e.message, 'err', 7000);
    } finally {
      box.disabled = false;
    }
  }

  // ---------------------------------------------------------------- changes (admin)

  setup() {
    const { enabled, port } = this.live.config.settings.logger;
    const on = el('input', { id: 'lgOn', type: 'checkbox', checked: enabled });
    const nr = el('input', { id: 'lgPort', type: 'number', min: 1, max: 65535, value: port, required: true });
    formDialog({
      title: 'Contest loggers',
      rows: [...field('Listen', el('label', { className: 'chk' }, on, ' Receive the radio status of contest loggers'), 'logger.port'), ...field('Port (UDP)', nr),
        el('span'), el('p', { className: 'l', textContent: 'N1MM, DXLog and OpsLog use 12060. In the logger, enter the IP address of the computer SSA² runs on, or the broadcast address of your network (for example 192.168.1.255), and this port.' })],
      onOk: async () => {
        await mutateConfig(this.live, (c) => { c.settings.logger = { enabled: on.checked, port: nr.valueAsNumber }; });
        Toast.show(on.checked ? `SSA² listens to contest loggers on UDP ${nr.value}.` : 'SSA² no longer listens to contest loggers.');
      },
    });
  }

  /** `l` null = new; `heard`: the station it is for. */
  edit(l, heard = null) {
    const cfg = this.live.config;
    if (!l && cfg.loggers.length >= FlexRules.MAX_LOGGERS) {
      Toast.show(`SSA² listens to at most ${FlexRules.MAX_LOGGERS} loggers. Delete one first.`, 'warn');
      return;
    }
    const x = l ? clone(l) : { id: '', name: heard ? heard.station : '', station: heard ? heard.station : '', quietMs: 500, rulesEnabled: true };
    const name = el('input', { id: 'lgName', value: x.name, required: true, maxLength: 60, placeholder: 'Contest PC' });
    const station = el('input', { id: 'lgStation', value: x.station, required: true, maxLength: 40, autocomplete: 'off', placeholder: 'the name in the packets' });
    const quiet = el('input', { id: 'lgQuiet', type: 'number', min: 0, max: 60000, value: x.quietMs, required: true });
    const pick = (s) => {
      if (!name.value.trim() || name.value === station.value) name.value = s;
      station.value = s;
    };
    const off = !l && !cfg.settings.logger.enabled;
    const armed = cfg.loggers.filter((y) => y.rulesEnabled).map((y) => y.name);
    formDialog({
      title: l ? `Logger ${l.name}` : 'New logger',
      rows: [...(l ? [] : field('Heard in the network', Heard.loggers(this.live, pick), 'logger.port')), ...field('Name', name), ...field('Station', station, 'logger.station'), ...field('Rule quiet time (ms)', quiet, 'flex.quiet'),
        ...(off ? [el('span'), el('p', { className: 'l', id: 'lgOffHint', textContent: `Listening to contest loggers is off. Saving switches it on${armed.length ? `, also for ${armed.join(', ')}: their rules can switch relays again` : ''}.` })] : [])],
      onOk: async () => {
        Object.assign(x, { name: name.value.trim(), station: station.value.trim(), quietMs: quiet.valueAsNumber });
        const twin = this.live.config.loggers.find((y) => y.station === x.station && (!l || y.id !== l.id));
        if (twin) throw new Error(`"${twin.name}" stands for this station already.`);
        if (!l) x.id = idFrom(x.name, this.live.config.loggers.map((y) => y.id), 'logger');
        await mutateConfig(this.live, (c) => {
          putItem(c.loggers, x, l, { what: 'logger', keep: ['rulesEnabled'] });
          if (!l) c.settings.logger.enabled = true;
        });
        Toast.show(`${x.name} saved.`);
      },
    });
  }

  async remove(l) {
    const own = FlexRules.withoutRadio(this.live.config.rules, l.id, 'logger').removed.length;
    if (!confirm(`Delete logger ${l.name}${own ? ` and the ${own} rule(s) that listen only to it` : ''}?`)) return;
    try {
      await mutateConfig(this.live, (c) => {
        c.loggers = c.loggers.filter((x) => x.id !== l.id);
        c.rules = FlexRules.withoutRadio(c.rules, l.id, 'logger').rules;
      });
      Toast.show(`${l.name} deleted.`);
    } catch (e) {
      Toast.show(e.message, 'err', 7000);
    }
  }
}
