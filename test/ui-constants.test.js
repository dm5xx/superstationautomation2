'use strict';
// Phase 15: lists the browser keeps its own copy of (with texts and examples) must name the same keys as the server.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { TOKEN_RIGHTS } = require('../src/core/model/Migrations');
const { WEBHOOK_EVENTS } = require('../src/core/model/ConfigValidator');

const js = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', 'js', f), 'utf8');
const block = (text, name) => {
  const start = text.indexOf(`const ${name} = [`);
  assert.ok(start >= 0, `${name} not found`);
  return text.slice(start, text.indexOf('];', start));
};

test('UI token rights and webhook events match the server lists', () => {
  const rights = [...block(js('system.js'), 'TOKEN_RIGHTS').matchAll(/key: '([a-z-]+)'/g)].map((m) => m[1]);
  assert.deepStrictEqual(rights, [...TOKEN_RIGHTS]);
  const events = [...block(js('notify.js'), 'WEBHOOK_EVENTS').matchAll(/\['([a-z-]+)', '/g)].map((m) => m[1]);
  assert.deepStrictEqual(events, WEBHOOK_EVENTS);
});
