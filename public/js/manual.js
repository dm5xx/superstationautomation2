'use strict';
// Help tab (phase 14, user decisions 2026-12-16): the user manual docs/manual, served under /manual/, rendered in
// the app with marked (offline). Chapter list from README.md on the left, the chapter on the right. Links between
// chapters and to headings stay in the tab (location hash "#help/<chapter>#<heading>", ManualLinks). A link to a film
// that stands alone in a paragraph becomes a player (user decisions 2027-01-01: subtitles German / English, shipped with SSA²).

const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Players of the films: one language for all of them, remembered by the browser; first choice = language of the browser. */
const ManualFilms = {
  KEY: 'ssa.videoLang',
  NAMES: { de: 'Deutsch', en: 'English' },

  lang() {
    const own = localStorage.getItem(ManualFilms.KEY) || (navigator.language || '').slice(0, 2);
    return ManualLinks.VIDEO_LANGS.includes(own) ? own : 'en';
  },

  html(name, title) {
    const f = ManualLinks.videoFiles(name, ManualFilms.lang());
    const buttons = ManualLinks.VIDEO_LANGS.map((l) => `<button type="button" class="x mini" data-lang="${l}" aria-pressed="${l === ManualFilms.lang()}">${ManualFilms.NAMES[l]}</button>`);
    return `<figure class="vid" id="man-video-${escHtml(name)}" data-video="${escHtml(name)}"><video controls muted playsinline preload="none" poster="${escHtml(f.poster)}" src="${escHtml(f.src)}" aria-label="${escHtml(title)}"></video>`
      + `<figcaption><span>${escHtml(title)}</span><span class="vlang" role="group" aria-label="Language of the subtitles">${buttons.join('')}</span></figcaption></figure>\n`;
  },

  /** Language buttons, one film at a time, and a word when the browser cannot play it. */
  wire(box) {
    box.addEventListener('click', (e) => {
      const b = e.target.closest('.vlang button');
      if (b) ManualFilms.choose(box, b.dataset.lang, b.closest('.vid'));
    });
    box.addEventListener('play', (e) => box.querySelectorAll('.vid video').forEach((v) => { if (v !== e.target) v.pause(); }), true);
    box.addEventListener('loadeddata', (e) => e.target.closest('.vid')?.querySelector('.msg')?.remove(), true);
    box.addEventListener('error', (e) => {
      const fig = e.target.closest && e.target.closest('.vid');
      if (e.target.tagName === 'VIDEO' && !fig.querySelector('.msg')) fig.append(el('p', { className: 'msg err', textContent: 'The video could not be loaded or played. Try again.' }));
    }, true);
  },

  choose(box, lang, at) {
    localStorage.setItem(ManualFilms.KEY, lang);
    for (const fig of box.querySelectorAll('.vid')) {
      const v = fig.querySelector('video');
      const going = fig === at && !v.paused;
      const f = ManualLinks.videoFiles(fig.dataset.video, lang);
      v.poster = f.poster;
      v.src = f.src;
      fig.querySelectorAll('.vlang button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lang === lang)));
      if (going) ManualFilms.play(v);
    }
  },

  /** The films have no sound, so a browser lets them start by themselves; if not, the play button is there. */
  play(video) {
    video.muted = true;
    video.play().catch(() => {});
  },
};

class ManualView {
  constructor() {
    ManualFilms.wire($('manText'));
  }

  #marked = null;
  #chapters = null;
  #shown = null;
  #seq = 0;

  /** Shows `chapter` (default and for a chapter README.md does not list: the contents page), scrolls to `anchor`. */
  async show(chapter = 'README.md', anchor = '') {
    const seq = ++this.#seq; // a later click wins over a slower earlier fetch
    try {
      await this.#load();
      if (!this.#chapters.some((c) => c.file === chapter)) chapter = 'README.md';
      if (this.#shown !== chapter) {
        const res = await fetch(ManualLinks.BASE + chapter, { cache: 'no-cache' });
        if (!res.ok) throw new Error(`manual chapter ${chapter} not found`);
        const md = await res.text();
        if (seq !== this.#seq) return;
        $('manText').innerHTML = this.#render(md, chapter);
        this.#shown = chapter;
      }
      for (const a of $('manToc').querySelectorAll('a')) a.classList.toggle('on', a.dataset.chapter === chapter);
      const target = anchor && document.getElementById(`man-${anchor}`);
      if (target) target.scrollIntoView({ block: 'start' });
      else window.scrollTo(0, 0);
      const film = target && target.matches('.vid') && target.querySelector('video');
      if (film) {
        film.focus({ preventScroll: true }); // the keys of the player (space = pause) work at once
        ManualFilms.play(film);
      }
    } catch (e) {
      if (seq !== this.#seq) return;
      $('manText').replaceChildren(el('p', { className: 'msg err', textContent: `The manual cannot be shown: ${e.message}` }));
      this.#shown = null;
    }
  }

  /** marked (ESM only, loaded when the tab is first opened) and the chapter list of README.md. */
  async #load() {
    if (!this.#marked) this.#marked = (await import('/vendor/marked.esm.js')).Marked;
    if (this.#chapters) return;
    const res = await fetch(`${ManualLinks.BASE}README.md`, { cache: 'no-cache' });
    if (!res.ok) throw new Error('README.md not found');
    const readme = await res.text();
    this.#chapters = [...readme.matchAll(/^\d+\. \[([^\]]+)\]\(([a-z0-9-]+\.md)\)/gm)].map((m) => ({ title: m[1], file: m[2] }));
    const link = (title, file) => {
      const a = el('a', { href: ManualLinks.hashOf(file), textContent: title });
      a.dataset.chapter = file;
      return a;
    };
    $('manToc').replaceChildren(link('Contents', 'README.md'), ...this.#chapters.map((c) => link(c.title, c.file)));
  }

  /** Markdown -> HTML: heading anchors like GitHub, links/images through ManualLinks, raw HTML shown as text. */
  #render(md, chapter) {
    const seen = new Map();
    const marked = new this.#marked({
      renderer: {
        heading({ tokens, depth, text }) {
          const base = ManualLinks.slug(text);
          const n = seen.get(base) || 0;
          seen.set(base, n + 1);
          return `<h${depth} id="man-${escHtml(n ? `${base}-${n}` : base)}">${this.parser.parseInline(tokens)}</h${depth}>\n`;
        },
        paragraph({ tokens }) {
          const film = tokens.length === 1 && tokens[0].type === 'link' && ManualLinks.resolve(tokens[0].href, chapter).video;
          return film ? ManualFilms.html(film, tokens[0].text) : `<p>${this.parser.parseInline(tokens)}</p>\n`;
        },
        link({ href, title, tokens }) {
          const r = ManualLinks.resolve(href, chapter);
          if (!r.href) return this.parser.parseInline(tokens);
          const ext = r.external ? ' target="_blank" rel="noopener"' : '';
          return `<a href="${escHtml(r.href)}"${title ? ` title="${escHtml(title)}"` : ''}${ext}>${this.parser.parseInline(tokens)}</a>`;
        },
        image({ href, text }) {
          const r = ManualLinks.resolve(href, chapter);
          return r.href ? `<img src="${escHtml(r.href)}" alt="${escHtml(text)}" loading="lazy">` : escHtml(text);
        },
        html({ text }) {
          return escHtml(text);
        },
      },
    });
    return marked.parse(md);
  }
}
