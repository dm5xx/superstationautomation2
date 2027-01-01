'use strict';
const { ValidationError } = require('../model/Issues');
const { configMigrations, snapshotMigrations, CONFIG_VERSION } = require('../model/Migrations');
const { SnapshotValidator, SNAPSHOT_NAME } = require('../model/SnapshotValidator');
const { withoutRadio } = require('../shared/FlexRules');
const { nextSimPort } = require('../sim/SimSpec');
const { freeId } = require('../shared/Dashboards');
const { dashboardParts, newAddresses, checkParts, checkFile, putDashboard } = require('./DashboardTransfer');

const FORMAT = 1;
const KINDS = ['chain', 'setup', 'dashboard', 'devices', 'snapshot'];
const KIND_TEXT = { chain: 'chain', dashboard: 'dashboard', setup: 'chain setup', devices: 'devices + network', snapshot: 'snapshot' };
const SNAP_DIR = 'snapshots';

const fail = (path, message) => { throw new ValidationError([{ path, message }]); };
const lower = (s) => String(s).toLowerCase();

/** The item with this id, else the one with this name (names may look like the id of another one). */
const byIdOrName = (list, wanted, key) => list.find((x) => x.id === wanted) || list.find((x) => lower(x[key]) === lower(wanted || ''));

/** Is group `mine` of this station on the dashboard (by name) that group `g` of the file `f` is on? */
function sameDashboard(cfg, mine, f, g) {
  const name = (list, x) => { const d = list.find((y) => y.id === x.dashboardId); return d ? lower(d.name) : null; };
  return name(cfg.dashboards, mine) === name(f.dashboards, g);
}

/** Every device (with the highest bank used) and radio a button reaches: steps, error steps, sub-chain checks. */
function refsOfButtons(buttons) {
  const devices = new Map();
  const radios = new Set();
  const dev = (id, bank) => devices.set(id, Math.max(devices.get(id) ?? -1, Number.isInteger(bank) ? bank : -1));
  for (const b of buttons) {
    for (const s of [...b.steps, ...b.errorSteps]) {
      if (s.type === 'dc3') for (const x of [s, ...(Array.isArray(s.onlyIf) ? s.onlyIf : [])]) dev((x && x.deviceId) || s.deviceId, x && x.bank);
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
    if (s.type === 'dc3') {
      const onlyIf = s.onlyIf && s.onlyIf.map((c) => (c.deviceId ? { ...c, deviceId: devMap[c.deviceId] } : c));
      return { ...s, deviceId: devMap[s.deviceId], ...(onlyIf ? { onlyIf } : {}) };
    }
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
 * - chain (one button), setup (all buttons, groups, dashboards), dashboard (DashboardTransfer.js), devices (devices, Flex radios, network setting), snapshot.
 * - Import with a mapping dialog: every device / radio a chain or snapshot uses is mapped onto one here (suggested:
 *   same id, then same name); the target needs enough banks. Same names: rename or replace per item.
 * - Setup: "merge" (add) or "replace" (all chains replaced). Devices: always merged; Flex rules and offline/online
 *   chains whose button does not exist here are dropped / set to none; the network setting only when asked.
 * - Every import keeps the current state as a pre-import backup first, is validated as a whole and audited.
 * File: {ssaExport:1, kind, app, createdAt, createdBy, schemaVersion (config schema), buttons?, dashboards?, groups?, devices?,
 * flexRadios?, loggers?, rules? (listener rules), network?, snapshot?, refs:{devices:[{id, name, banks}], radios:[{id, name}], buttons:[{id, title}]}}.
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
      let { groups, dashboards } = cfg;
      if (kind === 'chain') {
        const b = byIdOrName(cfg.buttons, id, 'title');
        if (!b) fail('id', `button "${id}" does not exist`);
        buttons = [b];
        groups = [];
        dashboards = [];
      }
      const refs = refsOfButtons(buttons);
      return {
        ...head, buttons, dashboards, groups,
        refs: { devices: deviceRefs(new Set(refs.devices.keys())), radios: radioRefs(refs.radios), buttons: [] },
      };
    }
    if (kind === 'dashboard') {
      const d = byIdOrName(cfg.dashboards, id, 'name');
      if (!d) fail('id', `dashboard "${id}" does not exist`);
      const parts = dashboardParts(cfg, d.id);
      const need = this.#refsOf(parts);
      const inside = new Set(parts.buttons.map((b) => b.id));
      const outside = new Set(parts.rules.flatMap((r) => [r.onButtonId, r.offButtonId]).filter((x) => x && !inside.has(x)));
      return {
        ...head, ...parts,
        refs: {
          devices: deviceRefs(new Set(need.devices.keys())), radios: radioRefs(need.radios),
          buttons: cfg.buttons.filter((b) => outside.has(b.id)).map((b) => ({ id: b.id, title: b.title })),
        },
      };
    }
    if (kind === 'devices') {
      const used = new Set([
        ...cfg.devices.flatMap((d) => [d.offlineButtonId, d.onlineButtonId]),
        ...cfg.rules.flatMap((x) => [x.onButtonId, x.offButtonId]),
      ].filter(Boolean));
      return {
        ...head, devices: cfg.devices, flexRadios: cfg.flexRadios, loggers: cfg.loggers, rules: cfg.rules, network: cfg.settings.network || null,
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

  /**
   * What an import of `file` would do; nothing is changed. `mode`: 'merge' | 'replace' (setup only). A dashboard also has
   * `ifReplaced` (what replacing the one of the same name does), `buttons` / `rules` of the file and new `addresses`.
   */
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
    const conflict = (type, name, list, key) => { // one question per name, also when several buttons have the same title
      const k = `${type}:${lower(name)}`;
      if (list.some((x) => lower(x[key]) === lower(name)) && !out.conflicts.some((c) => c.key === k)) out.conflicts.push({ type, name, key: k });
    };
    if (f.kind !== 'devices') {
      const need = f.kind === 'snapshot'
        ? new Map(f.snapshot.devices.map((d) => [d.deviceId, d.banks.length - 1]))
        : this.#refsOf(f).devices;
      const radios = f.kind === 'snapshot' ? new Set() : this.#refsOf(f).radios;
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
        for (const g of f.groups) conflict('group', g.name, cfg.groups.filter((x) => sameDashboard(cfg, x, f, g)), 'name');
      } else {
        out.dropped = this.#replaceLosses(cfg, f.buttons);
      }
    }
    if (f.kind === 'dashboard') {
      out.items = [`Dashboard "${f.dashboards[0].name}"`, ...f.buttons.map((b) => `Button "${b.title}"`), ...f.rules.map((r) => `Rule "${r.name}"`)];
      conflict('dashboard', f.dashboards[0].name, cfg.dashboards, 'name');
      const need = this.#refsOf(f);
      const issues = checkParts(cfg, f, [...need.devices.keys()], [...need.radios]);
      if (issues.length) throw new ValidationError(issues);
      // the import itself on a copy, with the suggested devices: so the dialog tells exactly what will happen
      const map = (refs) => Object.fromEntries(refs.map((r) => [r.id, r.suggestion || r.id]));
      const res = { added: [], replaced: [], dropped: [], losses: [], automatic: [] };
      this.#putDashboard(structuredClone(cfg), f, map(out.refs.devices), map(out.refs.radios), { exists: out.conflicts.length > 0, replace: true }, res);
      Object.assign(out, {
        dropped: res.dropped, ifReplaced: [...res.automatic, ...res.losses], addresses: newAddresses(cfg, f), buttons: f.buttons, rules: f.rules,
        refButtons: f.refs.buttons,
      });
    }
    if (f.kind === 'devices') {
      out.items = [...f.devices.map((d) => `Device "${d.name}"`), ...f.flexRadios.map((r) => `Flex radio "${r.name}"`),
        ...f.loggers.map((l) => `Logger "${l.name}"`)];
      for (const d of f.devices) conflict('device', d.name, cfg.devices, 'name');
      for (const r of f.flexRadios) conflict('radio', r.name, cfg.flexRadios, 'name');
      for (const l of f.loggers) conflict('logger', l.name, cfg.loggers, 'name');
      const resolve = this.#buttonResolver(cfg, f.refs.buttons);
      for (const d of f.devices) {
        for (const [key, text] of [['offlineButtonId', 'offline chain'], ['onlineButtonId', 'online chain']]) {
          if (d[key] && !resolve(d[key])) out.dropped.push(`Device "${d.name}": ${text} "${this.#title(f, d[key])}" does not exist here (set to none)`);
        }
      }
      for (const rule of f.rules) {
        if (!resolve(rule.onButtonId)) out.dropped.push(`Rule "${rule.name}" dropped (button "${this.#title(f, rule.onButtonId)}" does not exist here)`);
        else if (rule.offButtonId && !resolve(rule.offButtonId)) out.dropped.push(`Rule "${rule.name}": OFF button "${this.#title(f, rule.offButtonId)}" does not exist here (set to none)`);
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
  import(file, opts = {}) {
    return this.engine.maintenance('import', () => this.#import(file, opts));
  }

  async #import(file, { mapping = {}, decisions = {}, mode = 'merge', network = false, user = null } = {}) {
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
    const res = { kind: f.kind, added: [], replaced: [], dropped: p.dropped, losses: [], automatic: [], backup: null };
    let write;
    if (f.kind === 'snapshot') {
      write = await this.#importSnapshot(f.snapshot, devMap, cfg, decisions, res, user);
    } else {
      if (f.kind === 'chain' || f.kind === 'setup') this.#importButtons(cfg, f, devMap, radioMap, decisions, mode, res);
      if (f.kind === 'devices') this.#importDevices(cfg, f, decisions, network, res);
      if (f.kind === 'dashboard') {
        const exists = p.conflicts.length > 0;
        res.dropped = [];
        this.#putDashboard(cfg, f, devMap, radioMap, { exists, replace: exists && decisions[p.conflicts[0].key] === 'replace' }, res);
      }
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
        lines: [...res.added.map((x) => `${x} added`), ...res.replaced.map((x) => `${x} replaced`), ...res.dropped, ...res.losses, ...res.automatic],
      });
    }
    return res;
  }

  #putDashboard(cfg, f, devMap, radioMap, { exists, replace }, res) {
    const { name } = f.dashboards[0];
    const loggerIds = new Set(cfg.loggers.map((l) => l.id));
    putDashboard(cfg, f, {
      remap: (b) => remapButton(b, devMap, radioMap),
      radioIds: (r) => r.radioIds && r.radioIds.map((x) => (r.source === 'flex' ? radioMap[x] : loggerIds.has(x) && x)).filter(Boolean),
      resolve: this.#buttonResolver(cfg, f.refs.buttons),
      name: exists ? freeName(name, new Set(cfg.dashboards.map((d) => lower(d.name))), 60) : name, replace, res,
    });
  }

  #importButtons(cfg, f, devMap, radioMap, decisions, mode, res) {
    const idMap = new Map(); // file button id -> id here
    if (mode === 'replace' && f.kind === 'setup') {
      const losses = this.#replaceLosses(cfg, f.buttons);
      const byTitle = new Map([...f.buttons].reverse().map((b) => [lower(b.title), b.id])); // the first one wins
      const sameId = (id, title) => f.buttons.some((b) => b.id === id && lower(b.title) === lower(title));
      cfg.buttons = f.buttons.map((b) => remapButton(b, devMap, radioMap));
      cfg.groups = structuredClone(f.groups);
      cfg.dashboards = structuredClone(f.dashboards);
      const keep = (id, title) => (title !== null && sameId(id, title) ? id : title !== null && byTitle.has(lower(title)) ? byTitle.get(lower(title)) : null);
      const titleOf = new Map(this.config.get().buttons.map((b) => [b.id, b.title]));
      for (const d of cfg.devices) {
        d.offlineButtonId = d.offlineButtonId ? keep(d.offlineButtonId, titleOf.get(d.offlineButtonId) ?? null) : null;
        d.onlineButtonId = d.onlineButtonId ? keep(d.onlineButtonId, titleOf.get(d.onlineButtonId) ?? null) : null;
      }
      const kept = (id) => (id ? keep(id, titleOf.get(id) ?? null) : null);
      cfg.rules = cfg.rules.map((rule) => ({ ...rule, onButtonId: kept(rule.onButtonId), offButtonId: kept(rule.offButtonId) }))
        .filter((rule) => rule.onButtonId);
      cfg.schedules = cfg.schedules.map((s) => ({ ...s, buttonId: kept(s.buttonId) })).filter((s) => s.buttonId);
      res.replaced.push('All buttons and groups');
      res.added.push(...f.buttons.map((b) => `Button "${b.title}"`), ...f.groups.map((g) => `Group "${g.name}"`));
      res.dropped = losses;
      return;
    }
    const buttonIds = new Set(cfg.buttons.map((b) => b.id));
    const titles = new Set(cfg.buttons.map((b) => lower(b.title)));
    const mine = [...cfg.buttons]; // several buttons may have the same title (copied dashboards): each stands for one of the file
    const twinOf = (b) => {
      const same = mine.filter((x) => lower(x.title) === lower(b.title));
      const twin = same.find((x) => x.id === b.id) || same[0];
      if (twin) mine.splice(mine.indexOf(twin), 1);
      return twin ? cfg.buttons.findIndex((x) => x.id === twin.id) : -1;
    };
    for (const b of f.buttons) {
      const nb = remapButton(b, devMap, radioMap);
      const replace = decisions[`button:${lower(b.title)}`] === 'replace';
      const existing = replace ? twinOf(b) : cfg.buttons.findIndex((x) => lower(x.title) === lower(b.title));
      if (existing >= 0 && replace) {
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
    const dashMap = this.#importDashboards(cfg, f, res);
    const imported = new Set(); // ids of the groups from the file (added or replaced)
    const groupIds = new Set(cfg.groups.map((g) => g.id));
    const groupNames = new Set(cfg.groups.map((g) => lower(g.name)));
    for (const g of f.groups) {
      const ng = { ...structuredClone(g), dashboardId: dashMap.get(g.dashboardId), buttonIds: g.buttonIds.map((id) => idMap.get(id)).filter(Boolean) };
      const existing = cfg.groups.findIndex((x) => lower(x.name) === lower(g.name) && x.dashboardId === ng.dashboardId && !imported.has(x.id));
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

  /** Dashboards of a setup file: one of the same name is used, others are added. @returns {Map} file id -> id here */
  #importDashboards(cfg, f, res) {
    const map = new Map();
    for (const d of f.kind === 'setup' ? f.dashboards : []) {
      let here = cfg.dashboards.find((x) => lower(x.name) === lower(d.name));
      if (!here) {
        here = { id: freeId(d.name, new Set(cfg.dashboards.map((x) => x.id))), name: d.name };
        cfg.dashboards.push(here);
        res.added.push(`Dashboard "${d.name}"`);
      }
      map.set(d.id, here.id);
    }
    return map;
  }

  /** Devices (highest bank) and Flex radios that the buttons and, in a dashboard file, the rules need. */
  #refsOf({ buttons, rules = [], kind = 'dashboard' }) {
    const refs = refsOfButtons(buttons);
    if (kind === 'dashboard') for (const r of rules) if (r.source === 'flex') for (const id of r.radioIds || []) refs.radios.add(id);
    return refs;
  }

  /**
   * Checks a dashboard file completely against this station (answer of the AI assistant), before anything is asked or
   * imported: every device, bank, radio and button it names must exist. Throws ValidationError with paths into the file.
   */
  assertDashboard(file) {
    const f = this.#parse(file);
    if (f.kind !== 'dashboard') fail('kind', 'must be dashboard');
    const issues = checkFile(this.config.get(), f);
    if (issues.length) throw new ValidationError(issues);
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
        return true;
      }
      if (existing >= 0) item.name = freeName(item.name, names, max);
      if (ids.has(item.id)) item.id = freeId(item.name, ids);
      list.push(item);
      res.added.push(`${label} "${item.name}"`);
      return false;
    };
    for (const d of f.devices) {
      const nd = { ...structuredClone(d), offlineButtonId: resolve(d.offlineButtonId), onlineButtonId: resolve(d.onlineButtonId) };
      if (nd.simulated) nd.port = nextSimPort(cfg); // simulated ports are per instance
      place(cfg.devices, nd, 'device', 40, 'Device');
    }
    const radioIds = { flex: new Map(), logger: new Map() }; // file radio / logger id -> id here
    const replacedRadios = []; // {source, id}
    for (const r of f.flexRadios) {
      const nr = structuredClone(r);
      if (nr.simulated) nr.port = nextSimPort(cfg);
      const replaced = place(cfg.flexRadios, nr, 'radio', 40, 'Flex radio');
      radioIds.flex.set(r.id, nr.id);
      if (replaced) replacedRadios.push({ source: 'flex', id: nr.id });
    }
    for (const l of f.loggers) {
      // two loggers cannot stand for one station: the one here stays and the rules of the file go to it
      const twin = cfg.loggers.find((x) => x.station === l.station && lower(x.name) !== lower(l.name))
        || (decisions[`logger:${lower(l.name)}`] !== 'replace' && cfg.loggers.find((x) => x.station === l.station));
      if (twin) {
        radioIds.logger.set(l.id, twin.id);
        res.dropped.push(`Logger "${l.name}": "${twin.name}" here listens to the same station and is kept`);
        continue;
      }
      const nl = structuredClone(l);
      const replaced = place(cfg.loggers, nl, 'logger', 40, 'Logger');
      radioIds.logger.set(l.id, nl.id);
      if (replaced) replacedRadios.push({ source: 'logger', id: nl.id });
    }
    this.#importRules(cfg, f, resolve, radioIds, replacedRadios, res);
    if (network && f.network) {
      cfg.settings.network = { ...f.network };
      res.replaced.push('Network setting');
    }
  }

  /**
   * The order of the rules is their priority. A rule that exists already keeps its place and is not doubled. The own
   * rules of a replaced radio come from the file: a changed one takes the place of the old one (same id), one that is
   * not in the file goes. Everything else is added behind the rules here (ranks below them).
   */
  #importRules(cfg, f, resolve, radioIds, replaced, res) {
    const content = ({ id: _id, ...rest }) => JSON.stringify(Object.entries(rest).sort(([a], [b]) => (a < b ? -1 : 1)));
    const places = cfg.rules.map((rule) => ({
      rule, own: rule.radioIds !== null && rule.radioIds.some((id) => replaced.some((x) => x.id === id && x.source === rule.source)),
      left: replaced.reduce((list, x) => withoutRadio(list, x.id, x.source).rules, [rule])[0] || null,
    }));
    const known = new Map(places.map((p) => [content(p.rule), p]));
    const fresh = [];
    for (const rule of f.rules) {
      const nr = {
        ...structuredClone(rule), onButtonId: resolve(rule.onButtonId), offButtonId: resolve(rule.offButtonId),
        radioIds: rule.radioIds === null ? null : rule.radioIds.map((id) => (radioIds[rule.source] || radioIds.flex).get(id) ?? id),
      };
      if (!nr.onButtonId) continue;
      const twin = known.get(content(nr));
      if (twin) {
        twin.left = twin.rule;
        continue;
      }
      known.set(content(nr), { rule: nr });
      fresh.push(nr);
    }
    const ids = new Set(cfg.rules.map((x) => x.id));
    for (const nr of fresh) {
      const at = places.find((p) => p.own && p.rule.id === nr.id);
      if (at && !at.left) {
        at.left = nr;
        res.replaced.push(`Rule "${nr.name}"`);
        continue;
      }
      if (ids.has(nr.id)) nr.id = freeId(nr.name, ids);
      ids.add(nr.id);
      if (at) places.splice(places.indexOf(at), 0, { rule: nr, own: false, left: nr });
      else places.push({ rule: nr, own: false, left: nr });
      res.added.push(`Rule "${nr.name}"`);
    }
    cfg.rules = places.map((p) => p.left).filter(Boolean);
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
    const lost = (id) => !titles.has(lower(titleOf.get(id) || ''));
    for (const rule of cfg.rules) {
      if (lost(rule.onButtonId)) out.push(`Rule "${rule.name}" dropped (button "${titleOf.get(rule.onButtonId)}" is not in the file)`);
      else if (rule.offButtonId && lost(rule.offButtonId)) out.push(`Rule "${rule.name}": OFF button "${titleOf.get(rule.offButtonId)}" is not in the file (set to none)`);
    }
    for (const s of cfg.schedules) if (lost(s.buttonId)) out.push(`Schedule "${s.name}" dropped (button "${titleOf.get(s.buttonId)}" is not in the file)`);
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
    for (const k of ['rules', 'loggers']) if (file[k] !== undefined && !Array.isArray(file[k])) fail(k, 'must be a list');
    // the parts are migrated like a configuration of their schema version (devices, radios, buttons, groups)
    let doc;
    try {
      doc = configMigrations.run({
        schemaVersion: file.schemaVersion, devices: file.devices || [], flexRadios: file.flexRadios || [], loggers: file.loggers || [],
        rules: file.rules || [], buttons: file.buttons || [], groups: file.groups || [], settings: {},
        ...(Array.isArray(file.dashboards) ? { dashboards: file.dashboards } : {}),
      }).doc;
    } catch (e) {
      fail('schemaVersion', e.message);
    }
    const refs = file.refs && typeof file.refs === 'object' ? file.refs : {};
    const f = {
      kind: file.kind, app: file.app || null, createdAt: file.createdAt || null, createdBy: file.createdBy || null,
      buttons: doc.buttons, dashboards: doc.dashboards || [], groups: doc.groups, devices: doc.devices, flexRadios: doc.flexRadios, loggers: doc.loggers, rules: doc.rules,
      network: file.network && typeof file.network === 'object' ? file.network : null,
      refs: {
        devices: Array.isArray(refs.devices) ? refs.devices : [], radios: Array.isArray(refs.radios) ? refs.radios : [],
        buttons: Array.isArray(refs.buttons) ? refs.buttons : [],
      },
    };
    const arrays = { chain: ['buttons'], setup: ['buttons', 'groups'], dashboard: ['buttons', 'groups', 'dashboards'], devices: ['devices', 'flexRadios'], snapshot: [] }[f.kind];
    for (const k of arrays) if (!Array.isArray(file[k])) fail(k, 'must be a list');
    if (f.kind === 'chain' && f.buttons.length !== 1) fail('buttons', 'a chain file holds exactly one button');
    if (f.kind === 'dashboard' && f.dashboards.length !== 1) fail('dashboards', 'a dashboard file holds exactly one dashboard');
    this.#checkShapes(f);
    if (f.kind === 'dashboard') f.groups = f.groups.map((g) => ({ ...g, dashboardId: f.dashboards[0].id }));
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
    f.dashboards.forEach((d, i) => {
      if (!d || typeof d !== 'object' || typeof d.name !== 'string' || typeof d.id !== 'string') issues.push({ path: `dashboards[${i}]`, message: 'is not a valid dashboard' });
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
      if (!r || typeof r !== 'object' || typeof r.name !== 'string' || typeof r.id !== 'string') {
        issues.push({ path: `flexRadios[${i}]`, message: 'is not a valid Flex radio' });
      }
    });
    f.loggers.forEach((l, i) => {
      if (!l || typeof l !== 'object' || typeof l.name !== 'string' || typeof l.id !== 'string') issues.push({ path: `loggers[${i}]`, message: 'is not a valid logger' });
    });
    f.rules.forEach((r, i) => {
      if (!r || typeof r !== 'object' || typeof r.name !== 'string' || typeof r.id !== 'string'
        || (r.radioIds !== null && !Array.isArray(r.radioIds))) issues.push({ path: `rules[${i}]`, message: 'is not a valid rule' });
    });
    if (issues.length) throw new ValidationError(issues);
  }
}

module.exports = { TransferService, refsOfButtons, remapButton, EXPORT_FORMAT: FORMAT };
