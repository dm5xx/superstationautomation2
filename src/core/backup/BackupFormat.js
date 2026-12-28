'use strict';
const { ValidationError } = require('../model/Issues');
const { configMigrations, usersMigrations, tokensMigrations, snapshotMigrations } = require('../model/Migrations');
const { ConfigValidator } = require('../model/ConfigValidator');
const { SnapshotValidator } = require('../model/SnapshotValidator');
const { UserService } = require('../auth/UserService');
const { TokenService } = require('../auth/TokenService');

const FORMAT = 1;
const SNAP_DIR = 'snapshots';
const EMPTY_USERS = Object.freeze({ schemaVersion: 1, users: [] });
const EMPTY_TOKENS = Object.freeze({ schemaVersion: 1, tokens: [] });

/**
 * The SSA² backup document (user decision 2026-12-15) and the checks around it, without any service: used by the
 * live BackupService, the start-up data upgrade (pre-update backups) and the recovery mode.
 * Shape: {ssaBackup:1, kind?, app:{name, version}, createdAt, createdBy, config, users:<users.json>,
 * tokens:<tokens.json>, snapshots:[<snapshot docs>]}. Parts may carry older schema versions; prepare() migrates.
 */
const configValidator = new ConfigValidator();
const snapshotValidator = new SnapshotValidator();

function envelope({ kind = 'manual', app, clock, user = null, config, users, tokens, snapshots }) {
  return {
    ssaBackup: FORMAT, kind, app: { ...app }, createdAt: new Date(clock.now()).toISOString(), createdBy: user,
    config, users: users || { ...EMPTY_USERS }, tokens: tokens || { ...EMPTY_TOKENS }, snapshots: snapshots || [],
  };
}

/** Migrates and validates a configuration document; throws ValidationError (paths "config ...") or Error. */
function prepareConfig(raw) {
  const { doc } = configMigrations.run(raw);
  const issues = configValidator.validate(doc);
  if (issues.length) throw new ValidationError(issues.map((i) => ({ ...i, path: `config ${i.path}` })));
  return doc;
}

/** Checks every part of a backup (older schema versions are migrated). @returns {{config, users, tokens, snapshots}} */
function prepareBackup(b) {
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
    config = prepareConfig(b.config);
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
    prefixed(`snapshots[${i}]`, snapshotValidator.validate(doc));
    const key = doc.name.toLowerCase();
    if (seen.has(key)) fail(`snapshots[${i}].name`, `"${doc.name}" is listed twice`);
    seen.add(key);
    return doc;
  });
  return { config, users, tokens, snapshots };
}

/** What a restore of `b` (prepared as `p`) would bring. */
function summarize(b, p) {
  return {
    kind: b.kind || 'manual', app: b.app || null, createdAt: b.createdAt || null, createdBy: b.createdBy || null,
    devices: p.config.devices.length, flexRadios: p.config.flexRadios.length, loggers: p.config.loggers.length, buttons: p.config.buttons.length,
    groups: p.config.groups.length, users: p.users.users.map((u) => ({ name: u.name, role: u.role })),
    tokens: p.tokens.tokens.length, snapshots: p.snapshots.map((s) => s.name),
  };
}

/**
 * Reads the data files as they are on disk (no migration): config.json, users.json, tokens.json, snapshots/*.
 * A file that is not valid JSON throws (`e.file` names it) unless `tolerant`; then it is left out.
 */
async function readRaw(store, { tolerant = false } = {}) {
  const read = async (name) => {
    try {
      return await store.read(name);
    } catch (e) {
      if (tolerant) return null;
      e.file = name;
      throw e;
    }
  };
  const config = await read('config.json');
  const users = await read('users.json');
  const tokens = await read('tokens.json');
  const snapshotFiles = [];
  for (const f of await store.list(SNAP_DIR)) {
    const doc = await store.read(`${SNAP_DIR}/${f}`).catch(() => null); // a broken snapshot never stopped a start
    if (doc) snapshotFiles.push({ file: `${SNAP_DIR}/${f}`, doc });
  }
  return { config, users, tokens, snapshots: snapshotFiles.map((x) => x.doc), snapshotFiles };
}

/** Snapshot documents of a raw read that are worth keeping in a backup (valid after migration). */
function usableSnapshots(docs) {
  return docs.filter((d) => {
    try {
      return snapshotValidator.validate(snapshotMigrations.run(d).doc).length === 0;
    } catch {
      return false;
    }
  });
}

/**
 * Makes the snapshot folder hold exactly `snapshots`. Files that are not kept by their exact name are removed
 * FIRST: on a case-insensitive file system "CQWW.json" and "cqww.json" are the same file, so removing after the
 * write would delete the snapshot just written; on a case-sensitive one the old spelling would stay as a duplicate.
 */
async function replaceSnapshots(store, snapshots) {
  const old = await store.list(SNAP_DIR);
  const keep = new Set(snapshots.map((s) => `${s.name}.json`));
  for (const f of old) if (!keep.has(f)) await store.remove(`${SNAP_DIR}/${f}`);
  for (const s of snapshots) await store.write(`${SNAP_DIR}/${s.name}.json`, s);
}

/** Writes prepared parts straight into the data directory (recovery mode: no services are running). */
async function writeParts(store, p) {
  await replaceSnapshots(store, p.snapshots);
  await store.write('tokens.json', p.tokens);
  await store.write('config.json', p.config);
  await store.write('users.json', p.users);
}

module.exports = {
  BACKUP_FORMAT: FORMAT, SNAP_DIR, envelope, prepareConfig, prepareBackup, summarize, readRaw, usableSnapshots, writeParts, replaceSnapshots,
};
