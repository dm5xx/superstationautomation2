/* Shared by the server (require) and the browser UI (served as /shared/FlexRules.js, sets window.FlexRules):
 * the listener rules of the FlexRadios (user decisions 2026-12-28). A rule {id, name, enabled, radioIds|null (all),
 * slices 'tx'|['A'..], rxAnt, txAnt ('' = any), minHz, maxHz, onButtonId, offButtonId|null} is matched against a slice
 * {index, letter, hz, tx, rxAnt, txAnt}; the first matching rule of the list wins. Pure functions, no I/O. */
(function factory(root, make) {
  if (typeof module === 'object' && module.exports) module.exports = make();
  else root.FlexRules = make();
}(typeof self !== 'undefined' ? self : this, () => {
  'use strict';

  const SLICES = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
  const MAX_RADIOS = 8;

  /** Letter of a slice as the radio reports it, else derived from its index (0 = A). */
  const letterOf = (slice) => slice.letter || SLICES[slice.index] || null;

  const appliesTo = (rule, radioId) => rule.radioIds === null || rule.radioIds.includes(radioId);

  /** Frequency and antennas only. */
  const inRange = (rule, slice) => slice.hz >= rule.minHz && slice.hz <= rule.maxHz
    && (!rule.rxAnt || rule.rxAnt === slice.rxAnt) && (!rule.txAnt || rule.txAnt === slice.txAnt);

  /** Does the rule listen to this slice (its letter; `asTx`: as the TX slice)? */
  const listensTo = (rule, slice, asTx) => (rule.slices === 'tx' ? asTx : rule.slices.includes(letterOf(slice)));

  /** First rule of `rules` that matches the slice, or null. `asTx` false leaves out the rules for the TX slice. */
  const firstMatch = (rules, slice, asTx) => rules.find((r) => listensTo(r, slice, asTx) && inRange(r, slice)) || null;

  const differ = (a, b) => Boolean(a) && Boolean(b) && a !== b;

  /** Can one slice of one radio match both rules? (Then the one higher in the list wins.) */
  function overlap(a, b) {
    if (a.minHz > b.maxHz || b.minHz > a.maxHz) return false;
    if (a.radioIds !== null && b.radioIds !== null && !a.radioIds.some((id) => b.radioIds.includes(id))) return false;
    // the TX slice can be any slice
    if (a.slices !== 'tx' && b.slices !== 'tx' && !a.slices.some((s) => b.slices.includes(s))) return false;
    return !differ(a.rxAnt, b.rxAnt) && !differ(a.txAnt, b.txAnt);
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
   * Filter of the rule list. f: {radioId, minHz, maxHz (rules whose range touches it; null = open), slice ('tx' or a
   * letter), buttonId (on or off), text (name, button titles, radio names), state 'active'|'on'|'off'}; empty = no
   * filter. ctx: {activeIds:Set, buttonTitle(id), radioName(id)}.
   */
  function filter(rules, f, ctx) {
    const text = String(f.text || '').trim().toLowerCase();
    const has = (v) => Number.isFinite(v);
    return rules.filter((r) => {
      if (f.radioId && !appliesTo(r, f.radioId)) return false;
      if (has(f.minHz) && r.maxHz < f.minHz) return false;
      if (has(f.maxHz) && r.minHz > f.maxHz) return false;
      if (f.slice && (f.slice === 'tx' ? r.slices !== 'tx' : r.slices === 'tx' || !r.slices.includes(f.slice))) return false;
      if (f.buttonId && r.onButtonId !== f.buttonId && r.offButtonId !== f.buttonId) return false;
      if (f.state === 'active' && !ctx.activeIds.has(r.id)) return false;
      if (f.state === 'on' && !r.enabled) return false;
      if (f.state === 'off' && r.enabled) return false;
      if (!text) return true;
      const words = [r.name, ctx.buttonTitle(r.onButtonId), r.offButtonId ? ctx.buttonTitle(r.offButtonId) : '',
        ...(r.radioIds || []).map(ctx.radioName)];
      return words.some((w) => String(w).toLowerCase().includes(text));
    });
  }

  /**
   * The rules without a radio: it is taken out of every rule; a rule only for this radio goes.
   * @returns {{rules:object[], removed:object[]}}
   */
  function withoutRadio(rules, radioId) {
    const removed = rules.filter((r) => r.radioIds !== null && r.radioIds.every((id) => id === radioId));
    const kept = rules.filter((r) => !removed.includes(r))
      .map((r) => (r.radioIds === null ? r : { ...r, radioIds: r.radioIds.filter((id) => id !== radioId) }));
    return { rules: kept, removed };
  }

  return { SLICES, MAX_RADIOS, letterOf, appliesTo, firstMatch, overlap, shadowedBy, filter, withoutRadio };
}));
