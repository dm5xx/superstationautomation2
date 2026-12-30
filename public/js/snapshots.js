'use strict';
// Snapshots tab: save the current state of chosen devices under a name, list, show, test, load, delete.
// Loading runs like a chain on the server (progress in the dashboard run panel). Phase 11: Load shows a preview
// with the differences first; a snapshot file can be loaded without saving it.

/**
 * Preview before loading (decision Q8): per device the values now and stored (changed ones marked), missing or
 * offline devices listed. @returns {Promise<null|{reachableOnly:boolean}>} null = cancelled
 */
function snapshotPreviewDialog(p, title) {
  return new Promise((resolve) => {
    // virtual buttons (DC3 API 1.1): their numbers, only when some are on now or stored
    const nums = (mask) => StepText.pinsOf(mask).map((n) => `V${n}`).join('+') || 'none';
    const virtualText = (b) => (!b.buttons && !b.buttonsNow ? '' : ` (${b.buttons === b.buttonsNow ? nums(b.buttons) : `${nums(b.buttonsNow)} → ${nums(b.buttons)}`})`);
    const val = (v) => (Number.isInteger(v) ? String(v) : '?');
    const rows = p.devices.map((d) => {
      const name = d.target && d.target.name !== d.name ? `${d.name} → ${d.target.name}` : d.name;
      const state = { ok: ['connected', 'online'], offline: ['disconnected', 'offline'], missing: ['disconnected', 'not configured here'] }[d.state];
      const banks = d.banks.map((b) => el('span', { className: `snapb${b.changed ? ' chg' : ''}`, title: b.changed ? 'changes' : 'stays',
        textContent: `B${b.bank} ${b.now !== b.stored ? `${val(b.now)} → ${b.stored}` : b.stored}${virtualText(b)}` }));
      const row = el('tr', {}, el('td', { textContent: name }), el('td', {}, el('span', { className: `b ${state[0]}`, textContent: state[1] })),
        el('td', {}, el('div', { className: 'snapbanks' }, ...banks,
          d.extraBanks ? el('span', { className: 'l', textContent: ` (+${d.extraBanks} bank(s) the device does not have, skipped)` }) : null)));
      row.dataset.device = d.deviceId;
      row.dataset.state = d.state;
      return row;
    });
    const reachable = p.devices.some((d) => d.state === 'ok');
    const blocked = p.unreachable.length > 0;
    const choice = { value: null };
    const btn = (text, cls, value, disabled = false) => {
      const b = el('button', { className: `x ${cls}`, type: 'button', textContent: text, disabled });
      b.addEventListener('click', () => { choice.value = value; dlg.close(); });
      return b;
    };
    const dlg = el('dialog', { className: 'wide', id: 'snapPreview' }, el('div', {},
      el('h2', { textContent: title }),
      el('p', { className: 'l', textContent: `Saved ${new Date(p.createdAt).toLocaleString()}${p.createdBy ? ` by ${p.createdBy}` : ''}. `
        + `${p.changes} bank(s) change; every stored bank is sent. Changed banks show "now → stored".` }),
      el('table', {}, el('thead', {}, el('tr', {}, el('th', { textContent: 'Device' }), el('th', { textContent: 'State' }), el('th', { textContent: 'Banks' }))), el('tbody', {}, ...rows)),
      blocked ? el('p', { className: 'warn', textContent: `Not reachable: ${p.unreachable.join(', ')}. Load the reachable devices only, or try again later.` }) : null,
      el('div', { className: 'row' },
        blocked ? btn('Load reachable devices only', 'p', { reachableOnly: true }, !reachable) : btn('Load', 'p', { reachableOnly: false }),
        btn('Cancel', '', null))));
    dlg.addEventListener('close', () => {
      dlg.remove();
      resolve(choice.value);
    });
    document.body.append(dlg);
    dlg.showModal();
  });
}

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
    $('snapFromFile').addEventListener('click', () => $('snapFile').click());
    $('snapFile').addEventListener('change', () => this.#loadFile());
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
    patchChildren($('snapPick'), devices.map((d) => {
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
      textContent: `${d.name || d.deviceId}: ${d.banks.map((v, b) => `B${b}=${v}${d.buttons && d.buttons[b] ? ` (${StepText.pinsOf(d.buttons[b]).map((n) => `V${n}`).join('+')})` : ''}`).join('  ')}`,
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
    try {
      let body = {};
      if (!dry) {
        const pick = await snapshotPreviewDialog(await Api.get(`/api/snapshots/${encodeURIComponent(s.name)}/preview`), `Load snapshot ${s.name}`);
        if (!pick) return;
        body = pick;
      }
      this.#started(await Api.post(`/api/snapshots/${encodeURIComponent(s.name)}/${dry ? 'test' : 'load'}`, body));
    } catch (e) {
      Toast.show(e.message, 'err', 6000);
    }
  }

  /** Snapshot file (export envelope or bare snapshot): preview, then load WITHOUT saving it (saving = import). */
  async #loadFile() {
    const f = $('snapFile').files[0];
    $('snapFile').value = '';
    if (!f) return;
    try {
      let file;
      try {
        file = JSON.parse(await f.text());
      } catch {
        throw new Error(`${f.name} is not a JSON file`);
      }
      const { snapshot, preview } = await Api.post('/api/snapshot-file/preview', { file });
      const pick = await snapshotPreviewDialog(preview, `Load snapshot ${snapshot.name} from ${f.name}`);
      if (!pick) return;
      this.#started(await Api.post('/api/snapshot-file/load', { file, reachableOnly: pick.reachableOnly }));
    } catch (e) {
      Toast.show(e.message, 'err', 7000);
    }
  }

  #started({ run, skipped }) {
    if (skipped.length) Toast.show(`Skipped: ${skipped.join('; ')}`, 'warn', 8000);
    this.live.runs.set(run.id, { ...run, ...(this.live.runs.get(run.id) || {}) });
    this.shell.dashboard.open.set(run.id, true);
    location.hash = 'dashboard'; // progress is shown in the run panel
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
