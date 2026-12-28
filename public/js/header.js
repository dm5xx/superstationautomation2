'use strict';
/* exported HeaderMenu */

/**
 * The page header folds to one low row (small logo + badges) while the mouse is outside; inside it unfolds with the
 * tabs (user decision 2026-12-28). Devices without a mouse always see the whole header.
 * - Unfolding never moves the page: the extra height lies over the content, so no relay button slips under the pointer.
 * - Resting on a button of the badge row (STOP, user, Log out) does not unfold: it would move away from the pointer.
 * - The keyboard unfolds it too (the folded tabs stay in the tab order).
 */
class HeaderMenu {
  static OPEN_MS = 200; // crossing the header on the way elsewhere does not unfold it
  static CLOSE_MS = 300;

  constructor(header) {
    this.header = header;
    this.timer = null;
    this.next = null; // the state the timer will set
    const mouse = window.matchMedia('(hover:hover) and (pointer:fine)');
    const mode = () => {
      this.#set(false);
      header.classList.toggle('auto', mouse.matches);
    };
    mouse.addEventListener('change', mode);
    mode();
    header.addEventListener('pointerover', (e) => {
      if (e.pointerType === 'touch') return;
      if (this.open) this.#cancel();
      else if (e.target.closest('.badges button, .badges a')) this.#cancel();
      else this.#later(true, HeaderMenu.OPEN_MS);
    });
    header.addEventListener('pointerleave', (e) => {
      if (e.pointerType !== 'touch') this.#later(false, HeaderMenu.CLOSE_MS);
    });
    // a finger on a computer that also has a mouse: tap to unfold, tap elsewhere to fold
    document.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'touch') return;
      if (!header.contains(e.target)) this.#set(false);
      else if (!e.target.closest('.badges button, .badges a')) this.#set(true);
    });
    header.addEventListener('focusin', (e) => {
      if (e.target.matches(':focus-visible')) this.#set(true);
    });
    header.addEventListener('focusout', (e) => {
      if (!header.contains(e.relatedTarget) && !header.matches(':hover')) this.#later(false, HeaderMenu.CLOSE_MS);
    });
  }

  get open() {
    return this.header.classList.contains('open');
  }

  #cancel() {
    clearTimeout(this.timer);
    this.timer = null;
    this.next = null;
  }

  #later(open, ms) {
    if (this.timer && this.next === open) return;
    this.#cancel();
    if (this.open === open) return;
    this.next = open;
    this.timer = setTimeout(() => this.#set(open), ms);
  }

  #set(open) {
    this.#cancel();
    const h = this.header;
    if (this.open === open) return;
    const folded = h.offsetHeight;
    h.classList.toggle('open', open);
    h.style.marginBottom = open ? `${Math.min(0, folded - h.offsetHeight)}px` : '';
  }
}
