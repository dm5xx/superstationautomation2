'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Help = require('../public/js/help');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const jsFiles = fs.readdirSync(path.join(ROOT, 'public', 'js')).filter((f) => f.endsWith('.js') && f !== 'help.js');

/** Help keys the UI asks for: data-help-at="k", Help.icon('k'), help: 'k' (wizard steps), field(..., 'a.b'). */
function usedKeys() {
  const used = new Set();
  const add = (re, text) => { for (const m of text.matchAll(re)) used.add(m[1]); };
  add(/data-help-at="([\w.]+)"/g, read('public/index.html'));
  for (const f of jsFiles) {
    const t = read(`public/js/${f}`);
    add(/Help\.icon\('([\w.]+)'\)/g, t);
    add(/\bhelp: '([\w.]+)'/g, t);
    add(/, '([a-z]+(?:\.[A-Za-z]+)+)'\)/g, t); // field(label, input, 'device.host')
  }
  return used;
}

// GitHub heading anchors for plain ASCII headings: lower case, punctuation dropped, spaces -> "-"
const slug = (h) => h.trim().toLowerCase().replace(/[^a-z0-9 -]/g, '').replace(/ /g, '-');

test('every help key used in the UI has a text, and every text is used', () => {
  const used = usedKeys();
  for (const k of used) assert.ok(Help.TEXTS[k], `help text "${k}" is used but missing in public/js/help.js`);
  for (const k of Object.keys(Help.TEXTS)) assert.ok(used.has(k), `help text "${k}" is never shown`);
  assert.ok(used.size >= 40, `only ${used.size} help keys found`);
});

test('help texts: English sentences, a title, manual links to existing chapters and headings', () => {
  for (const [k, h] of Object.entries(Help.TEXTS)) {
    assert.ok(h.title && h.text.length, k);
    for (const p of h.text) assert.match(p, /^[A-Z"'A-Za-z0-9].*[.)]$/s, `${k}: one paragraph per sentence block, ends with a full stop`);
    assert.doesNotMatch(h.text.join(' '), /[äöüß]/i, `${k}: English only`);
    if (h.manual === null) continue;
    const [file, anchor] = h.manual.split('#');
    const md = path.join(ROOT, 'docs', 'manual', file);
    assert.ok(fs.existsSync(md), `${k}: manual chapter ${file} missing`);
    if (anchor) {
      const heads = fs.readFileSync(md, 'utf8').split(/\r?\n/).filter((l) => /^#{1,4} /.test(l)).map((l) => l.replace(/^#+ /, ''));
      const hit = heads.find((x) => slug(x) === anchor);
      assert.ok(hit, `${k}: no heading for #${anchor} in ${file}`);
      assert.match(hit, /^[\x20-\x7e]+$/, `${k}: heading "${hit}" has non-ASCII characters (GitHub anchor unsure)`);
    }
  }
  assert.ok(Help.MANUAL_URL.startsWith('https://github.com/dm5xx/superstationautomation2/'));
});
