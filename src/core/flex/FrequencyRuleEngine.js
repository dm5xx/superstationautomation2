'use strict';
const { ChainPlanner } = require('../exec/ChainPlanner');
const { NotFoundError } = require('../model/Issues');

/**
 * Device -> Flex radios whose rule chains switch it (main and error chain). These radios are TX sources of the
 * device (plan-ssa2.md TX rule 2: "Flex automatically: every device in a rule chain of the Flex").
 * @returns {Map<string, Set<string>>}
 */
function flexMembership(config, planner = new ChainPlanner()) {
  const buttons = new Map(config.buttons.map((b) => [b.id, b]));
  const out = new Map();
  for (const r of config.flexRadios || []) {
    for (const rule of r.rules) {
      const b = buttons.get(rule.buttonId);
      if (!b) continue;
      for (const id of planner.devicesOf([...b.steps, ...b.errorSteps])) {
        if (!out.has(id)) out.set(id, new Set());
        out.get(id).add(r.id);
      }
    }
  }
  return out;
}

/** First rule (config order) whose range [minHz, maxHz] contains hz. */
const ruleFor = (rules, hz) => rules.find((r) => hz >= r.minHz && hz <= r.maxHz) || null;

/**
 * Frequency rules of the FlexRadios (plan-ssa2.md "FrequencyRuleEngine"; user decisions 2026-12-15):
 * - Watches the frequency of the TX slice. When it enters the range of a rule (a different rule than the one
 *   that fired last) and stays in that rule for the radio's quietMs, the rule's button fires once.
 * - Staying in the range never fires again; leaving all ranges and coming back fires again.
 * - Connect / reconnect / switching the rules on count as entering: the current rule fires after quietMs.
 * - A short moment without a TX slice (TX moves to another slice) does not count as leaving.
 * - rulesEnabled false: nothing fires (interlock and TX source stay active).
 * Runs go through ExecutionEngine.fire like a button press (TX queue, conflicts, rollback, log).
 */
class FrequencyRuleEngine {
  /**
   * @param {{radios:import('./FlexRegistry').FlexRegistry, engine:import('../exec/ExecutionEngine').ExecutionEngine,
   *          timer:import('../ports').ITimer, clock:import('../ports').IClock, config:import('../ConfigService').ConfigService,
   *          log:import('../ports').IRunLog, onLogError?:(e:Error)=>void, onError?:(m:string)=>void}} deps
   */
  constructor({ radios, engine, timer, clock, config, log, onLogError = () => {}, onError = () => {} }) {
    Object.assign(this, { radios, engine, timer, clock, config, log, onLogError, onError });
    this.cfg = new Map(); // radioId -> radio config
    this.st = new Map(); // radioId -> {fired, pending, abort}
    radios.on('radio', (info) => this.#evaluate(info.id));
    radios.on('removed', (id) => this.#reset(id));
  }

  configure(flexRadios) {
    this.cfg = new Map(flexRadios.map((r) => [r.id, r]));
    for (const id of [...this.st.keys()]) if (!this.cfg.has(id)) this.#reset(id);
    for (const r of flexRadios) {
      if (!r.rulesEnabled) this.#reset(r.id);
      this.#evaluate(r.id);
    }
  }

  /** Rule that fired last per radio (UI). */
  current(radioId) {
    const s = this.st.get(radioId);
    return s ? { fired: s.fired, pending: s.pending } : { fired: null, pending: null };
  }

  /** Switches the automatic rules of a radio on or off (saved in config.json, logged). */
  async setEnabled(radioId, enabled, { user }) {
    let changed = false;
    await this.config.update((cfg) => {
      const r = cfg.flexRadios.find((x) => x.id === radioId);
      if (!r) throw new NotFoundError(`Flex radio "${radioId}" does not exist`);
      if (r.rulesEnabled === enabled) return false;
      r.rulesEnabled = enabled;
      changed = true;
      return true;
    }, { user, action: 'flex-rules' });
    if (changed) this.#log({ event: 'flex-rules', user, radio: radioId, enabled });
    return { id: radioId, rulesEnabled: enabled };
  }

  #state(id) {
    if (!this.st.has(id)) this.st.set(id, { fired: null, pending: null, abort: null });
    return this.st.get(id);
  }

  /** Server stops: pending rules (quiet time running) never fire. */
  close() {
    this.closed = true;
    for (const s of this.st.values()) this.#cancel(s);
  }

  #cancel(s) {
    if (s.abort) s.abort.abort();
    s.abort = null;
    s.pending = null;
  }

  #reset(id) {
    const s = this.st.get(id);
    if (!s) return;
    this.#cancel(s);
    s.fired = null;
  }

  #evaluate(id) {
    const radio = this.cfg.get(id);
    const info = this.radios.info(id);
    const s = this.#state(id);
    if (!radio || !radio.rulesEnabled || !info || !info.online) {
      this.#reset(id); // offline: the next connect counts as entering
      return;
    }
    if (!info.tx || !Number.isInteger(info.tx.hz)) {
      this.#cancel(s);
      return;
    }
    const rule = ruleFor(radio.rules, info.tx.hz);
    if (!rule) {
      this.#cancel(s);
      s.fired = null;
      return;
    }
    if (rule.id === s.fired) {
      this.#cancel(s);
      return;
    }
    if (rule.id === s.pending || this.closed) return;
    this.#cancel(s);
    s.pending = rule.id;
    const ac = new AbortController();
    s.abort = ac;
    this.timer.sleep(radio.quietMs, ac.signal).then(() => {
      if (s.abort !== ac) return;
      s.abort = null;
      s.pending = null;
      this.#fire(id, rule.id);
    }, () => {});
  }

  #fire(id, ruleId) {
    const radio = this.cfg.get(id);
    const info = this.radios.info(id);
    const rule = radio && radio.rules.find((r) => r.id === ruleId);
    if (!rule || !info || !info.tx || ruleFor(radio.rules, info.tx.hz) !== rule) return;
    this.#state(id).fired = rule.id;
    this.#log({ event: 'flex-rule', radio: id, rule: rule.id, reason: `${radio.name}: TX ${info.tx.hz} Hz -> "${rule.name}"` });
    try {
      this.engine.fire(rule.buttonId, { user: `${radio.name} rule "${rule.name}"`, source: 'flex-rule' });
    } catch (e) {
      this.onError(`flex rule ${rule.name}: ${e.message}`);
    }
  }

  #log(extra) {
    const entry = { t: new Date(this.clock.now()).toISOString(), title: 'Flex rules', ...extra };
    this.log.append(entry).catch(this.onLogError);
  }
}

module.exports = { FrequencyRuleEngine, flexMembership, ruleFor };
