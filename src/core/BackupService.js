'use strict';
const { RefusedError } = require('./exec/RefusedError');
const { envelope, prepareBackup, summarize, usableSnapshots, SNAP_DIR, BACKUP_FORMAT } = require('./backup/BackupFormat');

/**
 * Complete backup in one JSON document (user decision 2026-12-15, format in backup/BackupFormat.js): configuration,
 * users (password hashes), API tokens (plain), snapshots; no log.
 * Restore checks every part first (older schema versions are migrated), keeps the current state as an automatic
 * pre-restore backup (data/backups), then replaces everything; the users service ends all sessions. Refused while
 * a live chain runs.
 */
class BackupService {
  /**
   * @param {{store:import('./ports').IStore, config:import('./ConfigService').ConfigService,
   *          users:import('./auth/UserService').UserService, tokens:import('./auth/TokenService').TokenService,
   *          engine:{busy:number}, clock:import('./ports').IClock, app:{name:string, version:string},
   *          backups?:import('./backup/BackupStore').BackupStore,
   *          log?:import('./ports').IRunLog, onLogError?:(e:Error)=>void}} deps
   */
  constructor({ store, config, users, tokens, engine, clock, app, backups = null, log = null, audit = null, onLogError = () => {} }) {
    Object.assign(this, { store, config, users, tokens, engine, clock, app, backups, log, audit, onLogError });
  }

  async export({ user, kind = 'manual' } = {}) {
    const names = await this.store.list(SNAP_DIR);
    const docs = (await Promise.all(names.map((f) => this.store.read(`${SNAP_DIR}/${f}`).catch(() => null)))).filter(Boolean);
    return envelope({
      kind, app: this.app, clock: this.clock, user: user || null, config: this.config.get(),
      users: await this.store.read('users.json'), tokens: await this.store.read('tokens.json'),
      snapshots: usableSnapshots(docs),
    });
  }

  /** Keeps the current state in data/backups as `kind` (before reset, import, restore, clone). @returns file name */
  async keep(kind, { user } = {}) {
    if (!this.backups) throw new Error('no backup store');
    return this.backups.save(kind, await this.export({ user, kind }));
  }

  /** Checks a backup without changing anything; returns what a restore would bring. */
  preview(backup) {
    return summarize(backup, prepareBackup(backup));
  }

  /**
   * Replaces configuration, users, tokens and snapshots. Every session ends (users 'replaced').
   * `kind` names the automatic backup of the current state ('pre-restore', 'pre-clone'); null = none.
   * `keepNetwork`: the network setting of this instance stays (clone: user decision 2026-12-15).
   */
  async restore(backup, { user, kind = 'pre-restore', title = 'Backup restore', keepNetwork = false } = {}) {
    if (this.engine.busy > 0) throw new RefusedError('a chain is running; wait for it to end or stop it, then restore', { code: 'busy' });
    const p = prepareBackup(backup);
    if (keepNetwork) {
      const net = this.config.get().settings.network;
      if (net) p.config.settings.network = net;
      else delete p.config.settings.network;
    }
    const saved = kind && this.backups ? await this.keep(kind, { user }) : null;
    await this.replaceAll(p, { user, action: 'restore' });
    if (this.audit) {
      this.audit.record({
        user: user || null, action: 'restore',
        text: `${title}: backup of ${backup.createdAt || 'unknown date'} restored (users, tokens, snapshots replaced)${saved ? `; previous state in backups/${saved}` : ''}`,
      });
    }
    if (this.log) {
      this.log.append({
        t: new Date(this.clock.now()).toISOString(), event: 'restore', user: user || null, title, from: backup.createdAt || null, backup: saved,
      }).catch(this.onLogError);
    }
    await this.users.replace(p.users); // last: it ends every session, also the one of the caller
    return { ...summarize(backup, p), backup: saved };
  }

  /** Writes prepared parts through the services (snapshots, tokens, config); users are left to the caller. */
  async replaceAll(p, meta = {}) {
    const old = await this.store.list(SNAP_DIR);
    const keep = new Set(p.snapshots.map((s) => `${s.name}.json`));
    for (const s of p.snapshots) await this.store.write(`${SNAP_DIR}/${s.name}.json`, s);
    for (const f of old) if (!keep.has(f)) await this.store.remove(`${SNAP_DIR}/${f}`);
    await this.tokens.replace(p.tokens);
    await this.config.replace(p.config, meta);
  }
}

module.exports = { BackupService, BACKUP_FORMAT };
