/* Shared by the server (require) and the browser UI (served as /shared/Contrast.js, sets window.Contrast): WCAG 2 contrast.
 * Buttons keep their stored colors, an unreadable text color is swapped for black or white. No I/O. */
(function factory(root, make) {
  if (typeof module === 'object' && module.exports) module.exports = make();
  else root.Contrast = make();
}(typeof self !== 'undefined' ? self : this, () => {
  'use strict';

  function luminance(hex) {
    const n = parseInt(hex.slice(1), 16);
    const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  }

  function ratio(a, b) {
    const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  }

  /** Text color actually used on `bg`: `fg` when readable (>= 4.5), else black or white, whichever reads better. */
  function readable(fg, bg) {
    if (ratio(fg, bg) >= 4.5) return fg;
    return ratio('#000000', bg) >= ratio('#ffffff', bg) ? '#000000' : '#ffffff';
  }

  return { luminance, ratio, readable };
}));
