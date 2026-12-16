'use strict';
const { ValidationError } = require('../model/Issues');
const { configMigrations, snapshotMigrations, CONFIG_VERSION } = require('../model/Migrations');
const { SnapshotValidator, SNAPSHOT_NAME } = require('../model/SnapshotValidator');
const { nextSimPort } = require('../sim/SimSpec');
const { RefusedError } = require('../exec/RefusedError');

const FORMAT = 1;
const KINDS = ['chain', 'setup', 'devices', 'snapshot'];
const KIND_TEXT = { chain: 'chain', setup: 'chain setup', devices: 'devices + network', snapshot: 'snapshot' };
const SNAP_DIR = 'snapshots';

const fail = (path, message) => { throw new ValidationError([{ path, message }]); };
const lower = (s) => String(s).toLowerCase();

/** Every device (with the highest bank used) and radio a button reaches: steps, error steps, sub-chain checks. */
function refsOfButtons(buttons) {
  const devices = new Map();
  const radios = new Set();
  const dev = (id, bank) => devices.set(id, Math.max(devices.get(id) ?? -1, Number.isInteger(bank) ? bank : -1));
  for (const b of buttons) {
    for (const s of [...b.steps, ...b.errorSteps]) {
      if (s.type === 'dc3') dev(s.deviceId, s.bank);
      if (s.type === 'flex') radios.add(s.radioId);
      if (s.type === 'sub') {
        for (const c of s.checks) {
          if (c.source.kind === 'dc3') dev(c.source.deviceId, c.source.bank);
          if (c.source.kind === 'flex') radios.add(c.source.radioId);
        }
      }
    }
  }
  return { devices, radios };
}

/** Copy of `b` with device / radio ids replaced through the maps. */
function remapButton(b, devMap, radioMap) {
  const step = (s) => {
    if (s.type === 'dc3') return { ...s, deviceId: devMap[s.deviceId] };
    if (s.type === 'flex') return { ...s, radioId: radioMap[s.radioId] };
    if (s.type === 'sub') {
      return {
        ...s,
        checks: s.checks.map((c) => {
          if (c.source.kind === 'dc3') return { ...c, source: { ...c.source, deviceId: devMap[c.source.deviceId] } };
          if (c.source.kind === 'flex') return { ...c, source: { ...c.source, radioId: radioMap[c.source.radioId] } };
          return c;
        }),
      };
    }
    return s;
  };
  return { ...structuredClone(b), steps: b.steps.map(step), errorSteps: b.errorSteps.map(step) };
}

/** First free id of `name` among `taken` (as the UI's idFrom does). */
function freeId(name, taken) {
  const base = String(name).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 34) || 'item';
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}

/** "Name (2)", "Name (3)", ... not in `used` (lower case), cut to `max` characters. */
function freeName(name, used, max) {
  for (let i = 2; ; i++) {
    const suffix = ` (${i})`;
    const n = `${String(name).slice(0, max - suffix.length)}${suffix}`;
    if (!used.has(lower(n))) return n;
  }
}

/**
 * Export / import of parts of the station as files (plan phase 10, user decisions 2026-12-15):
 * - chain (one button), setup (all buttons + groups), devices (devices, Flex radios, network setting), snapshot.
 * - Import with a mapping dialog: every device / radio a chain or snapshot uses is mapped onto one here (suggested:
 *   same id, then same name); the target needs enough banks. Same names: rename or replace per item.
 * - Setup: "merge" (add) or "replace" (all chains replaced). Devices: always merged; Flex rules and offline/online
 *   chains whose button does not exist here are dropped / set to none; the network setting only when asked.
 * - Every import keeps the current state as a pre-import backup first, is validated as a whole and audited.
 * File: {ssaExport:1, kind, app, createdAt, createdBy, schemaVersion (config schema), buttons?, groups?, devices?,
 * flexRadios?, network?, snapshot?, refs:{devices:[{id, name, banks}], radios:[{id, name}], buttons:[{id, title}]}}.
 */
class TransferService {
  /**
   * @param {{config:import('../ConfigService').ConfigService, store:import('../ports').IStore,
   *          backup:import('../BackupService').BackupService, engine:{busy:number}, clock, app:{name, version},
   *          audit?:import('../AuditTrail').AuditTrail}} deps
   */
  constructor({ config, store, backup, engine, clock, app, audit = null }) {
    Object.assign(this, { config, store, backup, engine, clock, app, audit });
    this.snapshotValidator = new SnapshotValidator();
  }

  // ---------------------------------------------------------------- export

  async export(kind, { id, name, user } = {}) {
    const cfg = this.config.get();
    const head = {
      ssaExport: FORMAT, kind, app: { ...this.app }, createdAt: new Date(this.clock.now()).toISOString(), createdBy: user || null,
      schemaVersion: CONFIG_VERSION,
    };
    const deviceRefs = (ids) => cfg.devices.filter((d) => ids.has(d.id)).map((d) => ({ id: d.id, name: d.name, banks: d.banks }));
    const radioRefs = (ids) => cfg.flexRadios.filter((r) => ids.has(r.id)).map((r) => ({ id: r.id, name: r.name }));
    if (kind === 'chain' || kind === 'setup') {
      let buttons = cfg.buttons;
      let groups = cfg.groups;
      if (kind === 'chain') {
        const b = cfg.buttons.find((x) => x.id === id || lower(x.title) === lower(id || ''));
        if (!b) fail('id', `button "${id}" does not exist`);
        buttons = [b];
        groups = [];
      }
      const refs = refsOfButtons(buttons);
      return {
        ...head, buttons, groups,
        refs: { devices: deviceRefs(new Set(refs.devices.keys())), radios: radioRefs(refs.radios), buttons: [] },
      };
    }
    if (kind === 'devices') {
      const used = new Set([
        ...cfg.devices.flatMap((d) => [d.offlineButtonId, d.onlineButtonId]),
        ...cfg.flexRadios.flatMap((r) => r.rules.map((x) => x.buttonId)),
      ].filter(Boolean));
      return {
        ...head, devices: cfg.devices, flexRadios: cfg.flexRadios, network: cfg.settings.network || null,
        refs: { devices: [], radios: [], buttons: cfg.buttons.filter((b) => used.has(b.id)).map((b) => ({ id: b.id, title: b.title })) },
      };
    }
    if (kind === 'snapshot') {
      if (typeof name !== 'string' || !SNAPSHOT_NAME.test(name)) fail('name', 'snapshot name required');
      const files = await this.store.list(SNAP_DIR);
      const file = files.find((f) => lower(f) === `${lower(name)}.json`);
      const doc = file ? await this.store.read(`${SNAP_DIR}/${file}`) : null;
      if (!doc) fail('name', `snapshot "${name}" does not exist`);
      const ids = new Set(doc.devices.map((d) => d.deviceId));
      return { ...head, snapshot: doc, refs: { devices: deviceRefs(ids), radios: [], buttons: [] } };
    }
    return fail('kind', `must be one of ${KINDS.join(', ')}`);
  }

  /**
   * The snapshot of a snapshot export file, migrated and validated (phase 11: "load from file" without saving).
   * A bare snapshot document ({schemaVersion, name, devices, ...}) is accepted too.
   */
  snapshotOf(file) {
    if (file && typeof file === 'object' && !Array.isArray(file) && file.ssaExport === undefined && file.ssaBackup === undefined && Array.isArray(file.devices)) {
      let snap;
      try {
        snap = snapshotMigrations.run(file).doc;
      } catch (e) {
        fail('schemaVersion', e.message);
      }
      const issues = this.snapshotValidator.validate(snap);
      if (issues.length) throw new ValidationError(issues);
      return snap;
    }
    const f = this.#parse(file);
    if (f.kind !== 'snapshot') fail('kind', `is a ${KIND_TEXT[f.kind]} file, not a snapshot`);
    return f.snapshot;
  }

  // ---------------------------------------------------------------- import

  /** What an import of `file` would do; nothing is changed. `mode`: 'merge' | 'replace' (setup only). */
  async preview(file, { mode = 'merge' } = {}) {
    const f = this.#parse(file);
    const cfg = this.config.get();
    const out = {
      kind: f.kind, kindText: KIND_TEXT[f.kind], app: f.app, createdAt: f.createdAt, createdBy: f.createdBy, mode,
      items: [], refs: { devices: [], radios: [] }, conflicts: [], dropped: [],
      targets: {
        devices: cfg.devices.map((d) => ({ id: d.id, name: d.name, banks: d.banks })),
        radios: cfg.flexRadios.map((r) => ({ id: r.id, name: r.name })),
      },
    };
    const suggest = (ref, list) => (list.find((x) => x.id === ref.id) || list.find((x) => lower(x.name) === lower(ref.name)) || null);
    const conflict = (type, name, list, key) => {
      if (list.some((x) => lower(x[key]) === lower(name))) out.conflicts.push({ type, name, key: `${type}:${lower(name)}` });
    };
    if (f.kind === 'chain' || f.kind === 'setup' || f.kind === 'snapshot') {
      const need = f.kind === 'snapshot'
        ? new Map(f.snapshot.devices.map((d) => [d.deviceId, d.banks.length - 1]))
        : refsOfButtons(f.buttons).devices;
      const radios = f.kind === 'snapshot' ? new Set() : refsOfButtons(f.buttons).radios;
      for (const [id, maxBank] of need) {
        const ref = f.refs.devices.find((d) => d.id === id) || { id, name: id, banks: maxBank + 1 };
        const s = suggest(ref, out.targets.devices.filter((d) => d.banks > maxBank));
        out.refs.devices.push({ id, name: ref.name, needBanks: maxBank + 1, suggestion: s ? s.id : null });
      }
      for (const id of radios) {
        const ref = f.refs.radios.find((r) => r.id === id) || { id, name: id };
        const s = suggest(ref, out.targets.radios);
        out.refs.radios.push({ id, name: ref.name, suggestion: s ? s.id : null });
      }
    }
    if (f.kind === 'chain' || f.kind === 'setup') {
      out.items = [...f.buttons.map((b) => `Button "${b.title}"`), ...f.groups.map((g) => `Group "${g.name}"`)];
      if (mode !== 'replace' || f.kind === 'chain') {
        for (const b of f.buttons) conflict('button', b.title, cfg.buttons, 'title');
        for (const g of f.groups) conflict('group', g.name, cfg.groups, 'name');
      } else {
        out.dropped = this.#replaceLosses(cfg, f.buttons);
      }
    }
    if (f.kind === 'devices') {
      out.items = [...f.devices.map((d) => `Device "${d.name}"`), ...f.flexRadios.map((r) => `Flex radio "${r.name}"`)];
      for (const d of f.devices) conflict('device', d.name, cfg.devices, 'name');
      for (const r of f.flexRadios) conflict('radio', r.name, cfg.flexRadios, 'name');
      const resolve = this.#buttonResolver(cfg, f.refs.buttons);
      for (const d of f.devices) {
        for (const [key, text] of [['offlineButtonId', 'offline chain'], ['onlineButtonId', 'online chain']]) {
          if (d[key] && !resolve(d[key])) out.dropped.push(`Device "${d.name}": ${text} "${this.#title(f, d[key])}" does not exist here (set to none)`);
        }
      }
      for (const r of f.flexRadios) {
        for (const rule of r.rules) {
          if (!resolve(rule.buttonId)) out.dropped.push(`Flex radio "${r.name}": rule "${rule.name}" dropped (button "${this.#title(f, rule.buttonId)}" does not exist here)`);
        }
      }
      out.network = f.network;
    }
    if (f.kind === 'snapshot') {
      out.items = [`Snapshot "${f.snapshot.name}"`];
      const names = (await this.store.list(SNAP_DIR)).map((x) => ({ name: x.slice(0, -5) }));
      conflict('snapshot', f.snapshot.name, names, 'name');
    }
    return out;
  }

  /**
   * Imports `file`. opts: mapping {devices:{fileId: hereId}, radios:{...}}, decisions {"<type>:<name lower>":
   * 'rename'|'replace'}, mode 'merge'|'replace' (setup), network (devices: take the network setting).
   * @returns {Promise<{kind, added:string[], replaced:string[], dropped:string[], backup:string}>}
   */
  async import(file, { mapping = {}, decisions = {}, mode = 'merge', network = false, user = null } = {}) {
    if (this.engine.busy > 0) throw new RefusedError('a chain is running; wait for it to end or stop it, then import', { code: 'busy' });
    if (!['merge', 'replace'].includes(mode)) fail('mode', 'must be merge or replace');
    const p = await this.preview(file, { mode });
    const f = this.#parse(file);
    const issues = [];
    const devMap = {};
    const radioMap = {};
    for (const ref of p.refs.devices) {
      const target = p.targets.devices.find((d) => d.id === (mapping.devices || {})[ref.id]);
      if (!target) issues.push({ path: `mapping.devices.${ref.id}`, message: `choose a device here for "${ref.name}"` });
      else if (target.banks < ref.needBanks) issues.push({ path: `mapping.devices.${ref.id}`, message: `"${target.name}" has ${target.banks} banks, "${ref.name}" needs ${ref.needBanks}` });
      else devMap[ref.id] = target.id;
    }
    for (const ref of p.refs.radios) {
      const target = p.targets.radios.find((r) => r.id === (mapping.radios || {})[ref.id]);
      if (!target) issues.push({ path: `mapping.radios.${ref.id}`, message: `choose a Flex radio here for "${ref.name}"` });
      else radioMap[ref.id] = target.id;
    }
    for (const c of p.conflicts) {
      if (!['rename', 'replace'].includes(decisions[c.key])) issues.push({ path: `decisions.${c.key}`, message: `"${c.name}" exists: rename or replace` });
    }
    if (issues.length) throw new ValidationError(issues);

    // everything is built and checked first; the backup is only made for an import that will be written
    const cfg = this.config.get();
    const res = { kind: f.kind, added: [], replaced: [], dropped: p.dropped, backup: null };
    let write;
    if (f.kind === 'snapshot') {
      write = await this.#importSnapshot(f.snapshot, devMap, cfg, decisions, res, user);
    } else {
      if (f.kind === 'chain' || f.kind === 'setup') this.#importButtons(cfg, f, devMap, radioMap, decisions, mode, res);
      if (f.kind === 'devices') this.#importDevices(cfg, f, decisions, network, res);
      this.config.validator.assertValid({ ...cfg, schemaVersion: CONFIG_VERSION });
      const base = this.config.revision;
      write = () => this.config.save(cfg, base, { user, action: 'import' });
    }
    const saved = await this.backup.keep('pre-import', { user });
    res.backup = saved;
    await write();
    if (this.audit) {
      this.audit.record({
        user, action: 'import',
        text: `Imported ${KIND_TEXT[f.kind]}${f.kind === 'setup' ? ` (${mode === 'replace' ? 'replaced all chains' : 'added'})` : ''} from a file of ${f.createdAt || 'unknown date'}: `
          + `${res.added.length} added, ${res.replaced.length} replaced${res.dropped.length ? `, ${res.dropped.length} references dropped` : ''}; previous state in backups/${saved}`,
        lines: [...res.added.map((x) => `${x} added`), ...res.replaced.map((x) => `${x} replaced`), ...res.dropped],
      });
    }
    return res;
  }

  #importButtons(cfg, f, devMap, radioMap, decisions, mode, res) {
    const idMap = new Map(); // file button id -> id here
    if (mode === 'replace' && f.kind === 'setup') {
      const losses = this.#replaceLosses(cfg, f.buttons);
      const byTitle = new Map(f.buttons.map((b) => [lower(b.title), b.id]));
      cfg.buttons = f.buttons.map((b) => remapButton(b, devMap, radioMap));
      cfg.groups = structuredClone(f.groups);
      const keep = (id, title) => (title !== null && byTitle.has(lower(title)) ? byTitle.get(lower(title)) : null);
      const titleOf = new Map(this.config.get().buttons.map((b) => [b.id, b.title]));
      for (const d of cfg.devices) {
        d.offlineButtonId = d.offlineButtonId ? keep(d.offlineButtonId, titleOf.get(d.offlineButtonId) ?? null) : null;
        d.onlineButtonId = d.onlineButtonId ? keep(d.onlineButtonId, titleOf.get(d.onlineButtonId) ?? null) : null;
      }
      for (const r of cfg.flexRadios) {
        r.rules = r.rules.map((rule) => ({ ...rule, buttonId: keep(rule.buttonId, titleOf.get(rule.buttonId) ?? null) }))
          .filter((rule) => rule.buttonId);
      }
      res.replaced.push('All buttons and groups');
      res.added.push(...f.buttons.map((b) => `Button "${b.title}"`), ...f.groups.map((g) => `Group "${g.name}"`));
      res.dropped = losses;
      return;
    }
    const buttonIds = new Set(cfg.buttons.map((b) => b.id));
    const titles = new Set(cfg.buttons.map((b) => lower(b.title)));
    for (const b of f.buttons) {
      const nb = remapButton(b, devMap, radioMap);
      const existing = cfg.buttons.findIndex((x) => lower(x.title) === lower(b.title));
      if (existing >= 0 && decisions[`button:${lower(b.title)}`] === 'replace') {
        nb.id = cfg.buttons[existing].id; // references (groups, rules, device chains) stay valid
        cfg.buttons[existing] = nb;
        res.replaced.push(`Button "${nb.title}"`);
      } else {
        if (existing >= 0) nb.title = freeName(b.title, titles, 60);
        if (buttonIds.has(nb.id)) nb.id = freeId(nb.title, buttonIds);
        cfg.buttons.push(nb);
        res.added.push(`Button "${nb.title}"`);
      }
      buttonIds.add(nb.id);
      titles.add(lower(nb.title));
      idMap.set(b.id, nb.id);
    }
    const imported = new Set(); // ids of the groups from the file (added or replaced)
    const groupIds = new Set(cfg.groups.map((g) => g.id));
    const groupNames = new Set(cfg.groups.map((g) => lower(g.name)));
    for (const g of f.groups) {
      const ng = { ...structuredClone(g), buttonIds: g.buttonIds.map((id) => idMap.get(id)).filter(Boolean) };
      const existing = cfg.groups.findIndex((x) => lower(x.name) === lower(g.name));
      if (existing >= 0 && decisions[`group:${lower(g.name)}`] === 'replace') {
        ng.id = cfg.groups[existing].id;
        cfg.groups[existing] = ng;
        res.replaced.push(`Group "${ng.name}"`);
      } else {
        if (existing >= 0) ng.name = freeName(g.name, groupNames, 60);
        if (groupIds.has(ng.id)) ng.id = freeId(ng.name, groupIds);
        cfg.groups.push(ng);
        res.added.push(`Group "${ng.name}"`);
      }
      groupIds.add(ng.id);
      groupNames.add(lower(ng.name));
      imported.add(ng.id);
    }
    // a button can only be in one group: imported groups take their buttons out of the others
    const moved = new Set(f.groups.flatMap((g) => g.buttonIds.map((id) => idMap.get(id))).filter(Boolean));
    for (const g of cfg.groups) if (!imported.has(g.id)) g.buttonIds = g.buttonIds.filter((id) => !moved.has(id));
  }

  #importDevices(cfg, f, decisions, network, res) {
    const resolve = this.#buttonResolver(cfg, f.refs.buttons);
    const place = (list, item, type, max, label) => {
      const names = new Set(list.map((x) => lower(x.name)));
      const ids = new Set(list.map((x) => x.id));
      const existing = list.findIndex((x) => lower(x.name) === lower(item.name));
      if (existing >= 0 && decisions[`${type}:${lower(item.name)}`] === 'replace') {
        item.id = list[existing].id; // chains here keep pointing at it
        list[existing] = item;
        res.replaced.push(`${label} "${item.name}"`);
        return;
      }
      if (existing >= 0) item.name = freeName(item.name, names, max);
      if (ids.has(item.id)) item.id = freeId(item.name, ids);
      list.push(item);
      res.added.push(`${label} "${item.name}"`);
    };
    for (const d of f.devices) {
      const nd = { ...structuredClone(d), offlineButtonId: resolve(d.offlineButtonId), onlineButtonId: resolve(d.onlineButtonId) };
      if (nd.simulated) nd.port = nextSimPort(cfg); // simulated ports are per instance
      place(cfg.devices, nd, 'device', 40, 'Device');
    }
    for (const r of f.flexRadios) {
      const nr = structuredClone(r);
      nr.rules = nr.rules.map((rule) => ({ ...rule, buttonId: resolve(rule.buttonId) })).filter((rule) => rule.buttonId);
      if (nr.simulated) nr.port = nextSimPort(cfg);
      place(cfg.flexRadios, nr, 'radio', 40, 'Flex radio');
    }
    if (network && f.network) {
      cfg.settings.network = { ...f.network };
      res.replaced.push('Network setting');
    }
  }

  /** Builds and checks the snapshot; @returns {Promise<() => Promise<void>>} the write */
  async #importSnapshot(snap, devMap, cfg, decisions, res, user) {
    const files = await this.store.list(SNAP_DIR);
    const existing = files.find((x) => lower(x) === `${lower(snap.name)}.json`);
    let name = snap.name;
    const replace = existing && decisions[`snapshot:${lower(snap.name)}`] === 'replace';
    if (replace) {
      res.replaced.push(`Snapshot "${name}"`);
    } else {
      if (existing) {
        const used = new Set(files.map((x) => lower(x.slice(0, -5))));
        for (let i = 2; ; i++) {
          name = `${snap.name.slice(0, 56)}_${i}`;
          if (!used.has(lower(name))) break;
        }
      }
      res.added.push(`Snapshot "${name}"`);
    }
    const devName = new Map(cfg.devices.map((d) => [d.id, d.name]));
    const doc = {
      ...structuredClone(snap), name, createdBy: snap.createdBy || user || null,
      devices: snap.devices.map((d) => ({ ...d, deviceId: devMap[d.deviceId], name: devName.get(devMap[d.deviceId]) })),
    };
    const issues = this.snapshotValidator.validate(doc);
    if (issues.length) throw new ValidationError(issues.map((i) => ({ ...i, path: `snapshot ${i.path}` })));
    return async () => {
      if (replace) await this.store.remove(`${SNAP_DIR}/${existing}`); // the old file may differ in case
      await this.store.write(`${SNAP_DIR}/${name}.json`, doc);
    };
  }

  /** References lost when all chains are replaced (rules and device chains whose button title is not in the file). */
  #replaceLosses(cfg, newButtons) {
    const titles = new Set(newButtons.map((b) => lower(b.title)));
    const titleOf = new Map(cfg.buttons.map((b) => [b.id, b.title]));
    const out = [];
    for (const d of cfg.devices) {
      for (const [key, text] of [['offlineButtonId', 'offline chain'], ['onlineButtonId', 'online chain']]) {
        if (d[key] && !titles.has(lower(titleOf.get(d[key]) || ''))) out.push(`Device "${d.name}": ${text} "${titleOf.get(d[key])}" is not in the file (set to none)`);
      }
    }
    for (const r of cfg.flexRadios) {
      for (const rule of r.rules) {
        if (!titles.has(lower(titleOf.get(rule.buttonId) || ''))) out.push(`Flex radio "${r.name}": rule "${rule.name}" dropped (button "${titleOf.get(rule.buttonId)}" is not in the file)`);
      }
    }
    return out;
  }

  /** File button id -> id here: same id, else same title (refs.buttons of the file), else null. */
  #buttonResolver(cfg, refs) {
    return (id) => {
      if (!id) return null;
      if (cfg.buttons.some((b) => b.id === id)) return id;
      const ref = (refs || []).find((b) => b.id === id);
      const same = ref && cfg.buttons.find((b) => lower(b.title) === lower(ref.title));
      return same ? same.id : null;
    };
  }

  #title(f, id) {
    const ref = (f.refs.buttons || []).find((b) => b.id === id);
    return ref ? ref.title : id;
  }

  /** Checks and migrates an export file; throws ValidationError. */
  #parse(file) {
    if (!file || typeof file !== 'object' || Array.isArray(file)) fail('$', 'is not an export file');
    if (file.ssaBackup) fail('$', 'is a full backup: restore it under Settings > Backup');
    if (file.ssaExport !== FORMAT) fail('ssaExport', file.ssaExport > FORMAT ? 'was written by a newer SSA²; update first' : 'is not an SSA² export file');
    if (!KINDS.includes(file.kind)) fail('kind', `must be one of ${KINDS.join(', ')}`);
    // the parts are migrated like a configuration of their schema version (devices, radios, buttons, groups)
    let doc;
    try {
      doc = configMigrations.run({
        schemaVersion: file.schemaVersion, devices: file.devices || [], flexRadios: file.flexRadios || [],
        buttons: file.buttons || [], groups: file.groups || [], settings: {},
      }).doc;
    } catch (e) {
      fail('schemaVersion', e.message);
    }
    const refs = file.refs && typeof file.refs === 'object' ? file.refs : {};
    const f = {
      kind: file.kind, app: file.app || null, createdAt: file.createdAt || null, createdBy: file.createdBy || null,
      buttons: doc.buttons, groups: doc.groups, devices: doc.devices, flexRadios: doc.flexRadios,
      network: file.network && typeof file.network === 'object' ? file.network : null,
      refs: {
        devices: Array.isArray(refs.devices) ? refs.devices : [], radios: Array.isArray(refs.radios) ? refs.radios : [],
        buttons: Array.isArray(refs.buttons) ? refs.buttons : [],
      },
    };
    const arrays = { chain: ['buttons'], setup: ['buttons', 'groups'], devices: ['devices', 'flexRadios'], snapshot: [] }[f.kind];
    for (const k of arrays) if (!Array.isArray(file[k])) fail(k, 'must be a list');
    if (f.kind === 'chain' && f.buttons.length !== 1) fail('buttons', 'a chain file holds exactly one button');
    this.#checkShapes(f);
    if (f.kind === 'snapshot') {
      if (!file.snapshot || typeof file.snapshot !== 'object') fail('snapshot', 'is missing');
      let snap;
      try {
        snap = snapshotMigrations.run(file.snapshot).doc;
      } catch (e) {
        fail('snapshot', e.message);
      }
      const issues = this.snapshotValidator.validate(snap);
      if (issues.length) throw new ValidationError(issues.map((i) => ({ ...i, path: `snapshot ${i.path}` })));
      f.snapshot = snap;
    }
    return f;
  }

  /** Enough structure for the mapping code; the full check is the config validator at the end. */
  #checkShapes(f) {
    const issues = [];
    f.buttons.forEach((b, i) => {
      if (!b || typeof b !== 'object' || typeof b.id !== 'string' || typeof b.title !== 'string'
        || !Array.isArray(b.steps) || !Array.isArray(b.errorSteps)
        || ![...b.steps, ...b.errorSteps].every((s) => s && typeof s === 'object' && (s.type !== 'sub' || (Array.isArray(s.checks)
          && s.checks.every((c) => c && typeof c === 'object' && c.source && typeof c.source === 'object'))))) {
        issues.push({ path: `buttons[${i}]`, message: 'is not a valid button' });
      }
    });
    f.groups.forEach((g, i) => {
      if (!g || typeof g !== 'object' || typeof g.name !== 'string' || typeof g.id !== 'string' || !Array.isArray(g.buttonIds)) {
        issues.push({ path: `groups[${i}]`, message: 'is not a valid group' });
      }
    });
    f.devices.forEach((d, i) => {
      if (!d || typeof d !== 'object' || typeof d.name !== 'string' || typeof d.id !== 'string') issues.push({ path: `devices[${i}]`, message: 'is not a valid device' });
    });
    f.flexRadios.forEach((r, i) => {
      if (!r || typeof r !== 'object' || typeof r.name !== 'string' || typeof r.id !== 'string' || !Array.isArray(r.rules)) {
        issues.push({ path: `flexRadios[${i}]`, message: 'is not a valid Flex radio' });
      }
    });
    if (issues.length) throw new ValidationError(issues);
  }
}

module.exports = { TransferService, refsOfButtons, EXPORT_FORMAT: FORMAT };
