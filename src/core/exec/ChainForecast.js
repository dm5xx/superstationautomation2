'use strict';
const { buttonsOf, waitingOf, keyProblem } = require('./CommandBuilder');
const { ConditionEvaluator } = require('./ConditionEvaluator');

const ALL = 0xffff;

/** Stops the walk through a chain: `reason` = it would fail, null = no statement about the rest is possible. */
class Stop extends Error {
  constructor(reason) {
    super('stop');
    this.reason = reason;
  }
}

/**
 * Tells whether a chain would fail if it were started now (user decision 2026-12-28: such dashboard buttons are gray
 * and say why). Goes through the steps like ChainRunner, but on a copy of the relay states: a relay an earlier step
 * switches counts as switched. Says "blocked" only when that is certain:
 * - a board clears the other relays of a group on its own, so after a pin command the other relays that were on are unknown;
 * - HTTP checks, checks that wait ("repeat") and everything after a step that waits for an offline device are left open;
 * - TX and TX hold do not block: such a chain waits in the TX queue.
 * The chain itself checks everything again when it runs; this is only the display.
 */
class ChainForecast {
  /** @param {{devices:import('./DeviceRegistry').DeviceRegistry, guard:import('./TxGuard').TxGuard, radios?:object|null}} deps */
  constructor({ devices, guard, radios = null, evaluator = new ConditionEvaluator() }) {
    Object.assign(this, { devices, guard, radios, evaluator });
  }

  /**
   * @param {object[]} steps
   * @returns {{text:string, pin?:{deviceId:string, bank:number, pin:number, on:boolean}}|null} null = nothing known against it;
   *   `pin`: the relay whose state (`on`) is in the way, so the UI can show its label
   */
  blocker(steps) {
    const w = { banks: new Map(), tuned: new Set() };
    try {
      for (const step of steps) this.#step(step, w);
      return null;
    } catch (e) {
      if (e instanceof Stop) return e.reason;
      throw e;
    }
  }

  /**
   * Tells whether the relays are now as this chain leaves them (user decision 2026-12-28: such a button is lit). Only the
   * last command for each relay counts, steps whose onlyIf does not hold now are left out. Checks, web addresses and Flex
   * commands say nothing about relays: a chain without a relay step is never active. A relay that goes on later is neither on
   * nor off, so nothing it belongs to is active. Neither is one that depends on a
   * device without a known state. A step with `ignoreState` switches its relays, but they do not count here.
   * @returns {boolean}
   */
  active(steps) {
    const now = new Map(); // relay states while going through the chain
    const goal = new Map(); // 'device:bank' -> {mask, value}: relays the chain sets and how it leaves them
    const real = (id, bank) => {
      const d = this.devices.info(id);
      const v = d && d.online && d.status ? d.status.values[bank] : undefined;
      return Number.isInteger(v) ? v : null;
    };
    const waits = (id, bank) => waitingOf((this.devices.info(id) || {}).status, bank);
    for (const step of steps) {
      if (step.type !== 'dc3') continue;
      const states = (step.onlyIf || []).map((c) => {
        const key = `${c.deviceId || step.deviceId}:${c.bank}`;
        const v = now.has(key) ? now.get(key) : real(c.deviceId || step.deviceId, c.bank);
        if (v !== null && !now.has(key) && waits(c.deviceId || step.deviceId, c.bank) & (1 << c.pin)) return false;
        return v === null ? null : Boolean(v & (1 << c.pin)) === c.on;
      });
      if (states.includes(false)) continue;
      const key = `${step.deviceId}:${step.bank}`;
      const before = now.has(key) ? now.get(key) : real(step.deviceId, step.bank);
      if (step.ignoreState && (before === null || states.includes(null))) continue;
      if (before === null || states.includes(null)) return false;
      const later = waits(step.deviceId, step.bank);
      const want = (k, first, mask, value) => { // which relays a button has is not known here: any that waits counts
        const g = goal.get(k) || { mask: 0, value: 0, real: first, waits: k === key ? later : later && ALL };
        if (step.ignoreState) goal.set(k, { ...g, mask: g.mask & ~mask, value: g.value & ~mask });
        else goal.set(k, { ...g, mask: g.mask | mask, value: (g.value & ~mask) | value });
      };
      const info = this.devices.info(step.deviceId);
      const buttons = buttonsOf(info && info.status, step.bank);
      if (step.action === 'button') { // the device tells which virtual buttons are on; their relays are its business
        if (buttons === null) {
          if (step.ignoreState) continue;
          return false;
        }
        want(`${key}:v`, buttons, 1 << step.button, step.on ? 1 << step.button : 0);
        const relays = goal.get(key);
        if (step.on && relays) goal.set(key, { ...relays, mask: relays.value }); // it may switch on what earlier steps left off
        continue;
      }
      const { mask, value } = ChainForecast.#target(step, before);
      if (step.action === 'bank' && step.value === 0 && buttons !== null) want(`${key}:v`, buttons, ALL, 0); // switches the buttons off too
      want(key, before, mask, value);
      now.set(key, (before & ~mask) | value);
    }
    const counted = [...goal.values()].filter((g) => g.mask);
    return counted.length > 0 && counted.every((g) => (g.real & g.mask) === g.value && !(g.waits & g.mask));
  }

  /** Relays a step sets (mask) and how (value); `before`: a BCD code only goes off when it is on. */
  static #target(step, before) {
    if (step.action === 'bank') return { mask: ALL, value: step.value };
    if (step.action === 'code') {
      const mask = 0xf << (4 * step.group);
      const code = step.code << (4 * step.group);
      return { mask, value: step.on ? code : (before & mask) === code ? 0 : before & mask };
    }
    const mask = (step.action === 'off' ? step.pins : [step.pin]).reduce((m, p) => m | (1 << p), 0);
    return { mask, value: step.action === 'pin' && step.on ? mask : 0 };
  }

  #step(step, w) {
    if (step.type === 'dc3') this.#relays(step, w);
    else if (step.type === 'flex') {
      this.#radio(step.radioId);
      w.tuned.add(step.radioId);
    } else if (step.type === 'http') this.#called(step.url, w);
    else if (step.type === 'sub') for (const c of step.checks) this.#check(c, w);
  }

  /** The device can be asked now; else the chain fails here (or nothing can be said). */
  #device(id) {
    const d = this.devices.info(id);
    if (!d) throw new Stop({ text: `device "${id}" is not configured` });
    if (d.reach === 'connecting') throw new Stop(null);
    if (!d.online) throw new Stop({ text: `${d.name} is not connected` });
    if (!d.status) throw new Stop(null);
    return d;
  }

  /** Bank as {value, known}: only the bits in `known` are certain. */
  #bank(id, bank, w) {
    const key = `${id}:${bank}`;
    if (!w.banks.has(key)) {
      const d = this.#device(id);
      const value = d.status.values[bank];
      if (!Number.isInteger(value)) throw new Stop({ text: `${d.name} has no bank ${bank}` });
      w.banks.set(key, { value, known: ALL & ~waitingOf(d.status, bank) }); // a relay that waits may go on at any moment
    }
    return w.banks.get(key);
  }

  #relays(step, w) {
    let certain = true; // the onlyIf conditions are all known to hold
    for (const c of step.onlyIf || []) {
      const b = this.#bank(c.deviceId || step.deviceId, c.bank, w);
      const bit = 1 << c.pin;
      if (!(b.known & bit)) certain = false;
      else if (Boolean(b.value & bit) !== c.on) return; // step is skipped
    }
    // an offline device with a TX source is "unknown": the chain waits for it instead of failing
    const info = this.devices.info(step.deviceId);
    if (info && !info.online && this.guard.state(step.deviceId) === 'unknown') throw new Stop(null);
    if (!certain) {
      const b = this.#bank(step.deviceId, step.bank, w);
      w.banks.set(`${step.deviceId}:${step.bank}`, ChainForecast.#merge(b, ChainForecast.#switched(b, step)));
      return;
    }
    const before = this.#bank(step.deviceId, step.bank, w);
    const nothingToDo = step.action === 'off' && step.pins.every((p) => (before.known & (1 << p)) && !(before.value & (1 << p)));
    if (nothingToDo) return;
    const d = this.#device(step.deviceId);
    const problem = keyProblem(step, d);
    if (problem) throw new Stop({ text: problem });
    if (d.status.locked && (step.action !== 'off' || step.pins.some((p) => before.known & before.value & (1 << p)))) throw new Stop({ text: `${d.name} is locked` });
    w.banks.set(`${step.deviceId}:${step.bank}`, ChainForecast.#switched(before, step));
  }

  /** Bank after a relay step. */
  static #switched(b, step) {
    const stillOff = b.known & ~b.value; // the board only ever clears other relays, it never sets them
    if (step.action === 'button') return { value: 0, known: step.on ? 0 : stillOff }; // which relays: only the board knows
    const { mask, value } = ChainForecast.#target(step, b.value);
    if (step.action === 'code') { // BCD relays are in no other rule
      const certain = step.on || (b.known & mask) === mask;
      return { value: (b.value & ~mask) | value, known: certain ? b.known | mask : b.known & ~mask };
    }
    return { value, known: (mask | stillOff) & ALL };
  }

  /** Certain is only what both possibilities have in common. */
  static #merge(a, b) {
    return { value: a.value & b.value, known: a.known & b.known & ~(a.value ^ b.value) & ALL };
  }

  #radio(id) {
    const info = this.radios && this.radios.info(id);
    if (!info) throw new Stop({ text: `Flex radio "${id}" is not configured` });
    if (!info.online) throw new Stop({ text: `${info.name} is not connected` });
    return info;
  }

  /** A web address of one of the boards may switch it: its relays are not known any more. */
  #called(url, w) {
    let host = null;
    try { host = new URL(url).hostname; } catch { return; }
    for (const d of this.devices.list()) {
      if (d.host !== host || !d.status) continue;
      d.status.values.forEach((value, bank) => w.banks.set(`${d.id}:${bank}`, { value, known: 0 }));
    }
  }

  #check(check, w) {
    const s = check.source;
    if (s.kind === 'get' || s.kind === 'post') {
      this.#called(s.url, w);
      return;
    }
    if (check.mode === 'repeat') throw new Stop(null); // it waits for a change from outside
    if (s.kind === 'dc3') this.#relayCheck(check, w);
    else if (s.kind === 'flex' && !w.tuned.has(s.radioId)) {
      const info = this.#radio(s.radioId);
      if (!info.usable) throw new Stop(null);
      const r = this.evaluator.evaluate(check.conditions, { txHz: info.tx ? info.tx.hz : null, mode: info.tx ? info.tx.mode : null, tx: info.transmitting });
      if (!r.ok) throw new Stop({ text: `${info.name}: ${r.reason}` });
    }
  }

  #relayCheck(check, w) {
    const { deviceId, bank } = check.source;
    const b = this.#bank(deviceId, bank, w);
    for (const c of check.conditions) {
      const certain = c.kind === 'pin' ? Boolean(b.known & (1 << c.pin)) : b.known === ALL;
      if (!certain) continue;
      const r = this.evaluator.evaluate([c], { value: b.value });
      if (r.ok) continue;
      const reason = { text: `${this.devices.info(deviceId).name}: bank ${bank}: ${r.reason}` };
      if (c.kind === 'pin') reason.pin = { deviceId, bank, pin: c.pin, on: !c.on };
      throw new Stop(reason);
    }
  }
}

module.exports = { ChainForecast };
