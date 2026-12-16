'use strict';
const { systemClock } = require('../core/ports');
const { LoginThrottle } = require('../core/auth/SessionManager');
const { RecoveryService } = require('../core/backup/RecoveryService');
const { resolveListen } = require('../core/NetworkSettings');
const { ScryptHasher } = require('../adapters/ScryptHasher');
const { HttpServer } = require('../server/HttpServer');
const { Router } = require('../server/Router');
const { addRecoveryRoutes } = require('../server/RecoveryRoutes');

/**
 * SSA² in recovery mode (phase 10): only the recovery page and its API, no devices, radios, chains or sessions.
 * Same outer shape as the station app (listen/start/close, config getter), so src/index.js and Electron need not
 * know. After a restore it closes its server and starts the station (`restart()` = createApp again) on the same
 * address; from then on every call goes to the station.
 */
function createRecoveryApp({ opts, store, backups, error, app, audit, publicDir, sharedFiles, sharedDirs, restart }) {
  const clock = opts.clock || systemClock;
  const log = opts.log || ((m) => console.error(m));
  const recovery = new RecoveryService({ store, backups, hasher: new ScryptHasher(), clock, app, error, audit });
  const throttle = new LoginThrottle(clock);
  const router = new Router();
  const server = new HttpServer({
    router, publicDir, sessions: { touch: () => null }, users: { find: () => null }, sharedFiles, sharedDirs, log,
  });
  let station = null;
  let address = null;
  let restarting = null;

  const facade = {
    recovery: true,
    error,
    service: recovery,
    get station() { return station; },
    get config() { return station ? station.config : null; },
    async listen(port, host = '127.0.0.1', env = {}) {
      if (station) return station.listen(port, host, env);
      const actual = await server.listen(port, host);
      address = { port: actual, host, env };
      return actual;
    },
    /** Listens where the stored network settings say, as far as config.json can still be read. */
    async start(env = {}) {
      let settings = {};
      try {
        const raw = await store.read('config.json');
        if (raw && raw.settings && typeof raw.settings === 'object') settings = raw.settings;
      } catch { /* unreadable: defaults */ }
      const { host, port } = resolveListen(settings, env);
      return { host, port: await this.listen(port, host, env) };
    },
    /** Called after a restore: the station takes over the address. */
    restart() {
      if (!restarting) {
        restarting = (async () => {
          await server.close();
          station = await restart();
          await station.listen(address.port, address.host, address.env);
          log(`recovery: restored, ${station.recovery ? 'still in recovery mode' : 'SSA² started'}`);
          return station;
        })();
      }
      return restarting;
    },
    async close() {
      if (restarting) await restarting.catch(() => {});
      if (station) return station.close();
      return server.close();
    },
  };
  addRecoveryRoutes(router, {
    recovery, throttle, app, onRestored: () => facade.restart().catch((e) => log(`recovery restart failed: ${e.stack || e}`)),
  });
  return facade;
}

module.exports = { createRecoveryApp };
