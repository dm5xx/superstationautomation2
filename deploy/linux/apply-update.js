'use strict';
// Root helper of the Linux installation, started by ssa2-update.path when SSA² left an update request.
// SSA² itself is not trusted here: the package is copied away from its folder first, then signature, hash and version
// are checked on the copy. Files of the service user are only touched AS that user (no symlink tricks against root).
// 1. unpack next to the program, 2. stop, keep the JSON data aside, swap, start, 3. wait until the new version answers;
// if it does not (or lands in recovery mode): old program and old JSON data come back.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { MAX_BYTES, VERSION, verify } = require('../../src/core/update/UpdatePackage');

const newer = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};

/** Reads a regular file of the service user: no link, no pipe, at most `max` bytes. */
function readUntrusted(file, max) {
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0);
  const fd = fs.openSync(file, flags);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > max) throw new Error(`${path.basename(file)} is not usable`);
    const buf = Buffer.alloc(st.size);
    let at = 0;
    while (at < buf.length) {
      const n = fs.readSync(fd, buf, at, buf.length - at, at);
      if (!n) break;
      at += n;
    }
    return buf.subarray(0, at);
  } finally {
    fs.closeSync(fd);
  }
}

/** Real system calls; the tests pass their own. */
function systemOps({ service, user, port }) {
  const run = (cmd, args, input) => execFileSync(cmd, args, { stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'inherit'], input });
  return {
    stop: () => run('systemctl', ['stop', service]),
    start: () => run('systemctl', ['start', service]),
    asUser: (script, args, input) => run('runuser', ['-u', user, '--', 'sh', '-c', script, 'sh', ...args], input),
    unpack: (file, dir) => run('tar', ['-xzf', file, '-C', dir, '--no-same-owner', '--no-same-permissions']),
    /** Version that answers on /api/status; null = nothing usable (recovery mode has no /api/status). */
    async version() {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/status`, { signal: AbortSignal.timeout(2000) });
        return res.status === 200 ? (await res.json()).app.version : null;
      } catch {
        return null;
      }
    },
    sleep: (ms) => new Promise((r) => { setTimeout(r, ms); }),
  };
}

// data files a new version may migrate at its start; logs and backups stay where they are
const SAVE = 'cd "$1" && rm -rf update/keep && mkdir -p update/keep && for f in *.json snapshots; do if [ -e "$f" ]; then cp -a "$f" update/keep/ || exit 1; fi; done';
// copy first, then swap: a copy that fails (disk full) leaves the file in the data folder as it is
const RESTORE = 'cd "$1/update/keep" && for f in * ; do if [ -e "$f" ]; then rm -rf "$1/.restore.tmp" && cp -a "$f" "$1/.restore.tmp" && rm -rf "$1/$f" && mv "$1/.restore.tmp" "$1/$f" || exit 1; fi; done';
const RESULT = 'cd "$1" && rm -rf keep package.tar.gz && cat > result.json';
const RESULT_KEEP = 'cd "$1" && rm -rf package.tar.gz && cat > result.json'; // update/keep is the only copy of the old JSON data

/**
 * The way back after a failed update: stop, old program into its place, old JSON data back, start. Never throws;
 * returns what is true afterwards. `swapped`: the program folder was moved away; `saved`: update/keep was written.
 * @returns {{programBack:boolean, dataBack:boolean, stopped:boolean, started:boolean, newInPlace:boolean, errors:object}}
 */
function goBack({ ops, appDir, dataDir, work, swapped, saved }) {
  // not swapped: the new version never ran, so program and data are still the old ones
  const f = { programBack: !swapped, dataBack: !swapped, stopped: false, started: false, newInPlace: false, errors: {} };
  const step = (name, fn) => {
    try {
      fn();
      return true;
    } catch (e) {
      f.errors[name] = e.message;
      return false;
    }
  };
  f.stopped = step('stop', () => ops.stop());
  if (swapped) {
    f.programBack = step('program', () => {
      if (fs.existsSync(appDir)) fs.renameSync(appDir, path.join(work, 'failed'));
      fs.renameSync(path.join(work, 'old'), appDir);
    });
    f.newInPlace = !f.programBack && fs.existsSync(appDir);
    f.dataBack = !saved || step('data', () => ops.asUser(RESTORE, [dataDir]));
  }
  // nothing to start when the old program is not in its place: whatever lies there is not what ran before
  if (f.programBack) f.started = step('start', () => ops.start());
  return f;
}

/** The result text of a failed update, built from the facts of goBack() only. */
function wayBackText(reason, installed, f, { appDir, old, keep }) {
  const parts = [reason];
  if (f.programBack) {
    if (!f.stopped) parts.push(`the failed version could not be stopped (${f.errors.stop})`);
    parts.push(f.started ? `version ${installed} was started again` : `version ${installed} is back in ${appDir} but could not be started (${f.errors.start})`);
  } else {
    const state = f.stopped ? 'SSA² is stopped' : `SSA² could not be stopped (${f.errors.stop})`;
    const how = f.newInPlace ? `move ${appDir} away first, then move ${old} to ${appDir}` : `move ${old} to ${appDir}`;
    parts.push(`going back to ${installed} failed (${f.errors.program}). ${state}; the old program is in ${old}: ${how} and start the service`);
  }
  if (!f.dataBack) parts.push(`the JSON data of before the update could not be put back (${f.errors.data}): they are kept in ${keep}`);
  return parts.join('; ');
}

/** @returns {Promise<{version:string|null, ok:boolean, message:string}>} */
async function applyUpdate({ appDir, dataDir, ops, publicKey, waitS = 40, log = console.log }) {
  const inbox = path.join(dataDir, 'update');
  let version = null;
  let work = null;
  let keepWork = false; // the way back failed: `work` holds the old program
  let keepData = false; // the old JSON data are not back: update/keep is their only copy
  let out;
  try {
    const raw = readUntrusted(path.join(inbox, 'request.json'), 4096);
    ops.asUser('rm -f "$1/request.json"', [inbox]); // first of all: a broken request must not start us again and again
    const req = JSON.parse(raw.toString('utf8'));
    verify(req, publicKey);
    version = req.version;
    const installed = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8')).version;
    if (!VERSION.test(installed) || !newer(version, installed)) throw new Error(`${version} is not newer than ${installed}`);
    const pkg = readUntrusted(path.join(inbox, 'package.tar.gz'), MAX_BYTES);
    if (crypto.createHash('sha256').update(pkg).digest('hex') !== req.sha256) throw new Error('the package does not match its signature');

    work = fs.mkdtempSync(path.join(path.dirname(appDir), '.update-')); // same disk: the swap is a rename
    fs.writeFileSync(path.join(work, 'p.tar.gz'), pkg);
    fs.mkdirSync(path.join(work, 'app'), { mode: 0o755 });
    ops.unpack(path.join(work, 'p.tar.gz'), path.join(work, 'app'));
    const fresh = path.join(work, 'app');
    if (JSON.parse(fs.readFileSync(path.join(fresh, 'package.json'), 'utf8')).version !== version) throw new Error('the package holds another version');

    const old = path.join(work, 'old');
    let swapped = false;
    let saved = false;
    ops.stop();
    try {
      ops.asUser(SAVE, [dataDir]);
      saved = true;
      fs.renameSync(appDir, old);
      swapped = true;
      fs.renameSync(fresh, appDir);
      ops.start();
      let seen = null;
      for (let i = 0; i < waitS && seen !== version; i++) {
        await ops.sleep(1000);
        seen = await ops.version();
      }
      if (seen !== version) throw new Error(`version ${version} did not start`);
      out = { version, ok: true, message: `Updated from ${installed} to ${version}.` };
    } catch (e) {
      log(`update failed, going back to ${installed}: ${e.message}`);
      const facts = goBack({ ops, appDir, dataDir, work, swapped, saved });
      keepWork = !facts.programBack;
      keepData = !facts.dataBack;
      throw new Error(wayBackText(e.message, installed, facts, { appDir, old, keep: path.join(inbox, 'keep') }));
    }
  } catch (e) {
    out = { version, ok: false, message: e.message };
  }
  // never delete the only copy of the program
  if (work && !keepWork && fs.existsSync(path.join(appDir, 'package.json'))) fs.rmSync(work, { recursive: true, force: true });
  try {
    ops.asUser(keepData ? RESULT_KEEP : RESULT, [inbox], JSON.stringify({ ...out, at: new Date().toISOString() }));
  } catch (e) {
    log(`result: ${e.message}`);
  }
  log(out.message);
  return out;
}

if (require.main === module) {
  const env = process.env;
  applyUpdate({
    appDir: env.SSA_APP_DIR || '/opt/ssa2/app', dataDir: env.SSA_DATA_DIR || '/var/lib/ssa2',
    ops: systemOps({ service: env.SSA_SERVICE || 'ssa2', user: env.SSA_USER || 'ssa2', port: env.PORT || '3000' }),
  }).then((r) => process.exit(r.ok ? 0 : 1), (e) => { console.error(e); process.exit(1); });
}

module.exports = { applyUpdate, SAVE, RESTORE };
