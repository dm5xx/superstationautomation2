/* Shared by tests (require) and the browser UI (served as /shared/ManualLinks.js, sets window.ManualLinks):
 * heading anchors and link targets of the user manual (docs/manual) shown in the Help tab. No I/O. */
(function factory(root, make) {
  if (typeof module === 'object' && module.exports) module.exports = make();
  else root.ManualLinks = make();
}(typeof self !== 'undefined' ? self : this, () => {
  'use strict';

  /** Manual files are served under this URL path (HttpServer sharedDirs). */
  const BASE = '/manual/';
  /** Files outside docs/manual (e.g. ../INSTALL.md) open on GitHub. */
  const REPO_DOCS = 'https://github.com/dm5xx/superstationautomation2/blob/master/docs/manual/';
  const CHAPTER = /^[a-z0-9-]+\.md$/;
  /** A film: video/<name>.<language>.webm, its first picture beside it as .jpg. Subtitles are part of the film. */
  const VIDEO = /^video\/([a-z0-9-]+)\.(?:de|en)\.webm$/;
  const VIDEO_LANGS = ['de', 'en'];

  /** GitHub heading anchor: lower case, punctuation dropped, spaces -> "-" (ASCII headings only). */
  function slug(text) {
    return String(text).trim().toLowerCase().replace(/[^a-z0-9 _-]/g, '').replace(/ /g, '-');
  }

  /** Unique anchors for a list of heading texts, like GitHub: the second "Save" becomes "save-1". */
  function anchors(headings) {
    const seen = new Map();
    return headings.map((h) => {
      const s = slug(h);
      const n = seen.get(s) || 0;
      seen.set(s, n + 1);
      return n ? `${s}-${n}` : s;
    });
  }

  /** Location hash of a chapter (and heading) in the Help tab, e.g. "#help/wizards.md#devices". */
  function hashOf(chapter, anchor = '') {
    return `#help/${chapter || 'README.md'}${anchor ? `#${anchor}` : ''}`;
  }

  /** Parses a location hash: "#help/wizards.md#devices" -> {chapter, anchor}; null when it is not the Help tab. */
  function parseHash(hash) {
    const h = String(hash).replace(/^#/, '');
    if (h !== 'help' && !h.startsWith('help/')) return null;
    const rest = h.slice(5);
    const cut = rest.indexOf('#');
    const chapter = cut < 0 ? rest : rest.slice(0, cut);
    let anchor = cut < 0 ? '' : rest.slice(cut + 1);
    try { anchor = decodeURIComponent(anchor); } catch { /* malformed %-escape: use it as it is */ }
    return { chapter: CHAPTER.test(chapter) ? chapter : 'README.md', anchor: slug(anchor) };
  }

  /**
   * Where a link or image of `chapter` points to in the app: {href, external}. Chapters and their headings stay in
   * the Help tab, images load from /manual/, everything else (http, ../INSTALL.md) opens in a new window.
   * A link to a film also gives its name as `video`: the Help tab shows a player instead of the link.
   * Other schemes (javascript:, data:, ...) give href null: shown as plain text.
   */
  function resolve(href, chapter) {
    const h = String(href || '');
    if (/^[a-z][a-z0-9+.-]*:/i.test(h)) return /^(https?|mailto):/i.test(h) ? { href: h, external: true } : { href: null, external: false };
    if (h.startsWith('#')) return { href: hashOf(chapter, slug(h.slice(1))), external: false };
    const [file, anchor = ''] = h.split('#');
    if (CHAPTER.test(file)) return { href: hashOf(file, slug(anchor)), external: false };
    if (/^img\/[\w.-]+$/.test(file)) return { href: BASE + file, external: false };
    const film = VIDEO.exec(file);
    if (film) return { href: BASE + file, external: false, video: film[1] };
    return { href: new URL(h, REPO_DOCS).href, external: true };
  }

  /** Files of a film in one language: {src, poster}. */
  function videoFiles(name, lang) {
    const base = `${BASE}video/${name}.${VIDEO_LANGS.includes(lang) ? lang : 'en'}`;
    return { src: `${base}.webm`, poster: `${base}.jpg` };
  }

  /** Place of a film in the Help tab (the chapter with all films); the tab plays a film that is opened this way. */
  const videoHash = (name) => hashOf('videos.md', `video-${name}`);

  return { BASE, REPO_DOCS, VIDEO_LANGS, slug, anchors, hashOf, parseHash, resolve, videoFiles, videoHash };
}));
