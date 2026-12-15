'use strict';
// Devices tab: bank view per device (caesar style). One click on a relay = one command through the server's
// TxGuard; refused at once while the device transmits, override dialog for the unknown TX state.

const TX_LABEL = { idle: 'TX idle', tx: 'transmitting', hold: 'TX hold', unknown: 'TX unknown' };

class BankView {
  constructor(shell, live) {
    this.shell = shell;
    this.live = live;
    this.labels = new Map(); // device id -> labels | null | 'loading'
    this.pending = new Set(); // "dev:bank:pin" while a command is on its way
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
    $('bankList').replaceChildren(...devices.map((d) => this.#device(d)));
  }

  #device(d) {
    const info = this.live.devices.get(d.id);
    const online = Boolean(info && info.online);
    const tx = this.live.tx[d.id] || 'idle';
    const busy = this.#busyRun(d.id);
    const head = el('h2', {},
      el('span', { textContent: d.name }),
      simTag(d),
      el('span', { className: `b ${online ? 'connected' : 'disconnected'}`, textContent: online ? 'online' : 'offline' }),
      this.live.hasTx(d.id) ? el('span', { className: `b txs ${tx}`, title: `TX source: ${this.live.txSourceText(d)}` }, el('span', { className: `ptt ${tx}` }), TX_LABEL[tx]) : null,
      info && info.status && info.status.locked ? el('span', { className: 'b tx', textContent: 'locked' }) : null,
      busy ? el('span', { className: 'b busy', textContent: `chain "${busy}" running` }) : null,
      el('span', { className: 'l addr', textContent: `${d.host}:${d.port} · ${d.transport.toUpperCase()}` }));
    const labels = this.#labelsOf(d.id);
    const values = info && info.status ? info.status.values : [];
    const banks = Array.from({ length: d.banks }, (_, b) => this.#bank(d, b, values[b], labels, online));
    const box = el('div', { className: 'devblock' }, head, ...banks);
    box.dataset.device = d.id;
    box.dataset.tx = tx;
    return box;
  }

  #bank(d, b, value, labels, online) {
    const key = `ssa.bfold.${d.id}.${b}`;
    const folded = localStorage.getItem(key) === '1';
    const known = Number.isInteger(value);
    const title = labels && Array.isArray(labels.titles) && labels.titles[b] ? labels.titles[b] : '';
    const head = el('div', { className: 'bhead' }, el('span', { className: 'chev' }),
      el('span', { className: 't', textContent: `Bank ${b}${title ? ` – ${title}` : ''}` }),
      el('span', { className: 'v', textContent: known ? `value ${value}` : 'no status' }));
    head.addEventListener('click', () => {
      const f = card.classList.toggle('fold');
      localStorage.setItem(key, f ? '1' : '0');
    });
    const may = this.shell.can('bank.switch');
    const keys = el('div', { className: 'keys' }, ...Array.from({ length: StepText.PINS }, (_, p) => {
      const on = known && Boolean(value & (1 << p));
      const id = `${d.id}:${b}:${p}`;
      const k = el('button', {
        type: 'button', className: `key${on ? ' on' : ''}${this.pending.has(id) ? ' pend' : ''}`,
        disabled: !may || !online || !known, title: may ? '' : 'Your role cannot switch banks',
      }, el('span', { textContent: `${p}` }), el('span', { className: 'l2', textContent: pinLabelText(labels, b, p) }));
      k.dataset.pin = String(p);
      k.addEventListener('click', () => this.#toggle(d, b, p, !on, k));
      return k;
    }));
    const card = el('div', { className: `card bank${folded ? ' fold' : ''}` }, head, keys);
    card.dataset.bank = String(b);
    return card;
  }

  async #toggle(d, bank, pin, on, keyNode) {
    const id = `${d.id}:${bank}:${pin}`;
    if (this.pending.has(id)) return;
    const send = (override) => Api.post(`/api/devices/${encodeURIComponent(d.id)}/switch`, { bank, pin, on, override });
    this.pending.add(id);
    keyNode.classList.add('pend');
    try {
      try {
        await send(false);
      } catch (e) {
        if (!(e instanceof ApiError) || e.data.code !== 'override') throw e;
        if (!this.shell.can('tx.override')) throw e;
        const yes = await OverrideDialog.ask(d.name, `Bank ${bank}, relay ${pin} ${on ? 'on' : 'off'}`);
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
    if (!this.labels.has(id)) {
      this.labels.set(id, 'loading');
      Api.get(`/api/devices/${encodeURIComponent(id)}/labels`)
        .then((r) => { this.labels.set(id, r.labels); if (this.visible) this.render(); })
        .catch(() => this.labels.set(id, null));
    }
    const l = this.labels.get(id);
    return l === 'loading' ? null : l;
  }
}
