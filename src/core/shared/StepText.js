/* Shared by server (require) and browser UI (served as /shared/StepText.js, sets window.StepText):
 * plain-language step summaries and the free-text DC3 command parser. No I/O, no dependencies. */
(function factory(root, make) {
  if (typeof module === 'object' && module.exports) module.exports = make();
  else root.StepText = make();
}(typeof self !== 'undefined' ? self : this, () => {
  'use strict';

  const PINS = 16;
  const MAX_BANK = 63;
  const MAX_VALUE = 0xffff;
  // Key numbers of a bank (DeviceClass3 API 1.1): 0-15 relay, 16-31 virtual button, 32 + 16 * group + code = BCD code
  const BUTTONS = 16;
  const BCD_GROUPS = 4;
  const BCD_CODES = 16;
  const FIRST_BCD = PINS + BUTTONS;
  const KEYS = FIRST_BCD + BCD_GROUPS * BCD_CODES;
  const buttonKey = (button) => PINS + button;
  const codeKey = (group, code) => FIRST_BCD + BCD_CODES * group + code;

  /** Pins (0-15) that are on in a bank value. */
  function pinsOf(value) {
    const pins = [];
    for (let p = 0; p < PINS; p++) if (value & (1 << p)) pins.push(p);
    return pins;
  }

  /**
   * Free text as in the old SSA button files and the DeviceClass3 v1 API:
   * `s/<bank>/<pin>/<0|1>` or `set<bank>/<pin>/<0|1>` = one key (relay, virtual button or BCD code), `S/<bank>/<value>` or
   * `Set<bank>/<value>` = whole bank (a leading "/" is allowed). Case matters, as in the firmware.
   * @returns {{ok:true, action:'pin', bank:number, pin:number, on:boolean}|{ok:true, action:'button',
   *   bank:number, button:number, on:boolean}|{ok:true, action:'code', bank:number, group:number, code:number,
   *   on:boolean}|{ok:true, action:'bank', bank:number,
   *   value:number}|{ok:false, error:string}}
   */
  function parseCommand(text) {
    const t = String(text || '').trim().replace(/^\//, '');
    let m = /^(?:s\/|set)(\d{1,2})\/(\d{1,2})\/([01])$/.exec(t);
    if (m) {
      const bank = Number(m[1]);
      const key = Number(m[2]);
      const on = m[3] === '1';
      if (bank > MAX_BANK) return { ok: false, error: `bank ${bank} is above ${MAX_BANK}` };
      if (key >= KEYS) return { ok: false, error: `pin ${key} is above ${KEYS - 1}` };
      if (key < PINS) return { ok: true, action: 'pin', bank, pin: key, on };
      if (key < FIRST_BCD) return { ok: true, action: 'button', bank, button: key - PINS, on };
      return { ok: true, action: 'code', bank, group: Math.floor((key - FIRST_BCD) / BCD_CODES), code: (key - FIRST_BCD) % BCD_CODES, on };
    }
    m = /^(?:S\/|Set)(\d{1,2})\/(\d{1,5})$/.exec(t);
    if (m) {
      const bank = Number(m[1]);
      const value = Number(m[2]);
      if (bank > MAX_BANK) return { ok: false, error: `bank ${bank} is above ${MAX_BANK}` };
      if (value > MAX_VALUE) return { ok: false, error: `value ${value} is above ${MAX_VALUE}` };
      return { ok: true, action: 'bank', bank, value };
    }
    return { ok: false, error: 'use s/<bank>/<pin>/<0|1> (one pin) or S/<bank>/<value> (whole bank)' };
  }

  /** Key number of a step that switches one key (relay, virtual button, BCD code). */
  function keyOf(step) {
    if (step.action === 'button') return buttonKey(step.button);
    return step.action === 'code' ? codeKey(step.group, step.code) : step.pin;
  }

  /** "virtual button 2 (Yagi + Preamp)" / "BCD group 0 code 5 (Antenna 5)"; '' for the other actions. */
  function keyText(step, names = {}) {
    const label = keyLabel(step, names);
    const what = step.action === 'button' ? `virtual button ${step.button}` : step.action === 'code' ? `BCD group ${step.group} code ${step.code}` : '';
    return what && label ? `${what} (${label})` : what;
  }

  function keyLabel(step, names) {
    if (step.action === 'button') return (names.buttonLabel && names.buttonLabel(step.deviceId, step.bank, step.button)) || '';
    if (step.action === 'code') return (names.codeLabel && names.codeLabel(step.deviceId, step.bank, step.group, step.code)) || '';
    return '';
  }

  /** The free-text form of a dc3 step (WebSocket syntax); '' for 'off' (relays off), which has no single command. */
  function commandOf(step) {
    if (step.action === 'off') return '';
    if (step.action === 'bank') return `S/${step.bank}/${step.value}`;
    return `s/${step.bank}/${keyOf(step)}/${step.on ? 1 : 0}`;
  }

  /** One `onlyIf` condition of a relay step; `label` = name of the relay, `device` = name when it is not the step's own. */
  const onlyIfText = (c, label = '', device = '') => `${device ? `${device} ` : ''}bank ${c.bank} pin ${c.pin}${label ? ` (${label})` : ''} is ${c.on ? 'on' : 'off'}`;

  const wait = (ms) => (ms > 0 ? `, then wait ${ms} ms` : '');

  /**
   * @param {object} step
   * @param {{device?:(id:string)=>string, radio?:(id:string)=>string, pinLabel?:(deviceId:string, bank:number,
   *   pin:number)=>string, buttonLabel?:(deviceId:string, bank:number, button:number)=>string,
   *   codeLabel?:(deviceId:string, bank:number, group:number, code:number)=>string}} names  lookups for readable names (the id is used when missing)
   */
  function summarize(step, names = {}) {
    const dev = (id) => (names.device ? names.device(id) : id);
    const label = (s, pin) => {
      const l = names.pinLabel ? names.pinLabel(s.deviceId, s.bank, pin) : '';
      return l ? ` (${l})` : '';
    };
    const cond = !(step.onlyIf && step.onlyIf.length) ? '' : `Only if ${step.onlyIf.map((c) => {
      const id = c.deviceId || step.deviceId;
      return onlyIfText(c, names.pinLabel ? names.pinLabel(id, c.bank, c.pin) : '', id === step.deviceId ? '' : dev(id));
    }).join(' and ')}: `;
    const quiet = step.ignoreState ? ' (does not count for the glow)' : '';
    switch (step.type) {
      case 'dc3':
        if (step.action === 'off') return `${cond}Bank ${step.bank} of ${dev(step.deviceId)}: pins ${step.pins.join(', ')} off${quiet}${wait(step.delayMs)}`;
        if (step.action === 'pin') {
          return `${cond}Bank ${step.bank} of ${dev(step.deviceId)}: pin ${step.pin}${label(step, step.pin)} ${step.on ? 'on' : 'off'}${quiet}${wait(step.delayMs)}`;
        }
        if (step.action === 'button' || step.action === 'code') {
          return `${cond}Bank ${step.bank} of ${dev(step.deviceId)}: ${keyText(step, names)} ${step.on ? 'on' : 'off'}${quiet}${wait(step.delayMs)}`;
        }
        return `${cond}Bank ${step.bank} of ${dev(step.deviceId)}: value ${step.value} (${pinsOf(step.value).length ? `pins ${pinsOf(step.value).join(', ')} on` : 'all off'})${quiet}${wait(step.delayMs)}`;
      case 'flex':
        return `${names.radio ? names.radio(step.radioId) : step.radioId}: "${step.command}"${wait(step.delayMs)}`;
      case 'http':
        return `HTTP GET ${step.url}${wait(step.delayMs)}`;
      case 'sub':
        return `Sub-chain: ${step.checks.length} check${step.checks.length === 1 ? '' : 's'} in a row${wait(step.delayMs)}`;
      default:
        return `unknown step type "${step.type}"`;
    }
  }

  /**
   * Tooltip of a relay step with the names stored in the device: "<bank name>: <pin label> → on"; a whole bank lists
   * every pin that is on. '' when the device has no names for it (or the step is no relay step).
   * @param {{bankTitle?:(deviceId:string, bank:number)=>string, pinLabel?:Function}} names
   */
  function describe(step, names = {}) {
    if (step.type !== 'dc3') return '';
    const title = (names.bankTitle && names.bankTitle(step.deviceId, step.bank)) || '';
    if (step.action === 'button' || step.action === 'code') {
      const own = keyLabel(step, names);
      return title || own ? `${title || `Bank ${step.bank}`}: ${own || keyText(step)} → ${step.on ? 'on' : 'off'}` : '';
    }
    const label = (pin) => (names.pinLabel && names.pinLabel(step.deviceId, step.bank, pin)) || '';
    const pins = step.action === 'pin' ? [step.pin] : step.action === 'off' ? step.pins : pinsOf(step.value);
    if (!title && !pins.some(label)) return '';
    const what = pins.map((p) => label(p) || `pin ${p}`).join(', ');
    const text = step.action === 'off' ? `${what} → off` : step.action === 'pin' ? `${what} → ${step.on ? 'on' : 'off'}` : pins.length ? `only on: ${what}` : 'all off';
    return `${title || `Bank ${step.bank}`}: ${text}`;
  }

  const OPS = { eq: '=', ne: '≠', lt: '<', gt: '>', le: '≤', ge: '≥' };

  /** `label` = name of the relay of a "pin" condition. */
  function conditionText(c, label = '') {
    switch (c.kind) {
      case 'status': return c.op === '2xx' ? 'status 2xx' : `status = ${c.value}`;
      case 'json': return `${c.path} ${OPS[c.op] || c.op} ${JSON.stringify(c.value)}`;
      case 'text': return c.op === 'regex' ? `text matches /${c.value}/` : `text ${c.op} "${c.value}"`;
      case 'pin': return `pin ${c.pin}${label ? ` (${label})` : ''} ${c.on ? 'on' : 'off'}`;
      case 'bankValue': return `bank value ${OPS[c.op] || c.op} ${c.value}`;
      case 'txFreq': return `TX frequency ${c.minHz}-${c.maxHz} Hz`;
      case 'mode': return `mode ${c.value}`;
      case 'txOff': return 'TX off';
      case 'reply': return c.on ? 'answers' : 'no answer';
      default: return c.kind;
    }
  }

  function summarizeCheck(check, names = {}) {
    const s = check.source || {};
    const dev = (id) => (names.device ? names.device(id) : id);
    const src = {
      get: () => `GET ${s.url}`,
      post: () => `POST ${s.url}`,
      ping: () => `ping ${s.host}`,
      dc3: () => `bank ${s.bank} of ${dev(s.deviceId)}`,
      flex: () => `${names.radio ? names.radio(s.radioId) : s.radioId}`,
    }[s.kind];
    const head = src ? src() : '?';
    if (check.fireAndForget) return `Call ${head} (fire and forget)${wait(check.delayMs)}`;
    const conds = (check.conditions || []).map((c) => conditionText(c, c.kind === 'pin' && names.pinLabel ? names.pinLabel(s.deviceId, s.bank, c.pin) : '')).join(' and ');
    const how = check.mode === 'repeat' ? `every ${check.intervalMs} ms up to ${check.timeoutMs} ms` : `once (max ${check.timeoutMs} ms)`;
    return `Check ${head}: ${conds || '(no condition)'}, ${how}${wait(check.delayMs)}`;
  }

  return { PINS, BUTTONS, BCD_GROUPS, BCD_CODES, buttonKey, codeKey, keyText, pinsOf, parseCommand, commandOf, summarize, describe, summarizeCheck, conditionText, onlyIfText };
}));
