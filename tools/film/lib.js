'use strict';
// Parts of the film maker: a demo station of its own for every film, the picture stream of a page, and the stage the
// scenes play on. Taken over from confizius (tools/record/lib.js there), so that the films of both programs look alike.
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require('@playwright/test');
const overlay = require('./overlay');
const pkg = require('../../package.json');
const { createApp } = require('../../src/app/App');
const { emptyConfig } = require('../../src/core/model/Migrations');

const VIDEO = path.join(__dirname, '..', '..', 'docs', 'manual', 'video');
const CAPTION = 92;
const FPS = 15;
const SIZE = { width: 1120, height: 700 }; // small, so that the texts stay readable in the player
const { LOGIN } = require('./scenes/common');
/** Draft mode: no reading time and no film, only one picture per step (to check the scenes quickly). */
const draft = { on: false };
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

async function until(what, fn, ms = 20000) {
  for (const end = Date.now() + ms; ; await sleep(80)) {
    try { const r = await fn(); if (r) return r; } catch { /* not yet */ }
    if (Date.now() > end) throw new Error(`timeout: ${what}`);
  }
}

const listens = (port) => new Promise((r) => {
  const s = net.createServer().once('error', () => r(false)).listen(port, '127.0.0.1', () => s.close(() => r(true)));
});
/** The demo needs five free ports in a row; films made at the same time search in ranges of their own. */
async function portRow(slot) {
  for (let p = 20000 + slot * 1000; p < 21000 + slot * 1000; p += 10) {
    let ok = true;
    for (let i = 0; ok && i < 8; i++) ok = await listens(p + i);
    if (ok) return p;
  }
  throw new Error('no free ports');
}

/** A fresh SSA² in this process with the demo setup on its built-in simulator. */
class Station {
  constructor(slot) { this.slot = slot; }

  async start({ empty = false } = {}) {
    this.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssa2-film-'));
    this.control = await portRow(this.slot);
    const cfg = emptyConfig();
    cfg.settings.simulator.controlPort = this.control;
    fs.writeFileSync(path.join(this.dir, 'config.json'), JSON.stringify(cfg));
    fs.writeFileSync(path.join(this.dir, 'meta.json'), JSON.stringify({ schemaVersion: cfg.schemaVersion, appVersion: pkg.version }));
    this.app = await createApp({ dataDir: this.dir, log: () => {}, scanner: { scan: async () => [] } });
    this.url = `http://127.0.0.1:${await this.app.listen(0)}`;
    if (empty) return this;
    await this.call('POST', '/api/auth/setup', LOGIN);
    await this.call('POST', '/api/auth/login', LOGIN);
    await this.call('POST', '/api/simulator/demo', {});
    await until('the demo is online and on 20 m', async () => {
      const st = await this.call('GET', '/api/status');
      return st.devices.length === 3 && st.devices.every((d) => d.online) && (await this.runs()).some((r) => r.final && r.buttonId === 'demo-20m');
    });
    return this;
  }

  async call(method, url, body) {
    const r = await fetch(this.url + url, {
      method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(this.cookie ? { Cookie: this.cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = r.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    const text = await r.text();
    if (!r.ok) throw new Error(`${method} ${url}: ${r.status} ${text}`);
    return text ? JSON.parse(text) : null;
  }

  async runs() { const r = await this.call('GET', '/api/runs'); return Array.isArray(r) ? r : r.runs; }

  /** Changes the configuration before a film starts. */
  async configure(change) {
    const { revision, config } = await this.call('GET', '/api/config');
    change(config);
    await this.call('PUT', '/api/config', { revision, config });
  }

  async fire(id) {
    const run = await this.call('POST', `/api/buttons/${id}/fire`, {});
    await until(`${id} is done`, async () => (await this.runs()).some((r) => r.id === run.id && r.final));
  }

  /** The page of the simulator: what a hand at the radio or a broken cable does. */
  async sim(what, data) {
    const r = await fetch(`http://127.0.0.1:${this.control}/api/${what}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    if (!r.ok) throw new Error(`simulator ${what}: ${r.status}`);
  }
  ptt(device, pressed) { return this.sim(`dc3/${device}`, { ptt: { index: 0, pressed } }); }
  tune(mhz) { return this.sim('flex/1', { slice: { index: 0, hz: Math.round(mhz * 1e6) } }); }

  async stop() {
    if (this.app) await this.app.close();
    fs.rmSync(this.dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 });
  }
}

/** ffmpeg of the Playwright installation (pictures in, VP9 out): nothing else has to be installed. */
function ffmpeg() {
  const base = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.cache'), 'ms-playwright');
  for (const d of fs.existsSync(base) ? fs.readdirSync(base).filter((x) => x.startsWith('ffmpeg-')) : []) {
    for (const f of fs.readdirSync(path.join(base, d))) if (/^ffmpeg-(win|linux|mac)/.test(f)) return path.join(base, d, f);
  }
  throw new Error('No ffmpeg of Playwright found: run "npx playwright install ffmpeg"');
}

/** Pictures of a page with their times. pause() cuts waiting out of the film. */
class Film {
  constructor(page) { Object.assign(this, { page, frames: [], clock: 0, since: null, last: null }); }
  now() { return this.clock + (this.since === null ? 0 : Date.now() - this.since); }

  async open() {
    this.cdp = await this.page.context().newCDPSession(this.page);
    this.cdp.on('Page.screencastFrame', (f) => {
      this.cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
      const taken = f.metadata.timestamp || 0;
      if (taken < (this.taken || 0)) return; // on a busy computer an older picture may come after a newer one: the caption would jump back
      this.taken = taken;
      this.last = Buffer.from(f.data, 'base64');
      if (this.since !== null) this.frames.push([this.now(), this.last]);
    });
    await this.stream();
  }
  /** Also after the page went to another address: the stream of the old page has ended then. */
  async stream() {
    await this.cdp.send('Page.stopScreencast').catch(() => {}); // it may still run
    await this.cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, everyNthFrame: 1 });
  }
  run() { if (this.since === null) { this.since = Date.now(); if (this.last) this.frames.push([this.clock, this.last]); } }
  pause() { this.clock = this.now(); this.since = null; }

  async save(file) {
    this.pause();
    await this.cdp.send('Page.stopScreencast').catch(() => {});
    const part = `${file}.part.webm`;
    const p = spawn(ffmpeg(), ['-loglevel', 'error', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(FPS), '-i', 'pipe:0', '-y', '-an',
      '-r', String(FPS), '-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '34', '-row-mt', '1', '-pix_fmt', 'yuv420p', '-deadline', 'realtime', '-cpu-used', '6',
      '-threads', '2', part], { stdio: ['pipe', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.stdin.on('error', () => {});
    const done = new Promise((r) => { p.once('exit', r); });
    const count = Math.round(this.clock / 1000 * FPS);
    for (let i = 0, k = 0; i < count && p.exitCode === null; i++) {
      while (k + 1 < this.frames.length && this.frames[k + 1][0] <= i * 1000 / FPS) k++;
      if (!p.stdin.write(this.frames[k][1])) await Promise.race([new Promise((r) => { p.stdin.once('drain', r); }), done]);
    }
    p.stdin.end();
    if (await done !== 0) throw new Error(`ffmpeg: ${err}`);
    fs.renameSync(part, file);
    this.frames = []; // every picture of the film as a JPEG: free them once the file is written
    return this.clock / 1000;
  }
}

/** What a scene can do with the page. A target is a CSS selector, or {css, text, nth}. */
class Stage {
  constructor(page, station, lang) { Object.assign(this, { page, station, lang, at: [560, 420], film: null, words: '' }); }

  static target(t) { return typeof t === 'string' ? { css: t } : t; }
  find(t) {
    const { css, text, nth = 0 } = Stage.target(t);
    return (text ? this.page.locator(css, { hasText: text }) : this.page.locator(css)).nth(nth);
  }
  tell(name, ...a) { return this.page.evaluate(([n, x]) => window.__film[n](...x), [name, a]); }
  prepare() { return this.page.evaluate(overlay, { captionHeight: CAPTION }); }
  wait(ms) { return sleep(draft.on ? Math.min(ms, 60) : ms); }

  /** Scrolls what would lie under the header or the caption into the middle. */
  async show(t) {
    await this.find(t).waitFor();
    await this.find(t).evaluate((e, caption) => {
      if (e.closest('header')) return;
      const r = e.getBoundingClientRect();
      if (e.closest('dialog') ? r.top < 30 || r.bottom > innerHeight - caption - 60 : r.top < 90 || r.bottom > innerHeight - caption - 20) {
        e.scrollIntoView({ block: r.height > innerHeight - caption - 120 ? 'start' : 'center' });
        if (!e.closest('dialog') && e.getBoundingClientRect().top < 70) scrollBy(0, -80);
      }
    }, CAPTION);
  }
  async ring(...targets) {
    if (targets.length) await this.show(targets[0]);
    await this.tell('ring', targets.length ? targets.map(Stage.target) : null);
  }
  async glide(x, y) {
    const far = Math.hypot(x - this.at[0], y - this.at[1]);
    const ms = draft.on ? 0 : Math.min(750, 250 + far);
    await this.tell('move', x, y, ms);
    await sleep(ms);
    await this.page.mouse.move(x, y, { steps: 3 });
    this.at = [x, y];
  }
  async point(t) {
    await this.show(t);
    for (let n = 0; ; n++) { // the page may draw the element anew meanwhile
      const b = await this.find(t).boundingBox().catch(() => null);
      if (b) {
        const c = b.height > 48 && b.height < 90 && b.width > 90 ? [b.x + b.width * 0.62, b.y + b.height * 0.55] : [b.x + Math.min(b.width / 2, 160), b.y + Math.min(b.height / 2, 30)];
        await this.glide(...c);
        return c;
      }
      if (n > 5) throw new Error(`not on the page: ${JSON.stringify(t)}`);
      await sleep(150);
    }
  }
  async click(t) {
    await this.ring();
    const c = await this.point(t);
    await this.wait(200);
    await this.tell('ripple', ...c);
    await this.page.mouse.click(...c);
  }
  /** The list of a select is a window of its own and not in the film: point at it, then the new value appears. */
  async pick(t, option) {
    await this.ring();
    const c = await this.point(t);
    await this.tell('ripple', ...c);
    await this.wait(400);
    await this.find(t).selectOption(option);
  }
  async type(t, text) {
    await this.click(t);
    await this.find(t).press('Control+a');
    await this.find(t).pressSequentially(text, { delay: draft.on ? 0 : 70 });
  }
  /** Long texts appear at once, like a paste. */
  async paste(t, text) { await this.click(t); await this.find(t).fill(text); }
  async drag(t, dx, dy) {
    const a = await this.point(t);
    await this.tell('ripple', ...a);
    await this.page.mouse.down();
    await this.tell('move', a[0] + dx, a[1] + dy, draft.on ? 0 : 1100);
    for (let i = 1; i <= 22; i++) { await this.page.mouse.move(a[0] + dx * i / 22, a[1] + dy * i / 22); await this.wait(50); }
    await this.page.mouse.up();
    this.at = [a[0] + dx, a[1] + dy];
  }
  /** Opens a tab like a user: the menu unfolds under the mouse. */
  async tab(name) {
    await this.ring();
    await this.point('header h1');
    await this.page.waitForFunction(() => document.querySelector('header').classList.contains('open'));
    await this.wait(300);
    await this.click(`#tabs button[data-tab="${name}"]`);
    await this.wait(250);
    await this.glide(900, 520);
    await this.page.waitForFunction(() => !document.querySelector('header').classList.contains('open'));
  }
  /** Unfolds a card of the settings. */
  async card(help) {
    const h = `#tab-settings h2[data-help-at="${help}"]`;
    await this.click(`${h} .cfold`);
    await this.find(h).evaluate((e) => { e.scrollIntoView({ block: 'start' }); scrollBy(0, -80); });
  }
  /** A sign for something outside the computer: German, English, colour; nothing takes it away. */
  sign(de, en, color = '#ffb347') { return this.tell('sign', de ? (this.lang === 'de' ? de : en) : '', color); }
  text(de, en) { return this.lang === 'de' ? de.replace(/"([^"]+)"/g, '„$1“') : en.replace(/"([^"]+)"/g, '“$1”'); }

  /** Cuts a wait out of the film. */
  async cut(fn) { if (this.film) this.film.pause(); await fn(); if (this.film) this.film.run(); }
  /** Another address in the same window (or the page after a new login). */
  async goto(url) {
    await this.cut(async () => {
      await this.page.bringToFront(); // a page behind a new tab sends no pictures
      await this.page.goto(url);
      await sleep(900);
      await this.prepare();
      await this.tell('move', ...this.at, 0);
      await this.tell('caption', this.words);
      if (this.film) { await this.film.stream(); await sleep(500); }
    });
  }

  /** Steps: [German, English, action]. The caption stands long enough to be read, whatever the action takes. */
  async play(steps, file, sheet) {
    await this.tell('move', ...this.at, 0);
    this.words = this.text(...steps[0]);
    await this.tell('caption', this.words);
    if (!draft.on) { this.film = new Film(this.page); await this.film.open(); await sleep(500); }
    const poster = await this.page.screenshot({ type: 'jpeg', quality: 72 });
    if (this.film) this.film.run();
    for (const [i, [de, en, act]] of steps.entries()) {
      this.words = this.text(de, en);
      const end = this.film ? this.film.now() + 1500 + 52 * this.words.length : 0;
      if (i) await this.tell('caption', this.words);
      await this.wait(900);
      try { if (act) await act(this); } catch (e) {
        if (sheet) await this.page.screenshot({ path: `${sheet}-${String(i).padStart(2, '0')}-FAILED.jpg`, type: 'jpeg', quality: 60 }).catch(() => {});
        throw new Error(`step ${i} "${en}": ${e.message}`, { cause: e });
      }
      if (this.film) await sleep(Math.max(act ? 1100 : 0, end - this.film.now()));
      else await sleep(350);
      if (sheet) await this.page.screenshot({ path: `${sheet}-${String(i).padStart(2, '0')}.jpg`, type: 'jpeg', quality: 60 });
    }
    if (!this.film) return 0;
    await sleep(700);
    const seconds = await this.film.save(file);
    fs.writeFileSync(file.replace(/\.webm$/, '.jpg'), poster);
    return seconds;
  }
}

async function openStage(browser, station, { lang, tab = 'dashboard', empty = false, runs = false }) {
  const context = await browser.newContext({ viewport: SIZE, colorScheme: 'dark', locale: 'en-GB' });
  const page = await context.newPage();
  page.setDefaultTimeout(9000);
  page.on('dialog', (d) => d.accept().catch(() => {}));
  if (runs) await page.addInitScript(() => localStorage.setItem('ssa-runs', 'open'));
  if (!empty) {
    const [name, value] = station.cookie.split('=');
    await context.addCookies([{ name, value, url: station.url }]);
  }
  await page.goto(`${station.url}/#${tab}`);
  await page.locator(empty ? '#login' : '#shell').waitFor();
  await sleep(900);
  await page.evaluate(() => { document.querySelectorAll('.toast').forEach((t) => t.remove()); const c = document.getElementById('runsClear'); if (c) c.click(); });
  const stage = new Stage(page, station, lang);
  await stage.prepare();
  return stage;
}

module.exports = { Station, openStage, chromium, draft, until, VIDEO };
