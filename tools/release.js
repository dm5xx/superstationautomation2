'use strict';
// npm run release -- patch|minor|major   (maintainer, Windows, local; no GitHub Actions)
// 1. checks: bump argument, branch master, clean tree, in sync with origin, gh logged in
// 2. npm test + npm run test:ui
// 3. version in package.json / package-lock.json, NSIS installer (electron-builder, --publish never)
// 4. commit "Release vX.Y.Z" + tag vX.Y.Z, push both
// 5. PUBLISHED GitHub release vX.Y.Z via gh: installer, .blockmap, latest.yml (read by electron-updater; the
//    update notice and docker/update.sh read releases/latest)
// A failure before step 4 puts package.json / package-lock.json back; nothing was pushed then.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const BUMPS = ['patch', 'minor', 'major'];

function nextVersion(current, bump) {
  if (!BUMPS.includes(bump)) throw new Error('usage: npm run release -- patch, minor or major');
  const [maj, min, pat] = current.split('.').map(Number);
  if (bump === 'major') return `${maj + 1}.0.0`;
  if (bump === 'minor') return `${maj}.${min + 1}.0`;
  return `${maj}.${min}.${pat + 1}`;
}

// npm/npx are .cmd files on Windows and need a shell; git and gh must not get one (it would split "Release vX").
function run(cmd, args, { capture = false } = {}) {
  console.log(`> ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit', shell: process.platform === 'win32' && ['npm', 'npx'].includes(cmd), encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (exit ${r.status})`);
  return capture ? r.stdout.trim() : '';
}

function main(bump) {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const version = nextVersion(pkg.version, bump);
  const tag = `v${version}`;
  if (run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { capture: true }) !== 'master') throw new Error('release from master only');
  if (run('git', ['status', '--porcelain'], { capture: true })) throw new Error('working tree not clean: commit or stash first');
  run('git', ['fetch', 'origin', '--tags']);
  if (run('git', ['rev-list', '--count', 'HEAD...origin/master'], { capture: true }) !== '0') throw new Error('master differs from origin/master: pull/push first');
  if (run('git', ['tag', '--list', tag], { capture: true })) throw new Error(`tag ${tag} exists already`);
  run('gh', ['auth', 'status']);
  console.log(`\nRelease ${pkg.version} -> ${version}\n`);

  run('npm', ['test']);
  run('npm', ['run', 'test:ui']);
  run('npm', ['version', version, '--no-git-tag-version']);
  const files = [`SSA2-Setup-${version}.exe`, `SSA2-Setup-${version}.exe.blockmap`, 'latest.yml'].map((f) => path.join('dist', f));
  try {
    fs.rmSync(path.join(ROOT, 'dist'), { recursive: true, force: true });
    run('npx', ['electron-builder', '--win', 'nsis', '--publish', 'never']);
    for (const f of files) if (!fs.existsSync(path.join(ROOT, f))) throw new Error(`build output missing: ${f}`);
  } catch (e) {
    run('git', ['checkout', '--', 'package.json', 'package-lock.json']);
    throw e;
  }

  run('git', ['commit', '-am', `Release ${tag}`]);
  run('git', ['tag', '-a', tag, '-m', `Release ${tag}`]);
  run('git', ['push', 'origin', 'master', tag]);
  run('gh', ['release', 'create', tag, ...files, '--title', tag, '--generate-notes', '--verify-tag']);
  console.log(`\nDone: https://github.com/dm5xx/superstationautomation2/releases/tag/${tag}`);
}

if (require.main === module) {
  try {
    main(process.argv[2]);
  } catch (e) {
    console.error(`\nrelease: ${e.message}`);
    process.exit(1);
  }
}

module.exports = { nextVersion, run };
