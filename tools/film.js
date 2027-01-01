'use strict';
// npm run films -- [name ...] [--lang de|en] [--jobs n] [--draft folder]
// Makes the films of the manual (docs/manual/video/<name>.<lang>.webm and their first pictures) from the real program
// with its demo setup on the built-in simulator: nothing in them is drawn by hand. Needs the Chromium and the ffmpeg of
// Playwright. --draft writes one picture per step into a folder and no film: quick check after a UI change.
const fs = require('node:fs');
const path = require('node:path');
const { Station, openStage, chromium, draft, VIDEO } = require('./film/lib');
const films = require('./film/scenes');

const args = process.argv.slice(2);
const option = (name) => {
  const i = args.indexOf(name);
  if (i < 0) return null;
  const value = args.splice(i, 2)[1];
  if (!value || value.startsWith('--') || films[value]) { console.error(`${name} needs a value`); process.exit(2); } // else films would be overwritten
  return value;
};
const lang = option('--lang');
const sheet = option('--draft');
const jobs = Math.max(1, Math.min(6, Number(option('--jobs')) || 3)); // films are played in real time: too many at once would jerk
if (lang && !['de', 'en'].includes(lang)) { console.error('--lang de|en'); process.exit(2); }
const unknown = args.filter((a) => !films[a]);
if (unknown.length) { console.error(`Not known: ${unknown.join(', ')}\nFilms: ${Object.keys(films).join(' ')}`); process.exit(2); }

async function make(browser, slot, name, l) {
  const f = films[name];
  const station = new Station(slot);
  let stage = null;
  try {
    await station.start(f);
    if (f.before) await f.before(station);
    stage = await openStage(browser, station, { ...f, lang: l });
    if (f.ready) await f.ready(stage);
    return await stage.play(f.steps, path.join(VIDEO, `${name}.${l}.webm`), sheet && path.join(sheet, `${name}.${l}`));
  } finally {
    try {
      if (stage) await stage.page.context().close();
      if (f.after) await f.after(station);
    } finally {
      await station.stop();
    }
  }
}

(async () => {
  draft.on = Boolean(sheet);
  fs.mkdirSync(sheet || VIDEO, { recursive: true });
  const list = (args.length ? args : Object.keys(films)).flatMap((n) => (lang ? [lang] : ['de', 'en']).map((l) => [n, l]));
  const browser = await chromium.launch();
  let failed = 0;
  const worker = async (slot) => {
    for (let job = list.shift(); job; job = list.shift()) {
      const label = job.join('.');
      try {
        console.log(`ok      ${label} (${(await make(browser, slot, ...job)).toFixed(1)} s)`);
      } catch (e) {
        failed++;
        console.log(`FAILED  ${label}: ${e.message.split('\n').slice(0, 3).join(' ')}`);
      }
    }
  };
  await Promise.all(Array.from({ length: jobs }, (_, i) => worker(i)));
  await browser.close();
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
