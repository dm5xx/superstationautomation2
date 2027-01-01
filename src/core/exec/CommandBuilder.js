'use strict';
const { buttonKey, codeKey } = require('../shared/StepText');

/**
 * DC3 / qro.cz v1 commands (DeviceClass3 src/core/DeviceApi.cpp, see ~/knowledge/proto/qro-cz-devices.md):
 * WebSocket `s/<bank>/<pin>/<0|1>`, `S/<bank>/<value>`; HTTP `/set<bank>/<pin>/<0|1>`, `/Set<bank>/<value>`.
 * Each command carries the status that proves it was applied (answers carry no request id, so success is
 * recognised by content). Replaces cmddirector.js of the old SSA.
 * API 1.1: `s` and `/set` also take virtual buttons and BCD codes (key numbers: StepText); the status reports the
 * virtual buttons that are on as "V<bank>", only for banks that have some.
 */

/** @returns {import('../ports').Dc3Command} */
function pinCommand(bank, pin, on) {
  const bit = 1 << pin;
  return keyCommand(bank, pin, on, { bank, mask: bit, value: on ? bit : 0 });
}

const keyCommand = (bank, key, on, expect) => ({ ws: `s/${bank}/${key}/${on ? 1 : 0}`, http: `/set${bank}/${key}/${on ? 1 : 0}`, expect });

/** Virtual button: proven by the "V<bank>" mask. @returns {import('../ports').Dc3Command} */
function buttonCommand(bank, button, on) {
  const bit = 1 << button;
  return keyCommand(bank, buttonKey(button), on, { bank, mask: bit, value: on ? bit : 0, buttons: true });
}

/**
 * BCD code: on = the group shows the code, off = it does not (another code stays). Code 0 is the group being off, so
 * switching it off changes nothing: any status of the bank proves it.
 * @returns {import('../ports').Dc3Command} */
function codeCommand(bank, group, code, on) {
  if (code === 0 && !on) return keyCommand(bank, codeKey(group, 0), false, { bank, mask: 0, value: 0 });
  const expect = { bank, mask: 0xf << (4 * group), value: code << (4 * group) };
  return keyCommand(bank, codeKey(group, code), on, on ? expect : { ...expect, not: true });
}

/** @returns {import('../ports').Dc3Command} */
function bankCommand(bank, value) {
  return { ws: `S/${bank}/${value}`, http: `/Set${bank}/${value}`, expect: { bank, mask: 0xffff, value } };
}

/** Command of a dc3 step with one command (all but 'off'); step shapes: ConfigValidator. */
function stepCommand(step) {
  switch (step.action) {
    case 'pin': return pinCommand(step.bank, step.pin, step.on);
    case 'button': return buttonCommand(step.bank, step.button, step.on);
    case 'code': return codeCommand(step.bank, step.group, step.code, step.on);
    default: return bankCommand(step.bank, step.value);
  }
}

/**
 * Commands that bring a bank back to a stored state (rollback, snapshot): a device refuses a bank value that misses a
 * relay of a virtual button that is on, and the value alone would not switch the buttons on again. So: the buttons that
 * were not on go off, the missing ones go on, then the value. When a button has to go on while relays are on that do
 * not belong to the stored state, everything goes off first, so no group or lock is in the way.
 * @param {import('../ports').DeviceStatus|null} status  now
 * @param {{value:number, buttons?:number|null}} target  buttons: mask, null/undefined = none were known
 */
function restoreCommands(bank, status, { value, buttons = null }) {
  const active = buttonsOf(status, bank);
  if (active === null || value === 0) return [bankCommand(bank, value)];
  const want = buttons || 0;
  const each = (mask, on) => pinList(mask).map((b) => buttonCommand(bank, b, on));
  if ((want & ~active) && (status.values[bank] & ~value)) return [bankCommand(bank, 0), ...each(want, true), bankCommand(bank, value)];
  return [...each(active & ~want, false), ...each(want & ~active, true), bankCommand(bank, value)];
}

/**
 * Sends the commands of restoreCommands() one by one. Each is chosen right before it goes out: while a command waits
 * for the end of a TX the device may restart or be switched locally.
 * @param {(next:()=>import('../ports').Dc3Command) => Promise<T>} send  calls next() when the command may go out
 * @param {() => import('../ports').DeviceStatus|null} statusNow
 * @returns {Promise<T>} result of the last command
 * @template T
 */
async function restoreBank(send, statusNow, bank, target) {
  for (let cleared = false; ;) {
    let last = false;
    const result = await send(() => {
      const plan = restoreCommands(bank, statusNow(), target);
      last = plan.length === 1;
      if (!last && !plan[0].expect.buttons) {
        if (cleared) throw new Error(`virtual buttons of bank ${bank} switch other relays than stored`);
        cleared = true;
      }
      return plan[0];
    });
    if (last) return result;
  }
}

const pinList = (mask) => Array.from({ length: 16 }, (_, i) => i).filter((i) => mask & (1 << i));

/** Mask of the virtual buttons of a bank that are on; null = the bank has none (or the firmware knows none). */
function buttonsOf(status, bank) {
  const v = status && status.buttons ? status.buttons[bank] : undefined;
  return Number.isInteger(v) ? v : null;
}

/**
 * Why a virtual button or BCD step cannot work on this device, else ''. Only what is certain: a missing single
 * button or code shows up as "did not apply" when the step runs.
 * @param {object} info  DeviceRegistry.info with a status
 */
function keyProblem(step, info) {
  if (info.kind === 'ag' && (step.action === 'button' || step.action === 'code')) return `${info.name} is an Antenna Genius: it has antennas only, no virtual buttons and no BCD codes`;
  if (step.action === 'button' && buttonsOf(info.status, step.bank) === null) return `${info.name} has no virtual buttons on bank ${step.bank}`;
  if (step.action === 'code') { // older firmware must not get key numbers above 31, and "off" would look confirmed there
    const { version, text } = info.api || { version: null, text: 'API version not known yet' };
    if (version === null || version === '1.0') return `${info.name} does not know BCD codes (${text}, needs 1.1)`;
  }
  return '';
}

/** True when `status` shows what `expect` asks for. */
function applied(status, expect) {
  if (!status || !Array.isArray(status.values)) return false;
  const v = expect.buttons ? buttonsOf(status, expect.bank) : status.values[expect.bank];
  return Number.isInteger(v) && ((v & expect.mask) === expect.value) !== Boolean(expect.not);
}

/** Parses a DC3 status text {"B0":n,...,"V0":n,...,"LockStatus":b,"Interlock":b}; null when the object is no status. */
function parseStatus(obj) {
  if (!obj || typeof obj !== 'object' || !Number.isInteger(obj.B0)) return null;
  const values = [];
  for (let b = 0; Number.isInteger(obj[`B${b}`]); b++) values.push(obj[`B${b}`]);
  const status = { values, locked: obj.LockStatus === true };
  const buttons = values.map((_, b) => (Number.isInteger(obj[`V${b}`]) ? obj[`V${b}`] : null));
  if (buttons.some((v) => v !== null)) status.buttons = buttons;
  return status;
}

module.exports = { pinCommand, buttonCommand, codeCommand, bankCommand, stepCommand, restoreCommands, restoreBank, buttonsOf, keyProblem, applied, parseStatus };
