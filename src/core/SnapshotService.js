'use strict';
const { SnapshotValidator, SNAPSHOT_NAME } = require('./model/SnapshotValidator');
const { ValidationError } = require('./model/Issues');
const { RefusedError } = require('./exec/RefusedError');

const DIR = 'snapshots';
const BANK_DELAY_MS = 100; // wait after each bank when loading, as the old SSA did (decision 2026-12-15)

/**
 * Station snapshots ("cqww2025cw"): the value of every bank of the chosen devices, read from the live status.
 * Saving is refused when a chosen device is offline or has not reported a status (decision 2026-12-15).
 * Loading runs like a chain through the ExecutionEngine: one S/<bank>/<value> per bank, BANK_DELAY_MS after each,
 * so TX queue, override, conflict rule and rollback apply as for buttons.
 * File: snapshots/<name>.json {schemaVersion, name, createdAt, createdBy, devices:[{deviceId, name, banks}]}.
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
      return { deviceId: d.id, name: d.name, banks: info.status.values.slice(0, d.banks) };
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
   * Starts loading a snapshot (or its test run). Devices that no longer exist are skipped; banks above the
   * device's current bank count too. @returns {{run:object, skipped:string[]}}
   */
  async load(name, { user, dryRun = false }) {
    const doc = await this.get(name);
    const cfg = this.config.get();
    const steps = [];
    const skipped = [];
    for (const d of doc.devices) {
      const dev = cfg.devices.find((x) => x.id === d.deviceId);
      if (!dev) {
        skipped.push(`${d.name || d.deviceId} (device no longer exists)`);
        continue;
      }
      if (d.banks.length > dev.banks) skipped.push(`${dev.name} banks ${dev.banks}-${d.banks.length - 1} (device has ${dev.banks} banks now)`);
      d.banks.slice(0, dev.banks).forEach((value, bank) => {
        steps.push({ type: 'dc3', deviceId: dev.id, action: 'bank', bank, value, delayMs: BANK_DELAY_MS });
      });
    }
    if (steps.length === 0) throw new RefusedError(`snapshot "${name}" has nothing to switch: ${skipped.join('; ')}`, { code: 'empty' });
    const button = { id: `snapshot-${doc.name}`, title: `Snapshot ${doc.name}`, steps, errorSteps: [] };
    const run = this.engine.runAdHoc(button, { user, dryRun, source: 'snapshot' });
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
    const e = new Error(`snapshot "${name}" does not exist`);
    e.name = 'NotFoundError';
    return e;
  }

  #log(extra) {
    const entry = { t: new Date(this.clock.now()).toISOString(), ...extra };
    for (const k of Object.keys(entry)) if (entry[k] === undefined || entry[k] === '') delete entry[k];
    this.log.append(entry).catch(this.onLogError);
  }
}

module.exports = { SnapshotService, BANK_DELAY_MS };
