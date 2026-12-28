'use strict';
const { quietBlocker } = require('../system/quietBlocker');
const { MAX_BYTES, verify } = require('./UpdatePackage');

/** Refused for a known reason (HTTP 409). */
class UpdateError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UpdateError';
    this.status = 409;
  }
}

/**
 * "Install update" of a Linux server (user decision 2026-12-28): downloads the signed package into the hand-over
 * folder and leaves a request there. SSA² runs without rights on its own program files; the systemd unit
 * ssa2-update (deploy/linux) sees the request, checks the package AGAIN as root, swaps the program and restarts SSA².
 * Station data is never part of a package.
 */
class UpdateInstaller {
  /**
   * @param {{inbox:import('../ports').IUpdateInbox|null, updates:import('../UpdateChecker').UpdateChecker, engine, guard,
   *          config, radios, publicKey?:string}} deps  inbox null = this installation cannot update itself
   */
  constructor({ inbox, updates, engine, guard, config, radios, publicKey }) {
    Object.assign(this, { inbox, updates, engine, guard, config, radios, publicKey });
    this.running = false;
  }

  /** The restart cuts connections, chains and interlocks: only while nothing runs and nobody transmits. */
  #assertQuiet() {
    const blocker = quietBlocker(this);
    if (blocker) throw new UpdateError(`${blocker.text} Install the update ${blocker.kind === 'tx' ? 'after TX' : 'when it has ended'}.`);
  }

  /** @returns {Promise<{version:string}>} resolves when the request is handed over; the restart follows */
  async install() {
    if (!this.inbox) throw new UpdateError('This installation cannot update itself.');
    if (this.running) throw new UpdateError('The update is already being installed.');
    this.running = true;
    try {
      this.#assertQuiet();
      const st = await this.updates.check(); // newest description, not yesterday's
      if (st.error) throw new UpdateError(st.error);
      if (!st.newer) throw new UpdateError('SSA² is up to date.');
      const pkg = this.updates.package;
      if (!pkg) throw new UpdateError(`Version ${st.latest} has no Linux package.`);
      verify({ version: st.latest, ...pkg }, this.publicKey);
      const got = await this.inbox.download(new URL(pkg.file, this.updates.url).href, Math.min(pkg.size, MAX_BYTES));
      if (got.size !== pkg.size || got.sha256 !== pkg.sha256) throw new UpdateError('The downloaded package is damaged. Try again.');
      this.#assertQuiet(); // the download took a while
      await this.inbox.request({ version: st.latest, sha256: pkg.sha256, signature: pkg.signature });
      return { version: st.latest };
    } finally {
      this.running = false;
    }
  }
}

module.exports = { UpdateInstaller, UpdateError };
