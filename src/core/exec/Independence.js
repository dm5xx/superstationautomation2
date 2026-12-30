'use strict';

const checks = (step) => (step.type === 'sub' ? step.checks : []);
const waitsUntilGone = (c) => c.source.kind === 'ping' && c.conditions.some((x) => x.kind === 'reply' && !x.on);

/**
 * What the engine needs to let two chains on one board run side by side (user decision 2026-12-30: two computers are
 * shut down independently, their mains relays sit on the same bank).
 * `relays`: "device:bank:pin" of every relay the chain switches, or null when it must always conflict: it switches
 * something that is not a single relay (bank value, virtual button, code) or depends on relays (onlyIf, DC3 check).
 * `waitsForPing`: it waits until a computer no longer answers and only ever switches relays off.
 */
function independence(button) {
  const steps = [...button.steps, ...(button.errorSteps || [])];
  const relays = new Set();
  let single = !steps.some((s) => checks(s).some((c) => c.source.kind === 'dc3'));
  let onlyOff = true;
  for (const s of steps.filter((x) => x.type === 'dc3')) {
    if (s.onlyIf && s.onlyIf.length) single = false;
    if (s.action === 'pin') {
      relays.add(`${s.deviceId}:${s.bank}:${s.pin}`);
      if (s.on) onlyOff = false;
    } else if (s.action === 'off') {
      for (const p of s.pins) relays.add(`${s.deviceId}:${s.bank}:${p}`);
    } else single = false;
  }
  return { relays: single ? relays : null, waitsForPing: onlyOff && steps.some((s) => checks(s).some(waitsUntilGone)) };
}

module.exports = { independence };
