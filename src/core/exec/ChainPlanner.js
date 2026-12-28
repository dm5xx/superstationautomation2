'use strict';
const { summarize, summarizeCheck } = require('../shared/StepText');

/**
 * Turns a button into a run plan: numbered step cards with plain-language summaries (paths "1", "2", "5.1" for
 * the checks of a sub-chain, "E1" for error-chain steps) and the set of devices the chain switches (main and
 * error chain; checks only read). The conflict rule of the ExecutionEngine works on that device set.
 *
 * Unlike the old fire() (commands grouped per device and sent in parallel, delay before each command), the plan
 * keeps the button's order across devices; ChainRunner runs it strictly in sequence with the delay after a step.
 */
class ChainPlanner {
  /** @param {object} config validated config (devices, flexRadios) */
  plan(button, config) {
    const names = this.names(config);
    return {
      buttonId: button.id,
      title: button.title,
      steps: this.describe(button.steps, names, ''),
      errorSteps: this.describe(button.errorSteps || [], names, 'E'),
      devices: [...this.devicesOf([...button.steps, ...(button.errorSteps || [])])],
      banks: this.banksOf([...button.steps, ...(button.errorSteps || [])]),
    };
  }

  names(config) {
    const dev = new Map((config.devices || []).map((d) => [d.id, d.name]));
    const radio = new Map((config.flexRadios || []).map((r) => [r.id, r.name]));
    return { device: (id) => dev.get(id) || id, radio: (id) => radio.get(id) || id };
  }

  describe(steps, names, prefix) {
    return steps.map((s, i) => {
      const path = `${prefix}${i + 1}`;
      const card = { path, type: s.type, summary: summarize(s, names) };
      if (s.type === 'sub') card.checks = s.checks.map((c, j) => ({ path: `${path}.${j + 1}`, summary: summarizeCheck(c, names) }));
      return card;
    });
  }

  /** The banks that steps switch, as "<device id>/<bank>" (ids contain no slash). @returns {Set<string>} */
  banksOf(steps) {
    return new Set(steps.filter((s) => s.type === 'dc3').map((s) => `${s.deviceId}/${s.bank}`));
  }

  /** Ids of the DC3 devices that steps switch. */
  devicesOf(steps) {
    const ids = new Set();
    for (const s of steps) if (s.type === 'dc3') ids.add(s.deviceId);
    return ids;
  }
}

module.exports = { ChainPlanner };
