'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');

// segments may hold dots (backups/pre-update-0.1.2-0.2.0-...json) but never start with one (no ., .., hidden files)
const NAME = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*\.json$/;
const RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']); // Windows: target briefly held by a scanner/indexer

/**
 * IStore on a data directory. Writes go to a temp file in the same folder, are flushed and then renamed over the
 * target, so a crash leaves the old or the new document, never a half-written one. Writes to one name are
 * serialized.
 */
class JsonFileStore {
  constructor(dir) {
    this.dir = path.resolve(dir);
    this.queues = new Map();
    this.seq = 0;
  }

  #file(name) {
    if (typeof name !== 'string' || !NAME.test(name)) throw new Error(`invalid document name "${name}"`);
    return path.join(this.dir, ...name.split('/'));
  }

  async read(name) {
    const file = this.#file(name);
    let text;
    try {
      text = await fs.readFile(file, 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw e;
    }
    try {
      return JSON.parse(text);
    } catch (e) {
      throw new Error(`${name} is not valid JSON: ${e.message}`);
    }
  }

  write(name, doc) {
    const file = this.#file(name);
    const prev = this.queues.get(file) || Promise.resolve();
    const next = prev.catch(() => {}).then(() => this.#writeAtomic(file, `${JSON.stringify(doc, null, 2)}\n`));
    this.queues.set(file, next);
    return next.finally(() => {
      if (this.queues.get(file) === next) this.queues.delete(file);
    });
  }

  async #writeAtomic(file, text) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${++this.seq}.tmp`;
    const fh = await fs.open(tmp, 'w');
    try {
      await fh.writeFile(text, 'utf8');
      await fh.sync();
    } catch (e) {
      await fh.close().catch(() => {});
      await fs.rm(tmp, { force: true }).catch(() => {}); // disk full: no half-written temp file stays behind
      throw e;
    }
    await fh.close();
    for (let attempt = 0; ; attempt++) {
      try {
        await fs.rename(tmp, file);
        return;
      } catch (e) {
        if (!RETRY_CODES.has(e.code) || attempt >= 5) {
          await fs.rm(tmp, { force: true });
          throw e;
        }
        await new Promise((r) => setTimeout(r, 40 * (attempt + 1)));
      }
    }
  }

  async list(dir) {
    if (!/^[A-Za-z0-9_-]+$/.test(dir)) throw new Error(`invalid folder name "${dir}"`);
    try {
      const names = await fs.readdir(path.join(this.dir, dir));
      return names.filter((n) => n.endsWith('.json')).sort();
    } catch (e) {
      if (e.code === 'ENOENT') return [];
      throw e;
    }
  }

  async remove(name) {
    await fs.rm(this.#file(name), { force: true });
  }
}

module.exports = { JsonFileStore };
