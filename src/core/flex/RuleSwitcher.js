'use strict';

const KEEP_FIRES = 10;

/**
 * Switches from one listener rule to the next, per radio (user decision 2026-12-28, as Bumblebxx does):
 * the OFF button of the rule that is on runs first and must have ENDED before the ON button of the new rule fires.
 * Started together they would share devices, and the engine's conflict rule would abort and roll back the OFF run.
 * - While an OFF run is going (it may wait for the end of a transmission) only the newest wanted rule counts.
 * - An OFF run that does not end as "done" keeps the old rule on; the ON button does not fire, a warning goes out.
 * - Before the ON fires a slice must still be in the wanted rule; an OFF run can take as long as a transmission.
 * - A rule without OFF button is simply followed by the next ON button.
 * Runs go through ExecutionEngine.fire like a button press (TX queue, conflicts, rollback, log).
 */
class RuleSwitcher {
  /**
   * @param {{engine:import('../exec/ExecutionEngine').ExecutionEngine, clock:import('../ports').IClock,
   *          ruleOf:(id:string)=>object|null,
   *          stillIn:(radioId:string, ruleId:string)=>boolean, onSkipped:(radioId:string, ruleId:string)=>void, onLog:(entry:object)=>void, onError:(m:string)=>void,
   *          onChange:(radioId:string)=>void}} deps  ruleOf: the enabled rule of that id in the current config;
   *   stillIn: a slice of the radio is in that rule now; onSkipped: a wanted rule is given up because none is
   */
  constructor({ engine, clock, ruleOf, stillIn, onSkipped, onLog, onError, onChange }) {
    Object.assign(this, { engine, clock, ruleOf, stillIn, onSkipped, onLog, onError, onChange });
    this.st = new Map(); // radioId -> {on: ruleId|null, wanted: {radio, rule, slice}|null, busy, runs: ids of its active runs}
    this.fires = []; // newest first: {t, radioId, ruleId, rule, slice, hz, action, button, run, result}
    this.closed = false;
  }

  /** The rule this radio asked for last (waiting for an OFF run or fired), null = none. */
  asked(radioId) {
    const s = this.st.get(radioId);
    if (!s) return null;
    return s.wanted ? s.wanted.rule.id : s.on;
  }

  /** Switch this radio to `rule`; slice = {label, hz} that entered it. */
  request(radio, rule, slice) {
    const s = this.#state(radio.id);
    s.wanted = { radio, rule, slice };
    if (!s.busy) this.#work(radio.id, s).catch((e) => this.onError(`listener: ${e.message}`));
  }

  /** Radio lost: a rule still waiting must not fire; what is on stays on (its OFF button still comes first later). */
  cancel(radioId) {
    const s = this.st.get(radioId);
    if (s) s.wanted = null;
  }

  /**
   * Rules switched off, radio out of service or removed: SSA² no longer knows what is on. Runs of this radio that
   * still wait (end of TX, lost radio) are cancelled with rollback (user decision 2026-12-28); one that is switching
   * right now goes on to its end.
   */
  forget(radioId) {
    const s = this.st.get(radioId);
    if (!s) return;
    Object.assign(s, { wanted: null, on: null });
    for (const id of s.runs) this.engine.cancelWaiting(id, { user: 'the listener (rules off or radio out of service)' });
  }

  close() {
    this.closed = true;
    for (const id of this.st.keys()) this.cancel(id);
  }

  #state(id) {
    if (!this.st.has(id)) this.st.set(id, { on: null, wanted: null, busy: false, runs: new Set() });
    return this.st.get(id);
  }

  async #work(radioId, s) {
    s.busy = true;
    try {
      while (s.wanted && !this.closed) {
        const w = s.wanted;
        if (!this.stillIn(radioId, w.rule.id)) { // left, closed, deleted or changed while the OFF run was going
          s.wanted = null;
          this.onSkipped(radioId, w.rule.id);
          this.onLog({ event: 'flex-rule-skipped', radio: radioId, rule: w.rule.id, reason: `${w.radio.name}: no slice is in "${w.rule.name}" any more` });
          this.onChange(radioId);
          continue;
        }
        const old = s.on !== null && s.on !== w.rule.id ? this.ruleOf(s.on) : null;
        if (old && old.offButtonId) {
          const state = await this.#fire(w, old, 'off');
          if (state === 'done') {
            s.on = null;
          } else if (s.wanted === w) {
            s.wanted = null;
            const text = `${w.radio.name}: rule "${w.rule.name}" not switched on, switching off "${old.name}" did not work (${state})`;
            this.onLog({ event: 'flex-rule-skipped', radio: radioId, rule: w.rule.id, reason: text });
            this.engine.emit('warning', text);
          }
          this.onChange(radioId);
          continue; // the wanted rule may have changed meanwhile
        }
        s.wanted = null;
        const rule = this.ruleOf(w.rule.id);
        s.on = rule.id;
        this.onLog({ event: 'flex-rule', radio: radioId, rule: rule.id, reason: `${w.radio.name}: ${w.slice.label} ${w.slice.hz} Hz -> "${rule.name}"` });
        this.#fire(w, rule, 'on');
        this.onChange(radioId);
      }
    } finally {
      s.busy = false;
    }
  }

  /** Fires the ON or OFF button of `rule`. @returns {Promise<string>} final state of the run, 'refused' if it did not start */
  #fire(w, rule, action) {
    const buttonId = action === 'on' ? rule.onButtonId : rule.offButtonId;
    const entry = {
      t: new Date(this.clock.now()).toISOString(), radioId: w.radio.id, radio: w.radio.name, ruleId: rule.id, rule: rule.name,
      slice: w.slice.label, hz: w.slice.hz, action, button: buttonId, run: null, result: 'running',
    };
    this.fires.unshift(entry);
    this.fires.length = Math.min(this.fires.length, KEEP_FIRES);
    let run;
    try {
      run = this.engine.fire(buttonId, { user: `${w.radio.name} rule "${rule.name}"${action === 'off' ? ' off' : ''}`, source: 'flex-rule' });
    } catch (e) {
      entry.result = 'refused';
      this.onError(`flex rule ${rule.name}: ${e.message}`);
      return Promise.resolve('refused');
    }
    Object.assign(entry, { button: run.title, run: run.id });
    const { runs } = this.#state(w.radio.id);
    runs.add(run.id);
    return this.engine.whenDone(run.id).then((state) => {
      runs.delete(run.id);
      entry.result = state;
      this.onChange(w.radio.id);
      return state;
    });
  }
}

module.exports = { RuleSwitcher };
