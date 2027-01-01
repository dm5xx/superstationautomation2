'use strict';
/* exported SettingsFold, CardFold */

/**
 * A card that starts folded (user decisions 2026-12-28: Settings cards, runs on the dashboard): a click on the heading
 * unfolds it, and the browser remembers it under `key`, like the groups of the dashboard. Buttons in the heading keep
 * working while the card is folded.
 */
class CardFold {
  constructor(card, key, { open = false } = {}) {
    card.classList.add('foldable');
    const head = card.querySelector(':scope > h2');
    const chev = el('button', { type: 'button', className: 'cfold', title: 'Show or hide this card' }, el('span', { className: 'chev' }));
    const set = (folded) => {
      card.classList.toggle('folded', folded);
      chev.setAttribute('aria-expanded', String(!folded));
    };
    chev.setAttribute('aria-label', `Show or hide ${head.firstChild.textContent.trim()}`);
    head.prepend(chev);
    const stored = localStorage.getItem(key);
    set(stored === null ? !open : stored !== 'open');
    head.addEventListener('click', (e) => {
      const hit = e.target.closest('button, a, select, input, .hpop');
      if (hit && hit !== chev) return;
      const folded = !card.classList.contains('folded');
      set(folded);
      localStorage.setItem(key, folded ? 'folded' : 'open');
    });
  }
}

/** Every card of the Settings tab. */
class SettingsFold {
  constructor(root) {
    for (const card of root.querySelectorAll(':scope > .card')) new CardFold(card, `ssa.settings.${card.querySelector(':scope > h2').dataset.helpAt}`);
  }
}
