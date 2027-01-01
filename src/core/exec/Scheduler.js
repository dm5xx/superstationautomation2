'use strict';
const { EventEmitter } = require('node:events');
const ScheduleTimes = require('../shared/ScheduleTimes');
const { RefusedError } = require('./RefusedError');
const { NotFoundError, ValidationError } = require('../model/Issues');
const L = require('../model/Limits');

const FILE = 'schedule.json';
const VERSION = 1;
const LATE_MS = 60000; // later than this (computer asleep, device transmits) nothing is switched any more
const RETRY_MS = 2000; // maintenance (restore, import) in progress: try again
const LOOK_MS = 30000; // longest sleep: a clock that was set or a computer that woke up is noticed

/**
 * Presses buttons by the clock (user decisions 2027-01-01): the schedules of the configuration (admins write them, operators
 * switch them on and off) and countdowns ("in 30 minutes", operators). A time that is missed is never made up for: it is logged
 * and shown as missed, the next press is the next planned time. Missed = SSA² was not running, or the press was not possible
 * within LATE_MS (transmission, device not connected, maintenance, an earlier entry still switching the same device).
 * Chains go through engine.fire like a click (TX rules, queue, conflicts); entries that are due together and switch the same
 * device go one after the other, else the later one would replace the earlier one.
 * schedule.json {schemaVersion, at, countdowns, done, missed}: `at` = everything until then is dealt with (written when something
 * was due or changed, so an old `at` only means that nothing was due since); `done` = last time per schedule that was dealt
 * with, so a clock that is set back presses nothing twice.
 *
 * Events: 'state' (state()), 'warning' (text).
 */
class Scheduler extends EventEmitter {
  /**
   * @param {{config:import('../ConfigService').ConfigService, engine:import('./ExecutionEngine').ExecutionEngine, store:object,
   *          random:import('../ports').IRandom, timer:import('../ports').ITimer, clock:import('../ports').IClock,
   *          log:import('../ports').IRunLog, onLogError?:(e:Error)=>void, onError?:(m:string)=>void}} deps
   */
  constructor({ config, engine, store, random, timer, clock, log, onLogError = () => {}, onError = () => {} }) {
    super();
    Object.assign(this, { config, engine, store, random, timer, clock, log, onLogError, onError });
    this.countdowns = []; // {id, buttonId, at, user}
    this.missed = new Map(); // id of a schedule or countdown -> {id, buttonId, at, reason, countdown:boolean}: the newest one
    this.done = new Map(); // schedule id -> ms
    this.presses = new Set(); // {devices, ended}: presses under way
    this.closing = new AbortController();
    this.last = clock.now();
    this.saving = Promise.resolve();
  }

  /** Reads what was planned; everything that was due while SSA² was off is missed. */
  async start() {
    const doc = await this.store.read(FILE).catch((e) => { this.onError(`${FILE}: ${e.message}`); return null; });
    if (doc && doc.schemaVersion === VERSION) {
      if (Number.isFinite(doc.at)) this.last = Math.min(doc.at, this.last);
      const list = (v) => (Array.isArray(v) ? v : []).filter((c) => c && typeof c.id === 'string' && typeof c.buttonId === 'string' && Number.isFinite(c.at));
      this.countdowns = list(doc.countdowns).map(({ id, buttonId, at, user }) => ({ id, buttonId, at, user: user || null }));
      for (const { id, buttonId, at, reason, countdown } of list(doc.missed)) this.missed.set(id, { id, buttonId, at, reason: String(reason || ''), countdown: countdown === true });
      for (const [id, at] of Object.entries(doc.done || {})) if (Number.isFinite(at)) this.done.set(id, at);
    }
    this.#use(this.config.get());
    this.#look({ late: 0, why: 'SSA² was not running then' });
    this.#arm();
    this.unsubscribe = this.config.onChange((cfg) => {
      this.#look(); // what is due this moment still goes by the old plan
      this.#use(cfg);
      this.#arm();
      this.#changed();
    });
  }

  #use(cfg) {
    this.list = cfg.schedules;
    this.locator = cfg.settings.locator;
    this.titles = new Map(cfg.buttons.map((b) => [b.id, b.title]));
    this.countdowns = this.countdowns.filter((c) => this.titles.has(c.buttonId));
    const ids = new Set(this.list.map((s) => s.id));
    for (const [id, m] of this.missed) if (m.countdown ? !this.titles.has(m.buttonId) : !ids.has(id)) this.missed.delete(id);
    for (const id of this.done.keys()) if (!ids.has(id)) this.done.delete(id);
  }

  /** For the UI: times in ms, `zone` = what "local time" means here; missed: {at, reason} per schedule, countdowns in a list. */
  state() {
    const note = (m) => (m ? { at: m.at, reason: m.reason } : null);
    return {
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      schedules: this.list.map((s) => ({ id: s.id, next: s.enabled ? this.#next(s, this.last) : null, missed: note(this.missed.get(s.id)) })),
      countdowns: this.countdowns.map((c) => ({ ...c })),
      missedCountdowns: [...this.missed.values()].filter((m) => m.countdown).map(({ id, buttonId, at, reason }) => ({ id, buttonId, at, reason })),
    };
  }

  /** Next time of a schedule that was not dealt with yet. */
  #next(s, after) {
    const t = ScheduleTimes.next(s, after, this.locator);
    return t !== null && t === this.done.get(s.id) ? ScheduleTimes.next(s, t, this.locator) : t;
  }

  async setEnabled(id, enabled, { user }) {
    await this.config.update((cfg) => {
      const s = cfg.schedules.find((x) => x.id === id);
      if (!s) throw new NotFoundError(`schedule "${id}" does not exist`);
      if (s.enabled === enabled) return false;
      s.enabled = enabled;
      return true;
    }, { user, action: 'schedule' });
    return { id, enabled };
  }

  /** Presses a button in `minutes`; a button has one countdown at most, a new one takes its place. */
  startCountdown(buttonId, minutes, { user }) {
    if (!this.titles.has(buttonId)) throw new NotFoundError(`button "${buttonId}" does not exist`);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > L.MAX_COUNTDOWN_MIN) throw new ValidationError([{ path: 'minutes', message: `must be 1-${L.MAX_COUNTDOWN_MIN}` }]);
    const others = this.countdowns.filter((c) => c.buttonId !== buttonId);
    if (others.length >= L.MAX_COUNTDOWNS) throw new RefusedError(`at most ${L.MAX_COUNTDOWNS} countdowns`, { code: 'limit' });
    const c = { id: this.random.token(8), buttonId, at: this.clock.now() + minutes * 60000, user };
    this.countdowns = [...others, c].sort((a, b) => a.at - b.at);
    for (const m of [...this.missed.values()]) if (m.countdown && m.buttonId === buttonId) this.missed.delete(m.id);
    this.#log({ event: 'countdown', title: this.titles.get(buttonId), user, reason: `in ${minutes} min` });
    this.#arm();
    this.#changed();
    return { ...c };
  }

  /** Cancels a countdown, or puts the note about a missed one away. */
  cancelCountdown(id, { user }) {
    const m = this.missed.get(id);
    if (m && m.countdown) {
      this.missed.delete(id);
      this.#changed();
      return { id };
    }
    const c = this.countdowns.find((x) => x.id === id);
    if (!c) throw new NotFoundError('this countdown has ended already');
    this.countdowns = this.countdowns.filter((x) => x !== c);
    this.#log({ event: 'countdown', title: this.titles.get(c.buttonId), user, reason: 'cancelled' });
    this.#arm();
    this.#changed();
    return { id };
  }

  /**
   * Deals with everything that was due since the last look.
   * @param {{late?:number, why?:string}} [o] late: how late a button may still be pressed; why: reason when it is later
   */
  #look({ late = LATE_MS, why = 'the computer was asleep or its clock was changed' } = {}) {
    const now = this.clock.now();
    if (now < this.last - LATE_MS) this.last = now; // the clock was set back: go on from here
    if (now <= this.last) return;
    const due = [];
    for (const s of this.list) {
      if (!s.enabled) continue;
      let newest = null;
      for (let t = this.#next(s, this.last); t !== null && t <= now; t = this.#next(s, t)) newest = t;
      if (newest === null) continue;
      this.done.set(s.id, newest);
      due.push({ id: s.id, at: newest, name: s.name, buttonId: s.buttonId, countdown: false });
    }
    for (const c of this.countdowns) if (c.at <= now) due.push({ id: c.id, at: c.at, name: 'Countdown', buttonId: c.buttonId, countdown: true });
    this.countdowns = this.countdowns.filter((c) => c.at > now);
    this.last = now;
    if (!due.length) return;
    this.#changed(); // saved before anything is pressed: after a crash it must not be pressed again
    for (const d of due.sort((a, b) => a.at - b.at)) {
      if (now - d.at < late) this.#queue(d);
      else this.#miss(d, why);
    }
  }

  /** Presses after the presses under way that switch a device of this one. */
  #queue(d) {
    const devices = this.engine.devicesOf(d.buttonId);
    const before = [...this.presses].filter((p) => [...devices].some((x) => p.devices.has(x))).map((p) => p.ended);
    const press = { devices, ended: null };
    this.presses.add(press);
    press.ended = this.#press(d, before)
      .catch((e) => { if (!this.closed) this.onError(`timetable "${d.name}": ${e.message}`); })
      .then(() => { this.presses.delete(press); });
  }

  async #press(d, before) {
    let why = 'an earlier entry of the timetable was still switching the same device';
    if (before.length) await Promise.all(before);
    for (;;) {
      if (this.closed) return;
      if (this.clock.now() - d.at >= LATE_MS) {
        this.#miss(d, why);
        return;
      }
      try {
        const run = this.engine.fire(d.buttonId, { user: d.name, source: 'schedule', maxWaitMs: LATE_MS, onGiveUp: (reason) => this.#miss(d, reason) });
        if (this.missed.delete(d.id)) this.#changed();
        await this.engine.whenDone(run.id);
        return;
      } catch (e) {
        if (e.code !== 'maintenance') {
          this.#log({ event: 'schedule-failed', title: d.name, reason: e.message });
          this.emit('warning', `Schedule "${d.name}" could not press "${this.titles.get(d.buttonId)}": ${e.message}`);
          return;
        }
        why = e.message;
        await this.timer.sleep(RETRY_MS, this.closing.signal);
      }
    }
  }

  #miss({ id, at, name, buttonId, countdown }, why) {
    this.missed.set(id, { id, buttonId, at, reason: why, countdown });
    const notes = [...this.missed.values()].filter((m) => m.countdown);
    if (notes.length > L.MAX_COUNTDOWNS) this.missed.delete(notes[0].id);
    const reason = `"${this.titles.get(buttonId)}" was due at ${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC; ${why}`;
    this.#log({ event: 'schedule-missed', title: name, reason });
    this.emit('warning', `Schedule "${name}" missed: ${reason}`);
    this.#changed();
  }

  #changed() {
    this.#save();
    this.emit('state', this.state());
  }

  #arm() {
    if (this.handle) this.handle.abort();
    this.handle = null;
    if (this.closed) return;
    const times = [...this.list.filter((s) => s.enabled).map((s) => this.#next(s, this.last)), ...this.countdowns.map((c) => c.at)].filter((t) => t !== null);
    if (!times.length) return;
    const ctrl = new AbortController();
    this.handle = ctrl;
    const wait = Math.max(0, Math.min(Math.min(...times) - this.clock.now(), LOOK_MS));
    this.timer.sleep(wait, ctrl.signal).then(() => {
      if (this.handle !== ctrl) return;
      try {
        this.#look();
      } finally {
        this.#arm();
      }
    }, () => {}) // aborted: armed again or closed
      .catch((e) => this.onError(`timetable: ${e.message}`));
  }

  #save() {
    const doc = { schemaVersion: VERSION, at: this.last, countdowns: this.countdowns, done: Object.fromEntries(this.done), missed: [...this.missed.values()] };
    this.saving = this.saving.then(() => this.store.write(FILE, doc)).catch((e) => this.onError(`${FILE}: ${e.message}`));
  }

  #log(entry) {
    this.log.append({ t: new Date(this.clock.now()).toISOString(), ...entry }).catch(this.onLogError);
  }

  async close() {
    if (this.unsubscribe) this.unsubscribe();
    this.closed = true;
    this.closing.abort(new Error('closed'));
    if (this.handle) this.handle.abort();
    this.handle = null;
    await this.saving;
  }
}

module.exports = { Scheduler, LATE_MS, LOOK_MS };
