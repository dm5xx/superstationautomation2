'use strict';

/** Opens a tab like a user: mouse into the header (it unfolds), click, mouse out again (it folds). */
async function openTab(page, tab) {
  await page.hover('header h1');
  await page.click(`#tabs button[data-tab="${tab}"]`);
  await page.mouse.move(1, 700);
  await page.waitForFunction(() => !document.querySelector('header').classList.contains('open'));
}

module.exports = { openTab };
