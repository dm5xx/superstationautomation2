'use strict';
const { quietBlocker } = require('./quietBlocker');

/** Refused for a known reason (HTTP 409). */
class RestartError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RestartError';
    this.status = 409;
  }
}

/**
 * "Restart SSA²" in Settings (user decision 2026-12-28). The process cannot start itself again: `restart` ends it in a
 * way that whoever started it (systemd, Docker, Electron) starts it anew. Without such a supervisor `restart` is null
 * and the button is not offered, because SSA² would just stay away.
 */
class RestartService {
  /** @param {{restart:(()=>void)|null, installer:{running:boolean}, engine, guard, config, radios}} deps */
  constructor({ restart, installer, engine, guard, config, radios }) {
    Object.assign(this, { restart, installer, engine, guard, config, radios });
    this.accepted = false;
  }

  get available() {
    return Boolean(this.restart);
  }

  /** Checks and reserves the restart; the caller answers the browser and then calls go(). */
  accept() {
    if (!this.restart) throw new RestartError('This installation cannot restart itself. Stop SSA² and start it again on its computer.');
    if (this.accepted) throw new RestartError('SSA² is already restarting.');
    if (this.installer.running) throw new RestartError('An update is being installed; SSA² restarts by itself.');
    const blocker = quietBlocker(this);
    if (blocker) throw new RestartError(`${blocker.text} Restart ${blocker.kind === 'tx' ? 'after TX' : 'when it has ended'}.`);
    this.accepted = true;
  }

  go() {
    this.restart();
  }
}

module.exports = { RestartService, RestartError };
