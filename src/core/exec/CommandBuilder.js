'use strict';

/**
 * DC3 / qro.cz v1 commands (DeviceClass3 src/core/DeviceApi.cpp, see ~/knowledge/proto/qro-cz-devices.md):
 * WebSocket `s/<bank>/<pin>/<0|1>`, `S/<bank>/<value>`; HTTP `/set<bank>/<pin>/<0|1>`, `/Set<bank>/<value>`.
 * Each command carries the status that proves it was applied (answers carry no request id, so success is
 * recognised by content). Replaces cmddirector.js of the old SSA.
 */

/** @returns {import('../ports').Dc3Command} */
function pinCommand(bank, pin, on) {
  const bit = 1 << pin;
  return {
    ws: `s/${bank}/${pin}/${on ? 1 : 0}`,
    http: `/set${bank}/${pin}/${on ? 1 : 0}`,
    expect: { bank, mask: bit, value: on ? bit : 0 },
  };
}

/** @returns {import('../ports').Dc3Command} */
function bankCommand(bank, value) {
  return { ws: `S/${bank}/${value}`, http: `/Set${bank}/${value}`, expect: { bank, mask: 0xffff, value } };
}

/** Command of a dc3 step ({action:'pin', bank, pin, on} or {action:'bank', bank, value}). */
function stepCommand(step) {
  return step.action === 'pin' ? pinCommand(step.bank, step.pin, step.on) : bankCommand(step.bank, step.value);
}

/** True when `status` shows what `expect` asks for. */
function applied(status, expect) {
  if (!status || !Array.isArray(status.values)) return false;
  const v = status.values[expect.bank];
  return Number.isInteger(v) && (v & expect.mask) === expect.value;
}

/** Parses a DC3 status text {"B0":n,...,"LockStatus":b,"Interlock":b}; null when the object is no status. */
function parseStatus(obj) {
  if (!obj || typeof obj !== 'object' || !Number.isInteger(obj.B0)) return null;
  const values = [];
  for (let b = 0; Number.isInteger(obj[`B${b}`]); b++) values.push(obj[`B${b}`]);
  return { values, locked: obj.LockStatus === true };
}

module.exports = { pinCommand, bankCommand, stepCommand, applied, parseStatus };
