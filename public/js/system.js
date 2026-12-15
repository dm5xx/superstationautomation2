'use strict';
// Settings, phase 5: "Find devices" (discovery scan), API tokens for /execute (admin), backup/restore (admin) and
// the update notice (state from /live "update", switch in config.settings.updateCheck); phase 6: Network card
// (config.settings.network {lan, port}, applied at the next start of SSA²).

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DAY_NUM = [1, 2, 3, 4, 5, 6, 0]; // JS getDay(): 0 = Sunday

/** One scan (~5 s) on request; results can be added as device / radio with the normal forms. */
class DiscoveryDialog {
  constructor(devicesCard, flexView) {
    this.devicesCard = devicesCard;
    this.flexView = flexView;
    $('devFind').addEventListener('click', () => this.open());
  }

  open() {
    const flex = el('input', { type: 'checkbox', id: 'discFlex' });
    const go = el('button', { className: 'x p', type: 'button', id: 'discGo', textContent: 'Search' });
    const close = el('button', { className: 'x', type: 'button', textContent: 'Close' });
    const out = el('div', { id: 'discOut' });
    const msg = el('div', { className: 'msg' });
    const dlg = el('dialog', { className: 'wide', id: 'discDialog' },
      el('h2', { textContent: 'Find devices' }),
      el('p', { className: 'l', textContent: 'Listens about 5 s: DeviceClass3 / qro.cz controllers that announce themselves by mDNS or send the UDP status beacon (port 3334, switch it on in the device). Devices that do neither are entered by hand.' }),
      el('label', { className: 'chk' }, flex, 'Also FlexRadio (UDP 4992). On some Windows PCs this can disturb a running SmartSDR.'),
      el('div', { className: 'row' }, go, close), msg, out);
    document.body.append(dlg);
    close.addEventListener('click', () => dlg.close());
    dlg.addEventListener('close', () => dlg.remove());
    go.addEventListener('click', async () => {
      go.disabled = true;
      msg.className = 'msg';
      msg.textContent = 'Searching ...';
      out.replaceChildren();
      try {
        const res = await Api.post('/api/discovery/scan', { flex: flex.checked });
        msg.textContent = res.dc3.length || res.flex.length ? '' : 'Nothing found.';
        out.replaceChildren(...this.#results(res, dlg));
      } catch (e) {
        msg.className = 'msg err';
        msg.textContent = e.message;
      } finally {
        go.disabled = false;
      }
    });
    dlg.showModal();
  }

  #results(res, dlg) {
    const add = (text, fn) => {
      const b = el('button', { className: 'x', type: 'button', textContent: text });
      b.addEventListener('click', () => { dlg.close(); fn(); });
      return b;
    };
    const known = (c) => el('span', { className: 'l', textContent: `configured as ${c.name}` });
    const parts = [];
    if (res.dc3.length) {
      parts.push(el('h2', { textContent: 'Controllers' }), el('table', {}, el('tbody', {}, ...res.dc3.map((d) => {
        const how = `${d.via.join(' + ')}${d.verified ? '' : ', port not confirmed'}`;
        const row = el('tr', {}, el('td', { textContent: d.name }), el('td', { className: 'br', textContent: `${d.host}:${d.port}` }),
          el('td', { textContent: d.banks ? `${d.banks} banks` : '' }), el('td', { className: 'l', textContent: how }),
          el('td', { className: 'w1' }, d.configured ? known(d.configured)
            : add('Add', () => this.devicesCard.edit(null, { name: d.name, host: d.host, port: d.port, banks: d.banks || 1 }))));
        row.dataset.found = d.name;
        return row;
      }))));
    }
    if (res.flex.length) {
      parts.push(el('h2', { textContent: 'FlexRadio' }), el('table', {}, el('tbody', {}, ...res.flex.map((f) => {
        const row = el('tr', {}, el('td', { textContent: f.name }), el('td', { className: 'br', textContent: `${f.host}:${f.port}` }),
          el('td', { textContent: [f.model, f.serial, f.callsign].filter(Boolean).join(' · ') }),
          el('td', { className: 'w1' }, f.configured ? known(f.configured)
            : add('Add', () => this.flexView.editRadio(null, { name: f.name, host: f.host, port: f.port }))));
        row.dataset.found = f.name;
        return row;
      }))));
    }
    if (res.errors.length) parts.push(el('p', { className: 'l warn', textContent: res.errors.join('; ') }));
    return parts;
  }
}

const isoToLocal = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
const localToIso = (v) => (v ? new Date(v).toISOString() : null);
const windowText = (w) => `${DAY_NUM.filter((d) => w.days.includes(d)).map((d) => DAYS[DAY_NUM.indexOf(d)]).join(' ')} ${w.from}-${w.to}`;

/** Admin page "API tokens": name, token (plain text, copy), on/off, validity period, weekly usage windows. */
class TokensCard {
  constructor(shell) {
    this.shell = shell;
    this.tokens = [];
    this.server = null;
    $('tokAdd').addEventListener('click', () => this.edit(null));
  }

  async load() {
    try {
      const r = await Api.get('/api/tokens');
      this.tokens = r.tokens;
      this.server = r.server;
      this.render();
    } catch (e) {
      Toast.show(e.message, 'err');
    }
  }

  render() {
    $('tokUrl').textContent = `${location.origin}/execute?command=<button title or id>&token=<token>`;
    if (this.server) {
      const off = this.server.offsetMin;
      const tz = `UTC${off >= 0 ? '+' : '-'}${String(Math.floor(Math.abs(off) / 60)).padStart(2, '0')}:${String(Math.abs(off) % 60).padStart(2, '0')}`;
      $('tokTz').textContent = `Usage times are in the server's time: ${this.server.timeZone} (${tz}).`;
    }
    $('tokEmpty').hidden = this.tokens.length > 0;
    $('tokRows').replaceChildren(...this.tokens.map((t) => {
      const copy = el('button', { className: 'x mini', type: 'button', textContent: 'Copy' });
      copy.addEventListener('click', () => this.#copy(t.token, copy));
      const onoff = el('button', { className: `x mini ${t.enabled ? '' : 'p'}`, type: 'button', textContent: t.enabled ? 'Disable' : 'Enable' });
      onoff.addEventListener('click', () => this.#save(t.id, { enabled: !t.enabled }, `${t.name} ${t.enabled ? 'disabled' : 'enabled'}.`));
      const edit = el('button', { className: 'x', type: 'button', textContent: 'Edit' });
      edit.addEventListener('click', () => this.edit(t));
      const del = el('button', { className: 'x d', type: 'button', textContent: 'Delete' });
      del.addEventListener('click', () => this.remove(t));
      const period = [t.validFrom ? `from ${new Date(t.validFrom).toLocaleString()}` : '', t.validUntil ? `until ${new Date(t.validUntil).toLocaleString()}` : ''].filter(Boolean).join(' ');
      const times = [period, ...t.windows.map(windowText)].filter(Boolean).join('; ') || 'any time';
      const row = el('tr', {}, el('td', { textContent: t.name }),
        el('td', {}, el('span', { className: 'pv br tok', textContent: t.token }), ' ', copy),
        el('td', {}, el('span', { className: `b ${t.enabled ? 'connected' : 'disconnected'}`, textContent: t.enabled ? 'on' : 'off' }), ' ', onoff),
        el('td', { className: 'l', textContent: times }),
        el('td', { className: 'l', textContent: t.lastUsedAt ? `${new Date(t.lastUsedAt).toLocaleString()}${t.lastUsedIp ? ` (${t.lastUsedIp})` : ''}` : 'never' }),
        el('td', { className: 'w1' }, edit), el('td', { className: 'w1' }, del));
      row.dataset.token = t.name;
      return row;
    }));
  }

  async #copy(text, btn) {
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = 'Copied';
    } catch {
      // no clipboard on plain http from another host: select the text instead
      const span = btn.parentElement.querySelector('.tok');
      getSelection().selectAllChildren(span);
      btn.textContent = 'Ctrl+C';
    }
    setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
  }

  async #save(id, body, text) {
    try {
      await Api.put(`/api/tokens/${encodeURIComponent(id)}`, body);
      Toast.show(text);
      await this.load();
    } catch (e) {
      Toast.show(e.message, 'err', 7000);
    }
  }

  edit(token) {
    const t = token ? clone(token) : { name: '', enabled: true, validFrom: null, validUntil: null, windows: [] };
    const name = el('input', { id: 'tName', value: t.name, required: true, maxLength: 40, placeholder: 'e.g. StreamDeck' });
    const enabled = el('input', { type: 'checkbox', id: 'tEnabled', checked: t.enabled });
    const from = el('input', { type: 'datetime-local', id: 'tFrom', value: isoToLocal(t.validFrom) });
    const until = el('input', { type: 'datetime-local', id: 'tUntil', value: isoToLocal(t.validUntil) });
    const list = el('div', { id: 'tWindows' });
    const addWin = el('button', { className: 'x mini', type: 'button', id: 'tAddWin', textContent: 'Add time window' });
    const renderWin = (w) => {
      const days = DAYS.map((d, i) => el('button', { type: 'button', className: `chip ${w.days.includes(DAY_NUM[i]) ? 'on' : ''}`, textContent: d }));
      days.forEach((b, i) => b.addEventListener('click', () => b.classList.toggle('on')));
      const a = el('input', { type: 'time', value: w.from, required: true, className: 'tfrom' });
      const b = el('input', { type: 'time', value: w.to, required: true, className: 'tto' });
      const rm = el('button', { className: 'x d mini', type: 'button', textContent: 'Remove' });
      const row = el('div', { className: 'row twin' }, el('div', { className: 'chips' }, ...days), a, el('span', { textContent: 'to' }), b, rm);
      row.read = () => ({ days: DAY_NUM.filter((_, i) => days[i].classList.contains('on')), from: a.value, to: b.value });
      rm.addEventListener('click', () => row.remove());
      list.append(row);
    };
    t.windows.forEach(renderWin);
    addWin.addEventListener('click', () => renderWin({ days: [1, 2, 3, 4, 5], from: '08:00', to: '20:00' }));
    const regen = el('input', { type: 'checkbox', id: 'tRegen' });
    const tz = this.server ? ` (${this.server.timeZone})` : '';
    formDialog({
      title: token ? `Token ${token.name}` : 'New API token',
      wide: true,
      rows: [...field('Name', name), el('span'), el('label', { className: 'chk' }, enabled, 'enabled'),
        ...field('Valid from', from), ...field('Valid until', until),
        el('label', { textContent: `Usage times${tz}` }), el('div', {}, list, addWin,
          el('p', { className: 'l', textContent: 'No time window = any time. A window whose end is before its start runs over midnight.' })),
        ...(token ? [el('span'), el('label', { className: 'chk' }, regen, 'issue a new token (the old one stops working)')] : [])],
      onOk: async () => {
        const body = {
          name: name.value.trim(), enabled: enabled.checked, validFrom: localToIso(from.value), validUntil: localToIso(until.value),
          windows: [...list.querySelectorAll('.twin')].map((r) => r.read()),
        };
        if (token) {
          if (regen.checked) body.regenerate = true;
          await Api.put(`/api/tokens/${encodeURIComponent(token.id)}`, body);
        } else {
          await Api.post('/api/tokens', body);
        }
        Toast.show(`Token ${body.name} saved.`);
        await this.load();
      },
    });
  }

  async remove(t) {
    if (!confirm(`Delete token ${t.name}? Callers using it get "unknown token".`)) return;
    try {
      await Api.del(`/api/tokens/${encodeURIComponent(t.id)}`);
      Toast.show(`Token ${t.name} deleted.`);
      await this.load();
    } catch (e) {
      Toast.show(e.message, 'err', 7000);
    }
  }
}

/** Backup download (GET /api/backup, attachment) and restore from a file: preview first, then replace everything. */
class BackupCard {
  constructor(shell) {
    this.shell = shell;
    $('bkDownload').addEventListener('click', () => { location.href = '/api/backup'; });
    $('bkRestore').addEventListener('click', () => $('bkFile').click());
    $('bkFile').addEventListener('change', () => this.#restore($('bkFile').files[0]));
  }

  async #restore(file) {
    $('bkFile').value = '';
    if (!file) return;
    let backup;
    try {
      backup = JSON.parse(await file.text());
    } catch {
      Toast.show(`${file.name} is not a JSON file.`, 'err', 7000);
      return;
    }
    let p;
    try {
      p = await Api.post('/api/backup/preview', { backup });
    } catch (e) {
      Toast.show(`${file.name}: ${e.message}`, 'err', 10000);
      return;
    }
    const line = (k, v) => [el('label', { textContent: k }), el('span', { textContent: v })];
    formDialog({
      title: 'Restore backup',
      okText: 'Restore everything',
      rows: [
        ...line('File', file.name),
        ...line('Written', `${p.createdAt ? new Date(p.createdAt).toLocaleString() : '?'}${p.createdBy ? ` by ${p.createdBy}` : ''}${p.app ? ` (SSA² ${p.app.version})` : ''}`),
        ...line('Configuration', `${p.devices} devices, ${p.flexRadios} FlexRadios, ${p.buttons} buttons, ${p.groups} groups`),
        ...line('Users', p.users.map((u) => `${u.name} (${u.role})`).join(', ')),
        ...line('API tokens', String(p.tokens)),
        ...line('Snapshots', p.snapshots.join(', ') || 'none'),
        el('span'), el('p', { className: 'l warn', textContent: 'Replaces the configuration, all users, tokens and snapshots. Everybody is logged out; log in with a user from the backup.' }),
      ],
      onOk: async () => {
        await Api.post('/api/backup/restore', { backup });
        Toast.show('Backup restored. Please log in again.', 'ok', 8000);
        setTimeout(() => this.shell.start(), 0);
      },
    });
  }
}

/** Update card in Settings + the header notice for every user. */
class UpdateCard {
  constructor(shell, live) {
    this.shell = shell;
    this.live = live;
    this.state = null;
    live.on('update', (s) => { this.state = s; this.render(); });
    live.on('config', () => this.render());
    $('updCheck').addEventListener('change', () => this.#toggle($('updCheck').checked));
    $('updNow').addEventListener('click', () => this.#now());
  }

  render() {
    const s = this.state;
    const badge = $('updBadge');
    badge.hidden = !(s && s.newer);
    if (s && s.newer) {
      badge.textContent = `Version ${s.latest} available`;
      badge.href = s.url || 'https://github.com/dm5xx/superstationautomation2/releases';
    }
    const cfg = this.live.config;
    $('updCheck').checked = Boolean(cfg && cfg.settings && cfg.settings.updateCheck);
    if (!s) return;
    $('updCheck').disabled = !s.available;
    $('updNow').disabled = !s.available;
    const parts = [`Installed: ${s.current}.`];
    if (!s.available) parts.push('This build has no update source.');
    else if (!s.enabled) parts.push('Daily check is off.');
    if (s.latest) parts.push(`Latest release: ${s.latest}${s.newer ? ' (newer)' : ''}.`);
    else if (s.checkedAt && !s.error) parts.push('No release published yet.');
    if (s.checkedAt) parts.push(`Checked ${new Date(s.checkedAt).toLocaleString()}.`);
    if (s.error) parts.push(s.error);
    $('updState').textContent = parts.join(' ');
    $('updState').className = `l ${s.error ? 'warn' : ''}`;
  }

  async #toggle(on) {
    try {
      await mutateConfig(this.live, (c) => { c.settings = { ...(c.settings || {}), updateCheck: on }; });
      Toast.show(on ? 'Daily update check on.' : 'Daily update check off.');
    } catch (e) {
      Toast.show(e.message, 'err', 7000);
      this.render();
    }
  }

  async #now() {
    $('updNow').disabled = true;
    try {
      this.state = await Api.post('/api/update/check');
      this.render();
    } catch (e) {
      Toast.show(e.message, 'err');
    } finally {
      $('updNow').disabled = false;
    }
  }
}

/** Network card (admin): LAN access and port, stored in config.settings.network, used at the next start. */
class NetworkCard {
  constructor(live) {
    this.live = live;
    this.state = null;
    $('netSave').addEventListener('click', () => this.#save());
    live.on('config', () => { if (this.state) this.load(); });
  }

  async load() {
    try {
      this.state = await Api.get('/api/network');
      this.render();
    } catch (e) {
      $('netState').textContent = e.message;
    }
  }

  render() {
    const s = this.state;
    $('netLan').checked = s.lan;
    $('netPort').value = s.port;
    $('netLan').disabled = s.fixed.host;
    $('netPort').disabled = s.fixed.port;
    const where = s.active.host === '0.0.0.0' ? 'all network interfaces (LAN)' : s.active.host === '127.0.0.1' ? 'this computer only' : s.active.host;
    const parts = [`In use: port ${s.active.port}, ${where}.`];
    if (s.fixed.host || s.fixed.port) parts.push('Set by the environment (SSA_HOST / PORT, e.g. Docker): change it there.');
    if (s.restartNeeded) parts.push('Saved; restart SSA² to apply.');
    $('netState').textContent = parts.join(' ');
    $('netState').className = `l ${s.restartNeeded ? 'warn' : ''}`;
  }

  async #save() {
    const port = Number($('netPort').value);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      Toast.show('Port must be a number from 1 to 65535.', 'err');
      return;
    }
    try {
      const lan = $('netLan').checked;
      await mutateConfig(this.live, (c) => { c.settings = { ...(c.settings || {}), network: { lan, port } }; });
      await this.load();
      Toast.show(this.state.restartNeeded ? 'Saved. Restart SSA² to apply.' : 'Saved.');
    } catch (e) {
      Toast.show(e.message, 'err', 7000);
    }
  }
}

/**
 * Settings > Simulator (phase 8): state of the built-in simulator, link to its page, "Load demo setup" for an empty
 * station; offerDemo() asks right after the first admin was created.
 */
class SimulatorCard {
  constructor(shell, live) {
    this.shell = shell;
    this.live = live;
    live.on('simulator', () => this.render());
    live.on('config', () => this.render());
    $('simDemo').addEventListener('click', () => this.#loadDemo());
  }

  get empty() {
    const c = this.live.config;
    return Boolean(c) && ['devices', 'flexRadios', 'buttons', 'groups'].every((k) => !c[k].length);
  }

  render() {
    const s = this.live.simulator;
    const text = !s || s.status === 'off'
      ? 'Not running: no simulated device or radio is configured.'
      : s.status === 'starting' ? 'Starting…'
        : s.status === 'running' ? `Running: ${s.devices} simulated device(s), ${s.radios} simulated radio(s).`
          : `Error: ${s.error}`;
    $('simState').textContent = text;
    $('simState').className = `l ${s && s.status === 'error' ? 'warn' : ''}`;
    const page = $('simPage');
    page.hidden = !(s && s.status === 'running' && s.controlUrl);
    if (!page.hidden) {
      page.href = s.controlUrl;
      page.title = 'Opens on the computer that runs SSA² (127.0.0.1)';
    }
    $('simDemo').disabled = !this.empty;
    $('simDemo').title = this.empty ? 'Fill the empty station with a demo setup on the simulator' : 'Only for an empty station (no devices, radios, buttons or groups)';
  }

  offerDemo() {
    formDialog({
      title: 'Start with a demo setup?',
      okText: 'Load demo setup',
      cancelText: 'Start empty',
      rows: [el('p', {
        className: 'l full',
        textContent: 'The demo adds three simulated relay boards, a simulated FlexRadio, buttons for 20 m, 40 m and an amplifier, '
          + 'and two frequency rules. Everything runs in the built-in simulator on this computer, so nothing real is switched. '
          + 'You can change or delete all of it later, or load it from Settings > Simulator.',
      })],
      onOk: () => this.#loadDemo(),
    });
  }

  async #loadDemo() {
    try {
      await Api.post('/api/simulator/demo');
      await this.live.loadConfig();
      Toast.show('Demo setup loaded. The simulated devices come online in a few seconds.');
      location.hash = 'dashboard';
    } catch (e) {
      Toast.show(e.message, 'err', 7000);
      throw e;
    }
  }
}
