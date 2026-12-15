'use strict';
const { usersMigrations } = require('../model/Migrations');
const { envelope, prepareBackup, summarize, readRaw, usableSnapshots, writeParts } = require('./BackupFormat');
const { META_FILE } = require('./DataUpgrade');

class RecoveryAuthError extends Error {
  constructor() {
    super('wrong admin name or password (use an admin of the backup or of the current data)');
    this.status = 401;
  }
}

/**
 * Recovery mode (user decision 2026-12-15): SSA² could not start on its data (newer schema = downgrade, failed
 * migration, unreadable or invalid file). Nothing runs; the page lists data/backups and restores one after an admin
 * login. Accepted admins: those of the chosen backup or those of the current users.json when it can be read.
 * The backup matching a downgrade is the pre-update backup this version left behind when it was updated
 * (label "<this version>-<newer>").
 */
class RecoveryService {
  /**
   * @param {{store, backups:import('./BackupStore').BackupStore, hasher:import('../ports').IPasswordHasher,
   *          clock, app:{name:string, version:string}, error:import('./DataUpgrade').StartupError}} deps
   */
  constructor({ store, backups, hasher, clock, app, error, audit = null }) {
    Object.assign(this, { store, backups, hasher, clock, app, error, audit });
  }

  async state() {
    const list = await this.backups.list();
    const matching = this.error.reason === 'newer'
      ? (list.find((b) => b.kind === 'pre-update' && b.label && b.label.startsWith(`${this.app.version}-`)) || null) : null;
    return {
      recovery: true, app: { ...this.app },
      error: { message: this.error.message, reason: this.error.reason, part: this.error.part, issues: this.error.issues },
      backups: list.map((b) => ({ ...b, matching: Boolean(matching && b.name === matching.name) })),
    };
  }

  /** Checks a backup without changing anything. */
  async preview(name) {
    const doc = await this.backups.read(name);
    return summarize(doc, prepareBackup(doc));
  }

  /**
   * Restores backup `name` straight into the data directory. The current files are kept first as a pre-restore
   * backup (as far as they can be read). The caller restarts SSA² afterwards.
   */
  async restore(name, { user, password }) {
    const doc = await this.backups.read(name);
    const p = prepareBackup(doc);
    if (!(await this.#admin(p.users, user, password))) throw new RecoveryAuthError();
    const raw = await readRaw(this.store, { tolerant: true });
    let saved = null;
    if (raw.config) {
      saved = await this.backups.save('pre-restore', envelope({
        kind: 'pre-restore', app: this.app, clock: this.clock, user, config: raw.config, users: raw.users,
        tokens: raw.tokens, snapshots: usableSnapshots(raw.snapshots),
      }));
    }
    await writeParts(this.store, p);
    if (this.audit) {
      await this.audit.record({
        user, action: 'restore',
        text: `Recovery mode (${this.error.reason}): backup ${name} restored${saved ? `; previous data in backups/${saved}` : ''}`,
      });
    }
    await this.store.write(META_FILE, { schemaVersion: 1, appVersion: this.app.version, startedAt: new Date(this.clock.now()).toISOString() });
    return summarize(doc, p);
  }

  async #admin(backupUsers, name, password) {
    if (typeof name !== 'string' || typeof password !== 'string' || !name || !password) return false;
    const candidates = [...backupUsers.users];
    try {
      const current = await this.store.read('users.json');
      if (current) candidates.push(...(usersMigrations.run(current).doc.users || []));
    } catch { /* unreadable or newer: only the admins of the backup count */ }
    const key = name.toLowerCase();
    let ok = false;
    for (const u of candidates) {
      if (!u || u.role !== 'admin' || typeof u.name !== 'string' || u.name.toLowerCase() !== key) continue;
      if (await this.hasher.verify(password, u.hash)) ok = true;
    }
    return ok;
  }
}

module.exports = { RecoveryService, RecoveryAuthError };
