'use strict';
const { ValidationError } = require('./model/Issues');
const { usersMigrations, tokensMigrations, snapshotMigrations } = require('./model/Migrations');
const { SnapshotValidator } = require('./model/SnapshotValidator');
const { UserService } = require('./auth/UserService');
const { TokenService } = require('./auth/TokenService');
const { RefusedError } = require('./exec/RefusedError');

const FORMAT = 1;
const SNAP_DIR = 'snapshots';

/**
 * Complete backup in one JSON document (user decision 2026-12-15): configuration, users (password hashes), API
 * tokens (plain), snapshots; no log. Shape: {ssaBackup:1, app:{name, version}, createdAt, createdBy, config,
 * users:<users.json>, tokens:<tokens.json>, snapshots:[<snapshot docs>]}.
 * Restore checks every part first (older schema versions are migrated), then replaces everything; the users
 * service ends all sessions. Refused while a live chain runs.
 */
class BackupService {
  /**
   * @param {{store:import('./ports').IStore, config:import('./ConfigService').ConfigService,
   *          users:UserService, tokens:TokenService, engine:{busy:number}, clock:import('./ports').IClock,
   *          app:{name:string, version:string}, log?:import('./ports').IRunLog, onLogError?:(e:Error)=>void}} deps
   */
  constructor({ store, config, users, tokens, engine, clock, app, log = null, onLogError = () => {} }) {
    Object.assign(this, { store, config, users, tokens, engine, clock, app, log, onLogError });
    this.snapshotValidator = new SnapshotValidator();
  }

  async export({ user } = {}) {
    const names = await this.store.list(SNAP_DIR);
    const snapshots = (await Promise.all(names.map((f) => this.store.read(`${SNAP_DIR}/${f}`).catch(() => null))))
      .filter((d) => d && this.snapshotValidator.validate(d).length === 0);
    return {
      ssaBackup: FORMAT, app: { ...this.app }, createdAt: new Date(this.clock.now()).toISOString(), createdBy: user || null,
      config: this.config.get(),
      users: (await this.store.read('users.json')) || { schemaVersion: 1, users: [] },
      tokens: (await this.store.read('tokens.json')) || { schemaVersion: 1, tokens: [] },
      snapshots,
    };
  }

  /** Checks a backup without changing anything; returns what a restore would bring. */
  preview(backup) {
    const p = this.#prepare(backup);
    return {
      app: backup.app || null, createdAt: backup.createdAt || null, createdBy: backup.createdBy || null,
      devices: p.config.devices.length, flexRadios: p.config.flexRadios.length, buttons: p.config.buttons.length,
      groups: p.config.groups.length, users: p.users.users.map((u) => ({ name: u.name, role: u.role })),
      tokens: p.tokens.tokens.length, snapshots: p.snapshots.map((s) => s.name),
    };
  }

  /** Replaces configuration, users, tokens and snapshots. Every session ends (users 'replaced'). */
  async restore(backup, { user } = {}) {
    if (this.engine.busy > 0) throw new RefusedError('a chain is running; wait for it to end or stop it, then restore', { code: 'busy' });
    const p = this.#prepare(backup);
    const old = await this.store.list(SNAP_DIR);
    const keep = new Set(p.snapshots.map((s) => `${s.name}.json`));
    for (const s of p.snapshots) await this.store.write(`${SNAP_DIR}/${s.name}.json`, s);
    for (const f of old) if (!keep.has(f)) await this.store.remove(`${SNAP_DIR}/${f}`);
    await this.tokens.replace(p.tokens);
    await this.config.replace(p.config);
    if (this.log) {
      this.log.append({ t: new Date(this.clock.now()).toISOString(), event: 'restore', user: user || null, title: 'Backup restore', from: backup.createdAt || null })
        .catch(this.onLogError);
    }
    await this.users.replace(p.users); // last: it ends every session, also the one of the caller
    return this.preview(backup);
  }

  #prepare(b) {
    const fail = (path, message) => { throw new ValidationError([{ path, message }]); };
    if (!b || typeof b !== 'object' || Array.isArray(b)) fail('$', 'is not a backup file');
    if (b.ssaBackup !== FORMAT) fail('ssaBackup', b.ssaBackup > FORMAT ? 'was written by a newer SSA²; update first' : 'is not an SSA² backup file');
    const prefixed = (part, issues) => {
      if (issues.length) throw new ValidationError(issues.map((i) => ({ ...i, path: `${part} ${i.path}` })));
    };
    const migrate = (part, m, doc) => {
      try {
        return m.run(doc).doc;
      } catch (e) {
        return fail(part, e.message);
      }
    };
    if (!b.config || typeof b.config !== 'object') fail('config', 'is missing');
    let config;
    try {
      config = this.config.prepare(b.config);
    } catch (e) {
      if (e.issues) throw e;
      fail('config', e.message);
    }
    const users = migrate('users', usersMigrations, b.users || {});
    prefixed('users', UserService.validateDoc(users));
    const tokens = migrate('tokens', tokensMigrations, b.tokens || {});
    prefixed('tokens', TokenService.validateDoc(tokens));
    if (!Array.isArray(b.snapshots)) fail('snapshots', 'must be a list');
    const seen = new Set();
    const snapshots = b.snapshots.map((s, i) => {
      const doc = migrate(`snapshots[${i}]`, snapshotMigrations, s || {});
      prefixed(`snapshots[${i}]`, this.snapshotValidator.validate(doc));
      const key = doc.name.toLowerCase();
      if (seen.has(key)) fail(`snapshots[${i}].name`, `"${doc.name}" is listed twice`);
      seen.add(key);
      return doc;
    });
    return { config, users, tokens, snapshots };
  }
}

module.exports = { BackupService, BACKUP_FORMAT: FORMAT };
