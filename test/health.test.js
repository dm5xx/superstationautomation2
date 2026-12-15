'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Health } = require('../src/core/Health');

test('uptime comes from the injected clock', () => {
  let now = 1000;
  const h = new Health('x', '1.0.0', () => now);
  now = 4500;
  assert.deepStrictEqual(h.snapshot(), { name: 'x', version: '1.0.0', uptimeMs: 3500 });
});
