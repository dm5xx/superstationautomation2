'use strict';
const { pinCommand, bankCommand } = require('./CommandBuilder');
const { RefusedError } = require('./RefusedError');
const { ValidationError, NotFoundError } = require('../model/Issues');
const L = require('../model/Limits');

const TX_TEXT = { tx: 'is transmitting', hold: 'is in TX hold', unknown: 'is in an unknown TX state (PTT or Flex not connected)' };

/**
 * Bank view: one click = one switching command, through TxGuard like every other path (TX rule 1).
 * Unlike chains a click never waits (TX rule 4): tx/hold -> refused with a hint; unknown -> refused with code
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
   * @param {string} deviceId
   * @param {{bank:number, pin?:number, on?:boolean, value?:number}} req  pin + on = one relay, value = whole bank
   * @param {{user:string, override?:boolean}} opts
   * @returns {Promise<object>} device info after the command was confirmed
   */
  async switch(deviceId, req, { user, override = false }) {
    const device = this.config.get().devices.find((d) => d.id === deviceId);
    if (!device) throw new NotFoundError(`device "${deviceId}" does not exist`);
    const command = this.#command(req, device);
    const info = this.devices.info(deviceId);
    if (!info || !info.online) throw new RefusedError(`${device.name} is not connected`, { code: 'offline' });
    this.engine.assertNoMaintenance(`Bank view: ${device.name}`);
    const notBusy = () => {
      const busy = this.engine.runOn(deviceId);
      if (busy) throw new RefusedError(`${device.name} is switched by the running chain "${busy}"; wait or stop it`, { code: 'busy' });
    };
    notBusy();
    const state = this.guard.state(deviceId);
    if (state === 'tx' || state === 'hold') {
      throw new RefusedError(`${device.name} ${TX_TEXT[state]}: not switched`, { code: 'tx', state });
    }
    if (state === 'unknown' && !override) {
      throw new RefusedError(`${device.name} ${TX_TEXT.unknown}`, { code: 'override', state });
    }
    const overridden = state === 'unknown';
    if (overridden) this.#log({ event: 'override', user, device: deviceId, reason: `bank view: ${command.ws}` });
    const r = await this.guard.switch(deviceId, command, {
      mayOverride: () => overridden,
      precheck: notBusy, // a chain may have started while the Flex interlock was set
      onQueued: (s) => { throw new RefusedError(`${device.name} ${TX_TEXT[s]}: not switched`, { code: 'tx', state: s }); },
    });
    const fallback = r && r.via === 'http-fallback' ? true : undefined;
    this.#log({ event: 'bank', user, device: deviceId, bank: req.bank, command: command.ws, override: overridden || undefined, fallback });
    return this.devices.info(deviceId);
  }

  #command(req, device) {
    const issues = [];
    const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
    if (!req || typeof req !== 'object') throw new ValidationError([{ path: '$', message: 'must be an object' }]);
    if (!isInt(req.bank, 0, device.banks - 1)) issues.push({ path: 'bank', message: `must be 0-${device.banks - 1}` });
    const whole = req.value !== undefined;
    if (whole && !isInt(req.value, 0, L.MAX_BANK_VALUE)) issues.push({ path: 'value', message: `must be 0-${L.MAX_BANK_VALUE}` });
    if (!whole && !isInt(req.pin, 0, L.PINS_PER_BANK - 1)) issues.push({ path: 'pin', message: `must be 0-${L.PINS_PER_BANK - 1}` });
    if (!whole && typeof req.on !== 'boolean') issues.push({ path: 'on', message: 'must be true or false' });
    if (issues.length) throw new ValidationError(issues);
    return whole ? bankCommand(req.bank, req.value) : pinCommand(req.bank, req.pin, req.on);
  }

  #log(extra) {
    const entry = { t: new Date(this.clock.now()).toISOString(), title: 'Bank view', ...extra };
    for (const k of Object.keys(entry)) if (entry[k] === undefined) delete entry[k];
    this.log.append(entry).catch(this.onLogError);
  }
}

module.exports = { BankSwitcher };
