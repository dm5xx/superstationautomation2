'use strict';

const MIN_KEYS = 4; // fewer keys have no room for the way back
const ROW_FROM = 12; // from this size on the bottom row belongs to the navigation

/** Largest StreamDeck there is (+ XL 9 x 4 = 36 keys) with some room. */
const MAX_KEYS = 64;

/**
 * Where things go on a StreamDeck of any size. `cells`: the keys that belong to SSA² (index = row * columns + column); the
 * owner may keep other keys for other programs. STOP is always the last key, at every place: in an emergency nobody looks.
 * Large (bottom row completely ours, 12 keys or more): Home, Back, name of the place (6 columns or more), previous page,
 * next page, STOP. Small (Mini, Neo, +): only what is needed before STOP: Back further in, and "next page" when there is
 * more than one (after the last page comes the first one).
 */
class DeckLayout {
  /** @param {{columns:number, rows:number, cells?:number[]}} size */
  constructor({ columns, rows, cells = null }) {
    const all = columns * rows;
    this.cells = cells ? [...new Set(cells)].filter((c) => c < all).sort((a, b) => a - b) : Array.from({ length: all }, (_, i) => i);
    const bottom = Array.from({ length: columns }, (_, c) => (rows - 1) * columns + c);
    this.tooSmall = this.cells.length < MIN_KEYS;
    this.row = columns >= 5 && this.cells.length >= ROW_FROM && bottom.every((c) => this.cells.includes(c)) ? bottom : null;
  }

  /**
   * Plan of a place. @param {{depth:number, count:number, page:number}} place depth 0 = the first place; count = number of keys
   * @returns {{content:number[], pages:number, page:number, at:{first?:number, home?:number, back?:number, title?:number,
   *   prev?:number, next?:number, stop:number}}} cells; only keys that are in use; `first`: free on the first place (large ones)
   */
  plan({ depth, count, page }) {
    return this.row ? this.#large(depth, count, page) : this.#small(depth, count, page);
  }

  #large(depth, count, wanted) {
    const content = this.cells.filter((c) => !this.row.includes(c));
    const pages = Math.max(1, Math.ceil(count / content.length));
    const page = Math.min(wanted, pages - 1);
    const n = this.row.length;
    const at = { stop: this.row[n - 1], [depth ? 'home' : 'first']: this.row[0] };
    if (depth > 1) at.back = this.row[1];
    if (n > 5) at.title = this.row[2];
    if (page > 0) at.prev = this.row[n - 3];
    if (page < pages - 1) at.next = this.row[n - 2];
    return { content, pages, page, at };
  }

  #small(depth, count, wanted) {
    const free = [...this.cells];
    const at = { stop: free.pop() };
    if (depth) at.back = free.pop();
    if (count > free.length) at.next = free.pop();
    const pages = Math.max(1, Math.ceil(count / free.length));
    return { content: free, pages, page: Math.min(wanted, pages - 1), at };
  }
}

module.exports = { DeckLayout, MIN_KEYS, MAX_KEYS };
