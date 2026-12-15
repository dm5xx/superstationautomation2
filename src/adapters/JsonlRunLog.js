'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');

const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;

/**
 * IRunLog: one JSON object per line in <dir>/YYYY-MM-DD.jsonl (local date), keeps the newest `keepDays` files
 * (decision 2026-12-15: 10). Old files are removed at start and whenever a new day begins. Appends are
 * serialized so lines never interleave.
 */
class JsonlRunLog {
  /** @param {string} dir @param {{keepDays?:number, clock?:import('../core/ports').IClock}} opts */
  constructor(dir, { keepDays = 10, clock = { now: () => Date.now() } } = {}) {
    this.dir = dir;
    this.keepDays = keepDays;
    this.clock = clock;
    this.queue = Promise.resolve();
    this.lastDay = null;
  }

  static dayOf(ms) {
    const d = new Date(ms);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  append(entry) {
    const run = async () => {
      const day = JsonlRunLog.dayOf(this.clock.now());
      if (day !== this.lastDay) {
        await fs.mkdir(this.dir, { recursive: true });
        this.lastDay = day;
        await this.prune();
      }
      await fs.appendFile(path.join(this.dir, `${day}.jsonl`), `${JSON.stringify(entry)}\n`, 'utf8');
    };
    this.queue = this.queue.then(run, run);
    return this.queue;
  }

  async days() {
    let names;
    try {
      names = await fs.readdir(this.dir);
    } catch (e) {
      if (e.code === 'ENOENT') return [];
      throw e;
    }
    return names.map((n) => DAY_FILE.exec(n)).filter(Boolean).map((m) => m[1]).sort().reverse();
  }

  async prune() {
    const days = await this.days();
    for (const day of days.slice(this.keepDays)) await fs.rm(path.join(this.dir, `${day}.jsonl`), { force: true });
  }

  /** Entries of one day (oldest first); [] when there is no file. Broken lines are skipped. */
  async read(day) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('day must be YYYY-MM-DD');
    let text;
    try {
      text = await fs.readFile(path.join(this.dir, `${day}.jsonl`), 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') return [];
      throw e;
    }
    const out = [];
    for (const line of text.split('\n')) {
      if (!line) continue;
      try {
        out.push(JSON.parse(line));
      } catch { /* a line cut by a crash */ }
    }
    return out;
  }
}

module.exports = { JsonlRunLog };
