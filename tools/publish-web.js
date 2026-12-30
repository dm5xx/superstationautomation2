'use strict';
// npm run publish:web -- patch|minor|major   (maintainer, Windows, local)
// Update source of the Windows app and of Linux servers (user decision 2026-12-28): builds the installer and the signed
// Linux package of the next version and uploads both to the project's web folder.
// 1. checks: branch master, clean tree, in sync with origin; 2. all tests; 3. version, builds, signature;
// 4. commit + push; 5. upload: packages first, then the descriptions (latest.json, latest.yml, index.html), then the
// packages of older versions are removed. A failure before step 4 puts package.json / package-lock.json back.
// Packages hold program files only (LINUX_PATHS), never station data.
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { nextVersion, run } = require('./release');
const { sign, verify } = require('../src/core/update/UpdatePackage');

const ROOT = path.join(__dirname, '..');
const WEB = path.join(ROOT, 'dist', 'web');
const LINUX_PATHS = ['public', 'src', 'docs/manual', 'deploy/linux', 'package.json', 'package-lock.json', 'LICENSE'];
const TAR = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
const WINSCP = 'C:\\Program Files (x86)\\WinSCP\\WinSCP.com';

// own rules here switch off the login rules of the parent folder: this folder is public
const HTACCESS = `RewriteEngine On
RewriteCond %{HTTPS} !=on
RewriteCond %{HTTP:X-Forwarded-Proto} !=https
RewriteRule ^ https://%{HTTP_HOST}%{REQUEST_URI} [R=301,L]
<IfModule mod_headers.c>
  <FilesMatch "^(latest\\.json|latest\\.yml|index\\.html)$">
    Header set Cache-Control "no-cache"
  </FilesMatch>
</IfModule>
`;

const linuxName = (v) => `ssa2-${v}-linux.tar.gz`;
const setupName = (v) => `SSA2-Setup-${v}.exe`;

function describe(version, { size, sha256, signature }, now) {
  return {
    tag_name: `v${version}`, html_url: 'https://dm5xx.hamradioland.de/ssa2/', published: now,
    linux: { file: linuxName(version), size, sha256, signature }, windows: { file: setupName(version) },
  };
}

function page(version) {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>SuperStationAutomation² download</title>
<style>body{margin:0;background:#0f1012;color:#fff;font:16px/1.5 system-ui,sans-serif}main{max-width:640px;margin:10vh auto;padding:0 20px}
h1{color:#32cd32}a{color:#4da6ff}li{margin:10px 0}</style></head>
<body><main><h1>SuperStationAutomation²</h1><p>Version ${version}</p>
<ul><li><a href="${setupName(version)}">Windows installer</a></li><li><a href="${linuxName(version)}">Linux package</a></li></ul>
<p><a href="https://github.com/dm5xx/superstationautomation2/blob/master/docs/INSTALL.md">How to install</a></p>
<p>An installed SSA² finds new versions by itself (Settings, Update).</p></main></body></html>
`;
}

/** Runs a command; its output is shown only when it fails. */
function runQuiet(cmd, ...args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd: ROOT, shell: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    for (const x of [p.stdout, p.stderr]) x.on('data', (d) => { text = (text + d).slice(-20000); });
    p.on('close', (code) => {
      if (code === 0) { console.log(`ok: ${cmd} ${args.join(' ')}`); resolve(); } else { console.error(text); reject(new Error(`${cmd} ${args.join(' ')} failed`)); }
    });
  });
}

function buildLinux(version, privateKey) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssa2-pkg-'));
  try {
    const src = path.join(dir, 'src.tar');
    const app = path.join(dir, 'app');
    fs.mkdirSync(app);
    run('git', ['archive', '--format=tar', '-o', src, 'HEAD', ...LINUX_PATHS]);
    run(TAR, ['-xf', src, '-C', app]);
    for (const f of ['package.json', 'package-lock.json']) fs.copyFileSync(path.join(ROOT, f), path.join(app, f)); // new version
    run('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--prefix', `"${app}"`]);
    const out = path.join(WEB, linuxName(version));
    run(TAR, ['-czf', out, '-C', app, '.']);
    const buf = fs.readFileSync(out);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    const signature = sign(version, sha256, privateKey);
    verify({ version, sha256, signature }); // the key fits the public key inside SSA²
    return { size: buf.length, sha256, signature };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function upload(version, { session, path: remote }) {
  const q = (s) => `"${s}"`;
  const put = (names) => `put -nopreservetime ${names.map((n) => q(path.join(WEB, n))).join(' ')} ${q(`${remote}/`)}`;
  const script = path.join(WEB, '..', 'upload.txt');
  fs.writeFileSync(script, [
    'option confirm off', 'option batch continue', `open ${q(session)}`, `mkdir ${q(remote)}`, 'option batch abort', `cd ${q(remote)}`,
    put(['.htaccess', linuxName(version), setupName(version), `${setupName(version)}.blockmap`]),
    put(['latest.json', 'latest.yml', 'index.html']),
    `synchronize remote -delete -criteria=none ${q(WEB)} ${q(remote)}`, 'exit', '',
  ].join('\r\n'));
  try {
    run(WINSCP, [`/script=${script}`, '/nointeractiveinput']);
  } finally {
    fs.rmSync(script, { force: true });
  }
}

async function main(bump) {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const version = nextVersion(pkg.version, bump);
  const home = path.join(os.homedir(), '.ssh');
  const target = JSON.parse(fs.readFileSync(path.join(home, 'ssa2-publish.json'), 'utf8'));
  const key = fs.readFileSync(path.join(home, 'ssa2-update.key'), 'utf8');
  if (run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { capture: true }) !== 'master') throw new Error('publish from master only');
  if (run('git', ['status', '--porcelain'], { capture: true })) throw new Error('working tree not clean: commit first');
  run('git', ['fetch', 'origin']);
  if (run('git', ['rev-list', '--count', 'HEAD...origin/master'], { capture: true }) !== '0') throw new Error('master differs from origin/master');
  console.log(`\nPublish ${pkg.version} -> ${version}\n`);
  // one after the other: npm test uses every core, and the UI specs then miss their time limits (seen 2026-12-30)
  await runQuiet('npm', 'test');
  await runQuiet('npx', 'playwright', 'test', '--project=main', '--project=demo', '--workers=2');
  try {
    run('npm', ['version', version, '--no-git-tag-version']);
    fs.rmSync(path.join(ROOT, 'dist'), { recursive: true, force: true });
    fs.mkdirSync(WEB, { recursive: true });
    const linux = buildLinux(version, key);
    run('npx', ['electron-builder', '--win', 'nsis', '--publish', 'never']);
    for (const f of [setupName(version), `${setupName(version)}.blockmap`, 'latest.yml']) fs.copyFileSync(path.join(ROOT, 'dist', f), path.join(WEB, f));
    fs.writeFileSync(path.join(WEB, 'latest.json'), JSON.stringify(describe(version, linux, new Date().toISOString()), null, 2));
    fs.writeFileSync(path.join(WEB, 'index.html'), page(version));
    fs.writeFileSync(path.join(WEB, '.htaccess'), HTACCESS);
  } catch (e) {
    run('git', ['checkout', '--', 'package.json', 'package-lock.json']);
    throw e;
  }
  run('git', ['commit', '-am', `Version ${version}`]);
  run('git', ['push', 'origin', 'master']);
  upload(version, target);
  console.log(`\nDone: https://dm5xx.hamradioland.de/ssa2/ (${version}), files in ${WEB}`);
}

if (require.main === module) {
  main(process.argv[2]).catch((e) => {
    console.error(`\npublish: ${e.message}`);
    process.exit(1);
  });
}

module.exports = { LINUX_PATHS, describe, page };
