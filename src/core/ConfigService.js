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

  /** Validates and stores `next`; `baseRevision` must be the revision the caller has read. */
  async save(next, baseRevision) {
    if (baseRevision !== this.revision) throw new ConflictError(this.revision);
    const doc = { ...structuredClone(next), schemaVersion: this.migrations.current };
    this.validator.assertValid(doc);
    await this.store.write(FILE, doc);
    this.config = doc;
    this.revision += 1;
    for (const fn of this.listeners) fn(this.get(), this.revision);
    return this.revision;
  }

  /** Migrates and validates a configuration from elsewhere (backup); throws without changing anything. */
  prepare(raw) {
    const { doc } = this.migrations.run(raw);
    const issues = this.validator.validate(doc);
    if (issues.length) throw new ValidationError(issues.map((i) => ({ ...i, path: `config ${i.path}` })));
    return doc;
  }

  /** Replaces the configuration regardless of the revision (backup restore); `doc` comes from prepare(). */
  async replace(doc) {
    this.validator.assertValid(doc);
    await this.store.write(FILE, doc);
    this.config = structuredClone(doc);
    this.revision += 1;
    for (const fn of this.listeners) fn(this.get(), this.revision);
    return this.revision;
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}

module.exports = { ConfigService, ConflictError };
