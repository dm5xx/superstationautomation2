'use strict';
const { Issues } = require('../model/Issues');
const { usersMigrations, USERS_VERSION } = require('../model/Migrations');
const { ROLE_NAMES } = require('./Roles');

const FILE = 'users.json';
const NAME = /^[A-Za-z0-9_.-]{1,40}$/;
const MIN_PASSWORD = 8;

class AuthError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'AuthError';
    this.status = status;
  }
}

/**
 * Users in users.json: { name, role, hash, createdAt, dashboardId } (the dashboard after the login or null; it may name
 * one that was deleted meanwhile, the UI then shows the first). Names match case-insensitively. There is always at
 * least one admin once set up: the last admin can be neither removed nor demoted. Until the first admin exists
 * the UI offers the setup form (setupNeeded).
 */
class UserService {
  /**
   * @param {import('../ports').IStore} store
   * @param {import('../ports').IPasswordHasher} hasher
   * @param {import('../ports').IClock} clock
   */
  constructor(store, hasher, clock) {
    this.store = store;
    this.hasher = hasher;
    this.clock = clock;
    this.users = [];
    this.listeners = new Set();
    this.dummyHash = null;
    this.settingUp = false;
  }

  async load() {
    const raw = await this.store.read(FILE);
    if (raw !== null) {
      const { doc, migrated } = usersMigrations.run(raw);
      if (!Array.isArray(doc.users)) throw new Error(`${FILE}: users must be a list`);
      this.users = doc.users;
      if (migrated) await this.#persist();
    }
    this.dummyHash = await this.hasher.hash('timing-equalizer');
  }

  get setupNeeded() {
    return this.users.length === 0;
  }

  list() {
    return this.users.map(({ name, role, createdAt, dashboardId }) => ({ name, role, createdAt, dashboardId }));
  }

  find(name) {
    const key = String(name).toLowerCase();
    return this.users.find((u) => u.name.toLowerCase() === key) || null;
  }

  /** The first admin; only possible while no user exists. */
  async setup(name, password) {
    if (!this.setupNeeded || this.settingUp) throw new AuthError('setup is already done', 409);
    this.settingUp = true; // two setup requests at once must not create two admins
    try {
      return await this.create(name, password, 'admin');
    } finally {
      this.settingUp = false;
    }
  }

  /** @returns {Promise<{name:string, role:string, dashboardId:string|null}|null>} */
  async authenticate(name, password) {
    const user = typeof name === 'string' ? this.find(name) : null;
    const ok = await this.hasher.verify(String(password), user ? user.hash : this.dummyHash);
    return user && ok ? { name: user.name, role: user.role, dashboardId: user.dashboardId } : null;
  }

  async create(name, password, role) {
    const is = new Issues();
    is.string(name, 'name', { pattern: NAME });
    is.oneOf(role, 'role', ROLE_NAMES);
    this.#checkPassword(is, password);
    is.throwIfAny();
    if (this.find(name)) throw new AuthError(`user "${name}" exists already`, 409);
    const hash = await this.hasher.hash(password);
    if (this.find(name)) throw new AuthError(`user "${name}" exists already`, 409); // created while hashing
    const user = { name, role, hash, createdAt: new Date(this.clock.now()).toISOString(), dashboardId: null };
    this.users.push(user);
    await this.#persist();
    return { name, role, dashboardId: null };
  }

  async setPassword(name, password) {
    const user = this.#mustFind(name);
    const is = new Issues();
    this.#checkPassword(is, password);
    is.throwIfAny();
    user.hash = await this.hasher.hash(password);
    await this.#persist();
    this.#emit('password', user.name);
  }

  async setRole(name, role) {
    const user = this.#mustFind(name);
    const is = new Issues();
    is.oneOf(role, 'role', ROLE_NAMES);
    is.throwIfAny();
    if (user.role === 'admin' && role !== 'admin' && this.#adminCount() === 1) {
      throw new AuthError('the last admin cannot be demoted', 409);
    }
    user.role = role;
    await this.#persist();
  }

  /** The dashboard shown after the login (null = none); the caller checks that it exists. */
  async setDashboard(name, dashboardId) {
    this.#mustFind(name).dashboardId = dashboardId;
    await this.#persist();
  }

  async remove(name) {
    const user = this.#mustFind(name);
    if (user.role === 'admin' && this.#adminCount() === 1) throw new AuthError('the last admin cannot be removed', 409);
    this.users = this.users.filter((u) => u !== user);
    await this.#persist();
    this.#emit('removed', user.name);
  }

  /** Validates a whole users.json document (backup restore): names, roles, hashes, at least one admin. */
  static validateDoc(doc) {
    const is = new Issues();
    if (!is.object(doc, '$')) return is.list;
    is.int(doc.schemaVersion, 'schemaVersion', 1, USERS_VERSION);
    if (!is.array(doc.users, 'users')) return is.list;
    doc.users.forEach((u, i) => {
      const p = `users[${i}]`;
      if (!is.object(u, p)) return;
      is.string(u.name, `${p}.name`, { pattern: NAME });
      is.oneOf(u.role, `${p}.role`, ROLE_NAMES);
      is.string(u.hash, `${p}.hash`, { max: 500 });
      if (u.dashboardId !== null) is.string(u.dashboardId, `${p}.dashboardId`, { max: 40 });
      if (u.createdAt !== undefined) is.string(u.createdAt, `${p}.createdAt`, { max: 40 });
    });
    const seen = new Set();
    doc.users.forEach((u, i) => {
      const key = u && typeof u.name === 'string' ? u.name.toLowerCase() : null;
      if (key && seen.has(key)) is.add(`users[${i}].name`, `"${u.name}" is listed twice`);
      if (key) seen.add(key);
    });
    if (!doc.users.some((u) => u && u.role === 'admin')) is.add('users', 'needs at least one admin');
    return is.list;
  }

  /** Replaces every user (backup restore); `doc` must have passed validateDoc after migration. Emits 'replaced'. */
  async replace(doc) {
    this.users = structuredClone(doc.users);
    await this.#persist();
    this.#emit('replaced', null);
  }

  /** fn(event, name) on 'password', 'removed' (name) and 'replaced' (null: every user), so sessions can be ended. */
  onChange(fn) {
    this.listeners.add(fn);
  }

  #emit(event, name) {
    for (const fn of this.listeners) fn(event, name);
  }

  #checkPassword(is, password) {
    if (typeof password !== 'string' || password.length < MIN_PASSWORD) {
      is.add('password', `must have at least ${MIN_PASSWORD} characters`);
    } else if (password.length > 200) is.add('password', 'must have at most 200 characters');
  }

  #mustFind(name) {
    const user = this.find(name);
    if (!user) throw new AuthError(`user "${name}" does not exist`, 404);
    return user;
  }

  #adminCount() {
    return this.users.filter((u) => u.role === 'admin').length;
  }

  #persist() {
    return this.store.write(FILE, { schemaVersion: USERS_VERSION, users: this.users });
  }
}

module.exports = { UserService, AuthError, MIN_PASSWORD };
