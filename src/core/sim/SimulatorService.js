'use strict';
const { EventEmitter } = require('node:events');
const { simSpec } = require('./SimSpec');

const BACKOFF_MS = [1000, 2000, 5000, 10000, 30000];

/**
 * Runs the built-in simulator (station-sim in its own process, user decision 2026-12-15) while the config has
 * simulated devices or radios. A change of the simulated part restarts the process (simulated states start fresh);
 * other config changes leave it alone. A crash is logged and retried with backoff.
 * State: {status:'off'|'starting'|'running'|'error', controlUrl, error, devices, radios}; event 'state'.
 *
 * @typedef {object} ISimProcess  one simulator process (EventEmitter)
 * @property {(spec:object) => Promise<{control:string|null}>} start  resolves when it listens, rejects on failure
 * @property {() => Promise<void>} stop
 * events: 'exit' (code) when it ends by itself after a successful start
 */
class SimulatorService extends EventEmitter {
  /**
   * @param {{createProcess:() => ISimProcess, timer:import('../ports').ITimer, log?:(m:string)=>void, backoffMs?:number[]}} deps
   */
  constructor({ createProcess, timer, log = () => {}, backoffMs = BACKOFF_MS }) {
    super();
    Object.assign(this, { createProcess, timer, log, backoffMs });
    this.spec = null;
    this.key = null; // JSON of the wanted spec
    this.runningKey = null; // JSON of the spec the live process runs
    this.proc = null;
    this.failures = 0;
    this.retry = null; // AbortController of a pending restart
    this.chain = Promise.resolve();
    this.closed = false;
    this.current = { status: 'off', controlUrl: null, error: null, devices: 0, radios: 0 };
  }

  state() {
    return { ...this.current };
  }

  /** Applies a station config (called at start and on every config change). */
  configure(cfg) {
    const spec = simSpec(cfg);
    const key = spec ? JSON.stringify(spec) : null;
    if (key === this.key) return this.chain;
    this.spec = spec;
    this.key = key;
    this.failures = 0;
    return this.#schedule();
  }

  /** Stops the process for good (app shutdown). */
  async close() {
    this.closed = true;
    this.key = null;
    this.spec = null;
    if (this.retry) this.retry.abort();
    await this.#schedule();
  }

  #schedule() {
    this.chain = this.chain.then(() => this.#apply()).catch((e) => this.log(`simulator: ${e.message}`));
    return this.chain;
  }

  async #apply() {
    if (this.retry) {
      this.retry.abort();
      this.retry = null;
    }
    if (this.key && this.key === this.runningKey && this.proc) return;
    await this.#stopProcess();
    if (!this.key || this.closed) {
      if (this.current.status !== 'off') this.#set({ status: 'off', controlUrl: null, error: null, devices: 0, radios: 0 });
      return;
    }
    const key = this.key;
    const spec = this.spec;
    const counts = { devices: spec.dc3.length, radios: spec.flex.radios.length };
    this.#set({ status: 'starting', controlUrl: null, error: null, ...counts });
    const proc = this.createProcess();
    try {
      const ready = await proc.start(spec);
      if (key !== this.key || this.closed) {
        await proc.stop(); // the wanted spec changed while it started; the next #apply in the chain starts the right one
        return;
      }
      this.proc = proc;
      this.runningKey = key;
      this.failures = 0;
      proc.once('exit', (code) => this.#exited(proc, code));
      this.#set({ status: 'running', controlUrl: ready.control || null, error: null, ...counts });
      this.log(`simulator running: ${counts.devices} device(s), ${counts.radios} radio(s)${ready.control ? `, page ${ready.control}` : ''}`);
    } catch (e) {
      this.#failed(key, `simulator could not start: ${e.message}`, counts);
    }
  }

  #exited(proc, code) {
    if (this.proc !== proc) return; // stopped on purpose
    this.proc = null;
    this.runningKey = null;
    this.#failed(this.key, `simulator stopped unexpectedly (exit code ${code})`, { devices: this.current.devices, radios: this.current.radios });
  }

  #failed(key, message, counts) {
    this.log(message);
    this.#set({ status: 'error', controlUrl: null, error: message, ...counts });
    if (key !== this.key || this.closed || !key) return;
    const wait = this.backoffMs[Math.min(this.failures, this.backoffMs.length - 1)];
    this.failures += 1;
    const ctl = new AbortController();
    this.retry = ctl;
    this.timer.sleep(wait, ctl.signal).then(() => {
      if (this.retry !== ctl) return;
      this.retry = null;
      this.#schedule();
    }, () => {});
  }

  async #stopProcess() {
    const proc = this.proc;
    this.proc = null;
    this.runningKey = null;
    if (proc) await proc.stop();
  }

  #set(next) {
    this.current = next;
    this.emit('state', this.state());
  }
}

module.exports = { SimulatorService };
