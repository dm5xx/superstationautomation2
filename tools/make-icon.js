'use strict';
// Renders build/icon.svg into build/icon.png (256 px) and build/icon.ico (16-256 px, PNG entries) with Electron
// itself (no extra dependency). Run: npx electron tools/make-icon.js
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, '..', 'build');
const SIZES = [16, 24, 32, 48, 64, 128, 256];

// One offscreen window renders a temporary HTML file per size (a data: URL fails on the second load).
async function render(win, svg, size) {
  const file = path.join(app.getPath('temp'), `superstationautomation2-icon-${size}.html`);
  fs.writeFileSync(file, `<html><body style="margin:0;background:transparent;overflow:hidden">${svg.replace(/width="256" height="256"/, `width="${size}" height="${size}"`)}</body></html>`);
  win.setContentSize(size, size);
  await win.loadFile(file);
  await new Promise(r => setTimeout(r, 400));
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: size, height: size });
  fs.rmSync(file, { force: true });
  const s = img.getSize();
  return (s.width === size ? img : img.resize({ width: size, height: size, quality: 'best' })).toPNG();
}

function ico(pngs) {
  const head = Buffer.alloc(6 + 16 * pngs.length);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
  let offset = head.length;
  pngs.forEach(({ size, png }, i) => {
    const e = 6 + 16 * i;
    head.writeUInt8(size >= 256 ? 0 : size, e); head.writeUInt8(size >= 256 ? 0 : size, e + 1);
    head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(png.length, e + 8); head.writeUInt32LE(offset, e + 12);
    offset += png.length;
  });
  return Buffer.concat([head, ...pngs.map(p => p.png)]);
}

app.whenReady().then(async () => {
  const svg = fs.readFileSync(path.join(dir, 'icon.svg'), 'utf8');
  const win = new BrowserWindow({ show: false, width: 256, height: 256, transparent: true, frame: false, useContentSize: true,
    webPreferences: { offscreen: true } });
  const pngs = [];
  for (const size of SIZES) pngs.push({ size, png: await render(win, svg, size) });
  win.destroy();
  fs.writeFileSync(path.join(dir, 'icon.png'), pngs[pngs.length - 1].png);
  fs.writeFileSync(path.join(dir, 'icon.ico'), ico(pngs));
  console.log('icon.png + icon.ico', pngs.map(p => `${p.size}:${p.png.length}`).join(' '));
  app.quit();
});
