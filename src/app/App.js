'use strict';
const path = require('node:path');
const { Health } = require('../core/Health');
const { ConfigService } = require('../core/ConfigService');
const { UserService } = require('../core/auth/UserService');
const { SessionManager, LoginThrottle } = require('../core/auth/SessionManager');
const { systemClock } = require('../core/ports');
const { JsonFileStore } = require('../adapters/JsonFileStore');
const { ScryptHasher, cryptoRandom } = require('../adapters/ScryptHasher');
const { HttpServer } = require('../server/HttpServer');
const { buildApiRoutes } = require('../server/ApiRoutes');
const pkg = require('../../package.json');

const PUBLIC_DIR = path.join(__dirname, '..', '..', 'public');

/**
 * Composition root: the only place that creates concrete classes and wires them. Used by src/index.js (CLI,
 * Docker) and later by electron/main.js; tests call it with a temp data dir and a fake clock.
 */
async function createApp({ dataDir, clock = systemClock, publicDir = PUBLIC_DIR, log } = {}) {
  if (!dataDir) throw new Error('dataDir is required');
  const store = new JsonFileStore(dataDir);
  const config = new ConfigService(store);
  const users = new UserService(store, new ScryptHasher(), clock);
  await config.load();
  await users.load();
  const sessions = new SessionManager(clock, cryptoRandom);
  users.onChange((event, name) => sessions.destroyUser(name));
  const throttle = new LoginThrottle(clock);
  const health = new Health(pkg.name, pkg.version, () => clock.now());
  const router = buildApiRoutes({ health, users, sessions, throttle, config });
  const server = new HttpServer({ router, publicDir, sessions, users, log });
  return {
    config, users, sessions, server,
    listen: (port, host) => server.listen(port, host),
    close: () => server.close(),
  };
}

module.exports = { createApp };
