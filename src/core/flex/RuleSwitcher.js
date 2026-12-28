'use strict';

const KEEP_FIRES = 10;
const unit = (radioId, owner) => `${radioId}\n${owner}`;

/**
 * Switches from one listener rule to the next, per radio and operating program (user decision 2026-12-28, as Bumblebxx does):
 * the OFF button of the rule that is on runs first and must have ENDED before the ON button of the new rule fires.
 * Started together they would share devices, and the engine's conflict rule would abort and roll back the OFF run.
 * - While an OFF run is going (it may wait for the end of a transmission) only the newest wanted rule counts.
 * - An OFF run that does not end as "done" keeps the old rule on; the ON button does not fire, a warning goes out.
 * - Before the ON fires a slice must still be in the wanted rule; an OFF run can take as long as a transmission.
 * - Two programs on one radio (multiFLEX) switch on their own: the OFF button of a rule is left out while the other
 *   program is still in that rule; where both use the same bank of a device the one that moved last wins, different banks
 *   do not disturb each other (user decision 2026-12-28, `listener` key of ExecutionEngine.fire).
 *   A running OFF button is never replaced by another program, radio or source: whoever wants the same rule or a bank
 *   of it waits.
 * - A rule without OFF button is simply followed by the next ON button.
 * Runs go through ExecutionEngine.fire like a button press (TX queue, conflicts, rollback, log).
 */
class RuleSwitcher {
  /**
   * @param {{engine:import('../exec/ExecutionEngine').ExecutionEngine, clock:import('../ports').IClock, kind:object (SOURCES in FrequencyRuleEngine),
   *          running?:Set (OFF runs going on now, shared by the switchers of all sources),
   *          ruleOf:(id:string)=>object|null,
   *          stillIn:(radioId:string, owner:string, ruleId:string)=>boolean, othersIn:(radioId:string, owner:string, ruleId:string)=>boolean,
   *          banksOf:(buttonId:string)=>string[], onSkipped:(radioId:string, owner:string, ruleId:string)=>void, onLog:(entry:object)=>void, onError:(m:string)=>void,
   *          onChange:(radioId:string)=>void}} deps  ruleOf: the enabled rule of that id in the current config;
   *   stillIn: a slice of that program is in the rule now; othersIn: one of another program is; onSkipped: a wanted rule is given up because none is
   */
  constructor({ engine, clock, kind, running = new Set(), ruleOf, stillIn, othersIn, banksOf, onSkipped, onLog, onError, onChange }) {
    Object.assign(this, { engine, clock, kind, running, ruleOf, stillIn, othersIn, banksOf, onSkipped, onLog, onError, onChange });
    this.st = new Map(); // radio + program -> {radioId, owner, on: ruleId|null, wanted: {radio, rule, slice}|null, busy, runs: ids of its active runs}
    this.fires = []; // newest first: {t, radioId, ruleId, rule, slice, hz, action, button, run, result}
    this.closed = false;
  }

  /** The rule this program asked for last (waiting for an OFF run or fired), null = none. */
  asked(radioId, owner) {
    const s = this.st.get(unit(radioId, owner));
    if (!s) return null;
    return s.wanted ? s.wanted.rule.id : s.on;
  }

  /** Switch to `rule`; slice = {label, hz} of the program `owner` that entered it. */
  request(radio, owner, rule, slice) {
    const s = this.#state(radio.id, owner);
    s.wanted = { radio, rule, slice };
    if (!s.busy) this.#work(s).catch((e) => this.onError(`listener: ${e.message}`));
  }

  /** Radio lost: a rule still waiting must not fire; what is on stays on (its OFF button still comes first later). */
  cancel(radioId) {
    for (const s of this.#of(radioId)) s.wanted = null;
  }

  /**
   * Rules switched off, radio out of service or removed, or its rules follow another program (`which`): SSA² no longer knows what is on. Runs of this radio that
   * still wait (end of TX, lost radio) are cancelled with rollback (user decision 2026-12-28); one that is switching
   * right now goes on to its end.
   */
  forget(radioId, which = () => true) {
    for (const s of this.#of(radioId)) {
      if (!which(s.owner)) continue;
      Object.assign(s, { wanted: null, on: null });
      for (const id of s.runs) this.engine.cancelWaiting(id, { user: 'the listener (rules off, other program or radio out of service)' });
      if (!s.busy && !s.runs.size) this.st.delete(unit(radioId, s.owner));
    }
  }

  close() {
    this.closed = true;
    for (const s of this.st.values()) s.wanted = null;
  }

  #of(radioId) {
    return [...this.st.values()].filter((s) => s.radioId === radioId);
  }

  #state(radioId, owner) {
    const id = unit(radioId, owner);
    if (!this.st.has(id)) this.st.set(id, { radioId, owner, on: null, wanted: null, busy: false, runs: new Set() });
    return this.st.get(id);
  }

  async #work(s) {
    const { radioId, owner } = s;
    s.busy = true;
    try {
      while (s.wanted && !this.closed) {
        const w = s.wanted;
        if (!this.stillIn(radioId, owner, w.rule.id)) { // left, closed, deleted or changed while the OFF run was going
          s.wanted = null;
          this.onSkipped(radioId, owner, w.rule.id);
          this.onLog({ event: `${this.kind.event}-rule-skipped`, radio: radioId, rule: w.rule.id, reason: `${w.radio.name}: ${this.kind.none} in "${w.rule.name}" any more` });
          this.onChange(radioId);
          continue;
        }
        const old = s.on !== null && s.on !== w.rule.id ? this.ruleOf(s.on) : null;
        const off = Boolean(old && old.offButtonId) && !this.othersIn(radioId, owner, old.id);
        const running = this.#runInTheWay(s, [w.rule.id, ...(old ? [old.id] : [])], [w.rule.onButtonId, ...(off ? [old.offButtonId] : [])]);
        if (running) {
          await running;
          continue; // look again: the rule may be switched off now, the slice may have moved on
        }
        if (off) {
          const done = this.#fire(s, w, old, 'off');
          const state = await done;
          if (state === 'done') {
            for (const x of this.#of(radioId)) if (x.on === old.id) x.on = null; // off for every program
          } else if (s.wanted === w) {
            s.wanted = null;
            const text = `${w.radio.name}: rule "${w.rule.name}" not switched on, switching off "${old.name}" did not work (${state})`;
            this.onLog({ event: `${this.kind.event}-rule-skipped`, radio: radioId, rule: w.rule.id, reason: text });
            this.engine.emit('warning', text);
          }
          this.onChange(radioId);
          continue; // the wanted rule may have changed meanwhile
        }
        s.wanted = null;
        const rule = this.ruleOf(w.rule.id);
        s.on = rule.id;
        this.onLog({ event: `${this.kind.event}-rule`, radio: radioId, rule: rule.id, reason: `${w.radio.name}: ${w.slice.label} ${w.slice.hz} Hz -> "${rule.name}"` });
        this.#fire(s, w, rule, 'on');
        this.onChange(radioId);
      }
    } finally {
      s.busy = false;
    }
  }

  /**
   * A run of another program, radio or source to wait for: an OFF of one of these rules or on a bank of these buttons.
   * @returns {Promise|null}
   */
  #runInTheWay(s, ruleIds, buttonIds) {
    const banks = new Set(buttonIds.flatMap((id) => this.banksOf(id)));
    const other = [...this.running].find((r) => r.of !== s && (
      (r.kind === this.kind && r.of.radioId === s.radioId && ruleIds.includes(r.ruleId)) || r.banks.some((b) => banks.has(b))));
    return other ? other.done : null;
  }

  /** Fires the ON or OFF button of `rule`. @returns {Promise<string>} final state of the run, 'refused' if it did not start */
  #fire(s, w, rule, action) {
    const buttonId = action === 'on' ? rule.onButtonId : rule.offButtonId;
    const entry = {
      t: new Date(this.clock.now()).toISOString(), radioId: w.radio.id, radio: w.radio.name, ruleId: rule.id, rule: rule.name,
      slice: w.slice.label, hz: w.slice.hz, action, button: buttonId, run: null, result: 'running',
    };
    this.fires.unshift(entry);
    this.fires.length = Math.min(this.fires.length, KEEP_FIRES);
    let run;
    try {
      run = this.engine.fire(buttonId, { user: `${w.radio.name} rule "${rule.name}"${action === 'off' ? ' off' : ''}`, source: this.kind.source, flex: this.kind.inFlex ? { radioId: s.radioId, owner: s.owner } : null, listener: `${this.kind.source}\n${unit(s.radioId, s.owner)}` });
    } catch (e) {
      entry.result = 'refused';
      this.onError(`${this.kind.event} rule ${rule.name}: ${e.message}`);
      return Promise.resolve('refused');
    }
    Object.assign(entry, { button: run.title, run: run.id });
    s.runs.add(run.id);
    const going = { of: s, kind: this.kind, ruleId: rule.id, banks: this.banksOf(buttonId), done: null };
    if (action === 'off') this.running.add(going);
    going.done = this.engine.whenDone(run.id).then((state) => {
      this.running.delete(going);
      s.runs.delete(run.id);
      entry.result = state;
      this.onChange(w.radio.id);
      return state;
    });
    return going.done;
  }
}

module.exports = { RuleSwitcher };
