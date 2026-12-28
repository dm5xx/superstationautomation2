'use strict';
const { EventEmitter } = require('node:events');

const SETTLE_MS = 100; // relay states arrive in bursts while a chain runs

/**
 * The buttons whose chain would fail now, kept up to date from the devices, radios, TX states and the configuration.
 * Event 'change' (blocked) only when something changed.
 */
class BlockedButtons extends EventEmitter {
  /** @param {{forecast:import('./ChainForecast').ChainForecast, config, devices, guard, radios, timer:import('../ports').ITimer, onError?:(m:string)=>void}} deps */
  constructor({ forecast, config, devices, guard, radios, timer, onError = () => {} }) {
    super();
    Object.assign(this, { forecast, config, timer, onError });
    this.waiting = false;
    this.closing = new AbortController();
    this.blocked = this.#compute();
    const later = () => this.#later();
    devices.on('device', later);
    devices.on('removed', later);
    guard.on('change', later);
    radios.on('radio', later);
    radios.on('removed', later);
    this.unsubscribe = config.onChange(later);
  }

  /** @returns {Object<string, {text:string, pin?:object}>} button id -> reason */
  state() {
    return this.blocked;
  }

  close() {
    this.closing.abort();
    this.unsubscribe();
  }

  #later() {
    if (this.waiting || this.closing.signal.aborted) return;
    this.waiting = true;
    this.timer.sleep(SETTLE_MS, this.closing.signal).then(() => {
      this.waiting = false;
      const next = this.#compute();
      if (JSON.stringify(next) === JSON.stringify(this.blocked)) return;
      this.blocked = next;
      this.emit('change', next);
    }).catch((e) => { if (!this.closing.signal.aborted) this.onError(`blocked buttons: ${e.message}`); });
  }

  #compute() {
    const out = {};
    for (const b of this.config.get().buttons) {
      const reason = this.forecast.blocker(b.steps);
      if (reason) out[b.id] = reason;
    }
    return out;
  }
}

module.exports = { BlockedButtons };
