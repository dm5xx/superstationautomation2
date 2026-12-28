'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const PACKAGE = 'package.tar.gz';
const REQUEST = 'request.json';
const RESULT = 'result.json';
const TIMEOUT_MS = 5 * 60 * 1000;

/** IUpdateInbox: hand-over folder between SSA² and the root helper deploy/linux/apply-update.js. */
class UpdateInbox {
  constructor(dir, { timeoutMs = TIMEOUT_MS } = {}) {
    this.dir = dir;
    this.timeoutMs = timeoutMs;
  }

  /** Streams `url` into the package file; an answer larger than `max` bytes is cut off with an error. */
  async download(url, max) {
    await fs.promises.mkdir(this.dir, { recursive: true });
    const res = await fetch(url, { signal: AbortSignal.timeout(this.timeoutMs), headers: { 'User-Agent': 'superstationautomation2' } });
    if (res.status !== 200 || !res.body) throw new Error(`update download: HTTP ${res.status}`);
    const hash = crypto.createHash('sha256');
    let size = 0;
    const out = await fs.promises.open(path.join(this.dir, PACKAGE), 'w', 0o600);
    try {
      for await (const chunk of res.body) {
        size += chunk.length;
        if (size > max) throw new Error('update download: larger than announced');
        hash.update(chunk);
        await out.write(chunk);
      }
    } finally {
      await out.close();
    }
    return { size, sha256: hash.digest('hex') };
  }

  /** Atomic: the helper never sees half a request. */
  async request(doc) {
    await fs.promises.rm(path.join(this.dir, RESULT), { force: true });
    const tmp = path.join(this.dir, `${REQUEST}.tmp`);
    await fs.promises.writeFile(tmp, JSON.stringify(doc));
    await fs.promises.rename(tmp, path.join(this.dir, REQUEST));
  }

  /** What the helper reported last: {version, ok, message, at} or null. */
  result() {
    try {
      const r = JSON.parse(fs.readFileSync(path.join(this.dir, RESULT), 'utf8'));
      return { version: String(r.version), ok: r.ok === true, message: String(r.message || ''), at: String(r.at || '') };
    } catch {
      return null;
    }
  }
}

module.exports = { UpdateInbox, PACKAGE, REQUEST, RESULT };
