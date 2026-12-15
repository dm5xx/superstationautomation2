'use strict';

const DIR = 'backups';
/** Automatic backups and how many of each kind are kept (user decision 2026-12-15: pre-update 5, others 10). */
const KEEP = Object.freeze({
  'pre-update': 5, 'pre-restore': 10, 'pre-reset': 10, 'pre-factory-reset': 10, 'pre-import': 10, 'pre-clone': 10,
});
const KINDS = Object.keys(KEEP).sort((a, b) => b.length - a.length); // longest first when a name is parsed
const LABEL = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,60}$/;
const STAMP = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-(\d{3})$/;

class BackupNotFound extends Error {
  constructor(name) {
    super(`backup "${name}" not found`);
    this.status = 404;
  }
}

/**
 * Automatic backups in data/backups: `<kind>-[<label>-]<UTC stamp>.json`, e.g.
 * pre-update-0.1.2-0.2.0-20261215-103000-123.json. Each save keeps only the newest KEEP[kind] files of its kind.
 * Names are parsed, never trusted: read/remove accept only names this store would write.
 */
class BackupStore {
  /** @param {{store:import('../ports').IStore, clock:import('../ports').IClock}} deps */
  constructor({ store, clock }) {
    this.store = store;
    this.clock = clock;
    this.queue = Promise.resolve(); // saves one after the other (name choice + pruning)
  }

  static parse(file) {
    const base = typeof file === 'string' && file.endsWith('.json') ? file.slice(0, -5) : null;
    if (!base) return null;
    const kind = KINDS.find((k) => base.startsWith(`${k}-`));
    if (!kind) return null;
    const rest = base.slice(kind.length + 1);
    const stamp = rest.slice(-19);
    const m = STAMP.exec(stamp);
    if (!m) return null;
    let label = null;
    if (rest.length > 19) {
      if (rest[rest.length - 20] !== '-') return null;
      label = rest.slice(0, -20);
      if (!LABEL.test(label)) return null;
    }
    const createdAt = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], +m[7])).toISOString();
    return { name: file, kind, label, createdAt };
  }

  static stamp(ms) {
    const d = new Date(ms);
    const p = (n, w = 2) => String(n).padStart(w, '0');
    return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}`
      + `${p(d.getUTCSeconds())}-${p(d.getUTCMilliseconds(), 3)}`;
  }

  /** Stores `doc` as a new backup of `kind`; @returns {Promise<string>} the file name. */
  save(kind, doc, label = null) {
    const run = () => this.#save(kind, doc, label);
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => {});
    return next;
  }

  async #save(kind, doc, label) {
    if (!KEEP[kind]) throw new Error(`unknown backup kind "${kind}"`);
    const safe = label === null ? null : String(label).replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 60);
    if (safe !== null && !LABEL.test(safe)) throw new Error(`invalid backup label "${label}"`);
    const existing = new Set(await this.store.list(DIR));
    const nameAt = (ms) => `${kind}-${safe ? `${safe}-` : ''}${BackupStore.stamp(ms)}.json`;
    let ms = this.clock.now();
    while (existing.has(nameAt(ms))) ms += 1; // two saves in the same millisecond: never overwrite
    const name = nameAt(ms);
    await this.store.write(`${DIR}/${name}`, doc);
    await this.#prune(kind);
    return name;
  }

  /** @returns {Promise<{name, kind, label, createdAt}[]>} newest first */
  async list() {
    return (await this.store.list(DIR)).map((f) => BackupStore.parse(f)).filter(Boolean)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.name.localeCompare(a.name));
  }

  async read(name) {
    if (!BackupStore.parse(name)) throw new BackupNotFound(name);
    const doc = await this.store.read(`${DIR}/${name}`);
    if (doc === null) throw new BackupNotFound(name);
    return doc;
  }

  async remove(name) {
    if (!BackupStore.parse(name)) throw new BackupNotFound(name);
    await this.store.remove(`${DIR}/${name}`);
  }

  async #prune(kind) {
    const old = (await this.list()).filter((b) => b.kind === kind).slice(KEEP[kind]);
    for (const b of old) await this.store.remove(`${DIR}/${b.name}`);
  }
}

module.exports = { BackupStore, BackupNotFound, BACKUP_KINDS: KEEP };
