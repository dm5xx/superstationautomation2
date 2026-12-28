'use strict';
const { EventEmitter } = require('node:events');

const SETTLE_MS = 100; // relay states arrive in bursts while a chain runs

/**
 * What the dashboard shows on the buttons, kept up to date from the devices, radios, TX states and the configuration:
 * blocked = the chain would fail now (gray), active = the relays are as the chain leaves them (lit).
 * Event 'change' (state) only when something changed.
 */
class ButtonStates extends EventEmitter {
  /** @param {{forecast:import('./ChainForecast').ChainForecast, config, devices, guard, radios, timer:import('../ports').ITimer, onError?:(m:string)=>void}} deps */
  constructor({ forecast, config, devices, guard, radios, timer, onError = () => {} }) {
    super();
    Object.assign(this, { forecast, config, timer, onError });
    this.waiting = false;
    this.closing = new AbortController();
    this.current = this.#compute();
    const later = () => this.#later();
    devices.on('device', later);
    devices.on('removed', later);
    guard.on('change', later);
    radios.on('radio', later);
    radios.on('removed', later);
    this.unsubscribe = config.onChange(later);
  }

  /** @returns {{blocked:Object<string, {text:string, pin?:object}>, active:string[]}} button id -> reason; button ids */
  state() {
    return this.current;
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
      if (JSON.stringify(next) === JSON.stringify(this.current)) return;
      this.current = next;
      this.emit('change', next);
    }).catch((e) => { if (!this.closing.signal.aborted) this.onError(`button states: ${e.message}`); });
  }

  #compute() {
    const out = { blocked: {}, active: [] };
    for (const b of this.config.get().buttons) {
      const reason = this.forecast.blocker(b.steps);
      if (reason) out.blocked[b.id] = reason;
      if (this.forecast.active(b.steps)) out.active.push(b.id);
    }
    return out;
  }
}

module.exports = { ButtonStates };
