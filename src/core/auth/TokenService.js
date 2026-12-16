'use strict';
const { Issues } = require('../model/Issues');
const { tokensMigrations, TOKENS_VERSION, TOKEN_RIGHTS } = require('../model/Migrations');

const FILE = 'tokens.json';
const NAME = /^[A-Za-z0-9 _.-]{1,40}$/;
const ID = /^[A-Za-z0-9_-]{1,40}$/;
const TOKEN = /^[A-Za-z0-9_-]{16,100}$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_TOKENS = 100;
const MAX_WINDOWS = 20;
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const RIGHT_TEXT = { fire: 'fire buttons', snapshot: 'load snapshots', flex: 'switch Flex rules', switch: 'switch relays and banks', stop: 'press the emergency stop' };

/** /execute refused for a known reason; status 401 (unknown token) or 403 (disabled, outside its usage times). */
class TokenError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'TokenError';
    this.status = status;
  }
}

const minutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

/**
 * API tokens for GET /execute (StreamDeck & co). Stored in PLAIN text in tokens.json so the admin can look them up
 * again (user decision 2026-12-15: rudimentary protection only). Each token:
 * {id, name, token, enabled, validFrom, validUntil (ISO or null), windows:[{days:[0-6, 0 = Sunday], from, to 'HH:MM'}],
 * clone (v2, phase 10: the token may also read and replace the whole station for "Clone to/from another SSA²"),
 * rights (v3, phase 11: what it may do at /execute, subset of TOKEN_RIGHTS; a new token without rights gets ['fire']),
 * createdAt, lastUsedAt, lastUsedIp}. Usage windows are in the server's local time; from > to runs over midnight
 * (the day is the day it starts). No windows = any time.
 */
class TokenService {
  /**
   * @param {import('../ports').IStore} store
   * @param {import('../ports').IRandom} random
   * @param {import('../ports').IClock} clock
   * @param {{localParts?: (ms:number) => {day:number, minute:number}}} [opts]  local time of the server (tests)
   */
  constructor(store, random, clock, { localParts = (ms) => { const d = new Date(ms); return { day: d.getDay(), minute: d.getHours() * 60 + d.getMinutes() }; } } = {}) {
    Object.assign(this, { store, random, clock, localParts });
    this.tokens = [];
  }

  async load() {
    const raw = await this.store.read(FILE);
    if (raw === null) return;
    const { doc, migrated } = tokensMigrations.run(raw);
    const issues = TokenService.validateDoc(doc);
    if (issues.length) throw new Error(`${FILE}: ${issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`);
    this.tokens = doc.tokens;
    if (migrated) await this.#persist();
  }

  /** Full records (with the token text): admin only. */
  list() {
    return structuredClone(this.tokens);
  }

  /** @param {{name, enabled, validFrom, validUntil, windows}} input */
  async create(input) {
    if (this.tokens.length >= MAX_TOKENS) throw new TokenError(`at most ${MAX_TOKENS} tokens`, 409);
    const fields = this.#checkFields(input, null);
    const token = {
      id: this.random.token(6), ...fields, token: this.random.token(24),
      createdAt: new Date(this.clock.now()).toISOString(), lastUsedAt: null, lastUsedIp: null,
    };
    this.tokens.push(token);
    await this.#persist();
    return structuredClone(token);
  }

  /** Changes name, enabled, validity and windows; `regenerate: true` issues a new token text (the old one stops). */
  async update(id, input) {
    const t = this.#mustFind(id);
    const fields = this.#checkFields({ ...t, ...input }, t.id);
    Object.assign(t, fields);
    if (input && input.regenerate === true) t.token = this.random.token(24);
    await this.#persist();
    return structuredClone(t);
  }

  async remove(id) {
    const t = this.#mustFind(id);
    this.tokens = this.tokens.filter((x) => x !== t);
    await this.#persist();
  }

  /**
   * Checks a token for /execute and records its use. Throws TokenError: 401 unknown, 403 disabled / not yet valid /
   * expired / outside its usage times (the message says which).
   * @returns {Promise<{id:string, name:string}>}
   */
  async use(text, ip = '', { clone = false, right = null } = {}) {
    const t = this.#byText(text);
    if (!t) throw new TokenError('unknown token', 401);
    if (clone && !t.clone) throw new TokenError(`token "${t.name}" has no clone right`, 403);
    if (right && !t.rights.includes(right)) throw new TokenError(`token "${t.name}" may not ${RIGHT_TEXT[right]}`, 403);
    const why = this.refusal(t, this.clock.now());
    if (why) throw new TokenError(`token "${t.name}" ${why}`, 403);
    t.lastUsedAt = new Date(this.clock.now()).toISOString();
    t.lastUsedIp = ip || null;
    await this.#persist();
    return { id: t.id, name: t.name };
  }

  /** Why the token may not be used at `ms`, or null. */
  refusal(t, ms) {
    if (!t.enabled) return 'is disabled';
    if (t.validFrom && ms < Date.parse(t.validFrom)) return `is not valid before ${t.validFrom}`;
    if (t.validUntil && ms >= Date.parse(t.validUntil)) return `expired at ${t.validUntil}`;
    if (t.windows.length && !t.windows.some((w) => this.#inWindow(w, ms))) {
      return `may only be used ${t.windows.map(TokenService.windowText).join(', ')} (server time)`;
    }
    return null;
  }

  static windowText(w) {
    return `${w.days.map((d) => DAY_NAMES[d]).join('/')} ${w.from}-${w.to}`;
  }

  #inWindow(w, ms) {
    const { day, minute } = this.localParts(ms);
    const from = minutes(w.from);
    const to = minutes(w.to);
    if (from < to) return w.days.includes(day) && minute >= from && minute < to;
    return (w.days.includes(day) && minute >= from) || (w.days.includes((day + 6) % 7) && minute < to);
  }

  // Constant time over all tokens: every stored token is compared, no early exit.
  #byText(text) {
    if (typeof text !== 'string' || !TOKEN.test(text)) return null;
    let found = null;
    for (const t of this.tokens) {
      let diff = t.token.length ^ text.length;
      for (let i = 0; i < t.token.length; i++) diff |= t.token.charCodeAt(i) ^ text.charCodeAt(i % text.length);
      if (diff === 0) found = t;
    }
    return found;
  }

  #checkFields(input, ownId) {
    const is = new Issues();
    if (!is.object(input, '$')) is.throwIfAny();
    TokenService.checkFields(is, input, '');
    const name = typeof input.name === 'string' ? input.name.trim().toLowerCase() : null;
    if (name && this.tokens.some((t) => t.id !== ownId && t.name.toLowerCase() === name)) {
      is.add('name', `"${input.name}" is used already`);
    }
    is.throwIfAny();
    if (input.clone !== undefined && typeof input.clone !== 'boolean') is.add('clone', 'must be true or false');
    const rights = input.rights === undefined && ownId === null ? ['fire'] : input.rights;
    TokenService.checkRights(is, rights, 'rights');
    is.throwIfAny();
    return {
      name: input.name.trim(), enabled: input.enabled, clone: input.clone === true,
      rights: TOKEN_RIGHTS.filter((r) => rights.includes(r)), validFrom: input.validFrom || null,
      validUntil: input.validUntil || null, windows: input.windows.map((w) => ({ days: [...new Set(w.days)].sort(), from: w.from, to: w.to })),
    };
  }

  static checkRights(is, rights, p) {
    if (!is.array(rights, p)) return;
    rights.forEach((r, i) => { if (!TOKEN_RIGHTS.includes(r)) is.add(`${p}[${i}]`, `must be one of ${TOKEN_RIGHTS.join(', ')}`); });
    if (new Set(rights).size !== rights.length) is.add(p, 'lists a right twice');
  }

  /** Field checks shared by create/update and the tokens.json / backup validation. */
  static checkFields(is, t, p) {
    is.string(t.name, `${p}name`, { pattern: NAME });
    is.bool(t.enabled, `${p}enabled`);
    for (const k of ['validFrom', 'validUntil']) {
      if (t[k] !== null && t[k] !== undefined && t[k] !== '' && (typeof t[k] !== 'string' || Number.isNaN(Date.parse(t[k])))) {
        is.add(`${p}${k}`, 'must be a date and time or empty');
      }
    }
    if (t.validFrom && t.validUntil && Date.parse(t.validFrom) >= Date.parse(t.validUntil)) {
      is.add(`${p}validUntil`, 'must be after "valid from"');
    }
    if (!is.array(t.windows, `${p}windows`)) return;
    if (t.windows.length > MAX_WINDOWS) is.add(`${p}windows`, `at most ${MAX_WINDOWS} time windows`);
    t.windows.forEach((w, i) => {
      const q = `${p}windows[${i}]`;
      if (!is.object(w, q)) return;
      if (is.array(w.days, `${q}.days`)) {
        if (w.days.length === 0) is.add(`${q}.days`, 'choose at least one weekday');
        w.days.forEach((d, j) => is.int(d, `${q}.days[${j}]`, 0, 6));
      }
      const okFrom = is.string(w.from, `${q}.from`, { pattern: HHMM });
      const okTo = is.string(w.to, `${q}.to`, { pattern: HHMM });
      if (okFrom && okTo && w.from === w.to) is.add(`${q}.to`, 'must differ from "from"');
    });
  }

  /** Validates a whole tokens.json document (load, backup restore). */
  static validateDoc(doc) {
    const is = new Issues();
    if (!is.object(doc, '$')) return is.list;
    is.int(doc.schemaVersion, 'schemaVersion', 1, TOKENS_VERSION);
    if (!is.array(doc.tokens, 'tokens')) return is.list;
    doc.tokens.forEach((t, i) => {
      const p = `tokens[${i}]`;
      if (!is.object(t, p)) return;
      is.string(t.id, `${p}.id`, { pattern: ID });
      is.string(t.token, `${p}.token`, { pattern: TOKEN });
      is.bool(t.clone, `${p}.clone`);
      TokenService.checkRights(is, t.rights, `${p}.rights`);
      TokenService.checkFields(is, t, `${p}.`);
    });
    is.unique(doc.tokens, 'id', 'tokens');
    is.unique(doc.tokens, 'token', 'tokens');
    return is.list;
  }

  /** Replaces every token (backup restore); `doc` must have passed validateDoc after migration. */
  async replace(doc) {
    this.tokens = structuredClone(doc.tokens);
    await this.#persist();
  }

  #mustFind(id) {
    const t = this.tokens.find((x) => x.id === id);
    if (!t) throw new TokenError(`token "${id}" does not exist`, 404);
    return t;
  }

  #persist() {
    return this.store.write(FILE, { schemaVersion: TOKENS_VERSION, tokens: this.tokens });
  }
}

module.exports = { TokenService, TokenError, TOKENS_FILE: FILE, RIGHT_TEXT };
