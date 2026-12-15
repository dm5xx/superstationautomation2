'use strict';
// Coverage gate of `npm test` (user decision 2026-12-15, practices/node-web-app.md): reads the lcov file written by
// node --test --experimental-test-coverage and fails when a layer is below its minimum.
// Usage: node tools/coverage-gate.js <lcov.info>
const fs = require('node:fs');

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

/** @returns {{layer, lines, branches, ok, need}[]} */
function evaluate(files, gates = GATES) {
  return gates.map((g) => {
    const mine = files.filter((f) => new RegExp(`(^|/)src/${g.layer}/`).test(f.file));
    const sum = (k) => mine.reduce((n, f) => n + f[k], 0);
    const lines = sum('lf') ? (100 * sum('lh')) / sum('lf') : 100;
    const branches = sum('brf') ? (100 * sum('brh')) / sum('brf') : 100;
    const ok = lines >= g.lines && (g.branches === undefined || branches >= g.branches);
    return { layer: g.layer, files: mine.length, lines, branches, ok, need: g };
  });
}

if (require.main === module) {
  const file = process.argv[2];
  if (!file || !fs.existsSync(file)) {
    console.error(`coverage-gate: lcov file missing (${file})`);
    process.exit(1);
  }
  const results = evaluate(parseLcov(fs.readFileSync(file, 'utf8')));
  for (const r of results) {
    const need = `>= ${r.need.lines}% lines${r.need.branches !== undefined ? `, >= ${r.need.branches}% branches` : ''}`;
    console.log(`coverage ${r.ok ? 'ok  ' : 'FAIL'} src/${r.layer}: ${r.lines.toFixed(1)}% lines, ${r.branches.toFixed(1)}% branches (${need}, ${r.files} files)`);
  }
  if (results.some((r) => !r.ok)) process.exit(1);
}

module.exports = { parseLcov, evaluate, GATES };
