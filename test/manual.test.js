'use strict';
// Living manual (practices/node-web-app.md): every picture a chapter shows exists, no picture is unused, and the
// table of contents links every chapter. Pictures are made by `npm run manual`.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'docs', 'manual');

test('manual: chapters linked from README, every image exists and is used', () => {
  const chapters = fs.readdirSync(DIR).filter((f) => f.endsWith('.md') && f !== 'README.md');
  const readme = fs.readFileSync(path.join(DIR, 'README.md'), 'utf8');
  for (const c of chapters) assert.ok(readme.includes(`](${c})`), `README.md links ${c}`);
  const used = new Set();
  for (const c of chapters) {
    const text = fs.readFileSync(path.join(DIR, c), 'utf8');
    for (const m of text.matchAll(/!\[[^\]]+\]\((img\/[^)]+)\)/g)) {
      assert.ok(fs.existsSync(path.join(DIR, m[1])), `${c}: ${m[1]} exists (npm run manual)`);
      used.add(m[1]);
    }
  }
  const images = fs.readdirSync(path.join(DIR, 'img')).map((f) => `img/${f}`);
  assert.deepStrictEqual(images.filter((i) => !used.has(i)), [], 'every image is shown in a chapter');
  assert.ok(used.size >= 6);
});
