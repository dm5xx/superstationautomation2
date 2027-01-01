'use strict';
const { stepCommand, pinCommand, restoreBank, buttonsOf, waitingOf, keyProblem } = require('./CommandBuilder');
const { onlyIfText } = require('../shared/StepText');

const HTTP_STEP_TIMEOUT_MS = 10000; // HTTP GET step and test reachability (the step type has no own timeout)
const FLEX_COMMAND_TIMEOUT_MS = 5000; // a Flex step fails when the radio does not answer R<seq>|... in time

/**
 * Does the work of single steps for ChainRunner. Every DC3 switch goes through TxGuard (TX rule 1: the guard is
 * asked before each single command). Before a bank is switched the first time in a run, its current value is
 * remembered in ctx.touched for the rollback. Flex steps send one API command and fail unless the answer code is 0;
 * they switch no relays, so they do not go through TxGuard.
 */
class StepExecutor {
  /**
   * @param {{guard:import('./TxGuard').TxGuard, devices:import('./DeviceRegistry').DeviceRegistry,
   *          http:import('../ports').IHttpClient, radios?:import('../flex/FlexRegistry').FlexRegistry,
   *          ping?:import('../ports').IPing, log?:(m:string)=>void}} deps
   */
  constructor({ guard, devices, http, radios = null, ping = null, log = () => {} }) {
    this.guard = guard;
    this.devices = devices;
    this.http = http;
    this.radios = radios;
    this.ping = ping;
    this.log = log;
  }

  /** @returns {Promise<{text?:string, skipped?:string}|undefined>} skipped = reason, the step did nothing */
  async step(step, ctx) {
    switch (step.type) {
      case 'dc3':
        return ctx.dryRun ? this.#probeDc3(step) : this.#relays(step, ctx);
      case 'http': {
        const r = await this.http.request({ method: ctx.dryRun ? 'HEAD' : 'GET', url: step.url, timeoutMs: HTTP_STEP_TIMEOUT_MS, signal: ctx.signal });
        return { text: `HTTP ${r.status}${ctx.dryRun ? ' (HEAD, reachable)' : ''}` };
      }
      case 'flex':
        return ctx.dryRun ? { text: `${this.#radio(step.radioId).name} connected, command not sent` } : this.#flexCommand(step);
      default:
        throw new Error(`unknown step type "${step.type}"`);
    }
  }

  /** `onlyIf` against the live status, then the command(s). 'off' sends one pin command per relay that is on. */
  async #relays(step, ctx) {
    for (const c of step.onlyIf || []) {
      const at = c.deviceId || step.deviceId;
      if (this.#isOn(at, c.bank, c.pin) === c.on && !(this.#waits(at, c.bank) & (1 << c.pin))) continue; // one that waits is neither on nor off
      const other = c.deviceId && c.deviceId !== step.deviceId ? this.devices.info(c.deviceId).name : '';
      return { skipped: `not needed: only if ${onlyIfText(c, '', other)}` };
    }
    if (step.action === 'bank' && step.buttons !== undefined) return this.#restore(step, ctx);
    if (step.action !== 'off') {
      const info = this.devices.info(step.deviceId);
      const problem = info && info.online && info.status ? keyProblem(step, info) : '';
      if (problem) throw new Error(problem);
      return this.#switchDc3(step, stepCommand(step), ctx);
    }
    const waits = this.#waits(step.deviceId, step.bank); // these would go on later by themselves
    const pins = step.pins.filter((p) => this.#isOn(step.deviceId, step.bank, p) || waits & (1 << p));
    for (const p of pins) await this.#switchDc3(step, pinCommand(step.bank, p, false), ctx);
    return { text: pins.length ? `switched off: ${pins.join(', ')}` : 'already off' };
  }

  /** Bank of a snapshot: value plus virtual buttons (`buttons`: mask or null; only generated steps carry it). */
  #restore(step, ctx) {
    return restoreBank((next) => this.#switchDc3(step, next, ctx), () => (this.devices.info(step.deviceId) || {}).status, step.bank, step);
  }

  /** Relays that were ordered and go on later. */
  #waits(deviceId, bank) {
    return waitingOf((this.devices.info(deviceId) || {}).status, bank);
  }

  #isOn(deviceId, bank, pin) {
    const d = this.devices.info(deviceId);
    const value = d && d.online && d.status ? d.status.values[bank] : undefined;
    if (!Number.isInteger(value)) throw new Error(`${d ? d.name : deviceId} is not connected or has no bank ${bank}`);
    return Boolean(value & (1 << pin));
  }

  /** `command`: a command, or a function that chooses it when it may go out (TxGuard.switch). */
  async #switchDc3(step, command, ctx) {
    const key = `${step.deviceId}:${step.bank}`;
    const first = Boolean(ctx.touched && !ctx.touched.has(key));
    if (first) {
      const info = this.devices.info(step.deviceId);
      ctx.touched.set(key, {
        deviceId: step.deviceId, bank: step.bank, value: this.devices.orderedValue(step.deviceId, step.bank), buttons: buttonsOf(info && info.status, step.bank),
      });
    }
    let r;
    try {
      r = await this.guard.switch(step.deviceId, command, {
        signal: ctx.signal,
        session: ctx.session || undefined,
        onQueued: (txState) => ctx.onQueued && ctx.onQueued(step.deviceId, txState),
        mayOverride: () => Boolean(ctx.mayOverride && ctx.mayOverride(step.deviceId)),
        onWaiting: () => ctx.onWaiting && ctx.onWaiting('ordered, the device switches it on later (pause or delay set there); STOP ends the wait'),
      });
    } catch (e) {
      // aborted while queued: the command was never sent, so this bank needs no rollback (no wait for TX end)
      if (first && ctx.signal && ctx.signal.aborted && e === ctx.signal.reason) ctx.touched.delete(key);
      throw e;
    }
    const text = [r && r.waited && 'switched on later by the device', r && r.via === 'http-fallback' && 'via HTTP fallback (WebSocket down)'].filter(Boolean).join(', ');
    return text ? { text } : undefined;
  }

  /** Connected radio info, else a readable error. */
  #radio(id) {
    const info = this.radios && this.radios.info(id);
    if (!info) throw new Error(`Flex radio "${id}" is not configured`);
    if (!info.online) throw new Error(`${info.name} is not connected`);
    return info;
  }

  async #flexCommand(step) {
    const info = this.#radio(step.radioId);
    const r = await this.radios.command(step.radioId, step.command, { timeoutMs: FLEX_COMMAND_TIMEOUT_MS });
    if (r.code !== 0) throw new Error(`${info.name} refused "${step.command}": ${r.hex}${r.message ? ` ${r.message}` : ''}`);
    return { text: `${info.name}: OK${r.message ? ` ${r.message}` : ''}` };
  }

  /** Test: device connected with a status, bank exists on the device. Switches nothing. */
  #probeDc3(step) {
    const d = this.devices.info(step.deviceId);
    if (!d) throw new Error(`device "${step.deviceId}" is not configured`);
    if (!d.online) throw new Error(`${d.name} is not connected`);
    if (!d.status) throw new Error(`${d.name} has not reported a status yet`);
    if (step.bank >= d.status.values.length) throw new Error(`${d.name} reports only banks 0-${d.status.values.length - 1}`);
    if (d.status.locked) throw new Error(`${d.name} is locked`);
    const problem = keyProblem(step, d);
    if (problem) throw new Error(problem);
    const tx = this.guard.state(step.deviceId);
    return { text: tx === 'idle' ? 'connected, bank present' : `connected, bank present; TX state now: ${tx}` };
  }

  /** One sample of a check source for the ConditionEvaluator. */
  async sample(source, { timeoutMs, signal, flex = null }) {
    switch (source.kind) {
      case 'get':
        return this.http.request({ method: 'GET', url: source.url, timeoutMs, signal });
      case 'post':
        return this.http.request({ method: 'POST', url: source.url, body: source.body, headers: source.headers, timeoutMs, signal });
      case 'ping':
        return this.ping.ping(source.host, { timeoutMs, signal });
      case 'dc3': {
        const d = this.devices.info(source.deviceId);
        if (!d || !d.online) throw new Error(`${d ? d.name : source.deviceId} is not connected`);
        return { value: this.devices.bankValue(source.deviceId, source.bank), waiting: this.#waits(source.deviceId, source.bank) };
      }
      case 'flex': {
        const info = this.#radio(source.radioId);
        if (!info.usable) throw new Error(`${info.name}: TX state not known yet`);
        // multiFLEX: a rule's own check reads the TX slice of the program that fired it
        const own = flex && flex.owner && flex.radioId === source.radioId;
        const tx = own ? info.slices.find((s) => s.tx && s.owner === flex.owner) : info.tx;
        return { txHz: tx ? tx.hz : null, mode: tx ? tx.mode : null, tx: info.transmitting };
      }
      default:
        throw new Error(`unknown source "${source.kind}"`);
    }
  }

  /** Sends and does not wait; a failure is only logged. */
  fireAndForget(source) {
    const req = source.kind === 'post'
      ? { method: 'POST', url: source.url, body: source.body, headers: source.headers }
      : { method: 'GET', url: source.url };
    this.http.request({ ...req, timeoutMs: HTTP_STEP_TIMEOUT_MS })
      .catch((e) => this.log(`fire and forget ${source.url}: ${e.message}`));
  }
}

module.exports = { StepExecutor, HTTP_STEP_TIMEOUT_MS };
