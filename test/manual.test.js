'use strict';
// Living manual (practices/node-web-app.md, phase 14): every tab of the app has a chapter, every chapter is listed in
// README.md and shows real pictures, every picture is made by `npm run manual` (web-tests/manual.spec.js) and shown
// somewhere, every link between chapters hits an existing chapter and heading, every help text links into the manual.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const ManualLinks = require('../src/core/shared/ManualLinks');
const Help = require('../public/js/help');
const films = require('../tools/film/scenes');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(ROOT, 'docs', 'manual');
const read = (f) => fs.readFileSync(path.join(DIR, f), 'utf8');
const chapters = () => fs.readdirSync(DIR).filter((f) => f.endsWith('.md') && f !== 'README.md');

/** The chapter that explains each tab of the app (index.html #tabs). A new tab needs an entry and a chapter. */
const TAB_CHAPTER = {
  overview: 'overview.md', dashboard: 'chains.md', devices: 'devices.md', snapshots: 'snapshots.md', flex: 'flex.md', listener: 'listener.md',
  settings: 'settings.md', log: 'settings.md', help: 'wizards.md',
};

/** Heading anchors of a chapter, the same way the Help tab and GitHub make them. */
function anchorsOf(file) {
  const heads = read(file).replace(/```[\s\S]*?```/g, '').split(/\r?\n/).filter((l) => /^#{1,6} /.test(l)).map((l) => l.replace(/^#+ /, ''));
  return new Set(ManualLinks.anchors(heads));
}

test('manual: chapters linked from README in its numbered list, every image exists, is used and is generated', () => {
  const readme = read('README.md');
  for (const c of chapters()) assert.match(readme, new RegExp(`^\\d+\\. \\[[^\\]]+\\]\\(${c.replace('.', '\\.')}\\)`, 'm'), `README.md lists ${c}`);
  const spec = fs.readFileSync(path.join(ROOT, 'web-tests', 'manual.spec.js'), 'utf8');
  const used = new Set();
  for (const c of chapters()) {
    const images = [...read(c).matchAll(/!\[[^\]]+\]\((img\/[^)]+)\)/g)].map((m) => m[1]);
    assert.ok(images.length >= 1, `${c} shows at least one picture`);
    for (const img of images) {
      assert.ok(fs.existsSync(path.join(DIR, img)), `${c}: ${img} exists (npm run manual)`);
      used.add(img);
    }
  }
  const images = fs.readdirSync(path.join(DIR, 'img')).map((f) => `img/${f}`);
  assert.deepStrictEqual(images.filter((i) => !used.has(i)), [], 'every image is shown in a chapter');
  const name = (i) => path.basename(i, '.png');
  assert.deepStrictEqual(images.filter((i) => !spec.includes(`'${name(i)}'`) && !spec.includes(`'${name(i)}.png'`)), [],
    'every image is made by web-tests/manual.spec.js, never by hand');
});

test('manual: every tab of the app has its chapter', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const nav = html.slice(html.indexOf('<nav id="tabs">'), html.indexOf('</nav>', html.indexOf('<nav id="tabs">')));
  const tabs = [...nav.matchAll(/data-tab="([\w-]+)"/g)].map((m) => m[1]);
  assert.ok(tabs.length >= 8);
  for (const t of tabs) {
    assert.ok(TAB_CHAPTER[t], `tab "${t}" has no chapter in TAB_CHAPTER (write one in docs/manual)`);
    assert.ok(chapters().includes(TAB_CHAPTER[t]), `chapter ${TAB_CHAPTER[t]} of tab "${t}" exists`);
  }
});

test('manual: links between chapters hit an existing chapter and heading', () => {
  for (const c of [...chapters(), 'README.md']) {
    for (const m of read(c).matchAll(/(?<!!)\[[^\]]+\]\(([^)\s]+)\)/g)) {
      const href = m[1];
      if (/^[a-z]+:/i.test(href) || href.startsWith('img/') || href.startsWith('../')) continue;
      const [file, anchor] = href.split('#');
      const target = file || c;
      assert.ok(fs.existsSync(path.join(DIR, target)), `${c}: link ${href} -> missing chapter`);
      if (anchor) assert.ok(anchorsOf(target).has(anchor), `${c}: link ${href} -> no heading #${anchor} in ${target}`);
    }
  }
});

test('films: every film has both languages and first pictures, is in "All videos", in a chapter and behind a ? icon', () => {
  const names = Object.keys(films);
  assert.ok(names.length >= 20);
  const files = names.flatMap((n) => ManualLinks.VIDEO_LANGS.flatMap((l) => [`${n}.${l}.jpg`, `${n}.${l}.webm`])).sort();
  assert.deepStrictEqual(fs.readdirSync(path.join(DIR, 'video')).sort(), files, 'docs/manual/video holds exactly the films of tools/film/scenes (npm run films)');
  for (const f of files.filter((x) => x.endsWith('.webm'))) {
    assert.strictEqual(fs.readFileSync(path.join(DIR, 'video', f)).readUInt32BE(0), 0x1a45dfa3, `${f} is a WebM file`);
  }
  const linked = (c) => [...read(c).matchAll(/^\[Video: [^\]]+\]\(([^)]+)\)\r?$/gm)].map((m) => ManualLinks.resolve(m[1], c).video);
  assert.deepStrictEqual(linked('videos.md').sort(), [...names].sort(), 'videos.md lists every film once');
  const elsewhere = new Set(chapters().filter((c) => c !== 'videos.md').flatMap(linked));
  assert.deepStrictEqual(names.filter((n) => !elsewhere.has(n)), [], 'every film is in the chapter of its topic');
  for (const [k, h] of Object.entries(Help.TEXTS)) assert.ok(!h.video || names.includes(h.video), `help text "${k}": film ${h.video} exists`);
});

test('films: every step has a German and an English caption', () => {
  for (const [name, f] of Object.entries(films)) {
    assert.ok(f.steps.length >= 4, name);
    for (const [de, en] of f.steps) assert.ok(de && en && de.length <= 80 && en.length <= 80, `${name}: "${de}" / "${en}"`);
  }
});

test('manual: every help text links into the manual', () => {
  for (const [k, h] of Object.entries(Help.TEXTS)) assert.ok(h.manual, `help text "${k}" has no manual link`);
});

test('ManualLinks: anchors like GitHub, hashes of the Help tab, link targets', () => {
  assert.strictEqual(ManualLinks.slug('2. Demo setup or empty start?'), '2-demo-setup-or-empty-start');
  assert.strictEqual(ManualLinks.slug('The interlock: no TX while switching'), 'the-interlock-no-tx-while-switching');
  assert.deepStrictEqual(ManualLinks.anchors(['Save', 'Load', 'Save', 'Save']), ['save', 'load', 'save-1', 'save-2']);
  assert.strictEqual(ManualLinks.hashOf('listener.md', 'the-radios'), '#help/listener.md#the-radios');
  assert.strictEqual(ManualLinks.hashOf(''), '#help/README.md');
  assert.deepStrictEqual(ManualLinks.parseHash('#help/listener.md#the-radios'), { chapter: 'listener.md', anchor: 'the-radios' });
  assert.deepStrictEqual(ManualLinks.parseHash('#help'), { chapter: 'README.md', anchor: '' });
  assert.deepStrictEqual(ManualLinks.parseHash('#help/../../package.json'), { chapter: 'README.md', anchor: '' });
  assert.deepStrictEqual(ManualLinks.parseHash('#help/x.md#%3Cb%3E'), { chapter: 'x.md', anchor: 'b' });
  assert.deepStrictEqual(ManualLinks.parseHash('#help/x.md#a%E0b'), { chapter: 'x.md', anchor: 'ae0b' });
  assert.strictEqual(ManualLinks.parseHash('#settings'), null);
  assert.strictEqual(ManualLinks.parseHash('#helpful'), null);
  const r = (h) => ManualLinks.resolve(h, 'chains.md');
  assert.deepStrictEqual(r('wizards.md#checks'), { href: '#help/wizards.md#checks', external: false });
  assert.deepStrictEqual(r('#watch-a-run'), { href: '#help/chains.md#watch-a-run', external: false });
  assert.deepStrictEqual(r('img/run-done.png'), { href: '/manual/img/run-done.png', external: false });
  assert.deepStrictEqual(r('video/flex.en.webm'), { href: '/manual/video/flex.en.webm', external: false, video: 'flex' });
  assert.strictEqual(r('video/../x.en.webm').video, undefined);
  assert.strictEqual(r('video/flex.fr.webm').video, undefined);
  assert.deepStrictEqual(ManualLinks.videoFiles('flex', 'de'), { src: '/manual/video/flex.de.webm', poster: '/manual/video/flex.de.jpg' });
  assert.strictEqual(ManualLinks.videoFiles('flex', 'fr').src, '/manual/video/flex.en.webm');
  assert.strictEqual(ManualLinks.videoHash('flex'), '#help/videos.md#video-flex');
  assert.deepStrictEqual(r('../INSTALL.md'), { href: 'https://github.com/dm5xx/superstationautomation2/blob/master/docs/INSTALL.md', external: true });
  assert.deepStrictEqual(r('https://example.org/a'), { href: 'https://example.org/a', external: true });
  assert.deepStrictEqual(r('mailto:a@b.c'), { href: 'mailto:a@b.c', external: true });
  assert.deepStrictEqual(r('javascript:alert(1)'), { href: null, external: false }); // shown as plain text
  assert.deepStrictEqual(r('data:text/html,x'), { href: null, external: false });
});
