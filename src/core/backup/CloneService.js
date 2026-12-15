'use strict';
const { ValidationError } = require('../model/Issues');

const TIMEOUT_MS = 30000;
const MAX_TEXT = 32 * 1024 * 1024; // as the backup route's body limit

class CloneError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = 'CloneError';
    this.status = status;
  }
}

/**
 * "Clone" (plan phase 10, user decisions 2026-12-15): copy the whole station to or from another SSA² over HTTP.
 * The other instance is reached with its URL and one of its API tokens that has the clone right. Pull = fetch its
 * full backup and restore it here; push = send our backup there. Both: preview first; the receiving side keeps a
 * pre-clone backup and its own network setting; every session there ends (users are replaced).
 * Remote API (server/CloneRoutes): GET /api/clone/info, GET /api/clone/backup, POST /api/clone/restore {backup}.
 */
class CloneService {
  /** @param {{http:import('../ports').IHttpClient, backup:import('../BackupService').BackupService, audit?}} deps */
  constructor({ http, backup, audit = null }) {
    Object.assign(this, { http, backup, audit });
  }

  /** http(s)://host[:port] of the other SSA² (path, query and trailing slash dropped). */
  static base(url) {
    let u;
    try {
      u = new URL(String(url).trim());
    } catch {
      throw new ValidationError([{ path: 'url', message: 'must be the address of the other SSA², e.g. http://192.168.1.20:3000' }]);
    }
    if (!['http:', 'https:'].includes(u.protocol)) throw new ValidationError([{ path: 'url', message: 'must start with http:// or https://' }]);
    return `${u.protocol}//${u.host}`;
  }

  async #call(url, token, method, path, body) {
    if (typeof token !== 'string' || !token.trim()) throw new ValidationError([{ path: 'token', message: 'API token of the other SSA² (with clone right) is required' }]);
    const base = CloneService.base(url);
    const res = await this.http.request({
      method, url: `${base}${path}`, timeoutMs: TIMEOUT_MS, maxText: MAX_TEXT,
      headers: { Authorization: `Bearer ${token.trim()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    }).catch((e) => { throw new CloneError(`other SSA²: ${e.message}`); });
    let data = null;
    try {
      data = res.text ? JSON.parse(res.text) : null;
    } catch {
      throw new CloneError(`${base} is not an SSA² (answer is not JSON, HTTP ${res.status})`);
    }
    if (res.status === 404 && !(data && data.error && data.error !== 'not found')) {
      throw new CloneError(`${base} does not offer cloning (not an SSA² or an older version)`);
    }
    if (res.status < 200 || res.status > 299) {
      throw new CloneError(`other SSA² refused (HTTP ${res.status}): ${(data && data.error) || 'no reason given'}`, res.status === 409 ? 409 : 502);
    }
    return data;
  }

  /** What a pull would bring (the other side's full state), nothing changed. */
  async pullPreview(url, token) {
    const doc = await this.#call(url, token, 'GET', '/api/clone/backup');
    return { from: CloneService.base(url), ...this.backup.preview(doc) };
  }

  /** Replaces this station with the other one (pre-clone backup first, network setting stays). */
  async pull(url, token, { user } = {}) {
    const from = CloneService.base(url);
    const doc = await this.#call(url, token, 'GET', '/api/clone/backup');
    const res = await this.backup.restore(doc, { user, kind: 'pre-clone', keepNetwork: true, title: `Clone from ${from}` });
    if (this.audit) await this.audit.record({ user, action: 'clone', text: `Pulled the whole station from ${from}; previous state in backups/${res.backup}` });
    return { from, ...res };
  }

  /** Both sides before a push: what we send and what the other side has now. */
  async pushPreview(url, token) {
    const remote = await this.#call(url, token, 'GET', '/api/clone/info');
    const mine = await this.backup.export({ kind: 'clone' });
    return { to: CloneService.base(url), remote, local: this.backup.preview(mine) };
  }

  /** Replaces the other station with this one. */
  async push(url, token, { user } = {}) {
    const to = CloneService.base(url);
    const mine = await this.backup.export({ user, kind: 'clone' });
    const res = await this.#call(url, token, 'POST', '/api/clone/restore', { backup: mine });
    if (this.audit) await this.audit.record({ user, action: 'clone', text: `Pushed the whole station to ${to}` });
    return { to, ...res };
  }
}

module.exports = { CloneService, CloneError };
