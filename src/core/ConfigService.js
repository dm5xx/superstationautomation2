'use strict';
const { ConfigValidator } = require('./model/ConfigValidator');
const { configMigrations, emptyConfig } = require('./model/Migrations');
const { ValidationError } = require('./model/Issues');

const FILE = 'config.json';

class ConflictError extends Error {
  constructor(current) {
    super(`configuration was changed meanwhile (revision ${current}); reload and apply the change again`);
    this.name = 'ConflictError';
    this.current = current;
  }
}

/**
 * Owns config.json: loads (migrating older schema versions), validates every save, hands out copies.
 * `revision` grows with each save; a save names the revision it was based on, so two editors cannot silently
 * overwrite each other.
 */
class ConfigService {
  /** @param {import('./ports').IStore} store */
  constructor(store, validator = new ConfigValidator(), migrations = configMigrations) {
    this.store = store;
    this.validator = validator;
    this.migrations = migrations;
    this.config = null;
    this.revision = 0;
    this.listeners = new Set();
  }

  async load() {
    const raw = await this.store.read(FILE);
    if (raw === null) {
      this.config = emptyConfig();
      await this.store.write(FILE, this.config);
    } else {
      const { doc, migrated } = this.migrations.run(raw);
      const issues = this.validator.validate(doc);
      if (issues.length) throw new ValidationError(issues.map((i) => ({ ...i, path: `${FILE} ${i.path}` })));
      this.config = doc;
      if (migrated) await this.store.write(FILE, doc);
    }
    this.revision = 1;
    return this.get();
  }

  get() {
    return structuredClone(this.config);
  }

  /**
   * Validates and stores `next`; `baseRevision` must be the revision the caller has read.
   * `meta` {user, action} goes to the listeners (audit log, phase 10).
   */
  async save(next, baseRevision, meta = {}) {
    if (baseRevision !== this.revision) throw new ConflictError(this.revision);
    const doc = { ...structuredClone(next), schemaVersion: this.migrations.current };
    this.validator.assertValid(doc);
    return this.#store(doc, meta);
  }

  /** Replaces the configuration regardless of the revision (backup restore, import, reset); `doc` must be
   * migrated already (backup/BackupFormat.prepareConfig). */
  async replace(doc, meta = {}) {
    this.validator.assertValid(doc);
    return this.#store(structuredClone(doc), meta);
  }

  async #store(doc, meta) {
    await this.store.write(FILE, doc);
    const prev = this.config;
    this.config = doc;
    this.revision += 1;
    const info = { prev: structuredClone(prev), user: meta.user || null, action: meta.action || 'config' };
    for (const fn of this.listeners) fn(this.get(), this.revision, info);
    return this.revision;
  }

  /** fn(config, revision, {prev, user, action}) after every save / replace. */
  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}

module.exports = { ConfigService, ConflictError };
