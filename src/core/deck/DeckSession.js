'use strict';
const { DeckLayout, MIN_KEYS } = require('./DeckLayout');
const { ASK_TEXT } = require('./DeckPages');
const { RefusedError } = require('../exec/RefusedError');

const SETTLE_MS = 400; // a key that just got another meaning does not switch: the finger was still on its way to the old one
const NOTE_MS = 4000;
const SWITCHING = new Set(['fire', 'switch']); // STOP never waits

/**
 * One StreamDeck (or its picture in the browser): remembers the place it shows and turns presses into actions. It gets the
 * state with every drawing (DeckPages) and keeps nothing else, so it always shows what SSA² has now.
 * A press carries the number (`rev`) of the last picture the StreamDeck had: when the key has changed its meaning since,
 * the press is not for what is there now and does nothing.
 */
class DeckSession {
  /**
   * @param {{columns:number, rows:number, cells?:number[], dashboard?:string|null}} hello
   * @param {{engine:{fire:Function, stopAll:Function}, switcher:{switch:Function}, clock:import('../ports').IClock}} deps
   */
  constructor(hello, { engine, switcher, clock }) {
    Object.assign(this, { engine, switcher, clock });
    this.path = [];
    this.page = 0;
    this.pageCount = 1;
    this.dashboard = hello.dashboard || null;
    this.keys = new Map(); // cell -> {id, face, act, rev, at}
    this.rev = 0;
    this.notes = new Map(); // key id -> {text, mark, until}
    this.resize(hello);
  }

  /** Other keys belong to SSA² now (the owner changed the page in the Elgato software). */
  resize(hello) {
    this.layout = new DeckLayout(hello);
    for (const cell of this.keys.keys()) if (!this.layout.cells.includes(cell)) this.keys.delete(cell);
  }

  /**
   * Draws the place. @param {import('./DeckPages').DeckPages} pages
   * @returns {{rev:number, faces:Map<number, {face:object, press:boolean}>, changesAt:number}} changesAt: when it has to be drawn again
   */
  render(pages) {
    const now = this.clock.now();
    const next = this.layout.tooSmall ? this.#tooSmall() : this.#place(pages);
    let changesAt = pages.changesAt;
    for (const [id, note] of this.notes) {
      if (note.until <= now) this.notes.delete(id);
      else changesAt = Math.min(changesAt, note.until);
    }
    let changed = false;
    const faces = new Map();
    for (const cell of this.layout.cells) {
      const key = next.get(cell) || { id: '', face: { kind: 'empty' }, act: null };
      const old = this.keys.get(cell);
      const sameAct = old && old.id === key.id && JSON.stringify(old.act) === JSON.stringify(key.act);
      if (!sameAct) changed = true;
      this.keys.set(cell, { ...key, rev: sameAct ? old.rev : this.rev + 1, at: sameAct ? old.at : now });
      const note = this.notes.get(key.id);
      const face = note && ['action', 'stop'].includes(key.face.kind) ? { ...key.face, note: note.text, mark: note.mark } : key.face;
      faces.set(cell, { face, press: Boolean(key.act) });
    }
    if (changed) this.rev += 1;
    return { rev: this.rev, faces, changesAt };
  }

  #tooSmall() {
    const face = { kind: 'label', text: `SSA² needs ${MIN_KEYS} keys or more` };
    return new Map(this.layout.cells.map((c) => [c, { id: 'small', face, act: null }]));
  }

  #place(pages) {
    this.dashboard = pages.dashboard(this.dashboard).id;
    const path = pages.valid(this.path, this.dashboard);
    if (path.length !== this.path.length) this.page = 0;
    this.path = path;
    const list = pages.keys(path, this.dashboard);
    const boards = { id: 'dashboards', face: { kind: 'nav', icon: 'boards', text: 'Dashboards' }, act: { do: 'open', to: { at: 'dashboards' } } };
    const several = path.length === 0 && pages.cfg.dashboards.length > 1;
    if (several && !this.layout.row) list.push(boards);
    const plan = this.layout.plan({ depth: path.length, count: list.length, page: this.page });
    this.pageCount = plan.pages;
    this.page = plan.page;
    const size = plan.content.length;
    const out = new Map();
    list.slice(this.page * size, (this.page + 1) * size).forEach((k, i) => out.set(plan.content[i], k));
    if (!list.length) out.set(plan.content[0], { id: 'nothing', face: { kind: 'label', text: 'No buttons yet' }, act: null });
    const nav = this.#nav(pages.title(path, this.dashboard));
    for (const [what, cell] of Object.entries(plan.at)) if (nav[what]) out.set(cell, nav[what]);
    if (several && plan.at.first !== undefined) out.set(plan.at.first, boards);
    return out;
  }

  /** The keys to move around, by their names in DeckLayout. */
  #nav(title) {
    const key = (id, text, act) => ({ id, face: { kind: 'nav', icon: id, text }, act });
    const where = `${this.page + 1} / ${this.pageCount}`;
    return {
      home: key('home', 'Home', { do: 'home' }),
      back: key('back', 'Back', { do: 'back' }),
      title: { id: 'title', face: { kind: 'label', text: title }, act: null },
      prev: key('prev', where, { do: 'page', by: -1 }),
      next: key('next', where, { do: 'page', by: 1 }),
      stop: { id: 'stop', face: { kind: 'stop' }, act: { do: 'stop' } },
    };
  }

  /**
   * A key was pressed. @param {number} cell @param {number} rev picture number the StreamDeck had @param {{user:string}} who
   * @returns {Promise<void>} a refusal is shown on the key, it does not throw
   */
  async press(cell, rev, { user }) {
    const key = this.keys.get(cell);
    if (!key || !key.act) return;
    const { act } = key;
    if (rev < key.rev) return;
    if (SWITCHING.has(act.do) && this.clock.now() - key.at < SETTLE_MS) return;
    this.notes.delete(key.id);
    try {
      await this.#run(act, key, user);
    } catch (e) {
      if (!(e instanceof RefusedError) && e.name !== 'NotFoundError') throw e;
      this.#note(key.id, e.extra && e.extra.code === 'override' ? ASK_TEXT : e.message, 'fail');
    }
  }

  async #run(act, key, user) {
    if (act.do === 'fire') this.engine.fire(act.id, { user, source: 'streamdeck' });
    else if (act.do === 'switch') await this.switcher.switch(act.device, act.req, { user, override: false });
    else if (act.do === 'stop') {
      const { stopped } = this.engine.stopAll({ user, source: 'streamdeck' });
      this.#note(key.id, stopped.length ? 'stopped' : 'nothing was running', null);
    }
    else if (act.do === 'note') this.#note(key.id, act.text, key.face.mark);
    else if (act.do === 'page') this.page = (this.page + act.by + this.pageCount) % this.pageCount;
    else this.#go(act);
  }

  #go(act) {
    this.page = 0;
    if (act.do === 'open') this.path = [...this.path, act.to];
    else if (act.do === 'back') this.path = this.path.slice(0, -1);
    else this.path = [];
    if (act.do === 'dashboard') this.dashboard = act.id;
  }

  #note(id, text, mark) {
    this.notes.set(id, { text, mark, until: this.clock.now() + NOTE_MS });
  }
}

module.exports = { DeckSession, SETTLE_MS, NOTE_MS };
