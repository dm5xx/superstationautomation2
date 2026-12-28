'use strict';
const { EventEmitter } = require('node:events');
const { ChainPlanner } = require('../exec/ChainPlanner');
const { NotFoundError } = require('../model/Issues');
const { appliesTo, firstMatch, letterOf } = require('../shared/FlexRules');
const { RuleSwitcher } = require('./RuleSwitcher');

const TX = 'tx'; // key of the channel that follows the TX slice
const ownerOf = (slice) => slice.owner || ''; // operating program of a slice (client_id), '' = not reported
const startKey = (id, owner) => `${id}\n${owner}`;

/** What the engine listens to. source: of its runs; event: prefix of its log entries; items: where the switch is stored. */
const SOURCES = Object.freeze({
  flex: Object.freeze({
    source: 'flex-rule', event: 'flex', title: 'Flex rules', items: 'flexRadios', what: 'Flex radio', none: 'no slice is', inFlex: true,
    label: (slice) => `slice ${letterOf(slice)}`,
  }),
  // a contest logger looks like a radio with the slices R1, R2 and TX (LoggerRegistry)
  logger: Object.freeze({
    source: 'logger-rule', event: 'logger', title: 'Logger rules', items: 'loggers', what: 'Logger', none: 'no radio is', inFlex: false,
    label: (slice) => slice.letter,
  }),
});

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
 * - multiFLEX: every operating program on the radio has its own channels and its own rule that is on (user decision
 *   2026-12-28); radio.program limits the rules to one program.
 * - Connect / reconnect / switching the rules on count as entering: one rule fires after quietMs. If the slices are
 *   in several rules nobody knows which one moved last: the rule that is on wins, else the TX slice, else the lowest one.
 * - A short moment without a TX slice (TX moves to another slice) does not count as leaving.
 * - rulesEnabled false: nothing fires (interlock and TX source stay active).
 *
 * The contest loggers use a second instance (`kind` SOURCES.logger, `radios` = LoggerRegistry): radio 1, radio 2 and TX
 * of a logger are owners like the programs of a radio.
 * Events: 'rule' (radio id: active or pending rule, or a fire result changed).
 */
class FrequencyRuleEngine extends EventEmitter {
  /**
   * @param {{radios:import('./FlexRegistry').FlexRegistry, engine:import('../exec/ExecutionEngine').ExecutionEngine,
   *          timer:import('../ports').ITimer, clock:import('../ports').IClock, config:import('../ConfigService').ConfigService, kind?:object, order?:import('./RuleSwitcher').RuleOrder,
   *          log:import('../ports').IRunLog, onLogError?:(e:Error)=>void, onError?:(m:string)=>void}} deps
   */
  constructor({ radios, engine, timer, clock, config, log, kind = SOURCES.flex, order, onLogError = () => {}, onError = () => {} }) {
    super();
    Object.assign(this, { radios, timer, clock, config, log, kind, onLogError });
    this.cfg = new Map(); // radioId -> radio config
    this.rules = new Map(); // ruleId -> enabled rule
    this.rulesOf = new Map(); // radioId -> its enabled rules in list order
    this.owners = new Map(); // radioId -> Map(program -> Map(TX | slice index -> {active, pending, abort}))
    this.starts = new Map(); // radio + program -> {abort, over}: connected a moment ago, its slices have not settled yet
    this.closed = false;
    const planner = new ChainPlanner();
    this.switcher = new RuleSwitcher({
      engine, clock, kind, order, onError, ruleOf: (id) => this.rules.get(id) || null,
      stillIn: (id, owner, ruleId) => this.#inRule(id, ruleId, (o) => o === owner),
      othersIn: (id, owner, ruleId) => this.#inRule(id, ruleId, (o) => o !== owner)
        || [...(this.owners.get(id) || [])].some(([o, channels]) => o !== owner && [...channels.values()].some((c) => c.active === ruleId)),
      banksOf: (buttonId) => {
        const b = this.config.get().buttons.find((x) => x.id === buttonId);
        return b ? [...planner.banksOf([...b.steps, ...b.errorSteps])] : [];
      },
      onSkipped: (id, owner, ruleId) => { // coming back to it counts as entering
        const channels = (this.owners.get(id) || new Map()).get(owner) || new Map();
        for (const c of channels.values()) if (c.active === ruleId) c.active = null;
      },
      onLog: (e) => this.#log(e), onChange: (id) => this.emit('rule', id),
    });
    radios.on('radio', (info) => this.#evaluate(info.id));
    radios.on('removed', (id) => this.#reset(id, true));
  }

  /** @param {object[]} flexRadios the radios (or loggers)  @param {object[]} rules all listener rules; those of other sources are left out */
  configure(flexRadios, rules) {
    const enabled = rules.filter((r) => r.enabled && r.source === this.kind.event);
    this.rules = new Map(enabled.map((r) => [r.id, r]));
    this.rulesOf = new Map(flexRadios.map((r) => [r.id, enabled.filter((x) => appliesTo(x, r.id, this.kind.event))]));
    const before = this.cfg;
    this.cfg = new Map(flexRadios.map((r) => [r.id, r]));
    for (const { id, program } of flexRadios) { // a program was chosen: it enters anew, the station goes to its band
      const old = before.get(id);
      const changed = program && old && (old.program && old.program.clientId) !== program.clientId;
      if (changed && this.owners.has(id) && this.owners.get(id).has(program.clientId)) this.#dropOwner(id, program.clientId);
    }
    for (const id of [...this.owners.keys()]) if (!this.cfg.has(id)) this.#reset(id, true);
    for (const r of flexRadios) this.#evaluate(r.id);
  }

  /**
   * fired: the rule that is on while a slice is still in it (several programs: the one fired last); pending: a rule whose
   * quiet time runs; slices: the same per slice index ({active, pending}).
   */
  current(radioId) {
    const info = this.radios.info(radioId);
    const slices = {};
    const on = new Set();
    let pending = null;
    for (const [owner, channels] of this.owners.get(radioId) || []) {
      const all = [...channels.values()];
      const asked = this.switcher.asked(radioId, owner);
      if (asked !== null && all.some((c) => c.active === asked)) on.add(asked);
      pending = pending || (all.find((c) => c.pending) || { pending: null }).pending;
      for (const [key, c] of channels) if (key !== TX) slices[key] = { active: c.active, pending: c.pending };
      const tx = channels.get(TX);
      const txSlice = tx && info && info.slices.find((s) => s.tx && ownerOf(s) === owner);
      if (txSlice) { // the TX slice shows the rule of the TX channel, which sees all rules
        const own = slices[txSlice.index] || { active: null, pending: null };
        slices[txSlice.index] = { active: tx.active || own.active, pending: tx.pending || own.pending };
      }
    }
    const last = on.size > 1 ? this.switcher.fires.find((f) => f.radioId === radioId && f.action === 'on' && on.has(f.ruleId)) : null;
    return { fired: last ? last.ruleId : [...on][0] || null, pending, slices };
  }

  /** The last 10 buttons the rules fired, newest first. */
  history() {
    return this.switcher.fires.map((f) => ({ ...f }));
  }

  /** Switches the automatic rules of a radio on or off (saved in config.json, logged). */
  async setEnabled(radioId, enabled, { user }) {
    let changed = false;
    await this.config.update((cfg) => {
      const r = cfg[this.kind.items].find((x) => x.id === radioId);
      if (!r) throw new NotFoundError(`${this.kind.what} "${radioId}" does not exist`);
      if (r.rulesEnabled === enabled) return false;
      r.rulesEnabled = enabled;
      changed = true;
      return true;
    }, { user, action: `${this.kind.event}-rules` });
    if (changed) this.#log({ event: `${this.kind.event}-rules`, user, radio: radioId, enabled });
    return { id: radioId, rulesEnabled: enabled };
  }

  /** Server stops: pending rules (quiet time or an OFF run going) never fire. */
  close() {
    this.closed = true;
    this.switcher.close();
    for (const s of this.starts.values()) s.abort.abort();
    for (const owners of this.owners.values()) for (const channels of owners.values()) for (const c of channels.values()) this.#cancel(c);
  }

  #cancel(c) {
    if (c.abort) c.abort.abort();
    c.abort = null;
    c.pending = null;
  }

  /** `forget`: SSA² gives up the rule that is on (its OFF button will not run). */
  #reset(id, forget) {
    for (const owner of [...(this.owners.get(id) || new Map()).keys()]) this.#dropOwner(id, owner);
    this.owners.delete(id);
    if (forget) this.switcher.forget(id);
    else this.switcher.cancel(id);
  }

  #dropOwner(id, owner) {
    const owners = this.owners.get(id);
    for (const c of owners.get(owner).values()) this.#cancel(c);
    owners.delete(owner);
    const start = this.starts.get(startKey(id, owner));
    if (start) start.abort.abort();
    this.starts.delete(startKey(id, owner));
  }

  /** The slices the rules of this radio look at: of the chosen program, or of all. */
  #heard(id) {
    const info = this.radios.info(id);
    const { program } = this.cfg.get(id) || {};
    if (!info || !info.online) return [];
    return program ? info.slices.filter((s) => ownerOf(s) === program.clientId) : info.slices;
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
    if (!this.owners.has(id)) this.owners.set(id, new Map());
    const owners = this.owners.get(id);
    if (radio.program) { // the rules follow one program: what the others switched is given up
      const other = (owner) => owner !== radio.program.clientId;
      for (const owner of [...owners.keys()]) if (other(owner)) this.#dropOwner(id, owner);
      this.switcher.forget(id, other);
    }
    const byOwner = new Map([...owners.keys()].map((o) => [o, []]));
    for (const s of this.#heard(id)) {
      if (!byOwner.has(ownerOf(s))) byOwner.set(ownerOf(s), []);
      byOwner.get(ownerOf(s)).push(s);
    }
    for (const [owner, slices] of byOwner) {
      if (!slices.length && owner && !info.programs.some((p) => p.clientId === owner)) this.#dropOwner(id, owner); // program closed
      else this.#evaluateOwner(radio, owner, slices);
    }
  }

  /** One operating program: a channel for its TX slice and one per slice. */
  #evaluateOwner(radio, owner, open) {
    const owners = this.owners.get(radio.id);
    if (!owners.has(owner)) {
      owners.set(owner, new Map());
      this.#start(radio, owner);
    }
    const channels = owners.get(owner);
    const slices = open.filter((s) => Number.isInteger(s.hz));
    for (const [key, c] of channels) {
      if (key === TX || open.some((s) => s.index === key)) continue;
      this.#cancel(c); // slice closed: when it opens again it enters anew
      channels.delete(key);
    }
    const rules = this.rulesOf.get(radio.id) || [];
    const txSlice = slices.find((s) => s.tx);
    if (txSlice) this.#enter(radio, owner, channels, TX, firstMatch(rules, txSlice, true));
    else if (channels.has(TX)) this.#cancel(channels.get(TX));
    for (const s of slices) this.#enter(radio, owner, channels, s.index, firstMatch(rules, s, false));
    this.#finishStart(radio.id, owner);
  }

  /** A slice of a program that `which` accepts is in this rule right now (its quiet time does not matter). */
  #inRule(id, ruleId, which) {
    const rules = this.rulesOf.get(id) || [];
    return this.#heard(id).some((s) => {
      const rule = which(ownerOf(s)) && Number.isInteger(s.hz) ? firstMatch(rules, s, s.tx) : null;
      return Boolean(rule) && rule.id === ruleId;
    });
  }

  /** The slices of a new link or program arrive one by one: for quietMs they are only collected, then one rule is asked for. */
  #start(radio, owner) {
    const key = startKey(radio.id, owner);
    const start = { abort: new AbortController(), over: false };
    this.starts.set(key, start);
    this.timer.sleep(radio.quietMs, start.abort.signal).then(() => {
      if (this.starts.get(key) !== start) return;
      start.over = true;
      this.#finishStart(radio.id, owner);
    }, () => {});
  }

  #finishStart(id, owner) {
    const start = this.starts.get(startKey(id, owner));
    const channels = this.owners.get(id).get(owner);
    if (!start || !start.over || [...channels.values()].some((c) => c.pending)) return;
    this.starts.delete(startKey(id, owner));
    const on = this.switcher.asked(id, owner);
    const rank = ([key, c]) => (on !== null && c.active === on ? -2 : key === TX ? -1 : key);
    const settled = [...channels].filter(([, c]) => c.active).sort((a, b) => rank(a) - rank(b));
    settled.some(([key, c]) => this.#ask(id, owner, key, c));
  }

  #enter(radio, owner, channels, key, rule) {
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
      if (this.starts.has(startKey(radio.id, owner))) this.#finishStart(radio.id, owner);
      else this.#settled(radio.id, owner, channels, key, c);
      this.emit('rule', radio.id);
    }, () => {});
  }

  /** A channel has settled in a rule: ask for it, unless another channel of the program holds it on already. */
  #settled(id, owner, channels, key, c) {
    const others = [...channels.values()].filter((x) => x !== c);
    if (this.switcher.asked(id, owner) === c.active && others.some((x) => x.active === c.active)) return;
    this.#ask(id, owner, key, c);
  }

  /** Asks the switcher for the rule of a channel. @returns {boolean} false: gone, or the TX channel decides */
  #ask(id, owner, key, c) {
    const radio = this.cfg.get(id);
    const rule = this.rules.get(c.active);
    const slice = this.#heard(id).find((s) => ownerOf(s) === owner && (key === TX ? s.tx : s.index === key));
    if (!rule || !slice) return false;
    if (key !== TX && slice.tx && firstMatch(this.rulesOf.get(id), slice, true) !== rule) return false;
    const station = this.owners.get(id).size > 1 && slice.station ? ` (${slice.station})` : '';
    this.switcher.request(radio, owner, rule, { label: `${key === TX ? 'TX' : this.kind.label(slice)}${station}`, hz: slice.hz });
    return true;
  }

  #log(extra) {
    const entry = { t: new Date(this.clock.now()).toISOString(), title: this.kind.title, ...extra };
    this.log.append(entry).catch(this.onLogError);
  }
}

module.exports = { FrequencyRuleEngine, flexMembership, SOURCES };
