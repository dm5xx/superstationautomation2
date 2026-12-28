/* Shared by the server (require) and the browser UI (served as /shared/FlexRules.js, sets window.FlexRules):
 * the listener rules (user decisions 2026-12-28). A rule {id, name, enabled, source 'flex'|'logger', radioIds|null (all
 * radios / loggers of the source), slices 'tx'|['A'..] (logger: 'tx'|['R1', 'R2']), rxAnt, txAnt ('' = any), run ''|'run'|'sp',
 * role ('' = any; both logger only), minHz, maxHz, onButtonId, offButtonId|null} is matched against a slice
 * {index, letter, hz, tx, rxAnt, txAnt, run?, role?}; the first matching rule of the list wins. Pure functions, no I/O. */
(function factory(root, make) {
  if (typeof module === 'object' && module.exports) module.exports = make();
  else root.FlexRules = make();
}(typeof self !== 'undefined' ? self : this, () => {
  'use strict';

  const SLICES = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
  const MAX_RADIOS = 8;
  const MAX_LOGGERS = 8;
  const LOGGER_RADIOS = ['R1', 'R2'];
  const ROLES = ['R', 'M', 'R1', 'R2', 'R+']; // DXLog StationType; other texts are allowed

  /** Letter of a slice as the radio reports it, else derived from its index (0 = A). */
  const letterOf = (slice) => slice.letter || SLICES[slice.index] || null;

  const appliesTo = (rule, radioId, source = 'flex') => rule.source === source && (rule.radioIds === null || rule.radioIds.includes(radioId));

  /** Frequency, antennas, and what a logger reports about the operator (run or S&P, role). */
  const inRange = (rule, slice) => slice.hz >= rule.minHz && slice.hz <= rule.maxHz
    && (!rule.rxAnt || rule.rxAnt === slice.rxAnt) && (!rule.txAnt || rule.txAnt === slice.txAnt)
    && (!rule.run || rule.run === slice.run) && (!rule.role || rule.role === slice.role);

  /** Does the rule listen to this slice (its letter; `asTx`: as the TX slice)? */
  const listensTo = (rule, slice, asTx) => (rule.slices === 'tx' ? asTx : rule.slices.includes(letterOf(slice)));

  /** First rule of `rules` that matches the slice, or null. `asTx` false leaves out the rules for the TX slice. */
  const firstMatch = (rules, slice, asTx) => rules.find((r) => listensTo(r, slice, asTx) && inRange(r, slice)) || null;

  const differ = (a, b) => Boolean(a) && Boolean(b) && a !== b;

  /** Can one slice of one radio match both rules? (Then the one higher in the list wins.) */
  function overlap(a, b) {
    if (a.source !== b.source) return false;
    if (a.minHz > b.maxHz || b.minHz > a.maxHz) return false;
    if (a.radioIds !== null && b.radioIds !== null && !a.radioIds.some((id) => b.radioIds.includes(id))) return false;
    // the channels of a logger (radio 1, radio 2, TX) switch on their own
    if (a.source === 'logger' && (a.slices === 'tx') !== (b.slices === 'tx')) return false;
    // the TX slice can be any slice
    if (a.slices !== 'tx' && b.slices !== 'tx' && !a.slices.some((s) => b.slices.includes(s))) return false;
    return !differ(a.rxAnt, b.rxAnt) && !differ(a.txAnt, b.txAnt)
      && !differ(a.run, b.run) && !differ(a.role, b.role);
  }

  /** Rule id -> names of the enabled rules above it that overlap it. Sweep over the sorted ranges, not every pair. */
  function shadowedBy(rules) {
    const order = new Map(rules.map((r, i) => [r.id, i]));
    const sorted = rules.filter((r) => r.enabled).sort((a, b) => a.minHz - b.minHz);
    const out = new Map();
    let open = [];
    for (const r of sorted) {
      open = open.filter((o) => o.maxHz >= r.minHz);
      for (const o of open) {
        if (!overlap(o, r)) continue;
        const [upper, lower] = order.get(o.id) < order.get(r.id) ? [o, r] : [r, o];
        if (!out.has(lower.id)) out.set(lower.id, []);
        out.get(lower.id).push(upper.name);
      }
      open.push(r);
    }
    return out;
  }

  /**
   * Filter of the rule list. f: {radioId ('<source>:<id>'), minHz, maxHz (rules whose range touches it; null = open), slice ('tx' or a
   * letter), buttonId (on or off), text (name, button titles, radio names), state 'active'|'on'|'off'}; empty = no
   * filter. ctx: {activeIds:Set, buttonTitle(id), radioName(id, source)}.
   */
  function filter(rules, f, ctx) {
    const text = String(f.text || '').trim().toLowerCase();
    const has = (v) => Number.isFinite(v);
    const radio = /^(flex|logger):(.*)$/.exec(f.radioId || '');
    return rules.filter((r) => {
      if (radio && !appliesTo(r, radio[2], radio[1])) return false;
      if (has(f.minHz) && r.maxHz < f.minHz) return false;
      if (has(f.maxHz) && r.minHz > f.maxHz) return false;
      if (f.slice && (f.slice === 'tx' ? r.slices !== 'tx' : r.slices === 'tx' || !r.slices.includes(f.slice))) return false;
      if (f.buttonId && r.onButtonId !== f.buttonId && r.offButtonId !== f.buttonId) return false;
      if (f.state === 'active' && !ctx.activeIds.has(r.id)) return false;
      if (f.state === 'on' && !r.enabled) return false;
      if (f.state === 'off' && r.enabled) return false;
      if (!text) return true;
      const words = [r.name, ctx.buttonTitle(r.onButtonId), r.offButtonId ? ctx.buttonTitle(r.offButtonId) : '',
        ...(r.radioIds || []).map((id) => ctx.radioName(id, r.source))];
      return words.some((w) => String(w).toLowerCase().includes(text));
    });
  }

  /**
   * The rules without a radio (or logger): it is taken out of every rule; a rule only for this radio goes.
   * @returns {{rules:object[], removed:object[]}}
   */
  function withoutRadio(rules, radioId, source = 'flex') {
    const removed = rules.filter((r) => r.source === source && r.radioIds !== null && r.radioIds.every((id) => id === radioId));
    const kept = rules.filter((r) => !removed.includes(r))
      .map((r) => (r.source !== source || r.radioIds === null ? r : { ...r, radioIds: r.radioIds.filter((id) => id !== radioId) }));
    return { rules: kept, removed };
  }

  /**
   * Rule id -> names of the devices a logger rule switches although nothing tells SSA² about transmissions there: no PTT
   * input and no FlexRadio in service with a rule for them (user decision 2026-12-28: switch, but warn).
   */
  function unguarded(cfg) {
    const buttons = new Map(cfg.buttons.map((b) => [b.id, b]));
    const devicesOf = (rule) => [rule.onButtonId, rule.offButtonId].map((id) => buttons.get(id)).filter(Boolean)
      .flatMap((b) => [...b.steps, ...b.errorSteps]).filter((s) => s.type === 'dc3').map((s) => s.deviceId);
    const guarded = new Set(cfg.devices.filter((d) => d.txSource !== 'none').map((d) => d.id));
    for (const rule of cfg.rules) {
      if (cfg.flexRadios.some((r) => r.enabled && appliesTo(rule, r.id))) for (const id of devicesOf(rule)) guarded.add(id);
    }
    const out = new Map();
    for (const rule of cfg.rules.filter((r) => r.source === 'logger')) {
      const ids = new Set(devicesOf(rule).filter((id) => !guarded.has(id)));
      if (ids.size) out.set(rule.id, cfg.devices.filter((d) => ids.has(d.id)).map((d) => d.name));
    }
    return out;
  }

  return { SLICES, MAX_RADIOS, MAX_LOGGERS, LOGGER_RADIOS, ROLES, unguarded, letterOf, appliesTo, firstMatch, overlap, shadowedBy, filter, withoutRadio };
}));
