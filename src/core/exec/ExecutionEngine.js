'use strict';
const { EventEmitter } = require('node:events');
const { ChainRunner, ChainAbort } = require('./ChainRunner');
const { ChainPlanner } = require('./ChainPlanner');
const { restoreBank, pinCommand, waitingOf } = require('./CommandBuilder');
const { pinsOf } = require('../shared/StepText');
const { independence } = require('./Independence');
const { RefusedError } = require('./RefusedError');
const { NotFoundError } = require('../model/Issues');

const KEEP_FINISHED = 30;
const FINAL = new Set(['done', 'failed', 'cancelled', 'replaced', 'shutdown']);


/**
 * Starts and tracks chain runs (live and test) and enforces the run-level rules (decisions 2026-12-15, see
 * .claude/context/progress.md):
 * - Conflict: a live chain that switches a device of a running live chain aborts that chain fully; the old chain
 *   is rolled back and a warning goes out; then the new chain starts. Chains without a shared device run in
 *   parallel. Exception (user decision 2026-12-28): two chains fired by the listener for different radios, programs or
 *   loggers (`listener` keys differ) only conflict when they switch the same bank of a device.
 *   Second exception (user decision 2026-12-30): a chain that waits for a ping runs next to chains that switch other
 *   single relays (Independence.js); their rollback then restores only their own relays.
 * - Every abort (failure, user cancel, takeover) rolls back: each bank the chain switched gets the value it had
 *   before the chain first switched it (reverse order, through TxGuard). After a failure the button's error
 *   chain runs (no rollback of it, no error chain of the error chain).
 * - TX queue: a step waiting for an idle device marks the run as queued (orange) with a warning.
 * - Override (TX rule 3): while a run waits for a device in the TX state "unknown", a user may confirm an
 *   override; it holds for that device for the rest of the run (decision 2026-12-15) and is logged.
 * - Flex interlock: a live run holds one interlock session (TxGuard.session) from its first switch on a device
 *   of a Flex until it has ended (rollback and error chain included); then the interlock goes ready after the
 *   radio's settle time (user decision 2026-12-15).
 * Snapshots and other generated step lists run through runAdHoc() with the same rules.
 * Test runs (dry) switch nothing, never conflict and never roll back.
 *
 * Events: 'run' (public run object after each change), 'warning' (text).
 */
class ExecutionEngine extends EventEmitter {
  /**
   * @param {{config:{get:()=>object}, executor:object, timer:import('../ports').ITimer,
   *          clock:import('../ports').IClock, guard:import('./TxGuard').TxGuard,
   *          log:import('../ports').IRunLog, planner?:ChainPlanner, onLogError?:(e:Error)=>void}} deps
   */
  constructor({ config, executor, timer, clock, guard, log, planner = new ChainPlanner(), onLogError = () => {} }) {
    super();
    this.config = config;
    this.guard = guard;
    this.clock = clock;
    this.timer = timer;
    this.log = log;
    this.planner = planner;
    this.onLogError = onLogError;
    this.runner = new ChainRunner({ executor, timer, clock });
    this.active = new Map(); // id -> internal run
    this.finished = [];
    this.seq = 0;
    this.closing = new AbortController(); // ends waiting rollbacks when the server stops
    this.maint = null; // text of the maintenance in progress (restore, reset, import, clone), else null
  }

  /**
   * Runs `fn` as maintenance (user decision 2026-12-16): refused while a live chain runs; while it runs every new
   * live chain (buttons, rules, device chains, /execute, snapshots) and every bank-view click is refused (409 code
   * "maintenance") and logged. `what` completes "wait for it to end or stop it, then <what>".
   */
  async maintenance(what, fn) {
    if (this.maint) throw new RefusedError(`${this.maint} is in progress; try again when it has ended`, { code: 'maintenance' });
    if (this.busy > 0) throw new RefusedError(`a chain is running; wait for it to end or stop it, then ${what}`, { code: 'busy' });
    this.maint = what;
    try {
      return await fn();
    } finally {
      this.maint = null;
    }
  }

  /** Why nothing may be switched now ("... is in progress"), or null. */
  maintenanceReason() {
    return this.maint ? `${this.maint} is in progress` : null;
  }

  /** Throws the maintenance refusal (also used by the bank view). */
  assertNoMaintenance(title) {
    if (!this.maint) return;
    const reason = `not started: ${this.maintenanceReason()}`;
    this.log.append({ t: new Date(this.clock.now()).toISOString(), title, event: 'refused', reason }).catch(this.onLogError);
    throw new RefusedError(`"${title}" ${reason}`, { code: 'maintenance' });
  }

  /**
   * Fires a saved button; flex = {radioId, owner}: the operating program whose rule fired it; listener: key of the radio,
   * program or logger channel whose rule fired it (conflict rule); maxWaitMs: longest wait for a device (TX, hold, unknown) in the
   * main chain, then the run is cancelled and onGiveUp(reason) is called (the timetable never presses late). @returns public run object (the run continues in the background)
   */
  fire(buttonId, { user, dryRun = false, source = 'ui', flex = null, listener = null, maxWaitMs = 0, onGiveUp = () => {} } = {}) {
    const cfg = this.config.get();
    const button = cfg.buttons.find((b) => b.id === buttonId) || cfg.buttons.find((b) => b.title === buttonId);
    if (!button) throw new NotFoundError(`button "${buttonId}" does not exist`);
    return this.#start(button, cfg, { user, dryRun, source, flex, listener, maxWaitMs, onGiveUp });
  }

  /** Devices a saved button switches. @returns {Set<string>} */
  devicesOf(buttonId) {
    const b = this.config.get().buttons.find((x) => x.id === buttonId);
    return b ? this.planner.devicesOf([...b.steps, ...b.errorSteps]) : new Set();
  }

  /**
   * Runs a generated chain ({id, title, steps, errorSteps}), e.g. loading a snapshot. Same rules as a button.
   * @param {{user?:string, dryRun?:boolean, source:string}} opts
   */
  runAdHoc(button, { user, dryRun = false, source }) {
    return this.#start(button, this.config.get(), { user, dryRun, source });
  }

  /**
   * Confirmed override dialog: the run may switch `deviceId` although its TX state is "unknown", for the rest of
   * the run. Only allowed while the run waits for exactly that device in that state.
   */
  override(runId, deviceId, { user } = {}) {
    const run = this.active.get(runId);
    if (!run) throw new NotFoundError(`run "${runId}" is not active`);
    if (!run.waiting || run.waiting.deviceId !== deviceId || run.waiting.txState !== 'unknown') {
      throw new RefusedError(`"${run.button.title}" is not waiting for ${this.#deviceName(deviceId)} in the unknown TX state`, { code: 'not-waiting' });
    }
    run.overrides.add(deviceId);
    this.#log(run, 'override', { device: deviceId, by: user || null });
    this.#warn(run, `${user || 'a user'} overrode the unknown TX state of ${this.#deviceName(deviceId)} for "${run.button.title}"`);
    this.guard.wake(deviceId);
    return this.#public(run);
  }

  /** Test run of an unsaved (already validated) button from the editor. */
  testDraft(button, { user } = {}) {
    return this.#start(button, this.config.get(), { user, dryRun: true, source: 'editor' });
  }

  cancel(runId, { user } = {}) {
    const run = this.active.get(runId);
    if (!run) throw new NotFoundError(`run "${runId}" is not active`);
    this.#abort(run, new ChainAbort('cancelled', null, `stopped by ${user || 'user'}`));
    return this.#public(run);
  }

  /** Cancels a run only while it waits for a device (TX queue); one that is switching goes on. @returns {boolean} */
  cancelWaiting(runId, { user } = {}) {
    const run = this.active.get(runId);
    if (!run || !run.waiting || run.ctrl.signal.aborted) return false;
    this.cancel(runId, { user });
    return true;
  }

  /**
   * Emergency stop (phase 11, user decision 2026-12-15): cancels every active run, the queued ones too; each is
   * rolled back like a user cancel (no error chain; an error chain already running stops). Flex rules stay as
   * they are. Logged once as 'emergency-stop' and announced as a warning. @returns {{stopped:{id, title}[]}}
   */
  stopAll({ user, source = 'ui' } = {}) {
    const by = user || 'a user';
    const stopping = [...this.active.values()].filter((r) => r.ctrl.signal.aborted && r.rollbackWait);
    for (const r of stopping) { // a rollback that waits for a device ends now, also its later waits (decision 2026-12-16)
      r.stopWaits = true;
      r.rollbackWait.abort();
    }
    const runs = [...this.active.values()].filter((r) => !r.ctrl.signal.aborted);
    for (const r of runs) this.#abort(r, new ChainAbort('cancelled', null, `emergency stop by ${by}`));
    runs.push(...stopping);
    const stopped = runs.map((r) => ({ id: r.id, title: r.button.title }));
    const entry = { t: new Date(this.clock.now()).toISOString(), title: 'Emergency stop', event: 'emergency-stop', user: user || null, source, runs: stopped.map((r) => r.title) };
    this.log.append(entry).catch(this.onLogError);
    this.emit('warning', stopped.length
      ? `Emergency stop by ${by}: ${stopped.length} chain(s) stopped and rolled back`
      : `Emergency stop by ${by}: no chain was running`);
    return { stopped };
  }

  /** Active runs first, then the recently finished ones (newest first). */
  runs() {
    return [...[...this.active.values()].reverse(), ...this.finished].map((r) => this.#public(r));
  }

  /** Title of the active live run that switches `deviceId` (main or error chain), else null. */
  runOn(deviceId) {
    const r = [...this.active.values()].find((x) => !x.dryRun && x.plan.devices.includes(deviceId));
    return r ? r.button.title : null;
  }

  /** Resolves with the final state of a run ('done', 'failed', ...), rollback and error chain included; null = unknown id. */
  async whenDone(runId) {
    const run = this.active.get(runId) || this.finished.find((r) => r.id === runId);
    if (!run) return null;
    await run.done;
    return run.state;
  }

  /** Number of active live (not dry) runs. */
  get busy() {
    return [...this.active.values()].filter((r) => !r.dryRun).length;
  }

  get queued() {
    return [...this.active.values()].filter((r) => r.waiting).length;
  }

  async close() {
    const all = [...this.active.values()];
    this.closing.abort(new ChainAbort('shutdown', null, 'server stops'));
    for (const r of all) this.#abort(r, new ChainAbort('shutdown', null, 'server stops'), { noRollback: true });
    await Promise.all(all.map((r) => r.done));
  }

  #start(button, cfg, { user, dryRun, source, flex = null, listener = null, maxWaitMs = 0, onGiveUp = null }) {
    if (!dryRun) this.assertNoMaintenance(button.title);
    if (this.closing.signal.aborted) throw new RefusedError(`"${button.title}" not started: the server stops`, { code: 'shutdown' });
    const plan = this.planner.plan(button, cfg);
    const run = {
      id: `r${this.clock.now().toString(36)}${(++this.seq).toString(36)}`,
      button, plan, dryRun, user: user || null, source, flex, listener, maxWaitMs, onGiveUp, patience: null,
      state: 'running', phase: 'main', reason: '', failedPath: null,
      steps: {}, waiting: null, warnings: [], startedAt: this.clock.now(), endedAt: null,
      ctrl: new AbortController(), noRollback: false, done: null, overrides: new Set(), rollbackWait: null,
      session: dryRun ? null : this.guard.session(),
      ...independence(button), shared: false,
    };
    this.active.set(run.id, run);
    const victims = dryRun ? [] : [...this.active.values()].filter((r) => r !== run && !r.dryRun
      && this.#conflict(r, run));
    for (const v of victims) {
      const text = `"${v.button.title}" was replaced by "${button.title}" (shared device) and is rolled back`;
      this.#warn(v, text);
      this.#abort(v, new ChainAbort('replaced', null, `replaced by "${button.title}"`));
    }
    this.#log(run, 'start', { source, devices: plan.devices });
    run.done = Promise.all(victims.map((v) => v.done)).then(() => this.#execute(run))
      .catch((e) => {
        this.#log(run, 'internal-error', { reason: e.message });
        if (this.active.has(run.id)) this.#finish(run, 'failed', `internal error: ${e.message}`);
        else if (run.session) run.session.release();
      });
    this.#changed(run);
    return this.#public(run);
  }

  /** Two live runs that must not go on side by side. */
  #conflict(a, b) {
    if (a.listener !== null && b.listener !== null && a.listener !== b.listener) return [...a.plan.banks].some((x) => b.plan.banks.has(x));
    if (!a.plan.devices.some((d) => b.plan.devices.includes(d))) return false;
    if (!(a.waitsForPing || b.waitsForPing) || !a.relays || !b.relays) return true;
    if ([...a.relays].some((x) => b.relays.has(x))) return true;
    if (a.phase === 'rollback' && !a.shared) return true; // its whole-bank value may still go out: wait for it
    a.shared = true;
    b.shared = true;
    return false;
  }

  async #execute(run) {
    const ctx = this.#ctx(run, '', run.ctrl.signal);
    try {
      const result = await this.runner.run(run.button.steps, ctx);
      this.#finish(run, run.dryRun && !result.ok ? 'failed' : 'done', run.dryRun && !result.ok ? `${result.failed} step(s) failed in the test` : '');
      return;
    } catch (e) {
      const abort = e instanceof ChainAbort ? e : new ChainAbort('failed', null, e.message);
      run.state = abort.kind;
      run.reason = abort.message;
      run.failedPath = abort.path;
      run.waiting = null;
      this.#log(run, 'abort', { kind: abort.kind, step: abort.path, reason: abort.reason });
      if (abort.kind === 'failed') this.emit('warning', `"${run.button.title}" aborted: ${abort.message}`);
      this.#changed(run);
      if (!run.noRollback) await this.#rollback(run, ctx.touched);
      if (abort.kind === 'failed' && run.button.errorSteps.length && !run.ctrl.signal.aborted) {
        await this.#errorChain(run);
      }
    }
    this.#finish(run, run.state, run.reason);
  }

  /** Gives up when the run still waits for `deviceId` after maxWaitMs. */
  async #limitWait(run, deviceId) {
    if (run.patience) run.patience.abort();
    const ctrl = new AbortController();
    run.patience = ctrl;
    const over = () => ctrl.signal.aborted || run.ctrl.signal.aborted || run.phase !== 'main';
    try {
      do await this.timer.sleep(run.maxWaitMs, ctrl.signal); while (!over() && this.guard.state(deviceId) === 'idle'); // idle: it switches right now
    } catch {
      return; // the wait has ended
    }
    if (over()) return;
    const tx = this.guard.state(deviceId);
    const reason = `${this.#deviceName(deviceId)} ${tx === 'unknown' ? 'was not connected or its TX state was unknown' : 'was transmitting'} for more than ${Math.round(run.maxWaitMs / 1000)} s`;
    this.#abort(run, new ChainAbort('cancelled', null, reason));
    run.onGiveUp(reason);
  }

  #ctx(run, prefix, signal) {
    return {
      dryRun: run.dryRun,
      signal,
      session: run.session,
      flex: run.flex,
      prefix,
      touched: run.dryRun ? null : new Map(),
      mayOverride: (deviceId) => run.overrides.has(deviceId),
      onStep: (e) => {
        run.steps[e.path] = { state: e.state, reason: e.reason || '', ms: e.ms, detail: e.detail || '' };
        if ((e.state !== 'active' || e.detail) && run.waiting) { // active with a detail: the command is out
          run.waiting = null;
          if (run.patience) run.patience.abort();
        }
        if (e.state === 'done' || e.state === 'failed' || e.state === 'skipped') {
          this.#log(run, 'step', { step: e.path, result: e.state, ms: e.ms, reason: e.reason, detail: e.detail });
        }
        this.#changed(run);
      },
      onQueued: (deviceId, txState) => {
        const first = !run.waiting || run.waiting.deviceId !== deviceId;
        run.waiting = { deviceId, txState };
        if (first && run.maxWaitMs && run.phase === 'main') this.#limitWait(run, deviceId);
        if (first) {
          const name = this.#deviceName(deviceId);
          this.#warn(run, `"${run.button.title}" waits: ${name} is ${txState === 'unknown' ? 'in an unknown TX state' : txState === 'tx' ? 'transmitting' : 'in TX hold'}`);
          this.#log(run, 'queued', { device: deviceId, tx: txState });
        }
        this.#changed(run);
      },
    };
  }

  /**
   * Restores every touched bank (reverse order). Not abortable by a cancel; a device in the TX state "unknown"
   * (offline, Flex not connected) is skipped with a warning, so the error chain still runs (user decision
   * 2026-12-16); waits for tx/hold end by an emergency stop or the server stopping. Failures become warnings.
   */
  async #rollback(run, touched) {
    if (!touched || touched.size === 0) return;
    run.phase = 'rollback';
    this.#changed(run);
    for (const t of [...touched.values()].reverse()) {
      const name = this.#deviceName(t.deviceId);
      if (t.value === null) {
        this.#warn(run, `rollback: value of bank ${t.bank} of ${name} was not known, left as it is`);
        continue;
      }
      const wait = new AbortController();
      run.rollbackWait = wait;
      const stop = () => wait.abort(this.closing.signal.reason);
      this.closing.signal.addEventListener('abort', stop, { once: true });
      if (this.closing.signal.aborted) stop();
      const mayOverride = () => run.overrides.has(t.deviceId);
      let skipped = false;
      try {
        const options = {
          signal: wait.signal,
          onQueued: (tx) => {
            if (run.stopWaits) {
              wait.abort();
              return;
            }
            if (tx === 'unknown' && !mayOverride()) {
              skipped = true;
              wait.abort(new Error('TX state unknown'));
              return;
            }
            run.waiting = { deviceId: t.deviceId, txState: tx };
            this.#changed(run);
          },
          mayOverride,
          acceptWaiting: true, // the old state is ordered; the error chain does not wait for a delay set in the device
          session: run.session || undefined,
        };
        const status = () => (this.guard.devices.info(t.deviceId) || {}).status;
        if (run.shared) await this.#restoreOwn(run, t, options);
        else await restoreBank((next) => this.guard.switch(t.deviceId, next, options), status, t.bank, t);
        this.#log(run, 'rollback', { device: t.deviceId, bank: t.bank, value: t.value });
      } catch (e) {
        if (skipped) this.#warn(run, `rollback: bank ${t.bank} of ${name} not restored (${name} is offline or its TX state is unknown); check it`);
        else if (wait.signal.aborted && !this.closing.signal.aborted) this.#warn(run, `rollback of bank ${t.bank} of ${name} ended by the emergency stop, its value is ${this.guard.devices.bankValue(t.deviceId, t.bank)}`);
        else this.#warn(run, `rollback of bank ${t.bank} of ${name} failed: ${e.message}`);
        const later = pinsOf(waitingOf((this.guard.devices.info(t.deviceId) || {}).status, t.bank)).filter((p) => !(t.value & (1 << p)));
        if (later.length) this.#warn(run, `relay ${later.join(', ')} of bank ${t.bank} of ${name} still goes on later: switch it off`);
      } finally {
        run.waiting = null;
        run.rollbackWait = null;
        this.closing.signal.removeEventListener('abort', stop);
      }
    }
  }

  /** Rollback of a run that shares a bank with another one: only its own relays get their old state. */
  async #restoreOwn(run, t, options) {
    for (let pin = 0; pin < 16; pin++) {
      if (!run.relays.has(`${t.deviceId}:${t.bank}:${pin}`)) continue;
      const on = Boolean(t.value & (1 << pin));
      if (Boolean(this.guard.devices.orderedValue(t.deviceId, t.bank) & (1 << pin)) === on) continue;
      await this.guard.switch(t.deviceId, pinCommand(t.bank, pin, on), options);
    }
  }

  async #errorChain(run) {
    run.phase = 'error-chain';
    this.#log(run, 'error-chain');
    this.#changed(run);
    const ctx = this.#ctx(run, 'E', run.ctrl.signal);
    ctx.touched = null; // the error chain is the user's safe state: never rolled back
    try {
      await this.runner.run(run.button.errorSteps, ctx);
      this.#log(run, 'error-chain-done');
    } catch (e) {
      this.#warn(run, `error chain stopped: ${e.message}`);
    }
  }

  #abort(run, reason, { noRollback = false } = {}) {
    if (noRollback) run.noRollback = true;
    if (!run.ctrl.signal.aborted) run.ctrl.abort(reason);
  }

  #finish(run, state, reason) {
    run.state = state;
    run.reason = reason;
    run.phase = 'end';
    if (run.patience) run.patience.abort();
    run.waiting = null;
    run.endedAt = this.clock.now();
    if (run.session) run.session.release();
    this.active.delete(run.id);
    this.finished.unshift(run);
    this.finished.length = Math.min(this.finished.length, KEEP_FINISHED);
    this.#log(run, 'end', { result: state, reason, ms: run.endedAt - run.startedAt });
    this.#changed(run);
  }

  #warn(run, text) {
    run.warnings.push(text);
    this.#log(run, 'warning', { reason: text });
    this.emit('warning', text);
  }

  #deviceName(id) {
    const d = this.config.get().devices.find((x) => x.id === id);
    return d ? d.name : id;
  }

  #log(run, event, extra = {}) {
    const entry = {
      t: new Date(this.clock.now()).toISOString(), run: run.id, button: run.button.id, title: run.button.title,
      user: run.user, dry: run.dryRun, event, ...extra,
    };
    for (const k of Object.keys(entry)) if (entry[k] === undefined || entry[k] === '') delete entry[k];
    this.log.append(entry).catch(this.onLogError);
  }

  #changed(run) {
    this.emit('run', this.#public(run));
  }

  #public(r) {
    return {
      id: r.id, buttonId: r.button.id, title: r.button.title, dryRun: r.dryRun, user: r.user, source: r.source,
      state: r.state, phase: r.phase, final: FINAL.has(r.state) && r.phase === 'end', reason: r.reason,
      failedPath: r.failedPath, waiting: r.waiting, warnings: [...r.warnings], startedAt: r.startedAt,
      endedAt: r.endedAt, overrides: [...r.overrides], plan: { steps: r.plan.steps, errorSteps: r.plan.errorSteps, devices: r.plan.devices },
      steps: { ...r.steps },
    };
  }
}

module.exports = { ExecutionEngine, NotFoundError };
