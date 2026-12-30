'use strict';
const { EventEmitter } = require('node:events');

const NO_FLEX = Object.freeze([]);

/**
 * Hot-switching protection (plan-ssa2.md "Sicherheitsregeln TX"). Every switching command of every path
 * (chain, rollback, later bank view, snapshot, /execute, Flex rule) goes through switch(): it is checked right
 * before the command is sent and waits while the device is not idle.
 *
 * TX sources of a device: its own PTT (txSource "ptt") and every FlexRadio with a frequency rule whose chain
 * switches the device (derived from the config, see flexMembership). States per device (worst source wins):
 * - tx: a PTT push {"IsPTT":1,"B":n} is active on any bank, or one of its Flex radios transmits
 * - hold: after the last TX of any source ended, for the device's holdMs
 * - unknown: a source is not connected (PTT: WebSocket closed; Flex: not connected or its TX state not known
 *   yet): blocked like tx, but the user may override after a safety prompt
 * - idle
 * Without any source a device is always idle (a conscious choice: no PTT wired).
 *
 * Flex interlock: before a command to a device of a Flex is sent, its interlock is set not_ready through an
 * interlock session (the caller's, e.g. a whole run, or one for this command only); the state is checked again
 * after that, then the command goes out.
 *
 * Known limit: the firmware pushes PTT only on change; after a (re)connect a PTT that is already pressed is not
 * known. The firmware itself refuses switching while PTT is pressed, and a refused command fails the
 * status confirmation, so the chain aborts instead of switching hot.
 *
 * Events: 'change' (id, state).
 */
class TxGuard extends EventEmitter {
  /**
   * @param {{clock:import('../ports').IClock, timer:import('../ports').ITimer,
   *          devices:import('./DeviceRegistry').DeviceRegistry, radios?:import('../flex/FlexRegistry').FlexRegistry,
   *          interlocks?:import('../flex/InterlockCoordinator').InterlockCoordinator}} deps
   */
  constructor({ clock, timer, devices, radios = null, interlocks = null }) {
    super();
    this.clock = clock;
    this.timer = timer;
    this.devices = devices;
    this.radios = radios;
    this.interlocks = interlocks;
    this.map = new Map(); // id -> {txSource, holdMs, flex:string[], linked, banks:Set, rawTx, holdUntil, holdAbort, state}
    this.waiters = new Map(); // id -> Set<() => void>
    devices.on('link', (id, linked) => this.setLink(id, linked));
    devices.on('ptt', (id, bank, on) => this.setPtt(id, bank, on));
    devices.on('removed', (id) => this.#remove(id));
    if (radios) {
      const touch = (radioId) => {
        for (const [id, e] of this.map) if (e.flex.includes(radioId)) this.#update(id);
      };
      radios.on('radio', (info) => touch(info.id));
      radios.on('removed', touch);
    }
  }

  /**
   * Takes txSource and holdMs from the device config and the Flex radios per device (flexOf: deviceId ->
   * radioIds); keeps the live state of devices that stay.
   */
  configure(devices, flexOf = new Map()) {
    const ids = new Set(devices.map((d) => d.id));
    for (const id of [...this.map.keys()]) if (!ids.has(id)) this.#remove(id);
    for (const d of devices) {
      const e = this.map.get(d.id) || { linked: false, banks: new Set(), rawTx: false, holdUntil: 0, holdAbort: null, state: null };
      e.txSource = d.txSource;
      e.holdMs = d.holdMs;
      e.flex = flexOf.has(d.id) ? [...flexOf.get(d.id)] : NO_FLEX;
      this.map.set(d.id, e);
      this.#update(d.id);
    }
    this.emit('sources', this.sources());
  }

  /** TX sources per device: {ptt:boolean, flex:radioIds[]} (UI: who can block a device). */
  sources() {
    return Object.fromEntries([...this.map].map(([id, e]) => [id, { ptt: e.txSource === 'ptt', flex: [...e.flex] }]));
  }

  /** A new interlock session (see InterlockCoordinator); null without Flex support. */
  session() {
    return this.interlocks ? this.interlocks.session() : null;
  }

  setLink(id, linked) {
    const e = this.map.get(id);
    if (!e) return;
    e.linked = linked;
    if (!linked) {
      e.banks.clear(); // no pushes any more; "unknown" covers the time until the link is back
      e.rawTx = this.#rawTx(e); // the end of a TX is not known here: no hold time
    }
    this.#update(id);
  }

  setPtt(id, bank, on) {
    const e = this.map.get(id);
    if (!e) return;
    if (on) e.banks.add(bank);
    else e.banks.delete(bank);
    this.#update(id);
  }

  /** @returns {'idle'|'tx'|'hold'|'unknown'} unconfigured devices are 'idle' (they cannot be switched anyway) */
  state(id) {
    const e = this.map.get(id);
    if (!e) return 'idle';
    if (this.#rawTx(e)) return 'tx';
    if (e.holdUntil > this.clock.now()) return 'hold';
    if (e.txSource === 'ptt' && !e.linked) return 'unknown';
    for (const r of e.flex) {
      const info = this.radios && this.radios.info(r);
      if (!info || !info.usable) return 'unknown';
    }
    return 'idle';
  }

  /**
   * Which source transmits right now (status API, Overview): ptt = banks with a pressed PTT input, flex = ids of
   * usable radios of this device that transmit. null for an unknown device.
   * @returns {{ptt:number[], flex:string[]}|null}
   */
  activeSources(id) {
    const e = this.map.get(id);
    if (!e) return null;
    const flex = e.flex.filter((r) => {
      const info = this.radios && this.radios.info(r);
      return Boolean(info && info.usable && info.transmitting);
    });
    return { ptt: e.txSource === 'ptt' ? [...e.banks].sort((a, b) => a - b) : [], flex };
  }

  #rawTx(e) {
    if (e.txSource === 'ptt' && e.banks.size > 0) return true;
    for (const r of e.flex) {
      const info = this.radios && this.radios.info(r);
      if (info && info.usable && info.transmitting) return true;
    }
    return false;
  }

  /** Online Flex radios of a device whose interlock can be set (the others make the device "unknown"). */
  #usableRadios(e) {
    return e.flex.filter((r) => {
      const info = this.radios && this.radios.info(r);
      return info && info.usable;
    });
  }

  states() {
    return Object.fromEntries([...this.map.keys()].map((id) => [id, this.state(id)]));
  }

  /**
   * Sends `command` (or what the function `command` returns at that moment) to device `id` as soon as it is idle. onQueued(state) is called whenever the command has to
   * wait (state tx, hold or unknown). The state is checked again right before sending.
   * mayOverride() is asked only in state "unknown": true = the user confirmed the override dialog (TX rule 3),
   * the command goes out without a known TX state. tx and hold can never be overridden.
   * session: interlock session of the caller (a run); without one the interlock is held for this command only.
   * precheck(): called right before sending (after every await); it may throw to refuse the command.
   */
  async switch(id, command, { signal, onQueued, mayOverride, session, precheck } = {}) {
    const own = session ? null : this.session();
    const lease = session || own;
    try {
      for (;;) {
        if (signal && signal.aborted) throw signal.reason;
        let s = this.state(id);
        const allowed = () => s === 'idle' || (s === 'unknown' && mayOverride && mayOverride());
        if (allowed()) {
          const e = this.map.get(id);
          const radios = e ? this.#usableRadios(e) : [];
          if (!radios.length || !lease) break;
          await lease.acquire(radios); // interlock not_ready first, then look again
          if (signal && signal.aborted) throw signal.reason;
          s = this.state(id);
          if (allowed()) break;
        }
        if (onQueued) onQueued(s);
        if (signal && signal.aborted) throw signal.reason; // onQueued may abort (rollback skips an unknown device)
        await this.#waitChange(id, signal);
      }
      if (precheck) precheck();
      return await this.devices.send(id, typeof command === 'function' ? command() : command);
    } finally {
      if (own) own.release();
    }
  }

  /** Lets waiting switches of a device check their conditions again (after an override was confirmed). */
  wake(id) {
    const set = this.waiters.get(id);
    if (set) for (const fn of [...set]) fn();
  }

  #waitChange(id, signal) {
    return new Promise((resolve, reject) => {
      if (!this.waiters.has(id)) this.waiters.set(id, new Set());
      const set = this.waiters.get(id);
      const done = () => {
        set.delete(done);
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = () => {
        set.delete(done);
        reject(signal.reason);
      };
      set.add(done);
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  #update(id) {
    const e = this.map.get(id);
    if (e) this.#trackHold(id, e);
    const s = this.state(id);
    if (e && e.state !== s) {
      e.state = s;
      this.emit('change', id, s);
    }
    const set = this.waiters.get(id);
    if (set) for (const fn of [...set]) fn();
  }

  /** Starts the hold time when the last TX of any source ended; a new TX cancels it. */
  #trackHold(id, e) {
    const tx = this.#rawTx(e);
    if (tx === e.rawTx) return;
    e.rawTx = tx;
    this.#cancelHold(e);
    if (tx) {
      e.holdUntil = 0;
    } else if (e.holdMs > 0) {
      e.holdUntil = this.clock.now() + e.holdMs;
      const ac = new AbortController();
      e.holdAbort = ac;
      this.timer.sleep(e.holdMs, ac.signal).then(() => {
        if (e.holdAbort === ac) e.holdAbort = null;
        this.#update(id);
      }, () => {});
    }
  }

  #cancelHold(e) {
    if (e.holdAbort) e.holdAbort.abort();
    e.holdAbort = null;
  }

  #remove(id) {
    const e = this.map.get(id);
    if (e) this.#cancelHold(e);
    this.map.delete(id);
    const set = this.waiters.get(id);
    if (set) for (const fn of [...set]) fn(); // waiting switches retry and fail with "not configured"
  }
}

module.exports = { TxGuard };
