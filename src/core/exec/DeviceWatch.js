'use strict';
const { EventEmitter } = require('node:events');

/**
 * Outage handling per DC3 device (phase 9, user decisions 2026-12-15 in progress.md):
 * - follows the registry's verdict (info.reach online / offline / connecting); a change to offline is logged
 *   ('device-offline') and shown as a warning; the return is logged ('device-online' with the outage length).
 * - offline chain: when the device has an offlineButtonId it fires once per outage after offlineAfterMs (counted
 *   from the offline verdict; a device unreachable since the server start counts as an outage too).
 * - online chain: fires when the device comes back, only if its offline chain ran in that outage.
 * - transport ws with the WebSocket down while HTTP answers: 'device-transport' {via:'http-fallback'} is logged
 *   and shown; the return to the WebSocket is logged too.
 * - DC3 API version (phase 13): a device reporting an API major SSA² does not know is logged ('device-api') and
 *   shown as a warning, once per reported version.
 * - chains go through engine.fire (normal TX rules, queue, conflicts); source 'offline' / 'online'.
 *
 * Events: 'warning' (text), 'notice' (text).
 */
class DeviceWatch extends EventEmitter {
  /**
   * @param {{devices:import('./DeviceRegistry').DeviceRegistry, config:{get:()=>object},
   *          engine:{fire:Function}, timer:import('../ports').ITimer, clock:import('../ports').IClock,
   *          log:import('../ports').IRunLog, onLogError?:(e:Error)=>void, onError?:(m:string)=>void}} deps
   */
  constructor({ devices, config, engine, timer, clock, log, onLogError = () => {}, onError = () => {} }) {
    super();
    Object.assign(this, { devices, config, engine, timer, clock, log, onLogError, onError });
    this.state = new Map(); // id -> {reach, since, fired, handle}
    devices.on('device', (info) => this.#seen(info));
    devices.on('removed', (id) => this.#forget(id));
  }

  /** After a config change: (re)arm or disarm offline chains of devices that are offline right now. */
  configure() {
    for (const id of this.state.keys()) this.#arm(id);
  }

  /** Outage state for the UI / status: {reach, since, offlineChainRan}. */
  info(id) {
    const s = this.state.get(id);
    return s ? { reach: s.reach, since: new Date(s.since).toISOString(), offlineChainRan: s.fired } : null;
  }

  #device(id) {
    return this.config.get().devices.find((d) => d.id === id) || null;
  }

  #seen(info) {
    let s = this.state.get(info.id);
    if (!s) {
      s = { reach: 'connecting', since: this.clock.now(), fired: false, handle: null, via: null, api: null };
      this.state.set(info.id, s);
    }
    this.#transport(s, info);
    this.#api(s, info);
    if (info.reach === s.reach || info.reach === 'connecting') return;
    const before = s.reach;
    const now = this.clock.now();
    if (info.reach === 'offline') {
      s.reach = 'offline';
      s.since = now;
      const reason = before === 'connecting' ? 'not reachable since the start' : 'link lost (no heartbeat, no HTTP answer)';
      this.#log({ event: 'device-offline', device: info.id, title: info.name, reason });
      this.emit('warning', `${info.name} is offline: ${reason}`);
      this.#arm(info.id);
      return;
    }
    // online
    const wasOffline = before === 'offline';
    const downMs = now - s.since;
    s.reach = 'online';
    s.since = now;
    this.#disarm(s);
    if (!wasOffline) return; // first contact after the start
    this.#log({ event: 'device-online', device: info.id, title: info.name, ms: downMs });
    this.emit('notice', `${info.name} is back online`);
    const ran = s.fired;
    s.fired = false;
    const d = this.#device(info.id);
    if (ran && d && d.onlineButtonId) this.#fire(d.onlineButtonId, 'online', `${d.name} back online`);
  }

  #api(s, info) {
    if (!info.api || info.api.version === s.api) return;
    s.api = info.api.version;
    if (info.api.state !== 'unknown-major') return;
    this.#log({ event: 'device-api', device: info.id, title: info.name, version: info.api.version });
    this.emit('warning', `${info.name}: ${info.api.text}; switching may not work as expected, check the firmware`);
  }

  #transport(s, info) {
    if (!info.via || info.via === s.via) return;
    const before = s.via;
    s.via = info.via;
    if (info.via === 'http-fallback') {
      this.#log({ event: 'device-transport', device: info.id, title: info.name, via: info.via });
      this.emit('warning', `${info.name}: WebSocket down, commands go via HTTP fallback`);
    } else if (before === 'http-fallback' && info.via === 'ws') {
      this.#log({ event: 'device-transport', device: info.id, title: info.name, via: info.via });
      this.emit('notice', `${info.name}: WebSocket back`);
    }
  }

  /** Starts the offline-chain timer when the device is offline, has an offline chain and it has not run yet. */
  #arm(id) {
    const s = this.state.get(id);
    const d = this.#device(id);
    this.#disarm(s);
    if (!s || s.reach !== 'offline' || s.fired || !d || !d.offlineButtonId) return;
    const wait = Math.max(0, s.since + d.offlineAfterMs - this.clock.now());
    const ctrl = new AbortController();
    s.handle = ctrl;
    this.timer.sleep(wait, ctrl.signal).then(() => {
      if (s.handle !== ctrl) return;
      s.handle = null;
      const cur = this.#device(id);
      if (s.reach !== 'offline' || s.fired || !cur || !cur.offlineButtonId) return;
      s.fired = true;
      this.#fire(cur.offlineButtonId, 'offline', `${cur.name} offline`);
    }, () => {}); // aborted: disarmed
  }

  #disarm(s) {
    if (s && s.handle) {
      s.handle.abort();
      s.handle = null;
    }
  }

  #fire(buttonId, source, user) {
    try {
      this.engine.fire(buttonId, { user, source });
    } catch (e) {
      this.onError(`${source} chain of ${user}: ${e.message}`);
      this.emit('warning', `${source} chain for "${user}" could not start: ${e.message}`);
    }
  }

  #forget(id) {
    this.#disarm(this.state.get(id));
    this.state.delete(id);
  }

  close() {
    for (const s of this.state.values()) this.#disarm(s);
  }

  #log(extra) {
    const entry = { t: new Date(this.clock.now()).toISOString(), ...extra };
    this.log.append(entry).catch(this.onLogError);
  }
}

module.exports = { DeviceWatch };
