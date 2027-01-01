'use strict';
const { SnapshotValidator, SNAPSHOT_NAME } = require('./model/SnapshotValidator');
const { ValidationError, NotFoundError } = require('./model/Issues');
const { buttonsOf, orderedOf } = require('./exec/CommandBuilder');
const { RefusedError } = require('./exec/RefusedError');

const DIR = 'snapshots';
const BANK_DELAY_MS = 100; // wait after each bank when loading, as the old SSA did (decision 2026-12-15)

/**
 * Station snapshots ("cqww2025cw"): the value of every bank of the chosen devices, read from the live status.
 * Saving is refused when a chosen device is offline or has not reported a status (decision 2026-12-15).
 * Loading runs like a chain through the ExecutionEngine: one S/<bank>/<value> per bank, BANK_DELAY_MS after each,
 * so TX queue, override, conflict rule and rollback apply as for buttons.
 * File: snapshots/<name>.json {schemaVersion, name, createdAt, createdBy, devices:[{deviceId, name, banks,
 * buttons?}]} (buttons: virtual buttons that were on, per bank, null = the bank has none; only with DC3 API 1.1).
 */
class SnapshotService {
  /**
   * @param {{store:import('./ports').IStore, config:{get:()=>object},
   *          devices:import('./exec/DeviceRegistry').DeviceRegistry, engine:import('./exec/ExecutionEngine').ExecutionEngine,
   *          clock:import('./ports').IClock, log:import('./ports').IRunLog, onLogError?:(e:Error)=>void}} deps
   */
  constructor({ store, config, devices, engine, clock, log, onLogError = () => {} }) {
    Object.assign(this, { store, config, devices, engine, clock, log, onLogError });
    this.validator = new SnapshotValidator();
  }

  /** @returns {Promise<{name, createdAt, createdBy, devices:{deviceId, name, banks:number}[]}[]>} newest first */
  async list() {
    const files = await this.store.list(DIR);
    const docs = await Promise.all(files.map((f) => this.store.read(`${DIR}/${f}`).catch(() => null)));
    return docs.filter((d) => d && this.validator.validate(d).length === 0)
      .map((d) => ({
        name: d.name, createdAt: d.createdAt, createdBy: d.createdBy || null,
        devices: d.devices.map((x) => ({ deviceId: x.deviceId, name: x.name || x.deviceId, banks: x.banks.length })),
      }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async get(name) {
    this.#checkName(name);
    const stored = await this.#existing(name);
    const doc = stored ? await this.store.read(`${DIR}/${stored}.json`) : null;
    if (!doc) throw this.#notFound(name);
    const issues = this.validator.validate(doc);
    if (issues.length) throw new ValidationError(issues.map((i) => ({ ...i, path: `${name}.json ${i.path}` })));
    return doc;
  }

  /**
   * @param {string} name
   * @param {string[]} deviceIds
   * @param {{user:string, overwrite?:boolean}} opts
   */
  async save(name, deviceIds, { user, overwrite = false }) {
    this.#checkName(name);
    const cfg = this.config.get();
    if (!Array.isArray(deviceIds) || deviceIds.length === 0) {
      throw new ValidationError([{ path: 'devices', message: 'choose at least one device' }]);
    }
    const chosen = deviceIds.map((id, i) => {
      const d = cfg.devices.find((x) => x.id === id);
      if (!d) throw new ValidationError([{ path: `devices[${i}]`, message: `device "${id}" does not exist` }]);
      return d;
    });
    const missing = [];
    const devices = chosen.map((d) => {
      const info = this.devices.info(d.id);
      if (!info || !info.online || !info.status) {
        missing.push(d.name);
        return null;
      }
      const banks = info.status.values.slice(0, d.banks).map((_, b) => orderedOf(info.status, b)); // as ordered: a relay that waits belongs to it
      const buttons = banks.map((_, b) => buttonsOf(info.status, b));
      return { deviceId: d.id, name: d.name, banks, ...(buttons.some((v) => v !== null) ? { buttons } : {}) };
    });
    if (missing.length) {
      throw new RefusedError(`not saved: no status from ${missing.join(', ')} (offline or not reported yet)`, { code: 'offline' });
    }
    const existing = await this.#existing(name);
    if (existing && !overwrite) throw new RefusedError(`snapshot "${existing}" exists already`, { code: 'exists' });
    if (existing && existing !== name) await this.store.remove(`${DIR}/${existing}.json`);
    const doc = { schemaVersion: 1, name, createdAt: new Date(this.clock.now()).toISOString(), createdBy: user, devices };
    const issues = this.validator.validate(doc);
    if (issues.length) throw new ValidationError(issues);
    await this.store.write(`${DIR}/${name}.json`, doc);
    this.#log({ event: 'snapshot-save', user, title: `Snapshot ${name}`, reason: devices.map((d) => d.name).join(', ') });
    return doc;
  }

  async remove(name, { user }) {
    this.#checkName(name);
    const existing = await this.#existing(name);
    if (!existing) throw this.#notFound(name);
    await this.store.remove(`${DIR}/${existing}.json`);
    this.#log({ event: 'snapshot-delete', user, title: `Snapshot ${existing}` });
  }

  /**
   * What loading `doc` would do (phase 11, decision Q8): per stored device the device here (by id; for a file also
   * by name, case-insensitive), state ok | offline | missing, and per bank the value now and the stored one.
   * Banks above the device's current bank count are counted in extraBanks and never sent.
   */
  plan(doc, { byName = false } = {}) {
    const cfg = this.config.get();
    const lower = (t) => String(t || '').toLowerCase();
    const devices = doc.devices.map((d) => {
      const label = d.name || d.deviceId;
      let dev = cfg.devices.find((x) => x.id === d.deviceId);
      if (!dev && byName && d.name) dev = cfg.devices.find((x) => lower(x.name) === lower(d.name));
      if (!dev) return { deviceId: d.deviceId, name: label, target: null, state: 'missing', banks: [], extraBanks: 0 };
      const info = this.devices.info(dev.id);
      const banks = d.banks.slice(0, dev.banks).map((stored, bank) => {
        const now = this.devices.orderedValue(dev.id, bank);
        const on = buttonsOf(info && info.status, bank);
        if (on === null) return { bank, stored, now, changed: now !== stored };
        const buttons = (d.buttons && d.buttons[bank]) || 0;
        return { bank, stored, now, buttons, buttonsNow: on, changed: now !== stored || on !== buttons };
      });
      return {
        deviceId: d.deviceId, name: label, target: { id: dev.id, name: dev.name }, state: info && info.online ? 'ok' : 'offline',
        banks, extraBanks: Math.max(0, d.banks.length - dev.banks),
      };
    });
    const unreachable = devices.filter((d) => d.state !== 'ok').map((d) => (d.state === 'missing' ? `${d.name} (not configured here)` : `${d.target.name} (offline)`));
    const changes = devices.filter((d) => d.state === 'ok').reduce((n, d) => n + d.banks.filter((b) => b.changed).length, 0);
    return { name: doc.name, createdAt: doc.createdAt, createdBy: doc.createdBy || null, devices, unreachable, changes };
  }

  /** Preview of a stored snapshot. */
  async preview(name) {
    return this.plan(await this.get(name));
  }

  /**
   * Starts loading a stored snapshot (or its test run). A live load is refused (409 code unreachable) while a stored
   * device is missing or offline, unless `reachableOnly`: then only the reachable devices are switched.
   * @returns {Promise<{run:object, skipped:string[]}>}
   */
  async load(name, { user, dryRun = false, reachableOnly = false, source = 'snapshot' }) {
    return this.#start(await this.get(name), { user, dryRun, reachableOnly, source, file: false });
  }

  /** Loads a snapshot from a file without saving it (`doc` validated by the caller, devices also matched by name). */
  loadFile(doc, { user, reachableOnly = false }) {
    return this.#start(doc, { user, dryRun: false, reachableOnly, source: 'snapshot', file: true });
  }

  #start(doc, { user, dryRun, reachableOnly, source, file }) {
    const p = this.plan(doc, { byName: file });
    if (!dryRun && p.unreachable.length && !reachableOnly) {
      throw new RefusedError(`snapshot "${doc.name}" not loaded: ${p.unreachable.join(', ')} not reachable. Load the reachable devices only, or try again later.`,
        { code: 'unreachable', unreachable: p.unreachable });
    }
    const steps = [];
    const skipped = [...p.unreachable];
    for (const d of p.devices) {
      if (!d.target || (d.state !== 'ok' && !dryRun)) continue;
      if (d.extraBanks) skipped.push(`${d.target.name}: banks above ${d.banks.length - 1} (the device has ${d.banks.length} now)`);
      for (const b of d.banks) steps.push({ type: 'dc3', deviceId: d.target.id, action: 'bank', bank: b.bank, value: b.stored, buttons: b.buttons ?? null, delayMs: BANK_DELAY_MS });
    }
    if (steps.length === 0) throw new RefusedError(`snapshot "${doc.name}" has nothing to switch: ${skipped.join('; ')}`, { code: 'empty' });
    const title = file ? `Snapshot ${doc.name} (file)` : `Snapshot ${doc.name}`;
    const button = { id: `snapshot-${file ? 'file-' : ''}${doc.name}`, title, steps, errorSteps: [] };
    const run = this.engine.runAdHoc(button, { user, dryRun, source });
    return { run, skipped };
  }

  #checkName(name) {
    if (typeof name !== 'string' || !SNAPSHOT_NAME.test(name)) {
      throw new ValidationError([{ path: 'name', message: 'use 1-60 letters, digits, _ or -' }]);
    }
  }

  /** Stored name that matches case-insensitively (file names are case-insensitive on Windows), else null. */
  async #existing(name) {
    const files = await this.store.list(DIR);
    const hit = files.find((f) => f.slice(0, -5).toLowerCase() === name.toLowerCase());
    return hit ? hit.slice(0, -5) : null;
  }

  #notFound(name) {
    return new NotFoundError(`snapshot "${name}" does not exist`);
  }

  #log(extra) {
    const entry = { t: new Date(this.clock.now()).toISOString(), ...extra };
    for (const k of Object.keys(entry)) if (entry[k] === undefined || entry[k] === '') delete entry[k];
    this.log.append(entry).catch(this.onLogError);
  }
}

module.exports = { SnapshotService, BANK_DELAY_MS };
