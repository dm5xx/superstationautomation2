'use strict';
// Lime title bar in the DeviceClass3 look (same file in dc3-penetration-test, paxx, superstationautomation2).
// Windows/Linux: the native caption is hidden, the native window buttons stay (titleBarOverlay, lime), and every page
// gets a draggable bar with the app icon, the window title and (when the app has a menu) a menu button. The page
// body becomes the scroll container below the bar, with the dark scrollbar of the DC3 apps. macOS keeps its frame.
const { Menu, nativeImage } = require('electron');

const LIME = '#32cd32';
const HEIGHT = 32;
const MENU_URL = '/__titlebar_menu';  // the menu button navigates here; will-navigate cancels it and opens the menu
const enabled = process.platform !== 'darwin';

/** Options to spread into new BrowserWindow({...}). */
const windowOptions = () => (enabled
  ? { titleBarStyle: 'hidden', titleBarOverlay: { color: LIME, symbolColor: '#000000', height: HEIGHT } }
  : {});

const SCROLLBAR = `
html{color-scheme:dark}
::-webkit-scrollbar{width:12px;height:12px}
::-webkit-scrollbar-track,::-webkit-scrollbar-corner{background:#0f1012}
::-webkit-scrollbar-thumb{background:#33373f;border-radius:6px;border:3px solid #0f1012}
::-webkit-scrollbar-thumb:hover{background:#808080}
::-webkit-scrollbar-thumb:active{background:#ffb347}`;

const BAR = `
html{height:100%;overflow:hidden}
body{position:fixed!important;top:${HEIGHT}px!important;left:0;right:0;bottom:0;overflow:auto!important}
#xx-titlebar{position:fixed;top:0;left:0;right:0;height:${HEIGHT}px;z-index:2147483647;display:flex;align-items:center;
  gap:8px;padding:0 150px 0 8px;background:${LIME};color:#000;font:600 13px/1 "Segoe UI",system-ui,sans-serif;
  -webkit-app-region:drag;user-select:none;box-sizing:border-box}
#xx-titlebar img{width:20px;height:20px}
#xx-titlebar span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#xx-titlebar button{-webkit-app-region:no-drag;background:none;border:0;color:#000;font-size:17px;width:32px;
  height:${HEIGHT}px;margin-left:-8px;cursor:pointer}
#xx-titlebar button:hover{background:rgba(0,0,0,.15)}`;

/**
 * Adds the bar to every page the window loads.
 * @param {Electron.BrowserWindow} win
 * @param {{icon?: string, menu?: boolean}} opts icon: PNG path for the bar; menu: show the application menu button
 */
function attach(win, { icon, menu = false } = {}) {
  const wc = win.webContents;
  wc.on('dom-ready', () => {
    wc.insertCSS(SCROLLBAR).catch(() => {});
    if (!enabled) return;
    const img = icon ? nativeImage.createFromPath(icon) : null;
    const src = img && !img.isEmpty() ? img.resize({ width: 40, height: 40, quality: 'best' }).toDataURL() : '';
    wc.insertCSS(BAR).catch(() => {});
    wc.executeJavaScript(`(() => {
      if (document.getElementById('xx-titlebar')) return;
      const bar = document.createElement('div'); bar.id = 'xx-titlebar';
      ${menu ? `const b = document.createElement('button'); b.textContent = '\\u2630'; b.title = 'Menu';
      b.onclick = () => { location.href = location.origin.replace(/^null$/, 'file://') + ${JSON.stringify(MENU_URL)}; };
      bar.append(b);` : ''}
      ${src ? `const i = document.createElement('img'); i.src = ${JSON.stringify(src)}; bar.append(i);` : ''}
      const t = document.createElement('span'); t.textContent = ${JSON.stringify(win.getTitle())}; bar.append(t);
      document.documentElement.append(bar);
    })()`).catch(() => {});
  });
  win.on('page-title-updated', (_e, title) => {
    if (enabled) wc.executeJavaScript(`{const t=document.querySelector('#xx-titlebar span');if(t)t.textContent=${JSON.stringify(title)}}`).catch(() => {});
  });
  wc.on('will-navigate', (e, url) => {
    if (!url.endsWith(MENU_URL)) return;
    e.preventDefault();
    const m = Menu.getApplicationMenu();
    if (m) m.popup({ window: win, x: 4, y: HEIGHT });
  });
}

module.exports = { windowOptions, attach, LIME };
