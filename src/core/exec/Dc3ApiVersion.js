'use strict';

/**
 * DeviceClass3 switching API version (DeviceClass3 CHANGELOG_API.md, contract/dc3-api.json, copy in test/contract).
 * The device reports it only in /ESPStatus: {"Dev":"Impero","ApiVersion":"<major>.<minor>",...}. Firmware before
 * API 1.0 (porcellus, DeviceClass v1/v2) has no ApiVersion; its /ESPStatus also UNLOCKS the device, so SSA² asks
 * only while the device reports LockStatus false.
 * Major = breaking change: SSA² warns on a major it does not know. Minor = addition: no warning.
 */
const KNOWN_MAJORS = [1];
const PATTERN = /^(\d{1,4})\.(\d{1,4})$/;

/**
 * Reads the API version from an /ESPStatus answer.
 * @returns {string|null|undefined} "1.0"; null = firmware before API 1.0 (an ESPStatus without ApiVersion);
 *          undefined = no ESPStatus (not a DC3 / qro.cz device answer)
 */
function apiVersionOf(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || typeof obj.Dev !== 'string') return undefined;
  if (!Object.prototype.hasOwnProperty.call(obj, 'ApiVersion')) return null;
  return typeof obj.ApiVersion === 'string' ? obj.ApiVersion : String(obj.ApiVersion);
}

/**
 * @param {string|null|undefined} version  as apiVersionOf returns it
 * @returns {{version:string|null, state:'ok'|'before-1.0'|'unknown-major', text:string}|null}  null = not known yet
 */
function apiVerdict(version) {
  if (version === undefined) return null;
  if (version === null) return { version: null, state: 'before-1.0', text: 'API before 1.0 (older firmware)' };
  const m = PATTERN.exec(version);
  if (m && KNOWN_MAJORS.includes(Number(m[1]))) return { version, state: 'ok', text: `API ${version}` };
  return {
    version,
    state: 'unknown-major',
    text: `unknown API version ${version} (SSA² knows ${KNOWN_MAJORS.map((n) => `${n}.x`).join(', ')})`,
  };
}

module.exports = { apiVersionOf, apiVerdict, KNOWN_MAJORS };
