'use strict';
const { EventEmitter } = require('node:events');
const { apiVerdict } = require('./Dc3ApiVersion');
const { orderedOf } = require('./CommandBuilder');

// a rename does not recreate the connection (it would fail a command in flight and forget the PTT state)
const CONNECTION_KEYS = ['kind', 'agPort', 'host', 'port', 'transport', 'heartbeatMs', 'failLimit'];

/**
 * Holds one IDeviceConnection per configured device (DC3 board or port of an Antenna Genius) and follows config changes (new, changed address or
 * transport = new connection; removed = closed). Connections come from a factory port, so the core never
 * creates network code itself.
 *
 * Events: 'device' (info of one device after any change), 'ptt' (id, bank, on), 'link' (id, linked),
 * 'removed' (id).
 */
class DeviceRegistry extends EventEmitter {
  /** @param {{createConnection:(device:object) => import('../ports').IDeviceConnection}} deps */
  constructor({ createConnection }) {
    super();
    this.createConnection = createConnection;
    this.entries = new Map(); // id -> {device, conn}
  }

  configure(devices) {
    const next = new Map(devices.map((d) => [d.id, d]));
    for (const [id, e] of this.entries) {
      const d = next.get(id);
      if (!d || CONNECTION_KEYS.some((k) => d[k] !== e.device[k])) {
        this.#drop(id);
        if (!d) this.emit('removed', id);
      } else {
        e.device = d;
        e.conn.device = d; // the connection uses the name only in its messages
      }
    }
    for (const d of devices) if (!this.entries.has(d.id)) this.#add(d);
  }

  #add(device) {
    const conn = this.createConnection(device);
    const entry = { device, conn };
    const changed = () => this.emit('device', this.info(device.id));
    conn.on('status', changed);
    conn.on('online', changed);
    conn.on('health', changed);
    conn.on('link', (linked) => {
      this.emit('link', device.id, linked);
      changed();
    });
    conn.on('ptt', ({ bank, on }) => this.emit('ptt', device.id, bank, on));
    this.entries.set(device.id, entry);
    conn.start();
    this.emit('link', device.id, conn.linked);
    changed();
  }

  #drop(id) {
    const e = this.entries.get(id);
    this.entries.delete(id);
    e.conn.removeAllListeners();
    e.conn.close().catch(() => {});
  }

  has(id) {
    return this.entries.has(id);
  }

  /**
   * reach: 'online' | 'offline' | 'connecting' (no verdict yet); via: path of commands now ('ws', 'http',
   * 'http-fallback', 'tcp', null); latencyMs: last heartbeat / Get/ round trip; api: Dc3ApiVersion.apiVerdict (null = not
   * known yet); taken (Antenna Genius only): {port, antennas}, the antennas of the other port.
   * @returns {{id, kind, name, host, port, transport, banks, online, reach, linked, via, latencyMs, status, api}|null}
   */
  info(id) {
    const e = this.entries.get(id);
    if (!e) return null;
    const { device: d, conn } = e;
    return {
      id: d.id, kind: d.kind, name: d.name, host: d.host, port: d.port, transport: d.transport, banks: d.banks,
      online: conn.online, reach: reachOf(conn), linked: conn.linked, via: conn.via || null,
      latencyMs: Number.isFinite(conn.latencyMs) ? conn.latencyMs : null, status: conn.status,
      api: conn.api || apiVerdict(conn.apiVersion), ...(conn.taken ? { taken: conn.taken } : {}),
    };
  }

  list() {
    return [...this.entries.keys()].map((id) => this.info(id));
  }

  /** Last reported value of a bank, null when not known. */
  bankValue(id, bank) {
    const e = this.entries.get(id);
    const v = e && e.conn.status ? e.conn.status.values[bank] : undefined;
    return Number.isInteger(v) ? v : null;
  }

  /** Bank value as ordered: relays that go on later (DeviceStatus.waiting) count as on. null when not known. */
  orderedValue(id, bank) {
    const e = this.entries.get(id);
    return e ? orderedOf(e.conn.status, bank) : null;
  }

  /** Sends a switching command. Only TxGuard calls this (TX rule 1). `options`: ports SwitchOptions. @returns {Promise<{status, via}>} */
  send(id, command, options) {
    const e = this.entries.get(id);
    if (!e) return Promise.reject(new Error(`device "${id}" is not configured`));
    return e.conn.switch(command, options);
  }

  labels(id) {
    const e = this.entries.get(id);
    return e ? e.conn.labels() : Promise.resolve(null);
  }

  async close() {
    for (const id of [...this.entries.keys()]) this.#drop(id);
  }
}

function reachOf(conn) {
  if (conn.online) return 'online';
  return conn.checked === false ? 'connecting' : 'offline';
}

module.exports = { DeviceRegistry };
