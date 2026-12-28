'use strict';
const { ValidationError } = require('../model/Issues');

const FILE = 'relay.json';
const RELAY_VERSION = 1;
const ID = /^r-[0-9a-f]{8}$/;
const TOKEN = /^[0-9a-f]{32}$/;
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];
const APPLY_DELAY_MS = 500; // saved through the tunnel itself: the answer goes out first

/** Headers SSA² itself puts on the requests of the tunnel; they count only together with the key of this process. */
const TUNNEL_HEADERS = Object.freeze({ key: 'x-ssa-tunnel', ip: 'x-ssa-client', user: 'x-ssa-portal-user' });

const OFF = Object.freeze({ enabled: false, url: '', id: '', token: '' });

/** Normal form of the portal address: wss://host/dev. ws:// only on this computer (tests): it would send the key in clear. */
function relayUrl(text) {
  const fail = (message) => { throw new ValidationError([{ path: 'url', message }]); };
  const raw = typeof text === 'string' ? text.trim() : '';
  if (raw.length > 200) fail('is too long');
  let u;
  try {
    u = new URL(raw);
  } catch {
    fail('must be the address of the portal, e.g. wss://relay.example.org/dev');
  }
  if (u.protocol !== 'wss:' && !(u.protocol === 'ws:' && LOOPBACK.includes(u.hostname))) fail('must start with wss://');
  if (u.username || u.password || u.search || u.hash) fail('must hold only the host and the path');
  return `${u.protocol}//${u.host}${u.pathname === '/' ? '/dev' : u.pathname}`;
}

/**
 * Remote access over the Caesar Portal (user decision 2026-12-28), same pairing as the DeviceClass3 boards: SSA² dials
 * out to the portal, which hands browser requests down the line. relay.json {schemaVersion:1, enabled, url, id:
 * "r-"+8 hex, token: 32 hex}. It holds a secret, so it is no part of backups and clones; a factory reset removes it.
 * The key leaves SSA² only once: in the answer of the save that made it.
 */
class RelayService {
  /**
   * @param {{store:import('../ports').IStore, tunnel:import('../ports').IRelayTunnel, random:import('../ports').IRandom,
   *          log?:(m:string)=>void, applyDelayMs?:number}} deps
   */
  constructor({ store, tunnel, random, log = () => {}, applyDelayMs = APPLY_DELAY_MS }) {
    Object.assign(this, { store, tunnel, random, log, applyDelayMs });
    this.cfg = { ...OFF };
    this.timer = null;
  }

  /** A broken relay.json never stops SSA²: remote access is off then. */
  async load() {
    try {
      const doc = await this.store.read(FILE);
      if (doc === null) return;
      if (doc.schemaVersion !== RELAY_VERSION || typeof doc.enabled !== 'boolean' || !ID.test(doc.id) || !TOKEN.test(doc.token)) {
        throw new Error('is not valid');
      }
      this.cfg = { enabled: doc.enabled, url: doc.url ? relayUrl(doc.url) : '', id: doc.id, token: doc.token };
      if (this.cfg.enabled && !this.cfg.url) throw new Error('has no url');
    } catch (e) {
      this.cfg = { ...OFF };
      this.log(`remote access is off: ${FILE} ${e.message}`);
    }
  }

  /** Starts dialing (SSA² listens now). */
  start() {
    this.tunnel.configure({ ...this.cfg });
  }

  /** For the UI: never the key, only whether there is one. */
  state() {
    const { enabled, url, id, token } = this.cfg;
    return { enabled, url, id, tokenSet: Boolean(token), ...this.tunnel.state() };
  }

  /**
   * @param {{enabled:boolean, url?:string, newToken?:boolean}} input  url left out = keep
   * @param {{delayed?:boolean}} [opts]  delayed: the request came through the tunnel that is about to change
   * @returns {Promise<object>} state(); with `token` when a new pairing was made
   */
  async save(input, { delayed = false } = {}) {
    if (!input || typeof input !== 'object' || typeof input.enabled !== 'boolean') {
      throw new ValidationError([{ path: 'enabled', message: 'must be true or false' }]);
    }
    const next = { ...this.cfg, enabled: input.enabled };
    if (input.url !== undefined && (input.url !== '' || input.enabled)) next.url = relayUrl(input.url);
    else if (input.url === '') next.url = '';
    if (next.enabled && !next.url) relayUrl('');
    const fresh = input.newToken === true || !next.token;
    if (fresh) Object.assign(next, { id: next.id || `r-${this.#hex(4)}`, token: this.#hex(16) });
    await this.store.write(FILE, { schemaVersion: RELAY_VERSION, ...next });
    this.cfg = next;
    this.#apply(delayed);
    return { ...this.state(), ...(fresh ? { token: next.token } : {}) };
  }

  /** Factory reset: off, the pairing is forgotten. */
  async clear() {
    await this.store.remove(FILE);
    this.cfg = { ...OFF };
    this.#apply(true);
  }

  #apply(delayed) {
    clearTimeout(this.timer);
    if (delayed) this.timer = setTimeout(() => this.start(), this.applyDelayMs);
    else this.start();
  }

  #hex(bytes) {
    return Buffer.from(this.random.token(bytes), 'base64url').toString('hex');
  }

  async close() {
    clearTimeout(this.timer);
    await this.tunnel.close();
  }
}

module.exports = { RelayService, relayUrl, RELAY_FILE: FILE, TUNNEL_HEADERS };
