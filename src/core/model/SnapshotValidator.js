'use strict';
const { Issues } = require('./Issues');
const L = require('./Limits');

const NAME = /^[A-Za-z0-9_-]{1,60}$/;

/** A station snapshot: the value of every bank of every listed device, e.g. "cqww2025cw". */
class SnapshotValidator {
  validate(s) {
    const is = new Issues();
    if (!is.object(s, '$')) return is.list;
    is.int(s.schemaVersion, 'schemaVersion', 1, Number.MAX_SAFE_INTEGER);
    is.string(s.name, 'name', { pattern: NAME });
    if (is.string(s.createdAt, 'createdAt', { max: 40 }) && Number.isNaN(Date.parse(s.createdAt))) {
      is.add('createdAt', 'must be an ISO date');
    }
    if (s.createdBy !== undefined && s.createdBy !== null) is.string(s.createdBy, 'createdBy', { max: 40 });
    if (is.array(s.devices, 'devices')) {
      s.devices.forEach((d, i) => {
        const p = `devices[${i}]`;
        if (!is.object(d, p)) return;
        is.string(d.deviceId, `${p}.deviceId`, { max: 40 });
        if (d.name !== undefined) is.string(d.name, `${p}.name`, { max: 60 });
        if (is.array(d.banks, `${p}.banks`)) {
          if (d.banks.length < 1 || d.banks.length > L.MAX_BANKS) is.add(`${p}.banks`, `needs 1-${L.MAX_BANKS} values`);
          d.banks.forEach((v, j) => is.int(v, `${p}.banks[${j}]`, 0, L.MAX_BANK_VALUE));
        }
        // optional: virtual buttons that were on, per bank; null = the bank has none
        if (d.buttons !== undefined && is.array(d.buttons, `${p}.buttons`)) {
          if (Array.isArray(d.banks) && d.buttons.length !== d.banks.length) is.add(`${p}.buttons`, 'needs one value per bank');
          d.buttons.forEach((v, j) => { if (v !== null) is.int(v, `${p}.buttons[${j}]`, 0, L.MAX_BANK_VALUE); });
        }
      });
      const seen = new Set();
      s.devices.forEach((d, i) => {
        if (d && seen.has(d.deviceId)) is.add(`devices[${i}].deviceId`, `"${d.deviceId}" is listed twice`);
        if (d) seen.add(d.deviceId);
      });
    }
    return is.list;
  }
}

module.exports = { SnapshotValidator, SNAPSHOT_NAME: NAME };
