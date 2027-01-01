/* Shared by the server (require) and the browser UI (served as /shared/DeckArt.js, sets window.DeckArt): draws one key of a
 * StreamDeck as an SVG picture of 96 x 96 (user decision 2027-01-01). A key is small and is read from a distance: one icon,
 * as few words as possible in the largest size that fits, and every state has a sign of its own, never a color only.
 * Plain SVG Tiny (rect, circle, path, text): the Elgato software draws it with Qt. No I/O. */
(function factory(root, make) {
  const node = typeof module === 'object' && module.exports;
  const Contrast = node ? require('./Contrast') : root.Contrast;
  if (node) module.exports = make(Contrast);
  else root.DeckArt = make(Contrast);
}(typeof self !== 'undefined' ? self : this, (Contrast) => {
  'use strict';

  const SIZE = 96;
  const WIDTH = 80; // room for text between the frames
  const FONT = 'Arial';
  const STYLE = { accent: '#32cd32', bg: '#24272d', fg: '#ffffff' };
  /** Icons on a 24 x 24 grid, drawn with lines; the names can be stored in a button (button.deck.icon). */
  const ICONS = {
    ant: 'M12 21V9M4 4l8 5 8-5M7 21h10',
    beam: 'M3 9h18M6 5v8M12 4v10M18 6v6M12 14v7',
    amp: 'M5 4v16l14-8zM2 12h3M19 12h3',
    filter: 'M2 17c4 0 4-10 8-10h4c4 0 4 10 8 10',
    rotor: 'M19 12a7 7 0 1 1-2-5M19 3v5h-5',
    radio: 'M3 8h18v12H3zM7 8l9-5M7 14h5M17 14h0.1',
    power: 'M12 3v9M7 6a8 8 0 1 0 10 0',
    light: 'M9 18h6M10 21h4M8 14a6 6 0 1 1 8 0l-1 2H9z',
    ear: 'M4 15v-3a8 8 0 0 1 16 0v3M4 14h3v6H4zM17 14h3v6h-3z',
    off: 'M5 5l14 14M19 5L5 19',
  };
  const NAV_ICONS = {
    home: 'M3 12l9-8 9 8M6 10v10h12V10', back: 'M15 5l-7 7 7 7', prev: 'M15 5l-7 7 7 7', next: 'M9 5l7 7-7 7',
    bank: 'M4 5h16v14H4zM4 12h16M12 5v14', group: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
    boards: 'M3 5h18v11H3zM8 20h8M12 16v4',
  };
  /** Icon for a title without a chosen one; the first match counts. English and German words. */
  const GUESS = [
    ['off', /\b(all|alles?) (off|aus)\b/i],
    ['amp', /\b(amp|amplifier|pa|linear|endstufe)\b/i],
    ['filter', /\b(bpf|lpf|hpf|band ?pass|filter)\b/i],
    ['rotor', /\b(rotor|rotator|turn|cw|ccw)\b/i],
    ['ear', /\b(rx|beverage|listen|empfang)\b/i],
    ['beam', /\b(yagi|beam|quad|spider ?beam|hexbeam|optibeam)\b/i],
    ['light', /\b(light|lamp|licht)\b/i],
    ['power', /\b(power|psu|supply|netzteil|strom)\b/i],
    ['radio', /\b(radio|trx|transceiver|flex|station|sdr)\b/i],
    ['ant', /\b(\d+ ?c?m|ant|antenna|antenne|dipol|dipole|loop|vertical|gp|wire)\b/i],
  ];

  /** Widths of Arial Bold / Helvetica Bold in 1/1000 of the font size (Adobe font metrics); other characters count as wide. */
  const W = {};
  for (const [w, chars] of [[278, ' ,./\\|Iijl'], [333, '!()-:;ft`[]'], [389, '*r{}'], [474, '"'], [500, 'z'], [556, '#$0123456789_aceJksvxy'],
    [584, '+<=>~^'], [611, '?FLTZbdghnopqu'], [667, 'EPSVXY'], [722, '&ABCDHKNRU'], [778, 'GOQw'], [833, 'M'], [889, '%m'], [944, 'W'], [975, '@']]) {
    for (const c of chars) W[c] = w;
  }
  const textWidth = (text, size) => [...text].reduce((sum, c) => sum + (W[c] || W[c.normalize('NFD')[0]] || 800), 0) * size / 1000;

  const escape = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
    .replace(/[\u0000-\u001f\ufffe\uffff]/g, ' ');

  /** Words of a text as lines of at most `width`, or null when a word is wider. */
  function wrap(words, size, width) {
    const lines = [];
    for (const word of words) {
      if (textWidth(word, size) > width) return null;
      const longer = lines.length ? `${lines[lines.length - 1]} ${word}` : null;
      if (longer !== null && textWidth(longer, size) <= width) lines[lines.length - 1] = longer;
      else lines.push(word);
    }
    return lines;
  }

  function cut(text, size, width) {
    if (textWidth(text, size) <= width) return text;
    let t = [...text];
    while (t.length > 1 && textWidth(`${t.join('')}…`, size) > width) t = t.slice(0, -1);
    return `${t.join('').trimEnd()}…`;
  }

  const LINE = 1.12;
  /** The largest size in which the text fits into width x height: {size, lines}; too long texts are cut with "…". */
  function fit(text, { width = WIDTH, height, max = 36, min = 12 }) {
    const words = String(text).trim().split(/\s+/).filter(Boolean);
    for (let size = max; size >= min; size--) {
      const lines = wrap(words, size, width);
      if (lines && lines.length * size * LINE <= height) return { size, lines };
    }
    const room = Math.max(1, Math.floor(height / (min * LINE)));
    const lines = wrap(words.map((w) => cut(w, min, width)), min, width);
    if (lines.length <= room) return { size: min, lines };
    return { size: min, lines: [...lines.slice(0, room - 1), cut(lines.slice(room - 1).join(' '), min, width - 8)].map((l, i) => (i === room - 1 && !l.endsWith('…') ? `${l}…` : l)) };
  }

  /** Text centered in the box from `top` to `bottom`. */
  function textBlock(text, { top, bottom, color, max, min }) {
    const { size, lines } = fit(text, { height: bottom - top, max, min });
    const step = size * LINE;
    const first = (top + bottom) / 2 - ((lines.length - 1) * step) / 2 + size * 0.36; // 0.36: half the height of a capital
    return lines.map((l, i) => `<text x="48" y="${(first + i * step).toFixed(1)}" font-family="${FONT}" font-size="${size}" font-weight="bold" fill="${color}" text-anchor="middle">${escape(l)}</text>`).join('');
  }

  const icon = (d, x, y, size, color) => `<g transform="translate(${x} ${y}) scale(${size / 24})"><path d="${d}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></g>`;
  const box = (fill, line, width, extra = '') => `<rect x="3" y="3" width="90" height="90" rx="12" fill="${fill}" stroke="${line}" stroke-width="${width}"${extra}/>`;
  const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SIZE} ${SIZE}" width="144" height="144"><rect width="${SIZE}" height="${SIZE}" fill="#000000"/>${body}</svg>`;

  const guessIcon = (title) => { const hit = GUESS.find(([, re]) => re.test(title)); return hit ? hit[0] : null; };

  /** Signs in the top right corner: on a dark disc, so that they can be read on every color. */
  const disc = (ring, d, color) => `<circle cx="78" cy="18" r="11" fill="#08090b" stroke="${ring}" stroke-width="2"/><path d="${d}" fill="none" stroke="${color}" stroke-width="3" stroke-linecap="round"/>`;
  const MARKS = {
    on: () => disc('#ffffff', 'M73 18l4 4 7-8', '#ffffff'),
    done: () => disc('#32cd32', 'M73 18l4 4 7-8', '#32cd32'),
    run: () => disc('#4da6ff', 'M78 12a6 6 0 1 1-6 6', '#4da6ff'),
    blocked: () => disc('#9aa0a8', 'M73 23l10-10', '#9aa0a8'),
    dead: () => disc('#9aa0a8', 'M74 14l8 8M82 14l-8 8', '#9aa0a8'),
    ask: () => `<circle cx="78" cy="18" r="11" fill="#08090b" stroke="#ffb347" stroke-width="2"/><text x="78" y="24" font-family="${FONT}" font-size="17" font-weight="bold" fill="#ffb347" text-anchor="middle">?</text>`,
    later: () => disc('#ffb347', 'M78 12v6l4 3', '#ffb347'), // a clock
    fail: () => disc('#ff3b3b', 'M78 12v7M78 23.5v0.1', '#ff6b6b'),
    tx: () => `<rect x="54" y="7" width="36" height="21" rx="6" fill="#c81010" stroke="#ffffff" stroke-width="1.5"/><text x="72" y="23" font-family="${FONT}" font-size="15" font-weight="bold" fill="#ffffff" text-anchor="middle">TX</text>`,
  };
  const FRAME = { run: '#4da6ff', wait: '#ffb347', later: '#ffb347', ask: '#ffb347', fail: '#ff3b3b', done: '#32cd32' };

  /**
   * A key that does something. `on`: filled with the accent color (this is how the relays are now). `mark`: what goes on:
   * 'run', 'wait' (for the end of a transmission), 'ask' (for an answer in SSA²), 'later' (ordered, the device switches it on later; dashed), 'onair' (the device transmits), 'tx' (refused while transmitting), 'blocked', 'dead' (device offline),
   * 'done', 'fail', or null. Gray and dashed = cannot be pressed now. `sub`: small second text. `note`: a short message
   * instead of icon and text, under the name of the key.
   */
  function action({ text, sub = '', icon: name = null, style = STYLE, on = false, mark = null, note = '' }) {
    const gray = mark === 'blocked' || mark === 'dead' || mark === 'tx';
    const bg = on ? style.accent : style.bg;
    let fg = Contrast.readable(style.fg, bg);
    if (gray) fg = on ? fg : '#8b9098';
    const frame = FRAME[mark] || (on ? '#ffffff' : gray ? '#5a5f68' : style.accent);
    const face = box(gray && !on ? '#15171b' : bg, frame, 5, gray || mark === 'later' ? ' stroke-dasharray="7 5"' : '');
    if (note) {
      const red = box('#15171b', FRAME[mark] || '#9aa0a8', 5);
      return svg(red + textBlock(text, { top: 8, bottom: 28, color: '#ffffff', max: 15, min: 11 }) + textBlock(note, { top: 29, bottom: 89, color: '#ffd9a0', max: 17, min: 11 }));
    }
    const shape = ICONS[name] || NAV_ICONS[name];
    const sign = mark === 'wait' || mark === 'onair' ? 'tx' : mark || (on ? 'on' : null);
    const body = sub
      ? textBlock(text, { top: 32, bottom: 66, color: fg, max: 30 }) + textBlock(sub, { top: 67, bottom: 88, color: fg, max: 16, min: 11 })
      : textBlock(text, { top: shape || sign ? 32 : 10, bottom: 88, color: fg });
    return svg(face + (shape ? icon(shape, 8, 8, 23, fg) : '') + body + (sign ? MARKS[sign]() : ''));
  }

  /** A key that only moves through the pages. */
  const nav = ({ icon: name, text }) => svg(box('#112233', '#4da6ff', 2) + icon(NAV_ICONS[name], 30, 12, 36, '#9fd0ff') + textBlock(text, { top: 54, bottom: 88, color: '#9fd0ff', max: 20 }));
  const stop = ({ note = '' }) => svg(box('#b80f0f', '#ff8080', 3) + textBlock('STOP', { top: 8, bottom: note ? 50 : 88, color: '#ffffff' })
    + (note ? textBlock(note, { top: 50, bottom: 88, color: '#ffffff', max: 18, min: 11 }) : ''));
  /** Plain text without a frame: name of the page, messages. Cannot be pressed. */
  const label = ({ text, color = '#9aa0a8' }) => svg(textBlock(text, { top: 6, bottom: 90, color, max: 22 }));
  const empty = () => svg('');

  const KINDS = { action, nav, stop, label, empty };
  const draw = (face) => KINDS[face.kind](face);

  const SAID = { run: 'running', wait: 'waiting for TX', later: 'ordered, goes on later', ask: 'waiting for an answer in SSA²', onair: 'transmitting', tx: 'transmitting', blocked: 'blocked', dead: 'not connected', done: 'done', fail: 'failed' };
  /** A key in words, for screen readers and tests: "40 m, active". */
  const describe = ({ kind, text = '', sub = '', on = false, mark = null, note = '' }) => ([kind === 'stop' ? 'STOP' : text, sub, on ? 'active' : '', SAID[mark] || '', note].filter(Boolean).join(', '));
  /** Face of a chain button: its own short text and icon, else the title and an icon that fits. */
  function buttonFace({ title, style, deck }) {
    const name = (deck && deck.icon) || guessIcon(title);
    return { kind: 'action', text: (deck && deck.text) || title, icon: name === 'none' ? null : name, style };
  }
  const dataUrl = (picture) => `data:image/svg+xml,${encodeURIComponent(picture)}`;

  return { ICONS: Object.keys(ICONS), STYLE, textWidth, fit, guessIcon, buttonFace, draw, describe, dataUrl };
}));
