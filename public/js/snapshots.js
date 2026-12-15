'use strict';
// Snapshots tab: save the current state of chosen devices under a name, list, show, test, load, delete.
// Loading runs like a chain on the server (progress in the dashboard run panel).

class SnapshotView {
  constructor(shell, live) {
    this.shell = shell;
    this.live = live;
    this.visible = false;
    this.chosen = null; // Set of device ids picked for saving (null = all)
    this.details = new Map(); // name -> doc | 'loading'
    $('snapForm').addEventListener('submit', (e) => {
      e.preventDefault();
      this.#save();
    });
    live.on('devices', () => this.visible && this.#renderPick());
    live.on('config', () => this.visible && this.#renderPick());
  }

  show() {
    this.visible = true;
    this.#renderPick();
    this.load();
  }

  hide() {
    this.visible = false;
  }

  #renderPick() {
    const cfg = this.live.config;
    const devices = cfg ? cfg.devices : [];
    $('snapSave').hidden = !this.shell.can('snapshot.save');
    $('snapPick').replaceChildren(...devices.map((d) => {
      const info = this.live.devices.get(d.id);
      const ok = Boolean(info && info.online && info.status);
      const box = el('input', { type: 'checkbox', checked: this.chosen ? this.chosen.has(d.id) : true });
      box.dataset.device = d.id;
      box.addEventListener('change', () => {
        this.chosen = new Set([...$('snapPick').querySelectorAll('input:checked')].map((x) => x.dataset.device));
      });
      return el('label', { className: `chk${ok ? '' : ' warn'}` }, box, `${d.name}${ok ? '' : ' (no status)'}`);
    }));
    $('snapNoDev').hidden = devices.length > 0;
  }

  async load() {
    try {
      const { snapshots } = await Api.get('/api/snapshots');
      this.#renderList(snapshots);
    } catch (e) {
      Toast.show(e.message, 'err');
    }
  }

  #renderList(list) {
    $('snapEmpty').hidden = list.length > 0;
    const mayLoad = this.shell.can('snapshot.load');
    const mayDelete = this.shell.can('snapshot.save');
    const mayExport = this.shell.can('config.write'); // export / import are admin work (phase 10)
    $('snapRows').replaceChildren(...list.flatMap((s) => {
      const btn = (text, cls, fn, title = '') => {
        const b = el('button', { className: `x ${cls}`, textContent: text, title });
        b.addEventListener('click', fn);
        return b;
      };
      const banks = s.devices.reduce((n, d) => n + d.banks, 0);
      const name = el('button', { className: 'x t', textContent: '▸', title: 'Show the stored bank values' });
      const row = el('tr', {},
        el('td', {}, name, ' ', el('b', { textContent: s.name })),
        el('td', { textContent: s.devices.map((d) => d.name).join(', ') }),
        el('td', { className: 'w1', textContent: String(banks) }),
        el('td', { className: 'l', textContent: `${new Date(s.createdAt).toLocaleString()}${s.createdBy ? ` · ${s.createdBy}` : ''}` }),
        el('td', { className: 'w1' }, mayLoad ? btn('Test', '', () => this.#load(s, true), 'Dry run: checks every device and bank, switches nothing') : null),
        el('td', { className: 'w1' }, mayLoad ? btn('Load', 'p', () => this.#load(s, false)) : null),
        el('td', { className: 'w1' }, mayExport ? btn('Export', '', () => { location.href = `/api/export/snapshot?name=${encodeURIComponent(s.name)}`; }, 'Save as a file (import it in another SSA²)') : null),
        el('td', { className: 'w1' }, mayDelete ? btn('Delete', 'd', () => this.#remove(s)) : null));
      row.dataset.snapshot = s.name;
      const more = el('tr', { className: 'snapvals', hidden: !this.details.has(s.name) }, el('td', { colSpan: 8 }, this.#values(s.name)));
      name.addEventListener('click', () => this.#toggleDetails(s.name, more));
      return [row, more];
    }));
  }

  #values(name) {
    const doc = this.details.get(name);
    if (!doc || doc === 'loading') return el('span', { className: 'l', textContent: doc ? 'loading …' : '' });
    return el('div', { className: 'pv' }, ...doc.devices.map((d) => el('div', {
      textContent: `${d.name || d.deviceId}: ${d.banks.map((v, b) => `B${b}=${v}`).join('  ')}`,
    })));
  }

  async #toggleDetails(name, row) {
    if (this.details.has(name)) {
      this.details.delete(name);
      row.hidden = true;
      return;
    }
    this.details.set(name, 'loading');
    row.hidden = false;
    try {
      this.details.set(name, await Api.get(`/api/snapshots/${encodeURIComponent(name)}`));
    } catch (e) {
      this.details.delete(name);
      Toast.show(e.message, 'err');
    }
    row.firstChild.replaceChildren(this.#values(name));
  }

  async #save() {
    const name = $('snapName').value.trim();
    const devices = [...$('snapPick').querySelectorAll('input:checked')].map((x) => x.dataset.device);
    const send = (overwrite) => Api.post('/api/snapshots', { name, devices, overwrite });
    $('snapMsg').textContent = '';
    try {
      try {
        await send(false);
      } catch (e) {
        if (!(e instanceof ApiError) || e.data.code !== 'exists') throw e;
        if (!confirm(`${e.short}. Replace it with the current state?`)) return;
        await send(true);
      }
      Toast.show(`Snapshot ${name} saved.`);
      $('snapName').value = '';
      this.details.delete(name);
      await this.load();
    } catch (e) {
      $('snapMsg').textContent = e.message;
    }
  }

  async #load(s, dry) {
    if (!dry && !confirm(`Load snapshot ${s.name}? It switches every stored bank of ${s.devices.map((d) => d.name).join(', ')}.`)) return;
    try {
      const { run, skipped } = await Api.post(`/api/snapshots/${encodeURIComponent(s.name)}/${dry ? 'test' : 'load'}`);
      if (skipped.length) Toast.show(`Skipped: ${skipped.join('; ')}`, 'warn', 8000);
      this.live.runs.set(run.id, { ...run, ...(this.live.runs.get(run.id) || {}) });
      this.shell.dashboard.open.set(run.id, true);
      location.hash = 'dashboard'; // progress is shown in the run panel
    } catch (e) {
      Toast.show(e.message, 'err', 6000);
    }
  }

  async #remove(s) {
    if (!confirm(`Delete snapshot ${s.name}?`)) return;
    try {
      await Api.del(`/api/snapshots/${encodeURIComponent(s.name)}`);
      Toast.show(`Snapshot ${s.name} deleted.`);
      this.details.delete(s.name);
      await this.load();
    } catch (e) {
      Toast.show(e.message, 'err');
    }
  }
}
