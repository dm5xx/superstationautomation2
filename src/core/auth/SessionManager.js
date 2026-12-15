'use strict';

const DAY = 24 * 3600 * 1000;

/**
 * In-memory login sessions (a server restart logs everyone out). A session holds the user name only; the role
 * is looked up on every request, so a role change applies at once. Sliding expiry after `idleMs` without use.
 */
class SessionManager {
  /**
   * @param {import('../ports').IClock} clock
   * @param {import('../ports').IRandom} random
   */
  constructor(clock, random, { idleMs = 14 * DAY } = {}) {
    this.clock = clock;
    this.random = random;
    this.idleMs = idleMs;
    this.sessions = new Map();
  }

  create(name) {
    this.#sweep();
    const id = this.random.token(32);
    this.sessions.set(id, { name, lastSeen: this.clock.now() });
    return id;
  }

  /** @returns {string|null} the user name of a live session */
  touch(id) {
    const s = typeof id === 'string' ? this.sessions.get(id) : undefined;
    if (!s) return null;
    const now = this.clock.now();
    if (now - s.lastSeen > this.idleMs) {
      this.sessions.delete(id);
      return null;
    }
    s.lastSeen = now;
    return s.name;
  }

  destroy(id) {
    this.sessions.delete(id);
  }

  /** Ends every session of a user, except `keepId` (the session that changed its own password). */
  destroyUser(name, keepId = null) {
    const key = name.toLowerCase();
    for (const [id, s] of this.sessions) {
      if (s.name.toLowerCase() === key && id !== keepId) this.sessions.delete(id);
    }
  }

  /** Ends every session (backup restore). */
  destroyAll() {
    this.sessions.clear();
  }

  #sweep() {
    const now = this.clock.now();
    for (const [id, s] of this.sessions) if (now - s.lastSeen > this.idleMs) this.sessions.delete(id);
  }
}

/** Slows down password guessing: after `maxFailures` failed logins from one address within `windowMs` further
 * attempts are refused for `lockMs`. */
class LoginThrottle {
  constructor(clock, { maxFailures = 5, windowMs = 15 * 60000, lockMs = 60000 } = {}) {
    this.clock = clock;
    this.opts = { maxFailures, windowMs, lockMs };
    this.entries = new Map();
  }

  /** @returns {number} ms until the next attempt is allowed, 0 if allowed now */
  retryAfter(key) {
    const e = this.entries.get(key);
    if (!e) return 0;
    const now = this.clock.now();
    if (e.lockedUntil > now) return e.lockedUntil - now;
    if (now - e.first > this.opts.windowMs) this.entries.delete(key);
    return 0;
  }

  fail(key) {
    const now = this.clock.now();
    let e = this.entries.get(key);
    if (!e || now - e.first > this.opts.windowMs) e = { first: now, count: 0, lockedUntil: 0 };
    e.count += 1;
    if (e.count >= this.opts.maxFailures) {
      e.lockedUntil = now + this.opts.lockMs;
      e.count = 0;
      e.first = now;
    }
    this.entries.set(key, e);
  }

  success(key) {
    this.entries.delete(key);
  }
}

module.exports = { SessionManager, LoginThrottle };
