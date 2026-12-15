'use strict';
const { stepCommand } = require('./CommandBuilder');

const HTTP_STEP_TIMEOUT_MS = 10000; // HTTP GET step and test reachability (the step type has no own timeout)

/**
 * Does the work of single steps for ChainRunner. Every DC3 switch goes through TxGuard (TX rule 1: the guard is
 * asked before each single command). Before a bank is switched the first time in a run, its current value is
 * remembered in ctx.touched for the rollback.
 */
class StepExecutor {
  /**
   * @param {{guard:import('./TxGuard').TxGuard, devices:import('./DeviceRegistry').DeviceRegistry,
   *          http:import('../ports').IHttpClient, log?:(m:string)=>void}} deps
   */
  constructor({ guard, devices, http, log = () => {} }) {
    this.guard = guard;
    this.devices = devices;
    this.http = http;
    this.log = log;
  }

  /** @returns {Promise<{text:string}|undefined>} */
  async step(step, ctx) {
    switch (step.type) {
      case 'dc3':
        return ctx.dryRun ? this.#probeDc3(step) : this.#switchDc3(step, ctx);
      case 'http': {
        const r = await this.http.request({ method: ctx.dryRun ? 'HEAD' : 'GET', url: step.url, timeoutMs: HTTP_STEP_TIMEOUT_MS, signal: ctx.signal });
        return { text: `HTTP ${r.status}${ctx.dryRun ? ' (HEAD, reachable)' : ''}` };
      }
      case 'flex':
        throw new Error('FlexRadio steps are not available yet (phase 4)');
      default:
        throw new Error(`unknown step type "${step.type}"`);
    }
  }

  async #switchDc3(step, ctx) {
    const key = `${step.deviceId}:${step.bank}`;
    if (ctx.touched && !ctx.touched.has(key)) {
      ctx.touched.set(key, { deviceId: step.deviceId, bank: step.bank, value: this.devices.bankValue(step.deviceId, step.bank) });
    }
    await this.guard.switch(step.deviceId, stepCommand(step), {
      signal: ctx.signal,
      onQueued: (txState) => ctx.onQueued && ctx.onQueued(step.deviceId, txState),
      mayOverride: () => Boolean(ctx.mayOverride && ctx.mayOverride(step.deviceId)),
    });
    return undefined;
  }

  /** Test: device connected with a status, bank exists on the device. Switches nothing. */
  #probeDc3(step) {
    const d = this.devices.info(step.deviceId);
    if (!d) throw new Error(`device "${step.deviceId}" is not configured`);
    if (!d.online) throw new Error(`${d.name} is not connected`);
    if (!d.status) throw new Error(`${d.name} has not reported a status yet`);
    if (step.bank >= d.status.values.length) throw new Error(`${d.name} reports only banks 0-${d.status.values.length - 1}`);
    if (d.status.locked) throw new Error(`${d.name} is locked`);
    const tx = this.guard.state(step.deviceId);
    return { text: tx === 'idle' ? 'connected, bank present' : `connected, bank present; TX state now: ${tx}` };
  }

  /** One sample of a check source for the ConditionEvaluator. */
  async sample(source, { timeoutMs, signal }) {
    switch (source.kind) {
      case 'get':
        return this.http.request({ method: 'GET', url: source.url, timeoutMs, signal });
      case 'post':
        return this.http.request({ method: 'POST', url: source.url, body: source.body, headers: source.headers, timeoutMs, signal });
      case 'dc3': {
        const d = this.devices.info(source.deviceId);
        if (!d || !d.online) throw new Error(`${d ? d.name : source.deviceId} is not connected`);
        return { value: this.devices.bankValue(source.deviceId, source.bank) };
      }
      case 'flex':
        throw new Error('FlexRadio checks are not available yet (phase 4)');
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
