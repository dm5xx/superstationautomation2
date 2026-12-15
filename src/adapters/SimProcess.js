'use strict';
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');

const START_TIMEOUT_MS = 15000;
const STOP_TIMEOUT_MS = 3000;

/**
 * ISimProcess (core/sim/SimulatorService): station-sim (GPL-2.0, github.com/dm5xx/station-sim) as a separate child
 * process (user decision 2026-12-15: no GPL code in the SSA² process). Writes the spec to <dir>/sim.config.json and
 * forks station-sim's cli.js with an IPC channel; the child answers {type:'ready', control} or {type:'error', message}
 * and stops when the channel closes. In Electron, fork runs the Electron binary as Node (ELECTRON_RUN_AS_NODE).
 */
class SimProcess extends EventEmitter {
  constructor({ dir, cliPath = require.resolve('station-sim/src/cli.js'), fork = childProcess.fork, startTimeoutMs = START_TIMEOUT_MS }) {
    super();
    Object.assign(this, { dir, cliPath, fork, startTimeoutMs });
    this.child = null;
    this.exited = null; // promise of the exit code
    this.stderr = '';
  }

  async start(spec) {
    if (this.child) throw new Error('already started');
    await fs.promises.mkdir(this.dir, { recursive: true });
    const file = path.join(this.dir, 'sim.config.json');
    await fs.promises.writeFile(file, JSON.stringify(spec, null, 2));
    const child = this.fork(this.cliPath, ['--config', file], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true });
    this.child = child;
    this.exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
    if (child.stderr) child.stderr.on('data', (d) => { this.stderr = (this.stderr + d).slice(-2000); });
    let timer = null;
    try {
      const msg = await new Promise((resolve, reject) => {
        child.once('message', resolve);
        child.once('error', reject);
        this.exited.then((code) => reject(new Error(`exited with code ${code}${this.stderr ? `: ${this.stderr.trim()}` : ''}`)));
        timer = setTimeout(() => reject(new Error(`no answer within ${this.startTimeoutMs} ms`)), this.startTimeoutMs);
      });
      if (!msg || msg.type !== 'ready') throw new Error(msg && msg.message ? msg.message : 'unexpected answer');
      this.exited.then((code) => { if (this.child === child) this.emit('exit', code); });
      return { control: msg.control || null };
    } catch (e) {
      await this.stop();
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  async stop() {
    const child = this.child;
    if (!child) return;
    this.child = null;
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (child.connected) child.disconnect();
    let timer = null;
    const done = await Promise.race([
      this.exited.then(() => true),
      new Promise((resolve) => { timer = setTimeout(() => resolve(false), STOP_TIMEOUT_MS); }),
    ]);
    clearTimeout(timer);
    if (!done) {
      child.kill();
      await this.exited;
    }
  }
}

module.exports = { SimProcess };
