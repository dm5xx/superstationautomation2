'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');

const PERIODS = {
  day: { file: /^(\d{4}-\d{2}-\d{2})\.jsonl$/, key: /^\d{4}-\d{2}-\d{2}$/, text: 'YYYY-MM-DD' },
  month: { file: /^(\d{4}-\d{2})\.jsonl$/, key: /^\d{4}-\d{2}$/, text: 'YYYY-MM' },
};

/**
 * IRunLog: one JSON object per line in <dir>/YYYY-MM-DD.jsonl (local date), keeps the newest `keepDays` files
 * (decision 2026-12-15: 10). Old files are removed at start and whenever a new day begins. Appends are
 * serialized so lines never interleave. `period: 'month'` writes YYYY-MM.jsonl instead (audit log, phase 10:
 * keepDays then counts months).
 */
class JsonlRunLog {
  /** @param {string} dir @param {{keepDays?:number, period?:'day'|'month', clock?:import('../core/ports').IClock}} opts */
  constructor(dir, { keepDays = 10, period = 'day', clock = { now: () => Date.now() } } = {}) {
    if (!PERIODS[period]) throw new Error(`unknown log period "${period}"`);
    this.dir = dir;
    this.keepDays = keepDays;
    this.period = PERIODS[period];
    this.monthly = period === 'month';
    this.clock = clock;
    this.queue = Promise.resolve();
    this.lastDay = null;
  }

  static dayOf(ms) {
    const d = new Date(ms);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  #keyOf(ms) {
    const day = JsonlRunLog.dayOf(ms);
    return this.monthly ? day.slice(0, 7) : day;
  }

  append(entry) {
    const run = async () => {
      const day = this.#keyOf(this.clock.now());
      const fresh = day !== this.lastDay;
      if (fresh) await fs.mkdir(this.dir, { recursive: true });
      await fs.appendFile(path.join(this.dir, `${day}.jsonl`), `${JSON.stringify(entry)}\n`, 'utf8');
      if (fresh) {
        this.lastDay = day;
        await this.prune(); // after the write, so the new file counts (keepDays files in all)
      }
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
    return names.map((n) => this.period.file.exec(n)).filter(Boolean).map((m) => m[1]).sort().reverse();
  }

  async prune() {
    const days = await this.days();
    for (const day of days.slice(this.keepDays)) await fs.rm(path.join(this.dir, `${day}.jsonl`), { force: true });
  }

  /** Entries of one day / month (oldest first); [] when there is no file. Broken lines are skipped. */
  async read(day) {
    if (typeof day !== 'string' || !this.period.key.test(day)) throw new Error(`day must be ${this.period.text}`);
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
