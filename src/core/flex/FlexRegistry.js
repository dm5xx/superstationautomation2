'use strict';
const { EventEmitter } = require('node:events');

// a rename does not recreate the connection (that would remove the interlock a run holds)
const CONNECTION_KEYS = ['host', 'port', 'enabled'];

const OUT_OF_SERVICE = Object.freeze({ online: false, interlock: null, tx: null, sliceList: Object.freeze([]), programs: Object.freeze([]) });

// Interlock states in which the radio sends RF or may do so at once (Status-Responses "Interlock / PTT Status";
// UNKEY_REQUESTED seen on a real radio, bumblebee). TX_FAULT, TIMEOUT and STUCK_INPUT count as TX to be safe.
const TX_STATES = new Set(['TRANSMITTING', 'UNKEY_REQUESTED', 'TX_FAULT', 'TIMEOUT', 'STUCK_INPUT']);

/**
 * TX as far as switching is concerned. PTT_REQUESTED means the radio wants to transmit but an interlock holds it
 * back: RF is impossible only while our own interlock is confirmed not_ready, otherwise it may follow at once.
 */
function transmitting(info) {
  if (!info || !info.interlock) return false;
  if (TX_STATES.has(info.interlock)) return true;
  return info.interlock === 'PTT_REQUESTED' && info.ssaReady !== false;
}

/**
 * Holds one IRadioConnection per configured FlexRadio and follows config changes (new or changed address =
 * new connection, removed = closed). A radio out of service (`enabled` false) has no connection; if a run got hold
 * of its interlock at the last moment, or it transmits, the connection closes when that has ended (`leaving`).
 * Also remembers what the own interlock was last set to (`ssaReady`: true / false / null = no interlock on this connection).
 *
 * Events: 'radio' (info after any change), 'interlock' (id: a new own interlock exists, it starts ready),
 * 'removed' (id).
 */
class FlexRegistry extends EventEmitter {
  /** @param {{createConnection:(radio:object) => import('../ports').IRadioConnection}} deps */
  constructor({ createConnection }) {
    super();
    this.createConnection = createConnection;
    this.entries = new Map(); // id -> {radio, conn, ssaReady, blocking, leaving}
  }

  configure(radios) {
    const next = new Map(radios.map((r) => [r.id, r]));
    for (const [id, e] of this.entries) {
      const r = next.get(id);
      if (r && e.conn && r.host === e.radio.host && r.port === e.radio.port && (r.enabled || this.#busy(id))) {
        e.radio = r;
        e.conn.radio = r; // the connection uses the name only in its messages
        e.leaving = !r.enabled;
        this.#changed(id);
      } else if (!r || CONNECTION_KEYS.some((k) => r[k] !== e.radio[k])) {
        this.#drop(id);
        if (!r) this.emit('removed', id);
      } else {
        e.radio = r;
        this.#changed(id);
      }
    }
    for (const r of radios) if (!this.entries.has(r.id)) this.#add(r);
  }

  #add(radio) {
    const conn = radio.enabled ? this.createConnection(radio) : null;
    const entry = { radio, conn, ssaReady: null, blocking: 0, leaving: false };
    this.entries.set(radio.id, entry);
    if (!conn) {
      this.#changed(radio.id);
      return;
    }
    conn.on('online', (on) => {
      if (!on) entry.ssaReady = null;
      this.#changed(radio.id);
    });
    conn.on('state', () => this.#changed(radio.id));
    conn.on('interlock', () => {
      entry.ssaReady = true; // ANT interlocks start READY (TCPIP-interlock.md)
      this.#changed(radio.id);
      this.emit('interlock', radio.id);
    });
    conn.start();
    this.#changed(radio.id);
  }

  #drop(id) {
    const e = this.entries.get(id);
    this.entries.delete(id);
    if (!e.conn) return;
    e.conn.removeAllListeners();
    e.conn.close().catch(() => {});
  }

  /** Its interlock is held (or about to be), the settle time runs, or it transmits. */
  #busy(id) {
    const e = this.entries.get(id);
    return e.blocking > 0 || e.ssaReady === false || this.info(id).transmitting;
  }

  #changed(id) {
    const e = this.entries.get(id);
    if (e && e.leaving && !this.#busy(id)) {
      this.#drop(id);
      this.#add(e.radio);
      return;
    }
    const info = this.info(id);
    if (info) this.emit('radio', info);
  }

  has(id) {
    return this.entries.has(id);
  }

  /**
   * usable = connected, interlock status known and own interlock created: only then the TX state is known.
   * tx = the TX slice, slices = every open slice {index, letter, hz, mode, tx, rxAnt, txAnt, owner, station},
   * programs = connected operating programs, program = the one the rules follow (null = all).
   * @returns {{id, name, host, port, enabled, online, usable, interlock, ssaReady, tx, slices, transmitting, rulesEnabled}|null}
   */
  info(id) {
    const e = this.entries.get(id);
    if (!e) return null;
    const { radio: r } = e;
    const conn = e.conn || OUT_OF_SERVICE;
    const info = {
      id: r.id, name: r.name, host: r.host, port: r.port, enabled: r.enabled, online: conn.online,
      usable: Boolean(conn.online && conn.interlock && e.ssaReady !== null),
      interlock: conn.interlock, ssaReady: e.ssaReady, tx: conn.tx, slices: conn.sliceList, rulesEnabled: r.rulesEnabled,
      program: r.program, programs: conn.programs,
    };
    info.transmitting = transmitting(info);
    return info;
  }

  list() {
    return [...this.entries.keys()].map((id) => this.info(id));
  }

  /** Sends one API command. @returns {Promise<{code:number, hex:string, message:string}>} */
  command(id, text, opts) {
    const e = this.entries.get(id);
    if (!e) return Promise.reject(new Error(`Flex radio "${id}" is not configured`));
    if (!e.conn) return Promise.reject(new Error(`${e.radio.name} is out of service`));
    return e.conn.command(text, opts);
  }

  /** Only the InterlockCoordinator calls this. */
  async setInterlockReady(id, ready) {
    const e = this.entries.get(id);
    if (!e) throw new Error(`Flex radio "${id}" is not configured`);
    if (!e.conn) throw new Error(`${e.radio.name} is out of service`);
    e.blocking += 1;
    try {
      await e.conn.setInterlockReady(ready);
      if (this.entries.get(id) === e) e.ssaReady = ready;
    } finally {
      e.blocking -= 1;
      if (this.entries.get(id) === e) this.#changed(id);
    }
  }

  async close() {
    await Promise.all([...this.entries.keys()].map((id) => {
      const e = this.entries.get(id);
      this.entries.delete(id);
      if (!e.conn) return undefined;
      e.conn.removeAllListeners();
      return e.conn.close().catch(() => {});
    }));
  }
}

module.exports = { FlexRegistry, transmitting, TX_STATES };
