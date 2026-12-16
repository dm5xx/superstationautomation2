/* Shared by server tests (require) and browser UI (served as /shared/ChainTemplates.js, sets window.ChainTemplates):
 * rule-based templates for the wizards (phase 12, user decisions 2026-12-16): chain templates (band switch, amp on/off,
 * antenna select, all off), sub-chain check templates and amateur band presets for Flex rules. Pure functions, no I/O;
 * the results are ordinary config objects that the server validator checks like hand-made ones. */
(function factory(root, make) {
  if (typeof module === 'object' && module.exports) module.exports = make();
  else root.ChainTemplates = make();
}(typeof self !== 'undefined' ? self : this, () => {
  'use strict';

  const STYLE = { accent: '#32cd32', bg: '#24272d', fg: '#ffffff' };
  const STEP_GAP_MS = 100; // pause after each relay command of a template, so the boards see one command at a time

  /** The chain templates the chain wizard offers ("empty" = start the editor without steps). */
  const CHAINS = [
    { key: 'bandSwitch', title: 'Band switch', text: 'One button that sets relays on one or more devices for a band (antenna, filter, amplifier band), optionally tunes a FlexRadio.' },
    { key: 'antennaSelect', title: 'Antenna select', text: 'Switches exactly one antenna relay on a bank on; all other relays of that bank go off.' },
    { key: 'ampOnOff', title: 'Amp on / off', text: 'Two buttons: power on (optionally only when a relay such as the antenna is on, with warm-up before "operate") and the matching power off.' },
    { key: 'allOff', title: 'All off', text: 'Every relay of the chosen devices off: a safe state at the end of the day.' },
    { key: 'empty', title: 'Empty chain', text: 'Start with an empty button and add the steps yourself in the editor.' },
  ];

  /** Check templates of the sub-chain check wizard. */
  const CHECKS = [
    { key: 'relay', title: 'Relay state', text: 'Go on only when a relay of a DC3 device is on (or off), e.g. "antenna selected".' },
    { key: 'httpOk', title: 'Device answers', text: 'Go on only when a web address answers with an OK status (2xx), e.g. an amplifier\'s web page.' },
    { key: 'jsonValue', title: 'JSON value', text: 'Go on only when a value in a JSON answer fits, e.g. "state" is "ready" or "temp" is below 60.' },
    { key: 'flexTxOff', title: 'Radio not transmitting', text: 'Go on only when the FlexRadio is not transmitting.' },
    { key: 'flexBand', title: 'Radio on a band', text: 'Go on only when the FlexRadio TX frequency is inside a range (a band).' },
    { key: 'notify', title: 'Send a notice', text: 'Call a web address without waiting for the answer (fire and forget), e.g. a Node-RED or Home Assistant hook.' },
  ];

  /**
   * Amateur radio bands, IARU Region 1 (edges as in the region 1 band plan; check your own licence). Used to prefill
   * Flex frequency rules and "radio on a band" checks.
   */
  const BANDS = [
    ['160 m', 1810000, 2000000], ['80 m', 3500000, 3800000], ['60 m', 5351500, 5366500], ['40 m', 7000000, 7200000],
    ['30 m', 10100000, 10150000], ['20 m', 14000000, 14350000], ['17 m', 18068000, 18168000], ['15 m', 21000000, 21450000],
    ['12 m', 24890000, 24990000], ['10 m', 28000000, 29700000], ['6 m', 50000000, 54000000],
  ].map(([name, minHz, maxHz]) => ({ name, minHz, maxHz }));

  const fail = (msg) => { throw new Error(msg); };
  const need = (v, what) => (v === undefined || v === null || v === '' ? fail(`${what} is missing`) : v);

  /** Ids like the UI's idFrom: lower case, [a-z0-9_-], unique within `taken` (which is extended). */
  function idOf(name, taken, fallback) {
    const base = String(name).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 34) || fallback;
    let id = base;
    for (let i = 2; taken.has(id); i++) id = `${base}-${i}`;
    taken.add(id);
    return id;
  }

  function button(title, alt, steps, taken) {
    const t = String(need(title, 'Title')).trim() || fail('Title is missing');
    return { id: idOf(t, taken, 'button'), title: t, alt: String(alt || '').trim(), style: { ...STYLE }, steps, errorSteps: [] };
  }

  /** Bank value with exactly these pins (0-15) on. */
  function valueOf(pins) {
    let v = 0;
    for (const p of pins) {
      if (!Number.isInteger(p) || p < 0 || p > 15) fail(`Relay ${p} is not 0-15`);
      v |= 1 << p;
    }
    return v;
  }

  const bankStep = (deviceId, bank, value, delayMs = STEP_GAP_MS) => ({ type: 'dc3', deviceId: need(deviceId, 'Device'), action: 'bank', bank, value, delayMs });
  const pinStep = (r, on, delayMs) => ({ type: 'dc3', deviceId: need(r.deviceId, 'Device'), action: 'pin', bank: r.bank, pin: r.pin, on, delayMs });

  /** "slice tune 0 14.2": SmartSDR API command tuning slice 0 (as in the editor's example). */
  function tuneCommand(mhz) {
    const f = Number(mhz);
    if (!(f > 0 && f < 100)) fail('Frequency must be above 0 and below 100 MHz');
    return `slice tune 0 ${Number(f.toFixed(6))}`;
  }

  const CHAIN_BUILDERS = {
    /** {title, alt, switches:[{deviceId, bank, pins:[0-15]}], flex: null | {radioId, mhz}} -> 1 button */
    bandSwitch(p, taken) {
      if (!p.switches || !p.switches.length) fail('Add at least one device bank');
      const steps = p.switches.map((s) => bankStep(s.deviceId, s.bank, valueOf(s.pins || [])));
      if (p.flex) steps.push({ type: 'flex', radioId: need(p.flex.radioId, 'Radio'), command: tuneCommand(p.flex.mhz), delayMs: 0 });
      else steps[steps.length - 1].delayMs = 0;
      return [button(p.title, p.alt, steps, taken)];
    },
    /** {title, alt, deviceId, bank, pin} -> 1 button */
    antennaSelect(p, taken) {
      return [button(p.title, p.alt, [bankStep(p.deviceId, p.bank, valueOf([p.pin]), 0)], taken)];
    },
    /**
     * {name, power:{deviceId,bank,pin}, operate: null | {deviceId,bank,pin}, warmupMs, needs: null | {deviceId,bank,pin}}
     * -> [on, off]: on = (check "needs" relay on) + power on + (warm-up, operate on); off = (operate off, 1 s) + power off.
     */
    ampOnOff(p, taken) {
      const name = String(need(p.name, 'Name')).trim() || fail('Name is missing');
      need(p.power, 'Power relay');
      const warm = Number(p.warmupMs) || 0;
      const on = [];
      if (p.needs) {
        on.push({
          type: 'sub', delayMs: 0, checks: [{
            source: { kind: 'dc3', deviceId: need(p.needs.deviceId, 'Device'), bank: p.needs.bank }, mode: 'once', timeoutMs: 1000,
            fireAndForget: false, skipInTest: false, delayMs: 0, conditions: [{ kind: 'pin', pin: p.needs.pin, on: true }],
          }],
        });
      }
      on.push(pinStep(p.power, true, p.operate ? warm : 0));
      if (p.operate) on.push(pinStep(p.operate, true, 0));
      const off = p.operate ? [pinStep(p.operate, false, 1000), pinStep(p.power, false, 0)] : [pinStep(p.power, false, 0)];
      return [button(`${name} on`, 'Power on', on, taken), button(`${name} off`, 'Power off', off, taken)];
    },
    /** {title, alt, devices:[{deviceId, banks}]} -> 1 button, value 0 on every bank */
    allOff(p, taken) {
      if (!p.devices || !p.devices.length) fail('Choose at least one device');
      const steps = p.devices.flatMap((d) => Array.from({ length: d.banks }, (_, b) => bankStep(d.deviceId, b, 0)));
      steps[steps.length - 1].delayMs = 0;
      return [button(p.title, p.alt, steps, taken)];
    },
  };

  /**
   * Buttons for a chain template. `takenIds` = ids of the buttons that exist; the new ids differ from them.
   * @returns {object[]} buttons (config shape)
   */
  function buildChain(key, params, takenIds = []) {
    const b = CHAIN_BUILDERS[key] || fail(`Unknown template ${key}`);
    return b(params || {}, new Set(takenIds));
  }

  function waitPart(waitMs, onceTimeout) {
    const w = Number(waitMs) || 0;
    if (w <= 0) return { mode: 'once', timeoutMs: onceTimeout };
    return { mode: 'repeat', intervalMs: 500, timeoutMs: Math.max(1000, w) };
  }

  const CHECK_BUILDERS = {
    relay: (p) => ({ source: { kind: 'dc3', deviceId: need(p.deviceId, 'Device'), bank: p.bank }, ...waitPart(p.waitMs, 1000), conditions: [{ kind: 'pin', pin: p.pin, on: p.on !== false }] }),
    httpOk: (p) => ({ source: { kind: 'get', url: need(p.url, 'Address') }, ...waitPart(p.waitMs, 2000), conditions: [{ kind: 'status', op: '2xx' }] }),
    jsonValue: (p) => {
      const raw = String(need(p.value, 'Value')).trim();
      const isNum = raw !== '' && !Number.isNaN(Number(raw));
      if (['lt', 'gt', 'le', 'ge'].includes(p.op) && !isNum) fail('Value must be a number for < > ≤ ≥');
      const value = isNum ? Number(raw) : raw; // "60" compares as a number, "ready" as text
      return { source: { kind: 'get', url: need(p.url, 'Address') }, ...waitPart(p.waitMs, 2000), conditions: [{ kind: 'json', path: need(p.path, 'Path'), op: p.op || 'eq', value }] };
    },
    flexTxOff: (p) => ({ source: { kind: 'flex', radioId: need(p.radioId, 'Radio') }, ...waitPart(p.waitMs, 1000), conditions: [{ kind: 'txOff' }] }),
    flexBand: (p) => {
      if (!(p.maxHz > p.minHz)) fail('"To" must be above "From"');
      return { source: { kind: 'flex', radioId: need(p.radioId, 'Radio') }, ...waitPart(p.waitMs, 1000), conditions: [{ kind: 'txFreq', minHz: p.minHz, maxHz: p.maxHz }] };
    },
    notify: (p) => ({ source: { kind: 'get', url: need(p.url, 'Address') }, fireAndForget: true, conditions: [] }),
  };

  /** One sub-chain check (config shape) from a check template. */
  function buildCheck(key, params) {
    const b = CHECK_BUILDERS[key] || fail(`Unknown check template ${key}`);
    return { fireAndForget: false, skipInTest: false, delayMs: 0, ...b(params || {}) };
  }

  return { CHAINS, CHECKS, BANDS, STYLE, buildChain, buildCheck, tuneCommand, valueOf };
}));
