'use strict';
// Phase 10, Settings: automatic backups, export / import (mapping dialog), clone, reset, config audit log.

const BACKUP_KIND_TEXT = {
  'pre-update': 'an update', 'pre-restore': 'a restore', 'pre-reset': 'a reset', 'pre-factory-reset': 'a factory reset',
  'pre-import': 'an import', 'pre-clone': 'a clone',
};
const banksText = (n) => `${n} bank${n === 1 ? '' : 's'}`;
const line2 = (k, v) => [el('label', { textContent: k }), el('span', { className: 'br', textContent: v })];

/** Confirmation of a full restore (file, automatic backup, clone pull): what comes in, then `apply()`. */
function confirmRestore({ title, source, p, okText = 'Restore everything', warn, apply }) {
  formDialog({
    title, okText,
    rows: [
      ...line2('From', source),
      ...line2('Written', `${p.createdAt ? new Date(p.createdAt).toLocaleString() : '?'}${p.createdBy ? ` by ${p.createdBy}` : ''}${p.app ? ` (SSA² ${p.app.version})` : ''}`),
      ...line2('Configuration', `${p.devices} devices, ${p.flexRadios} FlexRadios, ${p.loggers} loggers, ${p.buttons} buttons, ${p.groups} groups`),
      ...line2('Users', Array.isArray(p.users) ? p.users.map((u) => `${u.name} (${u.role})`).join(', ') : String(p.users)),
      ...line2('Snapshots', p.snapshots.join(', ') || 'none'),
      el('span'), el('p', {
        className: 'l warn',
        textContent: warn || 'Replaces the configuration, all users and snapshots. The current state is saved as an automatic backup first. Everybody is logged out; log in with a user from the backup.',
      }),
    ],
    onOk: apply,
  });
}

/** Reloads the backup list and the audit log after a change that adds to them. */
function refreshDataCards(shell) {
  if (shell.can('backup.manage')) shell.backupList.load();
  if (shell.can('audit.read')) shell.auditCard.load();
}

/** Settings > Backup: list of the automatic backups in data/backups (download, restore, delete). */
class BackupList {
  constructor(shell) {
    this.shell = shell;
  }

  async load() {
    let list;
    try {
      ({ backups: list } = await Api.get('/api/backups'));
    } catch (e) {
      Toast.show(e.message, 'err');
      return;
    }
    $('bkEmpty').hidden = list.length > 0;
    $('bkTable').hidden = list.length === 0;
    $('bkRows').replaceChildren(...list.map((b) => {
      const btn = (text, cls, fn) => {
        const x = el('button', { className: `x ${cls}`, textContent: text });
        x.addEventListener('click', fn);
        return x;
      };
      const row = el('tr', {},
        el('td', { className: 'w1', textContent: new Date(b.createdAt).toLocaleString() }),
        el('td', { textContent: `${BACKUP_KIND_TEXT[b.kind] || b.kind}${b.kind === 'pre-update' && b.label ? ` (${b.label.replace('-', ' → ')})` : ''}` }),
        el('td', { className: 'pv br', textContent: b.name }),
        el('td', { className: 'w1' }, btn('Download', '', () => { location.href = `/api/backups/${encodeURIComponent(b.name)}`; })),
        el('td', { className: 'w1' }, btn('Restore', '', () => this.#restore(b))),
        el('td', { className: 'w1' }, btn('Delete', 'd', () => this.#remove(b))));
      row.dataset.backup = b.name;
      return row;
    }));
  }

  async #restore(b) {
    let p;
    try {
      p = await Api.post(`/api/backups/${encodeURIComponent(b.name)}/preview`);
    } catch (e) {
      Toast.show(`${b.name}: ${e.message}`, 'err', 10000);
      return;
    }
    confirmRestore({
      title: 'Restore automatic backup', source: `${b.name} (saved before ${BACKUP_KIND_TEXT[b.kind] || b.kind})`, p,
      apply: async () => {
        await Api.post(`/api/backups/${encodeURIComponent(b.name)}/restore`);
        Toast.show('Backup restored. Please log in again.', 'ok', 8000);
        setTimeout(() => this.shell.start(), 0);
      },
    });
  }

  #remove(b) {
    formDialog({
      title: 'Delete backup', okText: 'Delete',
      rows: [el('span'), el('p', { className: 'l', textContent: `Delete ${b.name}? It cannot be restored afterwards.` })],
      onOk: async () => {
        await Api.del(`/api/backups/${encodeURIComponent(b.name)}`);
        Toast.show('Backup deleted.');
        await this.load();
      },
    });
  }
}

/** Settings > Export and import: export buttons and the import dialog (mapping, same names, mode). */
class TransferCard {
  constructor(shell) {
    this.shell = shell;
    $('xpSetup').addEventListener('click', () => { location.href = '/api/export/setup'; });
    $('xpDevices').addEventListener('click', () => { location.href = '/api/export/devices'; });
    $('xpImport').addEventListener('click', () => $('xpFile').click());
    $('xpFile').addEventListener('change', () => this.#pick($('xpFile').files[0]));
  }

  async #pick(f) {
    $('xpFile').value = '';
    if (!f) return;
    let file;
    try {
      file = JSON.parse(await f.text());
    } catch {
      Toast.show(`${f.name} is not a JSON file.`, 'err', 7000);
      return;
    }
    await this.open(file, f.name, 'merge');
  }

  async open(file, fileName, mode) {
    let p;
    try {
      p = await Api.post('/api/import/preview', { file, mode });
    } catch (e) {
      Toast.show(`${fileName}: ${e.message}`, 'err', 10000);
      return;
    }
    const rows = [
      ...line2('File', fileName),
      ...line2('Contains', `${p.kindText}, written ${p.createdBy === 'AI assistant' ? 'just now' : p.createdAt ? new Date(p.createdAt).toLocaleString() : '?'}${p.createdBy ? ` by ${p.createdBy}` : ''}${p.app ? ` (SSA² ${p.app.version})` : ''}`),
      ...line2('Items', p.items.join(', ') || 'none'),
    ];
    let dlg = null;
    if (p.kind === 'setup') {
      const sel = el('select', { id: 'impMode' }, opt('merge', 'Add to my chains', mode === 'merge'), opt('replace', 'Replace all my chains and groups', mode === 'replace'));
      sel.addEventListener('change', () => { dlg.close(); this.open(file, fileName, sel.value); });
      rows.push(el('label', { textContent: 'How', htmlFor: 'impMode' }), sel);
    }
    const devSel = new Map();
    if (p.refs.devices.length) rows.push(el('h3', { className: 'full', textContent: 'Which of your devices should it use?' }));
    for (const ref of p.refs.devices) {
      const s = el('select', { className: 'impdev' }, opt('', '– choose –', !ref.suggestion),
        ...p.targets.devices.map((d) => opt(d.id, `${d.name} (${banksText(d.banks)})${d.banks < ref.needBanks ? ' – too few banks' : ''}`, d.id === ref.suggestion, d.banks < ref.needBanks)));
      s.dataset.ref = ref.id;
      devSel.set(ref.id, s);
      rows.push(el('label', { textContent: `${ref.name} (needs ${banksText(ref.needBanks)})` }), s);
    }
    const radioSel = new Map();
    if (p.refs.radios.length) rows.push(el('h3', { className: 'full', textContent: 'Which of your Flex radios should it use?' }));
    for (const ref of p.refs.radios) {
      const s = el('select', { className: 'impradio' }, opt('', '– choose –', !ref.suggestion),
        ...p.targets.radios.map((r) => opt(r.id, r.name, r.id === ref.suggestion)));
      radioSel.set(ref.id, s);
      rows.push(el('label', { textContent: ref.name }), s);
    }
    const decide = new Map();
    if (p.conflicts.length) rows.push(el('h3', { className: 'full', textContent: 'These names exist already' }));
    for (const c of p.conflicts) {
      const s = el('select', { className: 'impconf' },
        opt('rename', `Keep mine, add the new one as a copy`, true), opt('replace', `Replace mine with the one from the file`));
      s.dataset.key = c.key;
      decide.set(c.key, s);
      rows.push(el('label', { textContent: `${c.type[0].toUpperCase()}${c.type.slice(1)} "${c.name}"` }), s);
    }
    let net = null;
    if (p.kind === 'devices' && p.network) {
      net = el('input', { type: 'checkbox', id: 'impNet' });
      rows.push(el('span'), el('label', { className: 'chk' }, net,
        ` Also take the network setting (${p.network.lan ? 'LAN access' : 'this computer only'}, port ${p.network.port}; applies after a restart)`));
    }
    if (p.addresses && p.addresses.length) {
      rows.push(el('h3', { className: 'full warn', textContent: 'Calls addresses that your station has not used so far' }),
        el('ul', { className: 'full l warn', id: 'impAddresses' }, ...p.addresses.map((a) => el('li', { textContent: a }))));
    }
    if (p.kind === 'dashboard') rows.push(...this.#whatItDoes(p, devSel, radioSel), ...this.#ifReplaced(p, decide));
    if (p.dropped.length) {
      rows.push(el('h3', { className: 'full warn', textContent: 'Will be left out' }),
        el('ul', { className: 'full l warn' }, ...p.dropped.map((d) => el('li', { textContent: d }))));
    }
    rows.push(el('span'), el('p', {
      className: 'l', textContent: `Your current state is saved as an automatic backup first.${p.kind === 'setup' && mode === 'replace' ? ' All your buttons and groups are replaced.' : ''}`,
    }));
    dlg = formDialog({
      title: `Import ${p.kindText}`, okText: 'Import', wide: true, rows,
      onOk: async () => {
        const map = (m) => Object.fromEntries([...m].map(([k, s]) => [k, s.value]));
        const res = await Api.post('/api/import', {
          file, mode, mapping: { devices: map(devSel), radios: map(radioSel) }, decisions: map(decide), network: Boolean(net && net.checked),
        });
        const parts = [res.added.length ? `${res.added.length} added` : '', res.replaced.length ? `${res.replaced.length} replaced` : ''].filter(Boolean);
        Toast.show(`Imported: ${parts.join(', ') || 'nothing changed'}.`, 'ok', 6000);
        if (res.dropped.length) Toast.show(res.dropped.join(' '), 'warn', 8000);
        if (p.kind === 'snapshot' && this.shell.snapshotView) this.shell.snapshotView.load(); // reload only: the tab stays hidden
        refreshDataCards(this.shell);
      },
    });
    dlg.classList.add('import');
  }

  /** Every chain and rule of a dashboard file in plain words, with the devices chosen in the dialog and the names of their relays. */
  #whatItDoes(p, devSel, radioSel) {
    const live = this.shell.live;
    const here = (sel) => (id) => (sel.get(id) && sel.get(id).value) || id;
    const names = stationNames(live, here(devSel), here(radioSel));
    const device = names.device;
    names.device = (id) => (devSel.get(id) && !devSel.get(id).value ? `${id} (not chosen yet)` : device(id));
    const title = (id) => (p.buttons.find((b) => b.id === id) || p.refButtons.find((b) => b.id === id) || live.config.buttons.find((b) => b.id === id) || { title: id }).title;
    const step = (s, path) => {
      const named = s.type === 'dc3' && ['bank', 'off'].includes(s.action) ? StepText.describe(s, names) : '';
      return [`${path}. ${StepText.summarize(s, names)}${named ? ` [${named}]` : ''}`,
        ...(s.type === 'sub' ? s.checks.map((c, i) => `${path}.${i + 1} ${StepText.summarizeCheck(c, names)}`) : [])];
    };
    const rule = (r) => {
      const who = r.radioIds ? ` (${r.radioIds.map((id) => (r.source === 'flex' ? names.radio(id) : (live.config.loggers.find((l) => l.id === id) || { name: id }).name)).join(', ')})` : '';
      return `${r.name}: ${fmtMHz(r.minHz)} – ${fmtMHz(r.maxHz)} MHz${who} presses "${title(r.onButtonId)}"${r.offButtonId ? `, "${title(r.offButtonId)}" when leaving` : ''}`;
    };
    const box = el('div', { className: 'full', id: 'impDetails' }, ...p.buttons.map((b) => el('details', {}, el('summary', { textContent: b.title }), el('ul', { className: 'l' }))));
    const draw = () => {
      for (const s of devSel.values()) if (s.value) DeviceLabels.get(s.value, draw);
      p.buttons.forEach((b, i) => {
        const lines = [...b.steps.flatMap((s, j) => step(s, String(j + 1))), ...b.errorSteps.flatMap((s, j) => step(s, `E${j + 1}`))];
        box.children[i].querySelector('ul').replaceChildren(...lines.map((x) => el('li', { textContent: x })));
      });
    };
    for (const s of [...devSel.values(), ...radioSel.values()]) s.addEventListener('change', draw);
    draw();
    const rows = [el('h3', { className: 'full', textContent: 'What the buttons do: read it before you import' }), box];
    if (p.rules.length) {
      rows.push(el('h3', { className: 'full', textContent: 'Rules' }), el('ul', { className: 'full l', id: 'impRules' }, ...p.rules.map((r) => el('li', { textContent: rule(r) }))),
        el('span'), el('p', { className: 'l', textContent: 'New and changed rules arrive switched off. Switch them on in the Listener tab when you have checked them.' }));
    }
    return rows;
  }

  /** What replacing the dashboard of the same name changes; shown when that is chosen. */
  #ifReplaced(p, decide) {
    const sel = [...decide.values()][0];
    if (!sel || !p.ifReplaced.length) return [];
    const box = el('div', { className: 'full', id: 'impReplaced' }, el('h3', { className: 'warn', textContent: 'Because you replace yours' }),
      el('ul', { className: 'l warn' }, ...p.ifReplaced.map((x) => el('li', { textContent: x }))));
    const show = () => { box.hidden = sel.value !== 'replace'; };
    sel.addEventListener('change', show);
    show();
    return [box];
  }
}

/** Settings > Clone: pull from / push to another SSA² with name and password of an admin there. */
class CloneCard {
  constructor(shell) {
    this.shell = shell;
    $('clPull').addEventListener('click', () => this.#pull());
    $('clPush').addEventListener('click', () => this.#push());
  }

  #target() {
    return { url: $('clUrl').value.trim(), name: $('clName').value.trim(), password: $('clPass').value };
  }

  async #pull() {
    const t = this.#target();
    let p;
    try {
      p = await Api.post('/api/clone/pull', t);
    } catch (e) {
      Toast.show(e.message, 'err', 10000);
      return;
    }
    confirmRestore({
      title: 'Pull the whole station', source: p.from, p, okText: 'Replace this station',
      warn: 'This station is replaced by the other one (configuration, users, snapshots). Your network setting stays. The current state is saved as an automatic backup first. Everybody here is logged out; log in with a user of the other SSA².',
      apply: async () => {
        await Api.post('/api/clone/pull', { ...t, apply: true });
        Toast.show('Station cloned. Please log in again.', 'ok', 8000);
        setTimeout(() => this.shell.start(), 0);
      },
    });
  }

  async #push() {
    const t = this.#target();
    let p;
    try {
      p = await Api.post('/api/clone/push', t);
    } catch (e) {
      Toast.show(e.message, 'err', 10000);
      return;
    }
    const sum = (s) => `${s.devices} devices, ${s.flexRadios} FlexRadios, ${s.loggers ?? 0} loggers, ${s.buttons} buttons, ${s.groups} groups, ${Array.isArray(s.users) ? s.users.length : s.users} users, ${s.snapshots.length} snapshots`;
    formDialog({
      title: 'Push the whole station', okText: 'Replace the other station',
      rows: [
        ...line2('To', `${p.to} (SSA² ${p.remote.app ? p.remote.app.version : '?'})`),
        ...line2('It has now', sum(p.remote.station)),
        ...line2('It gets', sum(p.local)),
        el('span'), el('p', { className: 'l warn', textContent: 'The other SSA² is replaced by this one. It keeps its network setting and saves a backup first. Everybody there is logged out.' }),
      ],
      onOk: async () => {
        await Api.post('/api/clone/push', { ...t, apply: true });
        Toast.show(`Station pushed to ${p.to}.`, 'ok', 6000);
        refreshDataCards(this.shell);
      },
    });
  }
}

/** Settings > Reset: chains, devices + network, factory reset (typed confirmation). */
class ResetCard {
  constructor(shell) {
    this.shell = shell;
    $('rsChains').addEventListener('click', () => this.#ask('chains', 'Reset all chains',
      'Deletes every button, group and Flex frequency rule, and the offline/online chains of the devices. Devices, users and snapshots stay.'));
    $('rsDevices').addEventListener('click', () => this.#ask('devices', 'Reset devices + network',
      'Deletes every device and Flex radio and the network setting. Because chains, groups and snapshots need the devices, they are deleted too. Users stay.'));
    $('rsFactory').addEventListener('click', () => this.#ask('factory', 'Factory reset',
      'Deletes EVERYTHING: configuration, all users, the remote access and snapshots. Afterwards SSA² starts like new and asks for a first admin. The log and the automatic backups stay.', true));
  }

  #ask(area, title, text, typed = false) {
    const input = typed ? el('input', { id: 'rsConfirm', autocomplete: 'off', placeholder: 'RESET' }) : null;
    formDialog({
      title, okText: title,
      rows: [
        el('span'), el('p', { className: 'l warn', textContent: text }),
        el('span'), el('p', { className: 'l', textContent: 'A backup of the current state is saved first (Settings > Backup > Automatic backups).' }),
        ...(typed ? [el('label', { htmlFor: 'rsConfirm', textContent: 'Type RESET' }), input] : []),
      ],
      onOk: async () => {
        if (typed && input.value.trim() !== 'RESET') throw new Error('Type RESET to confirm.');
        const res = await Api.post('/api/reset', { area, confirm: true });
        Toast.show(`${title} done. Backup: ${res.backup}`, 'ok', 8000);
        if (area === 'factory') setTimeout(() => this.shell.start(), 0);
        else refreshDataCards(this.shell);
      },
    });
  }
}

/** Settings > Audit log (admin): one month at a time, newest first. */
class AuditCard {
  constructor() {
    $('auMonth').addEventListener('change', () => this.#show($('auMonth').value).catch((e) => Toast.show(e.message, 'err', 6000)));
    $('auRefresh').addEventListener('click', () => this.load());
  }

  async load() {
    try {
      const { months } = await Api.get('/api/audit');
      const keep = months.includes($('auMonth').value) ? $('auMonth').value : months[0];
      $('auMonth').replaceChildren(...months.map((m) => opt(m, m, m === keep)));
      $('auEmpty').hidden = months.length > 0;
      if (keep) await this.#show(keep);
      else $('auRows').replaceChildren();
    } catch (e) {
      Toast.show(e.message, 'err');
    }
  }

  async #show(month) {
    const { entries } = await Api.get(`/api/audit/${month}`);
    $('auRows').replaceChildren(...[...entries].reverse().map((e) => el('tr', {},
      el('td', { className: 'w1', textContent: new Date(e.t).toLocaleString() }),
      el('td', { className: 'l', textContent: e.user || '' }),
      el('td', { textContent: e.action }),
      el('td', { className: 'br' }, el('div', { textContent: e.text }),
        e.lines && e.lines.length > 1 ? el('ul', { className: 'l aulines' }, ...e.lines.map((x) => el('li', { textContent: x }))) : null))));
  }
}
