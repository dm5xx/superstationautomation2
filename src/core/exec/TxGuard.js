'use strict';
const { EventEmitter } = require('node:events');

/**
 * Hot-switching protection (plan-ssa2.md "Sicherheitsregeln TX"). Every switching command of every path
 * (chain, rollback, later bank view, snapshot, /execute, Flex rule) goes through switch(): it is checked right
 * before the command is sent and waits while the device is not idle.
 *
 * States per device:
 * - idle
 * - tx: a PTT push {"IsPTT":1,"B":n} is active on any bank: the whole device is blocked
 * - hold: after the last PTT ended, for the device's holdMs
 * - unknown: TX source "ptt" but the WebSocket (the only way PTT pushes arrive) is not open: blocked like tx
 * TX source "none" is always idle (a conscious choice: no PTT wired). Flex as TX source follows in phase 4.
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
   *          devices:import('./DeviceRegistry').DeviceRegistry}} deps
   */
  constructor({ clock, timer, devices }) {
    super();
    this.clock = clock;
    this.timer = timer;
    this.devices = devices;
    this.map = new Map(); // id -> {txSource, holdMs, linked, banks:Set, holdUntil, holdAbort, state}
    this.waiters = new Map(); // id -> Set<() => void>
    devices.on('link', (id, linked) => this.setLink(id, linked));
    devices.on('ptt', (id, bank, on) => this.setPtt(id, bank, on));
    devices.on('removed', (id) => this.#remove(id));
  }

  /** Takes txSource and holdMs from the device config; keeps the live state of devices that stay. */
  configure(devices) {
    const ids = new Set(devices.map((d) => d.id));
    for (const id of [...this.map.keys()]) if (!ids.has(id)) this.#remove(id);
    for (const d of devices) {
      const e = this.map.get(d.id) || { linked: false, banks: new Set(), holdUntil: 0, holdAbort: null, state: null };
      e.txSource = d.txSource;
      e.holdMs = d.holdMs;
      this.map.set(d.id, e);
      this.#update(d.id);
    }
  }

  setLink(id, linked) {
    const e = this.map.get(id);
    if (!e) return;
    e.linked = linked;
    if (!linked) e.banks.clear(); // no pushes any more; "unknown" covers the time until the link is back
    this.#update(id);
  }

  setPtt(id, bank, on) {
    const e = this.map.get(id);
    if (!e) return;
    if (on) {
      e.banks.add(bank);
      this.#cancelHold(e);
      e.holdUntil = 0;
    } else if (e.banks.delete(bank) && e.banks.size === 0 && e.holdMs > 0) {
      e.holdUntil = this.clock.now() + e.holdMs;
      this.#cancelHold(e);
      const ac = new AbortController();
      e.holdAbort = ac;
      this.timer.sleep(e.holdMs, ac.signal).then(() => {
        if (e.holdAbort === ac) e.holdAbort = null;
        this.#update(id);
      }, () => {});
    }
    this.#update(id);
  }

  /** @returns {'idle'|'tx'|'hold'|'unknown'} unconfigured devices are 'idle' (they cannot be switched anyway) */
  state(id) {
    const e = this.map.get(id);
    if (!e || e.txSource === 'none') return 'idle';
    if (!e.linked) return 'unknown';
    if (e.banks.size > 0) return 'tx';
    if (e.holdUntil > this.clock.now()) return 'hold';
    return 'idle';
  }

  states() {
    return Object.fromEntries([...this.map.keys()].map((id) => [id, this.state(id)]));
  }

  /**
   * Sends `command` to device `id` as soon as it is idle. onQueued(state) is called whenever the command has to
   * wait (state tx, hold or unknown). The state is checked again right before sending.
   * mayOverride() is asked only in state "unknown": true = the user confirmed the override dialog (TX rule 3),
   * the command goes out without a known TX state. tx and hold can never be overridden.
   */
  async switch(id, command, { signal, onQueued, mayOverride } = {}) {
    for (;;) {
      if (signal && signal.aborted) throw signal.reason;
      const s = this.state(id);
      if (s === 'idle' || (s === 'unknown' && mayOverride && mayOverride())) break;
      if (onQueued) onQueued(s);
      await this.#waitChange(id, signal);
    }
    return this.devices.send(id, command);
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
    const s = this.state(id);
    if (e && e.state !== s) {
      e.state = s;
      this.emit('change', id, s);
    }
    const set = this.waiters.get(id);
    if (set) for (const fn of [...set]) fn();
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
