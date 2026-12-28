'use strict';
const { EventEmitter } = require('node:events');
const { parseRadioInfo } = require('./RadioInfo');

/** A packet with the name of a logger from another address is refused while its own address was heard within this. */
const TAKEOVER_MS = 30000;
/** N1MM repeats every radio each 10 s: one that stays silent this long while the other one is sent is gone (SO2R -> SO1R). */
const RADIO_GONE_MS = 60000;
const LOGGER_GAP_MS = 30000; // the whole logger was silent (restart, network): that says nothing about one radio
const HEARTBEAT_APPS = ['N1MM']; // the interval of DXLog is not documented, OpsLog has none
const MAX_HEARD = 8;
const LISTEN_MS = 180000; // "New logger" form: long enough to switch the broadcast on in the logger
/** Each channel switches on its own, like the programs of a multiFLEX radio (`owner` for the FrequencyRuleEngine). */
const CHANNELS = Object.freeze(['R1', 'R2', 'TX']);
const PROGRAMS = Object.freeze(CHANNELS.map((c) => Object.freeze({ clientId: c, name: c })));

/**
 * The contest loggers SSA² listens to (user decisions 2026-12-28): N1MM Logger+, DXLog.net and OpsLog broadcast their
 * radio status over UDP. A logger is known by the station name in its packets, or "ip <address>" when it sends none.
 * For the FrequencyRuleEngine a logger looks like a FlexRadio with three slices: radio 1 (R1), radio 2 (R2) and TX
 * (the radio the logger transmits on). They are separate owners: with SO2R a band change of radio 2 must not run the
 * OFF button of the rule radio 1 is in.
 * Silence switches nothing: OpsLog only sends on changes, so a logger keeps its last state until SSA² stops listening.
 * Events: 'radio' (info; a channel changed), 'removed' (id), 'state' (anything the UI shows changed, also the time heard).
 */
class LoggerRegistry extends EventEmitter {
  /** @param {{receiver:import('../ports').ILoggerReceiver, clock:import('../ports').IClock}} deps */
  constructor({ receiver, clock }) {
    super();
    Object.assign(this, { receiver, clock });
    this.enabled = false;
    this.trial = null; // timer: listening for the "New logger" form only, while the logger input is off
    this.port = null;
    this.link = { listening: false, error: null };
    this.loggers = new Map(); // id -> {cfg, address, app, lastAt, active: 1|2|null, radios: {1, 2: reading|null}}
    this.heard = new Map(); // station + address -> {station, address, app, lastAt, loggerId|null, refused}
    receiver.on('datagram', (buf, address) => this.#onDatagram(buf, address));
    receiver.on('state', (link) => { this.link = link; this.emit('state'); });
  }

  /** @param {{id, name, station}[]} loggers  @param {{enabled:boolean, port:number}} settings */
  configure(loggers, { enabled, port }) {
    const restart = enabled !== this.enabled;
    Object.assign(this, { enabled, port });
    const before = this.loggers;
    this.loggers = new Map(loggers.map((cfg) => {
      const old = before.get(cfg.id);
      const keep = old && !restart && old.cfg.station === cfg.station;
      return [cfg.id, keep ? { ...old, cfg } : LoggerRegistry.#fresh(cfg)];
    }));
    if (restart) this.heard.clear();
    for (const h of this.heard.values()) h.loggerId = h.refused ? null : this.#idOf(h.station);
    for (const id of before.keys()) if (!this.loggers.has(id)) this.emit('removed', id);
    if (enabled) this.#endTrial();
    this.receiver.configure({ enabled: enabled || this.trial !== null, port });
    this.emit('state');
  }

  /** Hears stations for a while although the logger input is off, to offer them in the form; no rule runs from this. */
  listenFor(ms = LISTEN_MS) {
    if (this.enabled) return;
    this.#endTrial();
    this.trial = setTimeout(() => {
      this.#endTrial();
      this.heard.clear();
      this.receiver.configure({ enabled: this.enabled, port: this.port });
      this.emit('state');
    }, ms);
    this.trial.unref();
    this.receiver.configure({ enabled: true, port: this.port });
  }

  #endTrial() {
    clearTimeout(this.trial);
    this.trial = null;
  }

  /** The logger as the FrequencyRuleEngine sees a radio; online = heard since SSA² listens. */
  info(id) {
    const l = this.loggers.get(id);
    if (!l) return null;
    const slices = [1, 2].filter((nr) => l.radios[nr]).map((nr) => ({ ...l.radios[nr], index: nr - 1, letter: `R${nr}`, owner: `R${nr}`, tx: false }));
    const tx = l.active && l.radios[l.active];
    if (tx) slices.push({ ...tx, index: 2, letter: 'TX', owner: 'TX', tx: true });
    return { id, name: l.cfg.name, online: l.lastAt !== null, app: l.app, address: l.address, lastAt: l.lastAt, active: l.active, slices, programs: PROGRAMS };
  }

  list() {
    return [...this.loggers.keys()].map((id) => this.info(id));
  }

  /** What the UI shows: the port, the loggers, and stations that no logger here stands for. */
  state() {
    return {
      enabled: this.enabled, port: this.port, ...this.link, now: this.clock.now(),
      loggers: this.list().map(({ programs: _p, ...info }) => info),
      heard: [...this.heard.values()].filter((h) => h.loggerId === null).map(({ loggerId: _id, ...h }) => h),
    };
  }

  close() {
    this.#endTrial();
    return this.receiver.close();
  }

  static #fresh(cfg) {
    return { cfg, address: null, app: '', lastAt: null, active: null, radios: { 1: null, 2: null }, radioAt: { 1: null, 2: null } };
  }

  #idOf(station) {
    for (const [id, l] of this.loggers) if (l.cfg.station === station) return id;
    return null;
  }

  #onDatagram(buf, address) {
    if (!this.enabled && !this.trial) return;
    const p = parseRadioInfo(buf);
    if (!p) return;
    const now = this.clock.now();
    const station = p.station || `ip ${address}`;
    const id = this.#idOf(station);
    const l = this.enabled ? this.loggers.get(id) : undefined; // trial: the loggers themselves stay off
    const refused = Boolean(l) && l.lastAt !== null && l.address !== address && now - l.lastAt < TAKEOVER_MS;
    this.#remember({ station, address, app: p.app, lastAt: now, loggerId: refused ? null : id, refused });
    if (l && !refused) {
      const before = JSON.stringify(this.info(id).slices);
      const first = l.lastAt === null;
      if (!first && now - l.lastAt > LOGGER_GAP_MS) l.radioAt = { 1: now, 2: now };
      Object.assign(l, { address, app: p.app, lastAt: now });
      if (l.radios[p.radio] !== undefined) { // radio 1 or 2
        l.radios[p.radio] = { hz: p.hz, mode: p.mode, run: p.run, role: p.role, rxAnt: p.antenna, txAnt: p.antenna };
        l.radioAt[p.radio] = now;
        const other = 3 - p.radio;
        if (HEARTBEAT_APPS.includes(p.app) && l.radios[other] && now - l.radioAt[other] > RADIO_GONE_MS) {
          l.radios[other] = null;
          if (l.active === other) l.active = null;
        }
        // not sent: the reporting radio counts; 0 = nobody transmits: the last one stays
        const active = p.activeRadio === 0 ? l.active ?? p.radio : p.activeRadio ?? p.radio;
        l.active = active === 1 || active === 2 ? active : null;
      }
      const info = this.info(id);
      if (first || JSON.stringify(info.slices) !== before) this.emit('radio', info);
    }
    this.emit('state');
  }

  #remember(h) {
    const key = `${h.station}\n${h.address}`;
    this.heard.delete(key);
    this.heard.set(key, h); // newest last
    if (this.heard.size > MAX_HEARD) this.heard.delete(this.heard.keys().next().value);
  }
}

module.exports = { LoggerRegistry, TAKEOVER_MS };
