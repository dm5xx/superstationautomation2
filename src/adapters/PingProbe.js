'use strict';
const { execFile } = require('node:child_process');

const COUNT = 3;
const PROOF = {
  // Linux (iputils, busybox): the summary line proves that the packets went out
  unix: (out) => {
    const m = /(\d+) packets transmitted, (\d+) (?:packets )?received/.exec(out);
    return m && Number(m[1]) === COUNT ? { reply: Number(m[2]) > 0 } : null;
  },
  // Windows output is localised: a reply carries TTL=, "sent = 3" proves the packets went out. The exit code is
  // useless here ("destination host unreachable" counts as an answer).
  win32: (out) => {
    if (/TTL=/i.test(out)) return { reply: true };
    return new RegExp(`=\\s*${COUNT},`).test(out) && !/failed|fehler/i.test(out) ? { reply: false } : null;
  },
};

/**
 * IPing on the `ping` program of the system: three echo requests, `reply` = at least one was answered. "No answer"
 * may switch off the mains of a computer, so it is only reported when the summary of ping proves that the requests
 * were sent; everything else (no permission, no network, ping missing, cut off by the timeout) throws.
 */
class PingProbe {
  constructor({ exec = execFile, platform = process.platform } = {}) {
    this.exec = exec;
    this.platform = platform;
  }

  /** @returns {Promise<{reply:boolean}>} */
  ping(host, { timeoutMs, signal } = {}) {
    const win = this.platform === 'win32';
    const args = win ? ['-n', String(COUNT), '-w', '1000', host] : ['-c', String(COUNT), '-W', '1', host];
    const options = { timeout: timeoutMs, signal, windowsHide: true, env: { ...process.env, LC_ALL: 'C' } };
    return new Promise((resolve, reject) => {
      this.exec('ping', args, options, (error, stdout = '', stderr = '') => {
        if (signal && signal.aborted) return reject(signal.reason);
        if (error && error.killed) return reject(new Error(`ping ${host}: not finished within ${timeoutMs} ms`));
        const result = PROOF[win ? 'win32' : 'unix'](String(stdout));
        if (result) return resolve(result);
        const why = String(stderr).trim() || String(stdout).trim().split('\n').pop() || (error && error.message) || 'no result';
        return reject(new Error(`ping ${host} failed: ${why}`));
      });
    });
  }
}

module.exports = { PingProbe };
