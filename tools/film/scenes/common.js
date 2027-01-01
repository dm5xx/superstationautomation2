'use strict';
// Selectors and signs the scenes share.
const RED = '#ff6b6b';
const GREEN = '#32cd32';
/** The admin of every film. */
const LOGIN = { name: 'admin', password: 'geheim123' };
const button = (id) => `#groups .bw[data-button="${id}"] .mbtn`;
const lit = (s, id) => s.page.locator(`#groups .bw.lit[data-button="${id}"]`).waitFor();
const dialog = (css = '') => `dialog[open] ${css}`.trim();
const sending = (s) => s.sign('Funkgerät sendet', 'Radio transmits', RED);
const silent = (s) => s.sign('Senden ist zu Ende', 'Transmission is over', GREEN);
/** The newest run; its card is always the first one. */
const RUN = '#runList details.run';

module.exports = { RED, GREEN, LOGIN, RUN, button, lit, dialog, sending, silent };
