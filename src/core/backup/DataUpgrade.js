'use strict';
const { configMigrations, usersMigrations, tokensMigrations, snapshotMigrations } = require('../model/Migrations');
const { TokenService } = require('../auth/TokenService');
const { UserService } = require('../auth/UserService');
const { envelope, prepareConfig, readRaw, usableSnapshots } = require('./BackupFormat');

const META = 'meta.json';
const META_VERSION = 1;

/** Why SSA² cannot start normally; the app then runs the recovery page instead (user decision 2026-12-15). */
class StartupError extends Error {
  /** @param {{reason:'newer'|'invalid'|'unreadable', part:string, issues?:object[]}} info */
  constructor(message, { reason, part, issues = [] }) {
    super(message);
    this.name = 'StartupError';
    Object.assign(this, { reason, part, issues });
  }
}

/**
 * Runs before any service loads its data (plan phase 10, update safety):
 * 1. reads every data file as stored and migrates it IN MEMORY, checking the result;
 * 2. anything newer than this software, unreadable or invalid -> StartupError, nothing on disk is changed;
 * 3. a version change or a pending migration -> full backup of the old files first
 *    (backups/pre-update-<old>-<new>-<stamp>.json, the last 5 are kept), then the migrated files are written;
 * 4. meta.json records the software version that last ran on this data.
 */
class DataUpgrade {
  /** @param {{store, backups:import('./BackupStore').BackupStore, clock, app:{name:string, version:string}}} deps */
  constructor({ store, backups, clock, app }) {
    Object.assign(this, { store, backups, clock, app });
  }

  /** @returns {Promise<{from:string|null, backup:string|null, migrated:string[]}>} */
  async run() {
    const meta = await this.store.read(META).catch(() => null);
    const from = meta && typeof meta.appVersion === 'string' ? meta.appVersion : null;
    let raw;
    try {
      raw = await readRaw(this.store);
    } catch (e) {
      throw new StartupError(`${e.file} cannot be read: ${e.message}`, { reason: 'unreadable', part: e.file });
    }
    const out = { from, backup: null, migrated: [] };
    const fresh = raw.config === null && raw.users === null && raw.tokens === null && raw.snapshots.length === 0;
    if (!fresh) {
      const writes = this.#migrate(raw, out.migrated);
      if (out.migrated.length || from !== this.app.version) {
        const doc = envelope({
          kind: 'pre-update', app: { name: this.app.name, version: from || 'unknown' }, clock: this.clock,
          config: raw.config, users: raw.users, tokens: raw.tokens, snapshots: usableSnapshots(raw.snapshots),
        });
        out.backup = await this.backups.save('pre-update', doc, `${from || 'unknown'}-${this.app.version}`);
      }
      for (const [name, doc] of writes) await this.store.write(name, doc);
    }
    await this.store.write(META, {
      schemaVersion: META_VERSION, appVersion: this.app.version, startedAt: new Date(this.clock.now()).toISOString(),
    });
    return out;
  }

  /** Every check before the first write. @returns {[string, object][]} documents to write */
  #migrate(raw, migrated) {
    const writes = [];
    const step = (file, migrations, doc, check) => {
      let res;
      try {
        res = migrations.run(doc);
      } catch (e) {
        const newer = Number.isInteger(doc && doc.schemaVersion) && doc.schemaVersion > migrations.current;
        throw new StartupError(`${file}: ${e.message.replace(/^\w+: /, '')}`, { reason: newer ? 'newer' : 'invalid', part: file });
      }
      check(res.doc);
      if (res.migrated) {
        migrated.push(file);
        writes.push([file, res.doc]);
      }
    };
    if (raw.config !== null) {
      step('config.json', configMigrations, raw.config, (doc) => {
        try {
          prepareConfig(doc);
        } catch (e) {
          throw new StartupError(`config.json is not valid: ${e.message}`, { reason: 'invalid', part: 'config.json', issues: e.issues || [] });
        }
      });
    }
    if (raw.users !== null) {
      step('users.json', usersMigrations, raw.users, (doc) => {
        const issues = UserService.validateDoc(doc);
        if (issues.length) throw new StartupError('users.json is not valid', { reason: 'invalid', part: 'users.json', issues });
      });
    }
    if (raw.tokens !== null) {
      step('tokens.json', tokensMigrations, raw.tokens, (doc) => {
        const issues = TokenService.validateDoc(doc);
        if (issues.length) throw new StartupError('tokens.json is not valid', { reason: 'invalid', part: 'tokens.json', issues });
      });
    }
    for (const { file, doc } of raw.snapshotFiles) {
      if (typeof doc !== 'object' || !Number.isInteger(doc.schemaVersion)) continue; // skipped by the list, as before
      step(file, snapshotMigrations, doc, () => {});
    }
    return writes;
  }
}

module.exports = { DataUpgrade, StartupError, META_FILE: META };
