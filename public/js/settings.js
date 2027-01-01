'use strict';
// Settings (admin): devices, dashboards with their groups and the button list. Every change is written at once (PUT /api/config with
// the revision it was read with); the button editor lives in editor.js.

/** Readable form of a validation path: steps[2].checks[0].url -> "step 3 › check 1 › url". */
function humanPath(path) {
  return path.replace(/^buttons\[\d+\]\.?|^button\.?/, '')
    .replace(/errorSteps\[(\d+)\]/g, (_, i) => `error step ${Number(i) + 1}`)
    .replace(/steps\[(\d+)\]/g, (_, i) => `step ${Number(i) + 1}`)
    .replace(/checks\[(\d+)\]/g, (_, i) => `check ${Number(i) + 1}`)
    .replace(/conditions\[(\d+)\]/g, (_, i) => `condition ${Number(i) + 1}`)
    .replace(/\./g, ' › ') || 'button';
}

/**
 * Applies `fn` to a copy of the config and saves it. Writes are serialized, so quick edits in a row each build on
 * the previous result. 409 = changed elsewhere: reload, ask to repeat.
 */
let configWrites = Promise.resolve();
function mutateConfig(live, fn) {
  const job = configWrites.then(() => applyConfig(live, fn));
  configWrites = job.catch(() => {});
  return job;
}

async function applyConfig(live, fn) {
  const next = clone(live.config);
  fn(next);
  try {
    await live.saveConfig(next);
  } catch (e) {
    if (e.status === 409) {
      await live.loadConfig();
      throw new Error('The configuration was changed elsewhere and has been reloaded. Please repeat the change.');
    }
    throw e;
  }
}

/**
 * Puts a dialog result into `list` by id (user decision 2026-12-16, several admins at once): `original` is the
 * item as the dialog opened it, null for a new one. Refused (the dialog stays open) when that item was changed or
 * deleted by someone else meanwhile, or when a new id was taken meanwhile. Fields in `keep` are taken from the
 * current item and not compared (e.g. the Overview place, the switches of a radio on the Listener tab).
 */
function putItem(list, item, original, { what = 'item', keep = [] } = {}) {
  const i = list.findIndex((x) => x.id === (original ? original.id : item.id));
  if (!original) {
    if (i >= 0) throw new Error(`Someone else has just added a ${what} with the id "${item.id}". Close this dialog and open it again.`);
    list.push(item);
    return;
  }
  if (i < 0) throw new Error(`This ${what} was deleted by someone else meanwhile.`);
  const strip = (x) => JSON.stringify(Object.fromEntries(Object.entries(x).filter(([k]) => !keep.includes(k))));
  if (strip(list[i]) !== strip(original)) {
    throw new Error(`This ${what} was changed by someone else meanwhile. Close this dialog and open it again to see the change.`);
  }
  const kept = Object.fromEntries(keep.filter((k) => k in list[i]).map((k) => [k, list[i][k]]));
  list[i] = { ...item, ...kept };
}

/** Modal form dialog; onOk throws to keep it open with the message shown. */
function formDialog({ title, rows, okText = 'Save', cancelText = 'Cancel', onOk, wide = false }) {
  const msg = el('div', { className: 'msg err' });
  const cancel = el('button', { className: 'x', type: 'button', textContent: cancelText });
  const ok = el('button', { className: 'x p', textContent: okText });
  const form = el('form', {}, el('h2', { textContent: title }), el('div', { className: 'form' }, ...rows), msg,
    el('div', { className: 'row' }, ok, cancel));
  const dlg = el('dialog', { className: wide ? 'wide' : '' }, form);
  document.body.append(dlg);
  cancel.addEventListener('click', () => dlg.close());
  dlg.addEventListener('close', () => dlg.remove());
  let busy = false; // double click / double Enter must not run onOk twice (import, reset, clone, restore ...)
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    busy = true;
    ok.disabled = true;
    msg.textContent = '';
    try {
      await onOk();
      dlg.close();
    } catch (err) {
      msg.textContent = err.message;
    } finally {
      busy = false;
      ok.disabled = false;
    }
  });
  dlg.showModal();
  return dlg;
}

const usesDevice = (b, id) => JSON.stringify([b.steps, b.errorSteps]).includes(`"deviceId":${JSON.stringify(id)}`);

class DevicesCard {
  constructor(live) {
    this.live = live;
    $('devAdd').addEventListener('click', () => this.add());
    live.on('devices', () => this.render());
    live.on('config', () => this.render());
  }

  render() {
    const cfg = this.live.config;
    if (!cfg) return;
    $('devEmpty').hidden = cfg.devices.length > 0;
    patchChildren($('devRows'), cfg.devices.map((d) => {
      const link = this.live.linkState(d.id);
      const tx = this.live.tx[d.id] || 'idle';
      const state = el('span', { className: `b ${link.cls}`, textContent: link.text, title: link.title });
      const edit = el('button', { className: 'x', textContent: 'Edit' });
      edit.addEventListener('click', () => this.edit(d));
      const del = el('button', { className: 'x d', textContent: 'Delete' });
      del.addEventListener('click', () => this.remove(d));
      const real = d.simulated ? el('button', { className: 'x mini mkreal', textContent: 'Make real', title: 'Replace the simulated device by the real one (address only, everything else stays)' }) : null;
      if (real) real.addEventListener('click', () => MakeReal.open(this.live, 'device', d));
      const row = el('tr', {}, el('td', {}, d.name, ' ', simTag(d), real ? ' ' : null, real), el('td', { className: 'pv', textContent: d.id }),
        el('td', { className: 'br', textContent: `${d.host}:${d.port}` }), el('td', { textContent: d.transport.toUpperCase() }),
        el('td', { textContent: String(d.banks) }),
        el('td', { textContent: this.live.txSourceText(d) }),
        el('td', {}, state, this.live.hasTx(d.id) ? el('span', { className: `ptt ${tx}`, title: `TX: ${tx}` }) : null),
        el('td', { className: 'w1' }, edit), el('td', { className: 'w1' }, del));
      row.dataset.device = d.id;
      return row;
    }), this.live.revision);
  }

  /** New device: the wizard (phase 12); `preset` {name, host, port, banks} or {kind: 'ag', name, host, port, agPort} from "Find devices". */
  add(preset = null) {
    return DeviceWizard.open(this.live, this, preset);
  }

  /**
   * Stores a new (`original` null) or changed device; refused when someone else changed it meanwhile. The Overview
   * place is kept (it may have moved meanwhile).
   */
  async save(d, original = null) {
    await mutateConfig(this.live, (c) => putItem(c.devices, d, original, { what: 'device', keep: ['pos'] }));
    Toast.show(`${d.name} saved.`);
  }

  /** Plain form; `preset` (new device only): values from "Find devices" or the wizard. */
  edit(device, preset = null) {
    const cfg = this.live.config;
    const d = device ? clone(device) : {
      id: '', name: '', kind: 'dc3', host: '', port: 80, transport: 'ws', banks: 1, txSource: 'none', holdMs: 0, simulated: false,
      heartbeatMs: 5000, failLimit: 3, offlineAfterMs: 30000, offlineButtonId: null, onlineButtonId: null, pos: null, ...(preset || {}),
    };
    const name = el('input', { id: 'dName', value: d.name, required: true, maxLength: 60 });
    const id = el('input', { id: 'dId', value: d.id, readOnly: true, className: 'pv' });
    const newId = () => { id.value = idFrom(name.value, cfg.devices.map((x) => x.id), 'device'); };
    if (!device) name.addEventListener('input', newId);
    if (!device && d.name) newId();
    const host = el('input', { id: 'dHost', value: d.host, required: true, placeholder: 'IP address or host name' });
    const port = el('input', { id: 'dPort', type: 'number', min: 1, max: 65535, value: d.port, required: true });
    const ag = d.kind === 'ag';
    const agPort = el('select', { id: 'dAgPort' }, opt(1, 'Port A', d.agPort === 1), opt(2, 'Port B', d.agPort === 2));
    const transport = ag ? null : el('select', { id: 'dTransport' }, opt('ws', 'WebSocket (status pushed)', d.transport === 'ws'), opt('http', 'HTTP (polled)', d.transport === 'http'));
    const banks = el('input', { id: 'dBanks', type: 'number', min: 1, max: 64, value: d.banks, required: true });
    const txSource = el('select', { id: 'dTx' }, opt('none', 'none (no PTT wired)', d.txSource === 'none'), opt('ptt', ag ? 'PTT of the Antenna Genius' : 'PTT of the device', d.txSource === 'ptt'));
    const hold = el('input', { id: 'dHold', type: 'number', min: 0, max: 60000, value: d.holdMs, required: true });
    const sim = el('input', { id: 'dSim', type: 'checkbox', checked: d.simulated });
    const beat = el('input', { id: 'dBeat', type: 'number', min: 1000, max: 60000, step: 500, value: d.heartbeatMs, required: true });
    const fails = el('input', { id: 'dFails', type: 'number', min: 1, max: 10, value: d.failLimit, required: true });
    const chainSelect = (sid, current) => el('select', { id: sid }, opt('', '(none)', !current),
      ...cfg.buttons.map((b) => opt(b.id, Dashboards.buttonLabel(cfg, b), b.id === current)));
    const offChain = chainSelect('dOffChain', d.offlineButtonId);
    const offAfter = el('input', { id: 'dOffAfter', type: 'number', min: 0, max: 3600, value: Math.round(d.offlineAfterMs / 1000), required: true });
    const onChain = chainSelect('dOnChain', d.onlineButtonId);
    const real = { host: d.simulated ? '' : d.host, port: d.simulated ? 80 : d.port };
    // simulated: SSA² runs the device in the built-in simulator on 127.0.0.1 with a port of its own
    const applySim = async () => {
      host.readOnly = sim.checked;
      port.readOnly = sim.checked;
      banks.max = sim.checked ? 16 : 64;
      if (sim.checked) {
        host.value = '127.0.0.1';
        port.value = d.simulated ? d.port : (await Api.get('/api/simulator')).nextPort;
      } else {
        host.value = real.host;
        port.value = real.port;
      }
    };
    sim.addEventListener('change', () => applySim().catch((e) => Toast.show(e.message, 'err')));
    if (!ag) applySim().catch(() => {});
    formDialog({
      title: device ? `Device ${device.name}` : 'New device',
      rows: [...field('Name', name), ...field('Id', id),
        ...(ag ? [] : field('Simulated', el('label', { className: 'chk' }, sim, ' Run this device in the built-in simulator (for trying things out, up to 16 banks)'), 'device.simulated')),
        ...field('Host', host, 'device.host'), ...field('Port', port),
        ...(ag ? field('Antenna Genius', agPort, 'device.agPort') : [...field('Transport', transport, 'device.transport'), ...field('Banks', banks, 'device.banks')]), ...(ag ? field('TX source', txSource, 'device.agTx') : field('TX source', txSource, 'device.txSource')), ...field('TX hold (ms)', hold, 'device.hold'),
        el('span'), el('p', { className: 'l', textContent: 'While the TX source shows TX (and during the hold time after it), switching on this device waits in the TX queue. A FlexRadio is added as TX source automatically when one of its frequency rules switches this device.' }),
        el('h3', { className: 'fsec', textContent: 'Connection watch' }), el('span'),
        ...field('Heartbeat (ms)', beat, 'device.heartbeat'), ...field('Misses until lost', fails),
        el('span'), el('p', { className: 'l', textContent: ag ? 'SSA² asks the Antenna Genius for its status every heartbeat. Without an answer it counts as offline, and SSA² connects again by itself.' : 'SSA² asks the device for its status every heartbeat. After this many missed answers in a row the WebSocket counts as lost; commands then go via HTTP (HTTP fallback). The device is offline only when HTTP does not answer either.' }),
        ...field('Offline chain', offChain, 'device.offlineChain'), ...field('Run after (s)', offAfter), ...field('Online chain', onChain),
        el('span'), el('p', { className: 'l', textContent: 'Optional. The offline chain runs once per outage when the device has been offline this long (for example: switch other devices to a safe state). It must not switch this device. The online chain runs when the device comes back, but only if the offline chain ran. Both obey the normal TX rules.' })],
      onOk: async () => {
        Object.assign(d, {
          id: id.value, name: name.value.trim(), host: host.value.trim(), port: port.valueAsNumber, transport: ag ? 'tcp' : transport.value, ...(ag ? { agPort: Number(agPort.value) } : {}),
          banks: banks.valueAsNumber, txSource: txSource.value, holdMs: hold.valueAsNumber, simulated: sim.checked,
          heartbeatMs: beat.valueAsNumber, failLimit: fails.valueAsNumber, offlineAfterMs: offAfter.valueAsNumber * 1000,
          offlineButtonId: offChain.value || null, onlineButtonId: onChain.value || null,
        });
        await this.save(d, device || null);
      },
    });
  }

  async remove(d) {
    const users = this.live.config.buttons.filter((b) => usesDevice(b, d.id)).map((b) => b.title);
    if (users.length) {
      Toast.show(`${d.name} is used by: ${users.join(', ')}. Change those buttons first.`, 'warn', 7000);
      return;
    }
    if (!confirm(`Delete device ${d.name}?`)) return;
    try {
      await mutateConfig(this.live, (c) => { c.devices = c.devices.filter((x) => x.id !== d.id); });
      Toast.show(`${d.name} deleted.`);
    } catch (e) {
      Toast.show(e.message, 'err', 7000);
    }
  }
}

/** Dashboards and the groups of the chosen one. `open(file, name, mode)`: the import dialog (TransferCard). */
class GroupsCard {
  constructor(live, importFile) {
    this.live = live;
    this.dash = null; // id of the dashboard shown in this card
    const choose = (id) => { this.dash = id; this.render(); };
    const now = () => Dashboards.pick(live.config, this.dash);
    $('dbSel').addEventListener('change', () => choose($('dbSel').value));
    $('dbAdd').addEventListener('click', () => DashboardDialogs.create(live, choose));
    $('dbCopy').addEventListener('click', () => DashboardDialogs.copy(live, now(), choose));
    $('dbRename').addEventListener('click', () => DashboardDialogs.rename(live, now()));
    $('dbDel').addEventListener('click', () => DashboardDialogs.remove(live, now()));
    $('dbExport').addEventListener('click', () => { location.href = `/api/export/dashboard?id=${encodeURIComponent(now().id)}`; });
    $('dbImport').addEventListener('click', importFile);
    $('grpAdd').addEventListener('click', () => this.#change((c) => {
      const name = `Group ${c.groups.filter((g) => g.dashboardId === Dashboards.pick(c, this.dash).id).length + 1}`;
      c.groups.push({ id: idFrom(name, c.groups.map((g) => g.id), 'group'), dashboardId: Dashboards.pick(c, this.dash).id, name, collapsed: false, buttonIds: [] });
    }));
    live.on('config', () => this.render());
  }

  /** Changes run one after another on the newest config (mutateConfig) and address items by id. */
  async #change(fn) {
    try {
      await mutateConfig(this.live, fn);
    } catch (e) {
      Toast.show(e.message, 'err', 7000);
      this.render();
    }
  }

  render() {
    const cfg = this.live.config;
    if (!cfg) return;
    const titles = new Map(cfg.buttons.map((b) => [b.id, b.title]));
    const groupOf = new Map(cfg.groups.flatMap((g) => g.buttonIds.map((id) => [id, Dashboards.groupLabel(cfg, g)])));
    const dash = Dashboards.pick(cfg, this.dash);
    const groups = cfg.groups.filter((g) => g.dashboardId === dash.id);
    $('dbSel').replaceChildren(...cfg.dashboards.map((d) => opt(d.id, d.name, d.id === dash.id)));
    $('dbDel').disabled = cfg.dashboards.length < 2;
    $('dbDel').title = cfg.dashboards.length < 2 ? 'The last dashboard cannot be deleted' : '';
    $('grpEmpty').hidden = groups.length > 0;
    $('grpList').replaceChildren(...groups.map((g, gi) => {
      // every change finds its group and button by id in the newest config (not by the position drawn here)
      const at = (c) => {
        const x = c.groups.find((y) => y.id === g.id);
        if (!x) throw new Error(`Group "${g.name}" was deleted meanwhile.`);
        return x;
      };
      const name = el('input', { value: g.name, maxLength: 60, className: 'gname' });
      name.addEventListener('change', () => this.#change((c) => { at(c).name = name.value.trim(); }));
      const fold = el('input', { type: 'checkbox', checked: g.collapsed });
      fold.addEventListener('change', () => this.#change((c) => { at(c).collapsed = fold.checked; }));
      const tool = (text, title, fn, disabled = false) => {
        const b = el('button', { className: 'x', type: 'button', textContent: text, title, disabled });
        b.addEventListener('click', () => this.#change(fn));
        return b;
      };
      const move = (c, d) => {
        const i = c.groups.indexOf(at(c));
        const same = c.groups.filter((x) => x.dashboardId === c.groups[i].dashboardId); // the neighbour on this dashboard
        const j = c.groups.indexOf(same[same.indexOf(c.groups[i]) + d]);
        if (j < 0) return;
        [c.groups[i], c.groups[j]] = [c.groups[j], c.groups[i]];
      };
      const chips = g.buttonIds.map((id, bi) => {
        const swap = (c, d) => {
          const ids = at(c).buttonIds;
          const i = ids.indexOf(id);
          const j = i + d;
          if (i < 0 || j < 0 || j >= ids.length) return;
          [ids[i], ids[j]] = [ids[j], ids[i]];
        };
        return el('span', { className: 'chip on' },
          tool('‹', 'Move left', (c) => swap(c, -1), bi === 0), el('span', { textContent: titles.get(id) || id }),
          tool('›', 'Move right', (c) => swap(c, 1), bi === g.buttonIds.length - 1),
          tool('✕', 'Remove from group', (c) => { at(c).buttonIds = at(c).buttonIds.filter((x) => x !== id); }));
      });
      // a button belongs to one group at most: adding one from another group moves it here
      const add = el('select', { className: 'gadd' }, opt('', 'Add button…'),
        ...cfg.buttons.filter((b) => !g.buttonIds.includes(b.id))
          .map((b) => opt(b.id, groupOf.has(b.id) ? `${b.title} (move from ${groupOf.get(b.id)})` : b.title)));
      add.addEventListener('change', () => {
        const id = add.value;
        if (!id) return;
        this.#change((c) => {
          const target = at(c);
          for (const x of c.groups) x.buttonIds = x.buttonIds.filter((y) => y !== id);
          target.buttonIds.push(id);
        });
      });
      const card = el('div', { className: 'grow' },
        el('div', { className: 'row' }, name, el('label', { className: 'chk' }, fold, 'starts folded'),
          tool('▲', 'Move up', (c) => move(c, -1), gi === 0), tool('▼', 'Move down', (c) => move(c, 1), gi === groups.length - 1),
          tool('Delete', 'Delete group (the buttons stay)', (c) => { c.groups = c.groups.filter((x) => x.id !== g.id); })),
        el('div', { className: 'chips' }, ...chips, add));
      card.dataset.group = g.id;
      return card;
    }));
  }
}

class ButtonsCard {
  constructor(live, editor) {
    this.live = live;
    this.editor = editor;
    $('btnAdd').addEventListener('click', () => ChainWizard.open(live, editor));
    live.on('config', () => this.render());
  }

  render() {
    const cfg = this.live.config;
    if (!cfg) return;
    $('btnEmpty').hidden = cfg.buttons.length > 0;
    $('btnRows').replaceChildren(...cfg.buttons.map((b) => {
      const prev = el('span', { className: 'mbtn ssa mini', textContent: b.title });
      Color.apply(prev, b.style);
      const groups = cfg.groups.filter((g) => g.buttonIds.includes(b.id)).map((g) => Dashboards.groupLabel(cfg, g)).join(', ');
      const edit = el('button', { className: 'x', textContent: 'Edit' });
      edit.addEventListener('click', () => this.editor.open(b));
      const dup = el('button', { className: 'x', textContent: 'Copy' });
      dup.addEventListener('click', () => this.editor.open({ ...clone(b), id: '', title: `${b.title} copy` }));
      const exp = el('button', { className: 'x', textContent: 'Export', title: 'Save this chain as a file (import it in another SSA²)' });
      exp.addEventListener('click', () => { location.href = `/api/export/chain?id=${encodeURIComponent(b.id)}`; });
      const del = el('button', { className: 'x d', textContent: 'Delete' });
      del.addEventListener('click', () => this.remove(b));
      const row = el('tr', {}, el('td', {}, prev), el('td', { className: 'pv', textContent: b.id }),
        el('td', { textContent: `${b.steps.length}${b.errorSteps.length ? ` + ${b.errorSteps.length} error` : ''}` }),
        el('td', { className: 'l', textContent: groups || '–' }),
        el('td', { className: 'w1' }, edit), el('td', { className: 'w1' }, dup), el('td', { className: 'w1' }, exp), el('td', { className: 'w1' }, del));
      row.dataset.button = b.id;
      return row;
    }));
  }

  async remove(b) {
    const cfg = this.live.config;
    const users = [
      ...cfg.devices.filter((d) => d.offlineButtonId === b.id || d.onlineButtonId === b.id).map((d) => `device ${d.name}`),
      ...cfg.rules.filter((x) => x.onButtonId === b.id || x.offButtonId === b.id).map((x) => `rule "${x.name}"`),
    ];
    if (users.length) {
      Toast.show(`${b.title} is used by: ${users.join(', ')}. Change those first.`, 'warn', 7000);
      return;
    }
    if (!confirm(`Delete button ${b.title}? It is also removed from its groups.`)) return;
    try {
      await mutateConfig(this.live, (c) => {
        c.buttons = c.buttons.filter((x) => x.id !== b.id);
        for (const g of c.groups) g.buttonIds = g.buttonIds.filter((id) => id !== b.id);
      });
      Toast.show(`${b.title} deleted.`);
    } catch (e) {
      Toast.show(e.message, 'err', 7000);
    }
  }
}
