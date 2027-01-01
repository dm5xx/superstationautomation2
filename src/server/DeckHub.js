'use strict';
const { DeckPages } = require('../core/deck/DeckPages');
const { BoardNames } = require('../core/deck/BoardNames');
const { DeckSession } = require('../core/deck/DeckSession');
const { MAX_KEYS } = require('../core/deck/DeckLayout');
const DeckArt = require('../core/shared/DeckArt');
const { can } = require('../core/auth/Roles');
const { HttpError } = require('./Router');

const PATH = '/deck';
const MAX_DECKS = 20;
const MAX_MESSAGE_BYTES = 2048;
const MAX_QUEUED_BYTES = 1024 * 1024; // a StreamDeck that takes nothing is dropped, like a browser at /live
const DRAW_EVERY_MS = 100; // Elgato: a key may get at most 10 pictures in a second
const ALIVE_MS = 10000; // the plugin shows "not connected" when it hears nothing for 2.5 times as long
const ID = /^[A-Za-z0-9_-]{1,40}$/;

const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

/**
 * WebSocket /deck: StreamDecks (the plugin in src/streamdeck) and their picture in the browser. SSA² draws the keys, the
 * StreamDeck shows them and reports presses; new functions need no new plugin.
 * Messages (JSON) to SSA²: hello {columns, rows, cells?, dashboard?} (again when other keys belong to SSA²),
 * press {key, rev}. From SSA²: keys {rev, keys: {index: {svg, text, press}}} (changed keys only; text: the key in words,
 * press: a press does something), place {dashboard} (the plugin
 * remembers it), alive {} every 10 s.
 * Who may connect: a logged-in user with the rights to fire chains and to switch banks, or, without a login, a program in
 * the local network (like /execute, user decision 2027-01-01).
 */
class DeckHub {
  /**
   * @param {{httpServer:import('./HttpServer').HttpServer, sockets:import('./WebSockets').WebSockets, access:object, config:object, devices:object, guard:object,
   *          engine:object, switcher:object, buttonStates:object, clock:import('../core/ports').IClock, log?:(m:string)=>void}} deps
   */
  constructor({ httpServer, sockets, access, config, devices, guard, engine, switcher, buttonStates, clock, log = () => {} }) {
    Object.assign(this, { http: httpServer, access, config, devices, guard, engine, switcher, buttonStates, clock, log });
    this.decks = new Map(); // ws -> {who, session, sent: Map(cell -> svg), rev, dashboard}
    sockets.add(PATH, { maxPayload: MAX_MESSAGE_BYTES, admit: (req) => this.#admit(req), open: (ws, who) => this.#open(ws, who) });
    const later = () => this.#later();
    this.names = new BoardNames({ devices, clock, onChange: later });
    devices.on('device', (info) => { if (this.decks.size) this.names.learn(info); later(); });
    devices.on('removed', (id) => { this.names.forget(id); later(); });
    guard.on('change', later);
    engine.on('run', later);
    buttonStates.on('change', later);
    this.unsubscribe = config.onChange(later);
    this.alive = setInterval(() => this.#beat(), ALIVE_MS);
  }

  #admit(req) {
    if (this.decks.size >= MAX_DECKS) throw new HttpError(503, 'too many StreamDecks');
    const { sid, user } = this.http.userOf(req);
    if (user) {
      if (!can(user.role, 'chain.fire') || !can(user.role, 'bank.switch')) throw new HttpError(403, 'not allowed for your role');
      return { sid, name: user.name };
    }
    // the plugin sends no Origin: with one it is a web page, maybe a foreign one under a name pointed at this address
    if (req.headers.origin !== undefined) throw new HttpError(401, 'login required');
    const { ip, portalUser } = this.http.callerOf(req);
    if (portalUser !== null) throw new HttpError(401, 'login required');
    this.access.check({ ip, headers: req.headers, what: 'The StreamDeck connection' });
    return { sid: null, name: `StreamDeck ${ip.replace(/^::ffff:/, '')}` };
  }

  #open(ws, who) {
    const deck = { who, session: null, sent: new Map(), rev: 0, dashboard: null, heard: true };
    this.decks.set(ws, deck);
    ws.on('close', () => this.decks.delete(ws));
    ws.on('pong', () => { deck.heard = true; });
    ws.on('message', (data) => {
      deck.heard = true;
      this.#message(ws, deck, data).catch((e) => this.log(`streamdeck: ${e.stack || e}`));
    });
  }

  async #message(ws, deck, data) {
    let m;
    try {
      m = JSON.parse(data.toString());
    } catch {
      m = null;
    }
    if (m && m.type === 'hello' && DeckHub.#validSize(m)) {
      const hello = { columns: m.columns, rows: m.rows, cells: m.cells, dashboard: ID.test(m.dashboard || '') ? m.dashboard : null };
      if (deck.session) deck.session.resize(hello);
      else deck.session = new DeckSession(hello, this);
      deck.sent.clear(); // the StreamDeck forgets its pictures when it changes the page
      for (const info of this.devices.list()) this.names.learn(info);
      this.#draw(ws, deck);
    } else if (m && m.type === 'press' && deck.session && isInt(m.key, 0, MAX_KEYS - 1) && isInt(m.rev, 0, Number.MAX_SAFE_INTEGER)) {
      if (deck.who.sid && !this.http.sessions.touch(deck.who.sid)) {
        ws.close(4001, 'logged out');
        return;
      }
      const done = deck.session.press(m.key, m.rev, { user: deck.who.name });
      this.#draw(ws, deck); // the next page at once, not with the next state
      await done;
      this.#draw(ws, deck);
    } else ws.close(1008, 'unknown message');
  }

  static #validSize(m) {
    return isInt(m.columns, 1, 16) && isInt(m.rows, 1, 16) && m.columns * m.rows <= MAX_KEYS
      && (m.cells === undefined || (Array.isArray(m.cells) && m.cells.length <= MAX_KEYS && m.cells.every((c) => isInt(c, 0, MAX_KEYS - 1))));
  }

  #later() {
    if (this.timer || this.closed || !this.decks.size) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      for (const [ws, deck] of this.decks) {
        if (!deck.session) continue;
        try {
          this.#draw(ws, deck);
        } catch (e) { // nothing here may end SSA²
          this.log(`streamdeck: ${e.stack || e}`);
        }
      }
    }, DRAW_EVERY_MS);
  }

  #pages() {
    return new DeckPages({
      cfg: this.config.get(), buttons: this.buttonStates.state(), runs: this.engine.runs(), devices: this.devices,
      labels: (id) => this.names.of(id), tx: (id) => this.guard.state(id), refusal: (id) => this.switcher.refusal(id), now: this.clock.now(),
    });
  }

  #draw(ws, deck) {
    if (ws.readyState !== ws.OPEN) return;
    const { rev, faces, changesAt } = deck.session.render(this.#pages());
    const keys = {};
    for (const [cell, { face, press }] of faces) {
      const picture = DeckArt.draw(face);
      if (deck.sent.get(cell) === picture) continue;
      deck.sent.set(cell, picture);
      keys[cell] = { svg: picture, text: DeckArt.describe(face), press };
    }
    for (const cell of deck.sent.keys()) if (!faces.has(cell)) deck.sent.delete(cell);
    if (Object.keys(keys).length || rev !== deck.rev) this.#send(ws, { type: 'keys', rev, keys });
    deck.rev = rev;
    if (deck.session.dashboard !== deck.dashboard) {
      deck.dashboard = deck.session.dashboard;
      this.#send(ws, { type: 'place', dashboard: deck.dashboard });
    }
    this.#drawAgain(changesAt);
  }

  /** A mark such as "just done" ends without an event. */
  #drawAgain(at) {
    if (!Number.isFinite(at) || (this.again && this.againAt <= at)) return;
    clearTimeout(this.again);
    this.againAt = at;
    this.again = setTimeout(() => {
      this.again = null;
      this.#later();
    }, Math.max(0, at - this.clock.now()));
  }

  #beat() {
    for (const [ws, deck] of this.decks) {
      if (!deck.heard || (deck.who.sid && !this.http.sessions.touch(deck.who.sid, false))) { // a press is use, this is not
        ws.terminate();
        continue;
      }
      deck.heard = false;
      ws.ping();
      this.#send(ws, { type: 'alive' });
    }
  }

  #send(ws, message) {
    if (ws.readyState !== ws.OPEN) return;
    if (ws.bufferedAmount > MAX_QUEUED_BYTES) {
      this.log('streamdeck: takes no data, connection dropped');
      ws.terminate();
      return;
    }
    ws.send(JSON.stringify(message));
  }

  close() {
    this.closed = true;
    clearInterval(this.alive);
    clearTimeout(this.timer);
    clearTimeout(this.again);
    this.unsubscribe();
    for (const ws of this.decks.keys()) ws.terminate();
    this.decks.clear();
  }
}

module.exports = { DeckHub };
