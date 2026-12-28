'use strict';
/* exported SettingsFold */

/**
 * The cards of the Settings tab start folded (user decision 2026-12-28): a click on the heading unfolds a card, and the
 * browser remembers it, like the groups of the dashboard. Buttons in a heading keep working while the card is folded.
 */
class SettingsFold {
  constructor(root) {
    for (const card of root.querySelectorAll(':scope > .card')) this.#wire(card);
  }

  #wire(card) {
    const head = card.querySelector(':scope > h2');
    const key = `ssa.settings.${head.dataset.helpAt}`;
    const chev = el('button', { type: 'button', className: 'cfold', title: 'Show or hide this card' }, el('span', { className: 'chev' }));
    const set = (folded) => {
      card.classList.toggle('folded', folded);
      chev.setAttribute('aria-expanded', String(!folded));
    };
    chev.setAttribute('aria-label', `Show or hide ${head.firstChild.textContent.trim()}`);
    head.prepend(chev);
    set(localStorage.getItem(key) !== 'open');
    head.addEventListener('click', (e) => {
      const hit = e.target.closest('button, a, select, input, .hpop');
      if (hit && hit !== chev) return;
      const folded = !card.classList.contains('folded');
      set(folded);
      localStorage.setItem(key, folded ? 'folded' : 'open');
    });
  }
}
