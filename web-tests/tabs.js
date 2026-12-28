'use strict';

/** Opens a tab like a user: mouse into the header (it unfolds), click, mouse out again (it folds). The cards of the
 * Settings tab start folded; `unfold` opens them all. */
async function openTab(page, tab, { unfold = true } = {}) {
  await page.hover('header h1');
  await page.click(`#tabs button[data-tab="${tab}"]`);
  await page.mouse.move(1, 700);
  await page.waitForFunction(() => !document.querySelector('header').classList.contains('open'));
  if (tab === 'settings' && unfold) await page.evaluate(() => document.querySelectorAll('.card.folded > h2 > .cfold').forEach((b) => b.click()));
}

/** The runs card of the dashboard starts folded: open it for every page of this browser context. */
const runsOpen = (page) => page.addInitScript(() => localStorage.setItem('ssa-runs', 'open'));

module.exports = { openTab, runsOpen };
