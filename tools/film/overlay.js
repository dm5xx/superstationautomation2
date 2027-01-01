'use strict';
/* global window, document */
// Runs inside the filmed page: caption bar, mouse pointer, click ripple, highlight ring, signs, and a mask for the
// addresses of this computer. Everything lives in one popover, because only the top layer lies above an open <dialog>.
// (Same look as the films of confizius, tools/record/overlay.js there.)
module.exports = function overlay({ captionHeight }) {
  if (window.__film) return;
  const NS = 'http://www.w3.org/2000/svg';
  const css = (e, s) => { e.style.cssText = s; return e; };
  const box = document.createElement('div');
  box.popover = 'manual';
  css(box, 'position:fixed;inset:0;width:auto;height:auto;margin:0;padding:0;border:0;background:none;overflow:visible;pointer-events:none;z-index:2147483647');
  const bar = css(document.createElement('div'), `position:absolute;left:0;right:0;bottom:0;height:${captionHeight}px;display:none;align-items:center;justify-content:center;text-align:center;background:#000;border-top:3px solid #32cd32;color:#fff;font:600 27px/1.25 "Segoe UI",system-ui,sans-serif;padding:0 36px;box-sizing:border-box;text-wrap:balance`);
  const ring = css(document.createElement('div'), 'position:absolute;display:none;border:4px solid #ffb347;border-radius:12px;box-shadow:0 0 0 3px rgba(0,0,0,.55),0 0 22px 5px rgba(255,179,71,.55);box-sizing:border-box');
  const sign = css(document.createElement('div'), 'position:absolute;display:none;font:700 20px/1 "Segoe UI",system-ui,sans-serif;padding:11px 18px;border-radius:10px;color:#000;box-shadow:0 0 0 3px #000,0 4px 14px #000');
  const mouse = css(document.createElementNS(NS, 'svg'), 'position:absolute;left:0;top:0;width:36px;height:36px;display:none;filter:drop-shadow(0 2px 3px #000)');
  mouse.setAttribute('viewBox', '0 0 24 24');
  const arrow = document.createElementNS(NS, 'path');
  for (const [k, v] of [['d', 'M4 2 L4 19 L8.6 15 L11.6 22 L14.6 20.7 L11.7 13.9 L17.8 13.4 Z'], ['fill', '#fff'], ['stroke', '#000'], ['stroke-width', '1.4']]) arrow.setAttribute(k, v);
  mouse.append(arrow);
  box.append(ring, sign, bar, mouse);
  document.documentElement.append(box);
  box.showPopover();

  let on = null;
  let top = '';
  const follow = () => {
    // a dialog or a help popover opened later lies above this box: raise the box again
    const now = [...document.querySelectorAll('dialog[open], :popover-open')].filter((e) => e !== box).map((e) => `${e.tagName}#${e.id}`).join();
    if (now !== top) { top = now; box.hidePopover(); box.showPopover(); }
    const live = on && on.map((find) => find()).filter(Boolean);
    if (live && live.length) {
      const r = live.map((e) => e.getBoundingClientRect());
      const x = Math.max(2, Math.min(...r.map((q) => q.left)) - 7);
      const y = Math.max(2, Math.min(...r.map((q) => q.top)) - 7);
      Object.assign(ring.style, {
        display: '', left: `${x}px`, top: `${y}px`, width: `${Math.min(window.innerWidth - 2, Math.max(...r.map((q) => q.right)) + 7) - x}px`,
        height: `${Math.min(window.innerHeight - captionHeight - 2, Math.max(...r.map((q) => q.bottom)) + 7) - y}px`,
      });
    } else ring.style.display = 'none';
    window.requestAnimationFrame(follow);
  };
  follow();

  // SSA² itself is 192.168.1.20, a contest computer .21, the devices .50, .51 ... in the order they appear
  const ports = [];
  const device = (port) => { if (!ports.includes(port)) ports.push(port); return `192.168.1.${50 + ports.indexOf(port)}:59`; };
  const clean = (s) => s.replace(/http:\/\/127\.0\.0\.1:\d+/g, 'http://192.168.1.20:3000').replace(/127\.0\.0\.1:(\d+)/g, (m, port) => device(port))
    .replace(/127\.0\.0\.1/g, '192.168.1.21').replace(/\bUDP \d+/g, 'UDP 12060');
  const mask = (n) => {
    if (!n || box.contains(n)) return;
    for (const w = document.createTreeWalker(n, window.NodeFilter.SHOW_TEXT); w.nextNode();) {
      const c = clean(w.currentNode.nodeValue);
      if (c !== w.currentNode.nodeValue) w.currentNode.nodeValue = c;
    }
  };
  new window.MutationObserver((l) => { for (const m of l) mask(m.type === 'characterData' ? m.target.parentNode : m.target); })
    .observe(document.body, { childList: true, subtree: true, characterData: true });
  mask(document.body);
  const sheet = new window.CSSStyleSheet();
  sheet.replaceSync(`body{padding-bottom:${captionHeight + 30}px!important} #toasts{bottom:${captionHeight + 14}px!important}
    dialog{margin-top:24px!important;margin-bottom:auto!important;max-height:calc(100vh - ${captionHeight + 48}px)!important;overflow:auto!important}`);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];

  window.__film = {
    caption: (t) => { bar.textContent = t; bar.style.display = t ? 'flex' : 'none'; },
    move: (x, y, ms) => {
      mouse.style.display = '';
      mouse.style.transition = ms ? `transform ${ms}ms ease-in-out` : 'none';
      mouse.style.transform = `translate(${x - 6}px,${y - 3}px)`;
    },
    ripple: (x, y) => {
      const c = css(document.createElement('div'), `position:absolute;left:${x - 30}px;top:${y - 30}px;width:60px;height:60px;border-radius:50%;border:5px solid #32cd32;box-sizing:border-box;background:rgba(50,205,50,.3)`);
      box.insertBefore(c, mouse);
      c.animate([{ transform: 'scale(.15)', opacity: 1 }, { transform: 'scale(1.1)', opacity: 0 }], 650).onfinish = () => c.remove();
    },
    sign: (text, color) => {
      sign.style.display = text ? '' : 'none';
      sign.textContent = text || '';
      if (!text) return;
      Object.assign(sign.style, { background: color, right: '22px', top: '86px' });
      sign.animate([{ transform: 'scale(1.25)' }, { transform: 'scale(1)' }], 250);
    },
    /** Elements are looked up again in every picture: the page draws its lists anew while the ring stands. */
    ring: (list) => { on = list && list.map(({ css: c, text, nth }) => () => [...document.querySelectorAll(c)].filter((e) => !text || e.textContent.includes(text))[nth || 0]); },
  };
};
