'use strict';
// Plugin for the Elgato StreamDeck software (Node.js 24 of that software, no packages). It only carries: pictures from
// SSA² (WebSocket /deck, see src/server/DeckHub.js) to the keys and presses back. What a key shows and does is decided in
// SSA², so this file hardly ever has to change.
const fs = require('node:fs');
const path = require('node:path');

const ACTION = 'com.dm5xx.ssa2.key';
const RETRY_MS = 3000;
const SILENT_MS = 25000; // SSA² says "alive" every 10 s: after this time the line is dead, though nobody told us
const STALE_MS = 12000; // one "alive" is missing: a press now might arrive much later, so it is refused
const GATHER_MS = 100; // the keys of a page appear one after the other

const message = (lines) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96" width="144" height="144"><rect width="96" height="96" fill="#000000"/>${lines
  .map((t, i) => `<text x="48" y="${54 + (i - (lines.length - 1) / 2) * 22}" font-family="Arial" font-size="17" font-weight="bold" fill="#ffb347" text-anchor="middle">${t}</text>`).join('')}</svg>`)}`;
const BLANK = message([]);

/** The address as the socket of SSA² needs it; null when it is no address. */
function socketAddress(address) {
  try {
    const url = new URL('/deck', address);
    if (!/^https?:$/.test(url.protocol)) return null;
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    return url.href;
  } catch {
    return null;
  }
}

/** One StreamDeck: its keys that belong to SSA² and its line to SSA². */
class Deck {
  /** @param {{columns:number, rows:number}} size @param {{show:(context:string, image:string)=>void, alert:(context:string)=>void, place:(dashboard:string)=>void, Socket?:Function, times?:{stale:number, silent:number}}} out */
  constructor(size, { show, alert, place, Socket = WebSocket, times = { stale: STALE_MS, silent: SILENT_MS } }) {
    Object.assign(this, { size, show, alert, place, Socket, times });
    this.keys = new Map(); // index -> context
    this.address = null;
    this.dashboard = null;
    this.rev = 0;
    this.socket = null;
    this.drawn = new Set(); // indexes with a picture of SSA²; the others have no meaning yet
    this.heardAt = 0;
  }

  index({ column, row }) {
    return row * this.size.columns + column;
  }

  appear(coordinates, context) {
    this.keys.set(this.index(coordinates), context);
    this.drawn.delete(this.index(coordinates));
    this.#gather();
  }

  disappear(coordinates, context) {
    const i = this.index(coordinates);
    if (this.keys.get(i) === context) {
      this.keys.delete(i);
      this.drawn.delete(i);
    }
    this.#gather();
  }

  press(coordinates, context) {
    const key = this.index(coordinates);
    if (!this.drawn.has(key) || performance.now() - this.heardAt > this.times.stale) this.alert(context);
    else this.#send({ type: 'press', key, rev: this.rev });
  }

  /** Another address or a new start: the line is made again. */
  connect(address, dashboard) {
    if (address === this.address && this.socket) return;
    this.address = address;
    this.dashboard = dashboard;
    this.hangUp();
    this.#offline(); // the old pictures are not true any more
    this.#open();
  }

  hangUp() {
    clearTimeout(this.retry);
    clearTimeout(this.silence);
    const s = this.socket;
    this.socket = null;
    this.drawn.clear();
    if (s) s.close();
  }

  /** The StreamDeck was unplugged: nothing may open the line again. */
  close() {
    this.keys.clear();
    clearTimeout(this.gathering);
    this.hangUp();
  }

  #gather() {
    clearTimeout(this.gathering);
    this.gathering = setTimeout(() => {
      if (!this.keys.size) this.hangUp(); // another profile is shown: no line needed
      else if (!this.socket) this.#open();
      if (this.socket && this.socket.readyState === 1) this.#hello();
      else this.#offline();
    }, GATHER_MS);
  }

  #open() {
    clearTimeout(this.retry);
    const url = socketAddress(this.address);
    if (!url || !this.keys.size) {
      this.#offline();
      return;
    }
    const s = new this.Socket(url);
    this.socket = s;
    const mine = (fn) => (e) => { if (this.socket === s) fn(e); };
    this.#listen();
    s.addEventListener('open', mine(() => this.#hello()));
    s.addEventListener('message', mine((e) => this.#message(e.data)));
    s.addEventListener('error', () => {}); // "close" follows
    s.addEventListener('close', mine(() => this.#lost()));
  }

  #listen() {
    this.heardAt = performance.now();
    clearTimeout(this.silence);
    this.silence = setTimeout(() => this.#lost(), this.times.silent);
  }

  #lost() {
    this.hangUp();
    this.#offline();
    this.retry = setTimeout(() => this.#open(), RETRY_MS);
  }

  /** Old pictures would be a lie: say that SSA² cannot be reached. */
  #offline() {
    const [first] = [...this.keys.keys()].sort((a, b) => a - b);
    for (const [i, context] of this.keys) this.show(context, i === first ? message(this.address ? ['SSA²', 'not', 'connected'] : ['SSA²:', 'address', 'missing']) : BLANK);
  }

  #hello() {
    this.#send({ type: 'hello', ...this.size, cells: [...this.keys.keys()], dashboard: this.dashboard || undefined });
  }

  #send(m) {
    if (this.socket && this.socket.readyState === 1) this.socket.send(JSON.stringify(m));
  }

  #message(text) {
    this.#listen();
    const m = JSON.parse(text);
    if (m.type === 'keys') {
      this.rev = m.rev;
      for (const [i, { svg }] of Object.entries(m.keys)) {
        const context = this.keys.get(Number(i));
        if (!context) continue;
        this.drawn.add(Number(i));
        this.show(context, `data:image/svg+xml,${encodeURIComponent(svg)}`);
      }
    } else if (m.type === 'place') {
      this.dashboard = m.dashboard;
      this.place(m.dashboard);
    }
  }
}

/** The line to the Elgato software: its events and the settings of the plugin. */
class Plugin {
  /** @param {{port:string, uuid:string, event:string, info:object, own:{address:string, dashboard:string|null, madeAt:number}|null, Socket?:Function, exit?:Function, times?:object}} start own: ssa2.json of the package */
  constructor({ port, uuid, event, info, own, Socket = WebSocket, exit = () => process.exit(0), times }) {
    Object.assign(this, { uuid, own, Socket, times });
    this.decks = new Map();
    this.settings = null;
    for (const d of info.devices || []) this.#device(d.id, d.size);
    this.host = new Socket(`ws://127.0.0.1:${port}`);
    this.host.addEventListener('open', () => {
      this.#send({ event, uuid });
      this.#send({ event: 'getGlobalSettings', context: uuid });
    });
    this.host.addEventListener('message', (e) => this.#event(JSON.parse(e.data)));
    this.host.addEventListener('close', () => exit());
  }

  #device(id, size) {
    if (!size || this.decks.has(id)) return;
    this.decks.set(id, new Deck(size, {
      Socket: this.Socket, times: this.times,
      show: (context, image) => this.#send({ event: 'setImage', context, payload: { image, target: 0 } }),
      alert: (context) => this.#send({ event: 'showAlert', context }),
      place: (dashboard) => this.#remember(id, dashboard),
    }));
    if (this.settings) this.#connect();
  }

  #event(e) {
    const deck = this.decks.get(e.device);
    if (e.event === 'didReceiveGlobalSettings') this.#settings(e.payload.settings || {});
    else if (e.event === 'deviceDidConnect') this.#device(e.device, e.deviceInfo.size);
    else if (e.event === 'deviceDidDisconnect' && deck) {
      deck.close();
      this.decks.delete(e.device);
    } else if (e.event === 'systemDidWakeUp') {
      for (const d of this.decks.values()) d.hangUp();
      this.#connect();
    } else if (deck && e.action === ACTION && e.payload.coordinates) {
      if (e.event === 'willAppear') deck.appear(e.payload.coordinates, e.context);
      else if (e.event === 'willDisappear') deck.disappear(e.payload.coordinates, e.context);
      else if (e.event === 'keyDown') deck.press(e.payload.coordinates, e.context);
    }
  }

  /** Every download brings its address once; an address typed in later stays until the next download. */
  #settings(stored) {
    const fresh = this.own && this.own.madeAt !== stored.taken;
    this.settings = fresh ? { address: this.own.address, dashboard: this.own.dashboard, taken: this.own.madeAt, dashboards: {} } : { dashboards: {}, ...stored };
    if (fresh) this.#save();
    this.#connect();
  }

  #connect() {
    const { address, dashboard, dashboards } = this.settings;
    for (const [id, deck] of this.decks) deck.connect(address || null, dashboards[id] || dashboard || null);
  }

  #remember(device, dashboard) {
    if (this.settings.dashboards[device] === dashboard) return;
    this.settings.dashboards[device] = dashboard;
    this.#save();
  }

  #save() {
    this.#send({ event: 'setGlobalSettings', context: this.uuid, payload: this.settings });
  }

  #send(m) {
    if (this.host.readyState === 1) this.host.send(JSON.stringify(m));
  }
}

/** "-port 1 -pluginUUID x -registerEvent y -info {...}" -> start values. */
function startValues(args) {
  const of = (name) => args[args.indexOf(name) + 1];
  let own = null;
  try {
    own = JSON.parse(fs.readFileSync(path.join(__dirname, 'ssa2.json'), 'utf8'));
  } catch { /* not made by SSA²: the address is typed in */ }
  return { port: of('-port'), uuid: of('-pluginUUID'), event: of('-registerEvent'), info: JSON.parse(of('-info')), own };
}

if (process.argv.includes('-port')) new Plugin(startValues(process.argv)); // eslint-disable-line no-new

module.exports = { Plugin, Deck, startValues, socketAddress };
