'use strict';

const AGAIN_MS = 30000;

/**
 * The names stored in the boards (titles, relays, virtual buttons, BCD codes), for the keys of a StreamDeck. They are read
 * after every new connection to a board; a board that gave none is asked again later.
 */
class BoardNames {
  /** @param {{devices:{labels:(id:string)=>Promise<object|null>}, clock:import('../ports').IClock, onChange:()=>void}} deps */
  constructor({ devices, clock, onChange }) {
    Object.assign(this, { devices, clock, onChange });
    this.boards = new Map(); // device id -> {labels (null = none known), fresh, askedAt}
  }

  /** News from a device: reads its names when they are not known since it connected. */
  learn({ id, online }) {
    const n = this.boards.get(id) || { labels: null, fresh: false, askedAt: -Infinity };
    this.boards.set(id, n);
    if (!online) n.fresh = false;
    const now = this.clock.now();
    if (!online || n.fresh || now - n.askedAt < AGAIN_MS) return;
    n.askedAt = now;
    this.devices.labels(id).then((labels) => {
      if (!labels) return;
      Object.assign(n, { labels, fresh: true });
      this.onChange();
    }).catch(() => {});
  }

  /** @returns {object|null} see BankLabels */
  of(id) {
    const n = this.boards.get(id);
    return n ? n.labels : null;
  }

  forget(id) {
    this.boards.delete(id);
  }
}

module.exports = { BoardNames };
