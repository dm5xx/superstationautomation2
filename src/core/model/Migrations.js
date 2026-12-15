'use strict';

/**
 * Brings a stored document up to the current schemaVersion, one step at a time. `steps[n]` turns version n into
 * version n + 1 and must not mutate its input. A document newer than the software is refused: it was written by
 * a later release and an older one could lose data by saving it.
 */
class Migrations {
  constructor(kind, current, steps = {}) {
    this.kind = kind;
    this.current = current;
    this.steps = steps;
  }

  /** @returns {{doc: object, migrated: boolean, from: number}} */
  run(doc) {
    const from = doc.schemaVersion;
    if (!Number.isInteger(from) || from < 1) throw new Error(`${this.kind}: schemaVersion missing or invalid`);
    if (from > this.current) {
      throw new Error(`${this.kind}: schemaVersion ${from} is newer than this software (${this.current}); update SSA²`);
    }
    let out = doc;
    for (let v = from; v < this.current; v++) {
      const step = this.steps[v];
      if (!step) throw new Error(`${this.kind}: no migration from schemaVersion ${v}`);
      out = { ...step(out), schemaVersion: v + 1 };
    }
    return { doc: out, migrated: out !== doc, from };
  }
}

const CONFIG_VERSION = 3;
const USERS_VERSION = 1;
const SNAPSHOT_VERSION = 1;
const TOKENS_VERSION = 1;

const configMigrations = new Migrations('config', CONFIG_VERSION, {
  // v2 (phase 4): automatic frequency rules can be switched off per radio; existing radios start with them off
  1: (doc) => ({ ...doc, flexRadios: (doc.flexRadios || []).map((r) => ({ rulesEnabled: false, ...r })) }),
  // v3 (phase 5): station-wide settings; the daily update check starts switched on (user decision 2026-12-15)
  2: (doc) => ({ ...doc, settings: { updateCheck: true, ...(doc.settings || {}) } }),
});
const usersMigrations = new Migrations('users', USERS_VERSION);
const snapshotMigrations = new Migrations('snapshot', SNAPSHOT_VERSION);
const tokensMigrations = new Migrations('tokens', TOKENS_VERSION);

function emptyConfig() {
  return { schemaVersion: CONFIG_VERSION, devices: [], flexRadios: [], buttons: [], groups: [], settings: { updateCheck: true } };
}

module.exports = {
  Migrations, configMigrations, usersMigrations, snapshotMigrations, tokensMigrations, emptyConfig,
  CONFIG_VERSION, USERS_VERSION, SNAPSHOT_VERSION, TOKENS_VERSION,
};
