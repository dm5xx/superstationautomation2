'use strict';
// Help tab (phase 14, user decisions 2026-12-16): the user manual docs/manual, served under /manual/, rendered in
// the app with marked (offline). Chapter list from README.md on the left, the chapter on the right. Links between
// chapters and to headings stay in the tab (location hash "#help/<chapter>#<heading>", ManualLinks).

const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

class ManualView {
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
