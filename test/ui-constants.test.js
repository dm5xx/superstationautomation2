'use strict';
// Phase 15: lists the browser keeps its own copy of (with texts and examples) must name the same keys as the server.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { WEBHOOK_EVENTS } = require('../src/core/model/ConfigValidator');

const js = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', 'js', f), 'utf8');
const block = (text, name) => {
  const start = text.indexOf(`const ${name} = [`);
  assert.ok(start >= 0, `${name} not found`);
  return text.slice(start, text.indexOf('];', start));
};

test('UI webhook events match the server list', () => {
  const events = [...block(js('notify.js'), 'WEBHOOK_EVENTS').matchAll(/\['([a-z-]+)', '/g)].map((m) => m[1]);
  assert.deepStrictEqual(events, WEBHOOK_EVENTS);
});

test('the editor offers every icon a StreamDeck key can have', () => {
  const offered = [...block(js('editor.js'), 'DECK_ICONS').matchAll(/\['([a-z]*)', '/g)].map((m) => m[1]);
  assert.deepStrictEqual(offered, ['', 'none', ...require('../src/core/shared/DeckArt').ICONS]);
});
