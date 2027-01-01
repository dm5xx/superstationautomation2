'use strict';
const { stepCommand, keyProblem } = require('./CommandBuilder');
const { RefusedError } = require('./RefusedError');
const { ValidationError, NotFoundError } = require('../model/Issues');
const L = require('../model/Limits');

const TX_TEXT = { tx: 'is transmitting', hold: 'is in TX hold', unknown: 'is in an unknown TX state (PTT or Flex not connected)' };

/**
 * Bank view: one click = one switching command, through TxGuard like every other path (TX rule 1).
 * Unlike chains a click never waits, also not for a relay that the device switches on later (pause, delay: the view shows
 * it as waiting). TX rule 4: tx/hold -> refused with a hint; unknown -> refused with code
 * "override" until the user confirms the override dialog (one click = one confirmation, logged). A device that a
 * running chain switches is refused too ("busy"), so a click cannot interleave with a chain and its rollback.
 */
class BankSwitcher {
  /**
   * @param {{config:{get:()=>object}, devices:import('./DeviceRegistry').DeviceRegistry,
   *          guard:import('./TxGuard').TxGuard, engine:import('./ExecutionEngine').ExecutionEngine,
   *          log:import('../ports').IRunLog, clock:import('../ports').IClock, onLogError?:(e:Error)=>void}} deps
   */
  constructor({ config, devices, guard, engine, log, clock, onLogError = () => {} }) {
    Object.assign(this, { config, devices, guard, engine, log, clock, onLogError });
  }

  /**
   * Why a click on a relay of the device would be refused now, without doing anything (the StreamDeck shows it on the key).
   * @returns {{text:string, code:'offline'|'maintenance'|'busy'|'tx'|'override', state?:string}|null} 'override': refused
   *   until the user confirms
   */
  refusal(deviceId) {
    const device = this.config.get().devices.find((d) => d.id === deviceId);
    const name = device ? device.name : deviceId;
    const info = this.devices.info(deviceId);
    if (!info || !info.online) return { code: 'offline', text: `${name} is not connected` };
    const maintenance = this.engine.maintenanceReason();
    if (maintenance) return { code: 'maintenance', text: maintenance };
    const busy = this.engine.runOn(deviceId);
    if (busy) return { code: 'busy', text: `${name} is switched by the running chain "${busy}"; wait or stop it` };
    const state = this.guard.state(deviceId);
    if (state === 'tx' || state === 'hold') return { code: 'tx', state, text: `${name} ${TX_TEXT[state]}: not switched` };
    return state === 'unknown' ? { code: 'override', state, text: `${name} ${TX_TEXT.unknown}` } : null;
  }

  /**
   * @param {string} deviceId
   * @param {{bank:number, pin?:number, button?:number, group?:number, code?:number, on?:boolean, value?:number}} req
   *   pin + on = one relay, button + on = virtual button, group + code + on = BCD code, value = whole bank
   * @param {{user:string, override?:boolean}} opts
   * @returns {Promise<object>} device info after the command was confirmed
   */
  async switch(deviceId, req, { user, override = false }) {
    const device = this.config.get().devices.find((d) => d.id === deviceId);
    if (!device) throw new NotFoundError(`device "${deviceId}" does not exist`);
    const step = this.#step(req, device);
    const command = stepCommand(step);
    const refuse = (no) => { const { text, ...extra } = no; throw new RefusedError(text, extra); };
    const no = this.refusal(deviceId);
    if (no && no.code === 'offline') refuse(no);
    const info = this.devices.info(deviceId);
    const problem = info.status ? keyProblem(step, info) : '';
    if (problem) throw new RefusedError(problem, { code: 'unsupported' });
    this.engine.assertNoMaintenance(`Bank view: ${device.name}`); // logs it
    if (no && !(no.code === 'override' && override)) refuse(no);
    const overridden = Boolean(no);
    const notBusy = () => {
      const now = this.refusal(deviceId);
      if (now && now.code === 'busy') refuse(now);
    };
    if (overridden) this.#log({ event: 'override', user, device: deviceId, reason: `bank view: ${command.ws}` });
    const r = await this.guard.switch(deviceId, command, {
      mayOverride: () => overridden,
      acceptWaiting: true,
      precheck: notBusy, // a chain may have started while the Flex interlock was set
      onQueued: (s) => { throw new RefusedError(`${device.name} ${TX_TEXT[s]}: not switched`, { code: 'tx', state: s }); },
    }).catch((e) => {
      // plain errors come from the connection (not applied, locked, not reachable): the user must see the reason
      throw e.constructor === Error ? new RefusedError(e.message, { code: 'not-applied' }) : e;
    });
    const fallback = r && r.via === 'http-fallback' ? true : undefined;
    this.#log({ event: 'bank', user, device: deviceId, bank: req.bank, command: command.ws, override: overridden || undefined, fallback, detail: r && r.waited ? 'the device switches it on later' : undefined });
    return this.devices.info(deviceId);
  }

  /** Checked request as a dc3 step. */
  #step(req, device) {
    const issues = [];
    const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
    if (!req || typeof req !== 'object') throw new ValidationError([{ path: '$', message: 'must be an object' }]);
    if (!isInt(req.bank, 0, device.banks - 1)) issues.push({ path: 'bank', message: `must be 0-${device.banks - 1}` });
    const action = req.value !== undefined ? 'bank' : req.button !== undefined ? 'button' : req.code !== undefined ? 'code' : 'pin';
    const fields = action === 'bank' ? { value: L.MAX_BANK_VALUE } : L.KEY_FIELDS[action];
    for (const [key, max] of Object.entries(fields)) if (!isInt(req[key], 0, max)) issues.push({ path: key, message: `must be 0-${max}` });
    if (action !== 'bank' && typeof req.on !== 'boolean') issues.push({ path: 'on', message: 'must be true or false' });
    if (issues.length) throw new ValidationError(issues);
    return { ...req, action };
  }

  #log(extra) {
    const entry = { t: new Date(this.clock.now()).toISOString(), title: 'Bank view', ...extra };
    for (const k of Object.keys(entry)) if (entry[k] === undefined) delete entry[k];
    this.log.append(entry).catch(this.onLogError);
  }
}

module.exports = { BankSwitcher };
