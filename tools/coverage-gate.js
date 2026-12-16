'use strict';
// Coverage gate of `npm test` (user decision 2026-12-15, practices/node-web-app.md): reads the lcov file written by
// node --test --experimental-test-coverage and fails when a layer is below its minimum.
// Usage: node tools/coverage-gate.js <lcov.info>
const fs = require('node:fs');
const path = require('node:path');

const FILE_FLOOR = 60; // % lines of every single file: a weak file cannot hide in a well tested layer (phase 15)

const GATES = [
  { layer: 'core', lines: 90, branches: 85 },
  { layer: 'adapters', lines: 80 },
  { layer: 'server', lines: 80 },
  { layer: 'app', lines: 80 },
];

function parseLcov(text) {
  const files = [];
  let cur = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('SF:')) files.push((cur = { file: line.slice(3).replace(/\\/g, '/'), lf: 0, lh: 0, brf: 0, brh: 0 }));
    else if (cur) {
      const m = /^(LF|LH|BRF|BRH):(\d+)$/.exec(line);
      if (m) cur[m[1].toLowerCase()] = Number(m[2]);
    }
  }
  return files;
}

/**
 * @param {object[]} files  parsed lcov records
 * @param {object[]} gates
 * @param {{sources?:Object<string,string[]>, floor?:number}} opts  sources: every .js file per layer (repo-relative,
 *   "/" separators); a file no test loaded is missing from lcov and fails the gate. floor: minimum % lines per file.
 * @returns {{layer, files, lines, branches, ok, need, missing:string[], weak:string[]}[]}
 */
function evaluate(files, gates = GATES, { sources = null, floor = FILE_FLOOR } = {}) {
  return gates.map((g) => {
    const mine = files.filter((f) => new RegExp(`(^|/)src/${g.layer}/`).test(f.file));
    const sum = (k) => mine.reduce((n, f) => n + f[k], 0);
    const lines = sum('lf') ? (100 * sum('lh')) / sum('lf') : 100;
    const branches = sum('brf') ? (100 * sum('brh')) / sum('brf') : 100;
    const expected = sources ? sources[g.layer] || [] : null;
    const missing = expected ? expected.filter((src) => !mine.some((f) => f.file.endsWith(src))) : [];
    const weak = mine.filter((f) => f.lf && (100 * f.lh) / f.lf < floor).map((f) => `${f.file.replace(/^.*?(src\/)/, '$1')} ${((100 * f.lh) / f.lf).toFixed(0)}%`);
    const empty = expected !== null && expected.length > 0 && mine.length === 0;
    const ok = !empty && !missing.length && !weak.length && lines >= g.lines && (g.branches === undefined || branches >= g.branches);
    return { layer: g.layer, files: mine.length, lines, branches, ok, need: g, missing, weak };
  });
}

/** Every .js file below src/<layer> (repo-relative, "/" separators). */
function sourcesOf(root, gates = GATES) {
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.js') ? [path.join(dir, e.name)] : []));
  return Object.fromEntries(gates.map((g) => {
    const dir = path.join(root, 'src', g.layer);
    return [g.layer, fs.existsSync(dir) ? walk(dir).map((f) => path.relative(root, f).replace(/\\/g, '/')) : []];
  }));
}

if (require.main === module) {
  const file = process.argv[2];
  if (!file || !fs.existsSync(file)) {
    console.error(`coverage-gate: lcov file missing (${file})`);
    process.exit(1);
  }
  const results = evaluate(parseLcov(fs.readFileSync(file, 'utf8')), GATES, { sources: sourcesOf(path.join(__dirname, '..')) });
  for (const r of results) {
    const need = `>= ${r.need.lines}% lines${r.need.branches !== undefined ? `, >= ${r.need.branches}% branches` : ''}`;
    console.log(`coverage ${r.ok ? 'ok  ' : 'FAIL'} src/${r.layer}: ${r.lines.toFixed(1)}% lines, ${r.branches.toFixed(1)}% branches (${need}, ${r.files} files)`);
    if (r.missing.length) console.log(`  not loaded by any test: ${r.missing.join(', ')}`);
    if (r.weak.length) console.log(`  below ${FILE_FLOOR}% lines: ${r.weak.join(', ')}`);
  }
  if (results.some((r) => !r.ok)) process.exit(1);
}

module.exports = { parseLcov, evaluate, sourcesOf, GATES, FILE_FLOOR };
