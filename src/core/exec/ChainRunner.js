'use strict';
const { ConditionEvaluator } = require('./ConditionEvaluator');

/**
 * Why a chain stopped. kind: 'failed' (check not met, timeout, unreachable, command not applied),
 * 'cancelled' (user), 'replaced' (another chain took over a shared device), 'shutdown'.
 */
class ChainAbort extends Error {
  constructor(kind, path, reason) {
    super(path ? `step ${path}: ${reason}` : reason);
    this.name = 'ChainAbort';
    this.kind = kind;
    this.path = path;
    this.reason = reason;
  }
}

/**
 * Runs one step list strictly in sequence (plan-ssa2.md "Chain-System"): execute a step, then wait its delay,
 * then the next one; the first step starts at once. A sub-chain runs its checks one after the other, each with
 * its own delay after it; the main chain goes on only when every check held and the sub-chain's delay is over.
 *
 * Live run: the first failure throws ChainAbort('failed') (the ExecutionEngine rolls back and starts the error
 * chain). Dry run (test): nothing is switched or fired, delays are skipped, every step is checked once and the
 * run goes on after a failure; the result is the traffic-light list.
 *
 * Step work is delegated to the executor (StepExecutor: DC3 through TxGuard, HTTP, check sources).
 */
class ChainRunner {
  /**
   * @param {{executor:object, timer:import('../ports').ITimer, clock:import('../ports').IClock,
   *          evaluator?:ConditionEvaluator}} deps
   */
  constructor({ executor, timer, clock, evaluator = new ConditionEvaluator() }) {
    this.executor = executor;
    this.timer = timer;
    this.clock = clock;
    this.evaluator = evaluator;
  }

  /**
   * @param {object[]} steps
   * @param {{dryRun?:boolean, signal:AbortSignal, prefix?:string, onStep?:(e:object)=>void,
   *          touched?:Map, onQueued?:(deviceId:string, txState:string)=>void,
   *          flex?:{radioId:string, owner:string}|null}} ctx  flex: program whose rule fired the run (multiFLEX)
   * @returns {Promise<{ok:boolean, failed:number}>} live runs resolve only when every step succeeded
   */
  async run(steps, ctx) {
    const c = { onStep: () => {}, prefix: '', dryRun: false, ...ctx };
    let failed = 0;
    for (let i = 0; i < steps.length; i++) {
      const path = `${c.prefix}${i + 1}`;
      const step = steps[i];
      this.#throwIfAborted(c.signal);
      c.onStep({ path, state: 'active' });
      const t0 = this.clock.now();
      try {
        const detail = step.type === 'sub' ? await this.#sub(step, path, c) : await this.executor.step(step, { ...c, onWaiting: (text) => c.onStep({ path, state: 'active', detail: text }) });
        if (detail && detail.skipped) {
          c.onStep({ path, state: 'skipped', reason: detail.skipped });
          continue; // nothing happened, so there is nothing to wait for
        }
        if (detail && detail.failed) failed += detail.failed;
        c.onStep({ path, state: detail && detail.failed ? 'failed' : 'done', ms: this.clock.now() - t0, detail: detail && detail.text });
      } catch (e) {
        if (c.signal.aborted) throw c.signal.reason;
        c.onStep({ path, state: 'failed', ms: this.clock.now() - t0, reason: e.message });
        if (!c.dryRun) throw new ChainAbort('failed', path, e.message);
        failed += 1;
        continue;
      }
      if (!c.dryRun && step.delayMs > 0) await this.#sleep(step.delayMs, c.signal);
    }
    return { ok: failed === 0, failed };
  }

  /** @returns {Promise<{failed:number, text:string}|undefined>} */
  async #sub(sub, path, c) {
    let failed = 0;
    for (let j = 0; j < sub.checks.length; j++) {
      const check = sub.checks[j];
      const cpath = `${path}.${j + 1}`;
      this.#throwIfAborted(c.signal);
      c.onStep({ path: cpath, state: 'active' });
      const t0 = this.clock.now();
      if (c.dryRun && check.fireAndForget) {
        c.onStep({ path: cpath, state: 'skipped', reason: 'fire and forget: never called in a test' });
        continue;
      }
      if (c.dryRun && check.skipInTest) {
        c.onStep({ path: cpath, state: 'skipped', reason: 'not called in a test (option)' });
        continue;
      }
      if (check.fireAndForget) {
        this.executor.fireAndForget(check.source);
        c.onStep({ path: cpath, state: 'done', ms: 0, detail: 'sent, not waited for' });
      } else {
        try {
          await this.#check(check, c);
          c.onStep({ path: cpath, state: 'done', ms: this.clock.now() - t0 });
        } catch (e) {
          if (c.signal.aborted) throw c.signal.reason;
          c.onStep({ path: cpath, state: 'failed', ms: this.clock.now() - t0, reason: e.message });
          if (!c.dryRun) throw new Error(`check ${cpath}: ${e.message}`);
          failed += 1;
          continue;
        }
      }
      if (!c.dryRun && check.delayMs > 0) await this.#sleep(check.delayMs, c.signal);
    }
    return failed ? { failed, text: `${failed} check(s) failed` } : undefined;
  }

  /** once: one sample within timeoutMs; repeat: sample every intervalMs until the conditions hold or timeoutMs. */
  async #check(check, c) {
    const deadline = this.clock.now() + check.timeoutMs;
    for (;;) {
      let result;
      try {
        const sample = await this.executor.sample(check.source, { timeoutMs: Math.max(1, deadline - this.clock.now()), signal: c.signal, flex: c.flex });
        result = this.evaluator.evaluate(check.conditions, sample);
      } catch (e) {
        if (c.signal.aborted) throw c.signal.reason;
        result = { ok: false, reason: e.message };
      }
      if (result.ok) return;
      if (c.dryRun || check.mode === 'once') throw new Error(result.reason);
      if (this.clock.now() + check.intervalMs >= deadline) {
        throw new Error(`not met within ${check.timeoutMs} ms (last: ${result.reason})`);
      }
      await this.#sleep(check.intervalMs, c.signal);
    }
  }

  async #sleep(ms, signal) {
    try {
      await this.timer.sleep(ms, signal);
    } catch (e) {
      if (signal.aborted) throw signal.reason;
      throw e;
    }
  }

  #throwIfAborted(signal) {
    if (signal.aborted) throw signal.reason;
  }
}

module.exports = { ChainRunner, ChainAbort };
