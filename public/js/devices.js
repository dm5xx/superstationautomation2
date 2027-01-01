'use strict';
// Devices tab: bank view per device (caesar style). One click on a relay = one command through the server's
// TxGuard; refused at once while the device transmits, override dialog for the unknown TX state.

const TX_LABEL = { idle: 'TX idle', tx: 'transmitting', hold: 'TX hold', unknown: 'TX unknown' };

class BankView {
  constructor(shell, live) {
    this.shell = shell;
    this.live = live;
    this.pending = new Set(); // "dev:bank:<key>" while a command is on its way
    this.visible = false;
    live.on('devices', () => this.visible && this.render());
    live.on('config', () => this.visible && this.render());
    live.on('run', () => this.visible && this.render()); // busy marks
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
    const devices = cfg ? cfg.devices : [];
    $('bankEmpty').hidden = devices.length > 0;
    patchChildren($('bankList'), devices.map((d) => this.#device(d)), this.live.revision);
  }

  #device(d) {
    const info = this.live.devices.get(d.id);
    const link = this.live.linkState(d.id);
    const online = link.online;
    const tx = this.live.tx[d.id] || 'idle';
    const busy = this.#busyRun(d.id);
    const head = el('h2', {},
      el('span', { textContent: d.name }),
      simTag(d),
      el('span', { className: `b ${link.cls}`, textContent: link.text, title: link.title }),
      this.live.hasTx(d.id) ? el('span', { className: `b txs ${tx}`, title: `TX source: ${this.live.txSourceText(d)}` }, el('span', { className: `ptt ${tx}` }), TX_LABEL[tx]) : null,
      info && info.status && info.status.locked ? el('span', { className: 'b tx', textContent: 'locked' }) : null,
      busy ? el('span', { className: 'b busy', textContent: `chain "${busy}" running` }) : null,
      el('span', { className: 'l addr', textContent: `${d.host}:${d.port} · ${d.transport.toUpperCase()}` }));
    const labels = this.#labelsOf(d.id);
    const values = info && info.status ? info.status.values : [];
    const buttons = (info && info.status && info.status.buttons) || [];
    const waiting = (info && info.status && info.status.waiting) || [];
    const banks = Array.from({ length: d.banks }, (_, b) => this.#bank(d, b, values[b], buttons[b] || 0, labels, online, waiting[b] || 0));
    const box = el('div', { className: 'devblock' }, head, ...banks);
    box.dataset.device = d.id;
    box.dataset.tx = tx;
    return box;
  }

  /** Bank card; virtual buttons and BCD groups (DC3 API 1.1) are sections of their own above the relays.
   *  `waits`: relays the device switches on later (pause or delay set there); a click takes the order back. */
  #bank(d, b, value, buttons, labels, online, waits) {
    const key = `ssa.bfold.${d.id}.${b}`;
    const folded = localStorage.getItem(key) === '1';
    const known = Number.isInteger(value);
    const title = BankLabels.bankTitle(labels, b);
    const ag = d.kind === 'ag'; // an antenna switch: no bank numbers and values
    const antenna = () => {
      const n = StepText.pinsOf(value)[0];
      const name = n ? pinLabelText(labels, b, n) : '';
      return n ? `antenna ${n}${name ? `: ${name}` : ''}` : 'no antenna';
    };
    const taken = (ag && (this.live.devices.get(d.id) || {}).taken) || { antennas: [] };
    const head = el('div', { className: 'bhead' }, el('span', { className: 'chev' }),
      el('span', { className: 't', textContent: ag ? `Port ${d.agPort === 2 ? 'B' : 'A'}` : `Bank ${b}${title ? ` – ${title}` : ''}` }),
      el('span', { className: 'v', textContent: !known ? 'no status' : ag ? antenna() : `value ${value}` }));
    head.addEventListener('click', () => {
      const f = card.classList.toggle('fold');
      localStorage.setItem(key, f ? '1' : '0');
    });
    const may = this.shell.can('bank.switch');
    const key1 = (req, keyNo, state, top, text, what) => {
      const on = state === 'on';
      const later = state === 'later';
      const id = `${d.id}:${b}:${keyNo}`;
      const k = el('button', {
        type: 'button', className: `key${on ? ' on' : later ? ' later' : ''}${this.pending.has(id) ? ' pend' : ''}`,
        disabled: !may || !online || !known, title: !may ? 'Your role cannot switch banks' : later ? 'Ordered: the device switches it on later (pause or delay set there). Click to take it back.' : '',
      }, el('span', { textContent: top }), el('span', { className: 'l2', textContent: text }), later ? el('span', { className: 'l2 lt', textContent: 'on later' }) : null);
      k.addEventListener('click', () => this.#toggle(d, id, { bank: b, ...req, on: state === 'off' }, what, k));
      return k;
    };
    const virtual = virtualButtons(labels, b);
    const groups = bcdGroups(labels, b);
    const section = (title, keys) => [el('div', { className: 'ksec', textContent: title }), el('div', { className: 'keys' }, ...keys)];
    const parts = [];
    if (virtual.length) {
      parts.push(...section('Virtual buttons', virtual.map((v) => {
        const k = key1({ button: v.index }, StepText.buttonKey(v.index), known ? BankLabels.buttonState(labels, b, v.index, { on: buttons, waits }) : 'off', `V${v.index}`, v.text, `virtual button ${v.index}`);
        k.dataset.button = String(v.index);
        return k;
      })));
    }
    for (const g of groups) {
      parts.push(...section(g.title, g.codes.map((c) => {
        const k = key1({ group: g.group, code: c.code }, StepText.codeKey(g.group, c.code), known ? BankLabels.codeState(value, waits, g.group, c.code) : 'off', `${c.code}`, c.text, `${g.title}, code ${c.code}`);
        k.dataset.code = `${g.group}:${c.code}`;
        return k;
      })));
    }
    const pins = BankLabels.singlePins(labels, b, StepText.PINS);
    const relays = pins.map((p) => {
      const state = known ? BankLabels.pinState(value, waits, p) : 'off';
      const used = state !== 'on' && taken.antennas.includes(p) ? `in use on port ${taken.port}` : '';
      const name = pinLabelText(labels, b, p);
      const k = key1({ pin: p }, p, state, `${p}`, used ? [name, used].filter(Boolean).join(' · ') : name, `${ag ? 'antenna' : 'relay'} ${p}`);
      if (used) Object.assign(k, { disabled: true, title: used });
      k.dataset.pin = String(p);
      return k;
    });
    if (!parts.length) parts.push(el('div', { className: 'keys' }, ...relays));
    else if (relays.length) parts.push(...section('Relays', relays));
    const card = el('div', { className: `card bank${folded ? ' fold' : ''}` }, head, ...parts);
    card.dataset.bank = String(b);
    return card;
  }

  /** `req`: body of POST switch ({bank, pin | button | group + code, on}); `what`: its name in the override dialog. */
  async #toggle(d, id, req, what, keyNode) {
    if (this.pending.has(id)) return;
    const send = (override) => Api.post(`/api/devices/${encodeURIComponent(d.id)}/switch`, { ...req, override });
    this.pending.add(id);
    keyNode.classList.add('pend');
    try {
      try {
        await send(false);
      } catch (e) {
        if (!(e instanceof ApiError) || e.data.code !== 'override') throw e;
        if (!this.shell.can('tx.override')) throw e;
        const yes = await OverrideDialog.ask(d.name, `Bank ${req.bank}, ${what} ${req.on ? 'on' : 'off'}`);
        if (!yes) return;
        await send(true);
      }
    } catch (e) {
      keyNode.classList.add('shake');
      setTimeout(() => keyNode.classList.remove('shake'), 400);
      Toast.show(e.message, e.status === 409 ? 'warn' : 'err', 6000);
    } finally {
      this.pending.delete(id);
      if (this.visible) this.render();
    }
  }

  #busyRun(deviceId) {
    for (const r of this.live.runs.values()) if (!r.final && !r.dryRun && r.plan.devices.includes(deviceId)) return r.title;
    return null;
  }

  #labelsOf(id) {
    return DeviceLabels.get(id, () => { if (this.visible) this.render(); });
  }
}
