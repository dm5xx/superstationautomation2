'use strict';

const DAY = 24 * 3600 * 1000;

/**
 * In-memory login sessions (a server restart logs everyone out). A session holds the user name only; the role
 * is looked up on every request, so a role change applies at once. Sliding expiry after `idleMs` without use.
 * Use is what somebody does (`touch(id)`); what a page or a socket asks by itself only looks (`touch(id, false)`),
 * so an open dashboard does not keep its session alive for ever (user decision 2027-01-01).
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
    const now = this.clock.now();
    this.sessions.set(id, { name, lastSeen: now, cookieAt: now });
    return id;
  }

  /** @returns {string|null} the user name of a live session; `extend` false = looked at only, the idle time runs on */
  touch(id, extend = true) {
    const s = typeof id === 'string' ? this.sessions.get(id) : undefined;
    if (!s) return null;
    const now = this.clock.now();
    if (now - s.lastSeen > this.idleMs) {
      this.sessions.delete(id);
      return null;
    }
    if (extend) s.lastSeen = now;
    return s.name;
  }

  /** True once per 1/14 of the idle time (a day) for a used session: its cookie then gets the full lifetime again. */
  cookieDue(id) {
    const s = this.sessions.get(id);
    const now = this.clock.now();
    if (!s || now - s.cookieAt < this.idleMs / 14) return false;
    s.cookieAt = now;
    return true;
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

/**
 * Slows down password guessing: after `maxFailures` failed attempts for one key (an address, a user name) within
 * `windowMs` further attempts are refused for `lockMs`. `attempt` counts a check as pending while it runs, so
 * parallel requests cannot pass the limit (phase 15, user decision 2026-12-16: per IP AND per user name).
 */
const SWEEP_SIZE = 1000; // entries before the first sweep (then at twice what a sweep left)
const MAX_ENTRIES = 20000;
const MAX_KEY_NAME = 41; // user names have at most 40 characters: longer ones share one key that no user has

class LoginThrottle {
  constructor(clock, { maxFailures = 5, windowMs = 15 * 60000, lockMs = 60000, busyMs = 1000 } = {}) {
    this.clock = clock;
    this.opts = { maxFailures, windowMs, lockMs, busyMs };
    this.entries = new Map();
    this.pending = new Map(); // key -> checks running now
    this.sweepAt = SWEEP_SIZE;
    this.sweptAt = clock.now();
  }

  /** Drops entries whose window and lock are over; beyond MAX_ENTRIES the oldest go (a flood of guessed names). */
  #sweep(now) {
    for (const [key, e] of this.entries) {
      if (e.lockedUntil <= now && now - e.first > this.opts.windowMs) this.entries.delete(key);
    }
    if (this.entries.size >= MAX_ENTRIES) {
      for (const key of this.entries.keys()) {
        if (this.entries.size <= MAX_ENTRIES * 0.75) break; // room again, so not every failure sweeps
        this.entries.delete(key);
      }
    }
    this.sweepAt = Math.min(MAX_ENTRIES, Math.max(SWEEP_SIZE, this.entries.size * 2));
    this.sweptAt = now;
  }

  /** @returns {number} ms until the next attempt is allowed, 0 if allowed now */
  retryAfter(key) {
    const e = this.entries.get(key);
    const now = this.clock.now();
    if (e && e.lockedUntil > now) return e.lockedUntil - now;
    if (e && now - e.first > this.opts.windowMs) this.entries.delete(key);
    const used = (this.entries.has(key) ? e.count : 0) + (this.pending.get(key) || 0);
    return used >= this.opts.maxFailures ? this.opts.busyMs : 0; // the running checks may still fail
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
    if (this.entries.size >= this.sweepAt || now - this.sweptAt > this.opts.windowMs) this.#sweep(now);
  }

  success(key) {
    this.entries.delete(key);
  }

  /**
   * Runs one password check `check()` (resolves truthy = right) for all `keys`. Refused while any key is locked
   * or full: throws an error with status 429 and a Retry-After header. A failure counts for every key; a success
   * clears only the keys in `clear` (the user name: other names tried from that address stay counted).
   * A check that throws counts as a failure only when the error has status 401.
   */
  async attempt(keys, check, { clear = [], what = 'failed logins' } = {}) {
    const wait = Math.max(0, ...keys.map((k) => this.retryAfter(k)));
    if (wait > 0) {
      const s = Math.ceil(wait / 1000);
      const e = new Error(`too many ${what}, try again in ${s} s`);
      e.status = 429;
      e.headers = { 'Retry-After': String(s) };
      throw e;
    }
    for (const k of keys) this.pending.set(k, (this.pending.get(k) || 0) + 1);
    let ok;
    let denied = null; // a 401 error of the check: counts as a failure, then goes to the caller
    try {
      ok = await check();
    } catch (e) {
      if (e.status !== 401) throw e;
      denied = e;
    } finally {
      for (const k of keys) {
        const n = (this.pending.get(k) || 1) - 1;
        if (n > 0) this.pending.set(k, n);
        else this.pending.delete(k);
      }
    }
    if (denied || !ok) {
      for (const k of keys) this.fail(k);
      if (denied) throw denied;
      return ok;
    }
    for (const k of clear) this.success(k);
    return ok;
  }
}

/** Throttle keys of a password check: the client address and the (lower case) user name. */
const loginKeys = (ip, name) => [`ip:${ip}`, `name:${String(name || '').slice(0, MAX_KEY_NAME).toLowerCase()}`];

module.exports = { SessionManager, LoginThrottle, loginKeys };
