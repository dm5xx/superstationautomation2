'use strict';
const { EventEmitter } = require('node:events');
const { ChainPlanner } = require('../exec/ChainPlanner');
const { NotFoundError } = require('../model/Issues');
const { appliesTo, firstMatch, letterOf } = require('../shared/FlexRules');
const { RuleSwitcher } = require('./RuleSwitcher');

const TX = 'tx'; // key of the channel that follows the TX slice

/**
 * Device -> Flex radios whose rule chains switch it (ON and OFF button, main and error chain). These radios are TX
 * sources of the device (plan-ssa2.md TX rule 2). A radio out of service cannot transmit into the station and does
 * not count (user decision 2026-12-28); a rule that is switched off does, so that its state never weakens the guard.
 * @returns {Map<string, Set<string>>}
 */
function flexMembership(config, planner = new ChainPlanner()) {
  const buttons = new Map(config.buttons.map((b) => [b.id, b]));
  const radios = config.flexRadios.filter((r) => r.enabled).map((r) => r.id);
  const devices = new Map(); // button id -> devices (many rules share few buttons)
  const devicesOf = (id) => {
    if (!devices.has(id)) {
      const b = buttons.get(id);
      devices.set(id, b ? [...planner.devicesOf([...b.steps, ...b.errorSteps])] : []);
    }
    return devices.get(id);
  };
  const out = new Map();
  for (const rule of config.rules) {
    const of = radios.filter((id) => appliesTo(rule, id));
    for (const buttonId of [rule.onButtonId, rule.offButtonId]) {
      if (!buttonId) continue;
      for (const d of devicesOf(buttonId)) {
        if (!out.has(d)) out.set(d, new Set());
        for (const id of of) out.get(d).add(id);
      }
    }
  }
  for (const [d, set] of out) if (!set.size) out.delete(d);
  return out;
}

/**
 * The listener: frequency rules of the FlexRadios (plan-ssa2.md "FrequencyRuleEngine"; user decisions 2026-12-15 and
 * 2026-12-28). Every radio is watched on its own through channels: one follows the TX slice, one each open slice.
 * - A channel that enters a rule (another one than the rule it is in) and stays there for the radio's quietMs asks
 *   the RuleSwitcher for it. The first matching rule of the list wins. Staying never fires again; leaving all rules
 *   and coming back does.
 * - The channel moved last wins. A second channel that enters the rule which is on already fires nothing.
 * - The slice channels only see rules for slice letters. While a slice transmits, a rule for the TX slice higher in
 *   the list wins over its letter rule.
 * - Connect / reconnect / switching the rules on count as entering: one rule fires after quietMs. If the slices are
 *   in several rules nobody knows which one moved last: the rule that is on wins, else the TX slice, else the lowest one.
 * - A short moment without a TX slice (TX moves to another slice) does not count as leaving.
 * - rulesEnabled false: nothing fires (interlock and TX source stay active).
 *
 * Events: 'rule' (radio id: active or pending rule, or a fire result changed).
 */
class FrequencyRuleEngine extends EventEmitter {
  /**
   * @param {{radios:import('./FlexRegistry').FlexRegistry, engine:import('../exec/ExecutionEngine').ExecutionEngine,
   *          timer:import('../ports').ITimer, clock:import('../ports').IClock, config:import('../ConfigService').ConfigService,
   *          log:import('../ports').IRunLog, onLogError?:(e:Error)=>void, onError?:(m:string)=>void}} deps
   */
  constructor({ radios, engine, timer, clock, config, log, onLogError = () => {}, onError = () => {} }) {
    super();
    Object.assign(this, { radios, timer, clock, config, log, onLogError });
    this.cfg = new Map(); // radioId -> radio config
    this.rules = new Map(); // ruleId -> enabled rule
    this.rulesOf = new Map(); // radioId -> its enabled rules in list order
    this.channels = new Map(); // radioId -> Map(TX | slice index -> {active, pending, abort})
    this.starts = new Map(); // radioId -> {abort, over}: connected a moment ago, its slices have not settled yet
    this.closed = false;
    this.switcher = new RuleSwitcher({
      engine, clock, onError, ruleOf: (id) => this.rules.get(id) || null,
      stillIn: (id, ruleId) => this.#stillIn(id, ruleId),
      onSkipped: (id, ruleId) => { // coming back to it counts as entering
        for (const c of (this.channels.get(id) || new Map()).values()) if (c.active === ruleId) c.active = null;
      },
      onLog: (e) => this.#log(e), onChange: (id) => this.emit('rule', id),
    });
    radios.on('radio', (info) => this.#evaluate(info.id));
    radios.on('removed', (id) => this.#reset(id, true));
  }

  configure(flexRadios, rules) {
    const enabled = rules.filter((r) => r.enabled);
    this.rules = new Map(enabled.map((r) => [r.id, r]));
    this.rulesOf = new Map(flexRadios.map((r) => [r.id, enabled.filter((x) => appliesTo(x, r.id))]));
    this.cfg = new Map(flexRadios.map((r) => [r.id, r]));
    for (const id of [...this.channels.keys()]) if (!this.cfg.has(id)) this.#reset(id, true);
    for (const r of flexRadios) this.#evaluate(r.id);
  }

  /**
   * fired: the rule that is on while a slice is still in it; pending: a rule whose quiet time runs; slices: the same
   * per slice index ({active, pending}).
   */
  current(radioId) {
    const channels = this.channels.get(radioId) || new Map();
    const all = [...channels.values()];
    const asked = this.switcher.asked(radioId);
    const slices = {};
    for (const [key, c] of channels) if (key !== TX) slices[key] = { active: c.active, pending: c.pending };
    const tx = channels.get(TX);
    const info = tx && this.radios.info(radioId);
    if (info && info.tx) { // the TX slice shows the rule of the TX channel, which sees all rules
      const own = slices[info.tx.index] || { active: null, pending: null };
      slices[info.tx.index] = { active: tx.active || own.active, pending: tx.pending || own.pending };
    }
    return {
      fired: asked !== null && all.some((c) => c.active === asked) ? asked : null,
      pending: (all.find((c) => c.pending) || { pending: null }).pending,
      slices,
    };
  }

  /** The last 10 buttons the rules fired, newest first. */
  history() {
    return this.switcher.fires.map((f) => ({ ...f }));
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

  /** Server stops: pending rules (quiet time or an OFF run going) never fire. */
  close() {
    this.closed = true;
    this.switcher.close();
    for (const s of this.starts.values()) s.abort.abort();
    for (const channels of this.channels.values()) for (const c of channels.values()) this.#cancel(c);
  }

  #cancel(c) {
    if (c.abort) c.abort.abort();
    c.abort = null;
    c.pending = null;
  }

  /** `forget`: SSA² gives up the rule that is on (its OFF button will not run). */
  #reset(id, forget) {
    const channels = this.channels.get(id);
    if (channels) for (const c of channels.values()) this.#cancel(c);
    this.channels.delete(id);
    if (this.starts.has(id)) this.starts.get(id).abort.abort();
    this.starts.delete(id);
    if (forget) this.switcher.forget(id);
    else this.switcher.cancel(id);
  }

  #evaluate(id) {
    if (this.closed) return;
    const radio = this.cfg.get(id);
    const info = this.radios.info(id);
    if (!radio || !radio.enabled || !radio.rulesEnabled) {
      this.#reset(id, true);
      return;
    }
    if (!info || !info.online) {
      this.#reset(id, false); // the next connect counts as entering
      return;
    }
    if (!this.channels.has(id)) {
      this.channels.set(id, new Map());
      this.#start(radio);
    }
    const channels = this.channels.get(id);
    const slices = info.slices.filter((s) => Number.isInteger(s.hz));
    for (const [key, c] of channels) {
      if (key === TX || info.slices.some((s) => s.index === key)) continue;
      this.#cancel(c); // slice closed: when it opens again it enters anew
      channels.delete(key);
    }
    const rules = this.rulesOf.get(id) || [];
    const txSlice = slices.find((s) => s.tx);
    if (txSlice) this.#enter(radio, channels, TX, firstMatch(rules, txSlice, true));
    else if (channels.has(TX)) this.#cancel(channels.get(TX));
    for (const s of slices) this.#enter(radio, channels, s.index, firstMatch(rules, s, false));
    this.#finishStart(id);
  }

  /** A slice of the radio is in this rule right now (its quiet time does not matter). */
  #stillIn(id, ruleId) {
    const info = this.radios.info(id);
    const rules = this.rulesOf.get(id) || [];
    return Boolean(info && info.online) && info.slices.some((s) => {
      const rule = Number.isInteger(s.hz) ? firstMatch(rules, s, s.tx) : null;
      return Boolean(rule) && rule.id === ruleId;
    });
  }

  /** The slices of a new link arrive one by one: for quietMs they are only collected, then one rule is asked for. */
  #start(radio) {
    const start = { abort: new AbortController(), over: false };
    this.starts.set(radio.id, start);
    this.timer.sleep(radio.quietMs, start.abort.signal).then(() => {
      if (this.starts.get(radio.id) !== start) return;
      start.over = true;
      this.#finishStart(radio.id);
    }, () => {});
  }

  #finishStart(id) {
    const start = this.starts.get(id);
    const channels = this.channels.get(id);
    if (!start || !start.over || [...channels.values()].some((c) => c.pending)) return;
    this.starts.delete(id);
    const on = this.switcher.asked(id);
    const rank = ([key, c]) => (on !== null && c.active === on ? -2 : key === TX ? -1 : key);
    const settled = [...channels].filter(([, c]) => c.active).sort((a, b) => rank(a) - rank(b));
    settled.some(([key, c]) => this.#ask(id, key, c));
  }

  #enter(radio, channels, key, rule) {
    if (!channels.has(key)) channels.set(key, { active: null, pending: null, abort: null });
    const c = channels.get(key);
    if (!rule) {
      this.#cancel(c);
      c.active = null;
      return;
    }
    if (rule.id === c.active) {
      this.#cancel(c);
      return;
    }
    if (rule.id === c.pending) return;
    this.#cancel(c);
    c.pending = rule.id;
    const ac = new AbortController();
    c.abort = ac;
    this.timer.sleep(radio.quietMs, ac.signal).then(() => {
      if (c.abort !== ac) return;
      c.abort = null;
      c.pending = null;
      c.active = rule.id;
      if (this.starts.has(radio.id)) this.#finishStart(radio.id);
      else this.#settled(radio.id, channels, key, c);
      this.emit('rule', radio.id);
    }, () => {});
  }

  /** A channel has settled in a rule: ask for it, unless another channel holds it on already. */
  #settled(id, channels, key, c) {
    const others = [...channels.values()].filter((x) => x !== c);
    if (this.switcher.asked(id) === c.active && others.some((x) => x.active === c.active)) return;
    this.#ask(id, key, c);
  }

  /** Asks the switcher for the rule of a channel. @returns {boolean} false: gone, or the TX channel decides */
  #ask(id, key, c) {
    const radio = this.cfg.get(id);
    const rule = this.rules.get(c.active);
    const slice = this.radios.info(id).slices.find((s) => (key === TX ? s.tx : s.index === key));
    if (!rule || !slice) return false;
    if (key !== TX && slice.tx && firstMatch(this.rulesOf.get(id), slice, true) !== rule) return false;
    this.switcher.request(radio, rule, { label: key === TX ? 'TX' : `slice ${letterOf(slice)}`, hz: slice.hz });
    return true;
  }

  #log(extra) {
    const entry = { t: new Date(this.clock.now()).toISOString(), title: 'Flex rules', ...extra };
    this.log.append(entry).catch(this.onLogError);
  }
}

module.exports = { FrequencyRuleEngine, flexMembership };
