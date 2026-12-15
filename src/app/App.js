'use strict';
const path = require('node:path');
const { Health } = require('../core/Health');
const { ConfigService } = require('../core/ConfigService');
const { UserService } = require('../core/auth/UserService');
const { SessionManager, LoginThrottle } = require('../core/auth/SessionManager');
const { systemClock, systemTimer } = require('../core/ports');
const { DeviceRegistry } = require('../core/exec/DeviceRegistry');
const { TxGuard } = require('../core/exec/TxGuard');
const { StepExecutor } = require('../core/exec/StepExecutor');
const { ExecutionEngine } = require('../core/exec/ExecutionEngine');
const { BankSwitcher } = require('../core/exec/BankSwitcher');
const { SnapshotService } = require('../core/SnapshotService');
const { JsonFileStore } = require('../adapters/JsonFileStore');
const { ScryptHasher, cryptoRandom } = require('../adapters/ScryptHasher');
const { Dc3Connection } = require('../adapters/Dc3Connection');
const { FetchHttpClient } = require('../adapters/FetchHttpClient');
const { JsonlRunLog } = require('../adapters/JsonlRunLog');
const { HttpServer } = require('../server/HttpServer');
const { buildApiRoutes } = require('../server/ApiRoutes');
const { addExecRoutes } = require('../server/ExecRoutes');
const { addStationRoutes } = require('../server/StationRoutes');
const { LiveHub } = require('../server/LiveHub');
const pkg = require('../../package.json');

const PUBLIC_DIR = path.join(__dirname, '..', '..', 'public');
const SHARED_FILES = { '/shared/StepText.js': path.join(__dirname, '..', 'core', 'shared', 'StepText.js') };

/**
 * Composition root: the only place that creates concrete classes and wires them. Used by src/index.js (CLI,
 * Docker) and later by electron/main.js; tests call it with a temp data dir and a fake clock.
 * `createConnection` can replace the DC3 network adapter (tests).
 */
async function createApp({
  dataDir, clock = systemClock, timer = systemTimer, publicDir = PUBLIC_DIR, log = (m) => console.error(m),
  createConnection = (device) => new Dc3Connection(device, { log }),
} = {}) {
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

  // execution: registry (connections) -> guard (TX rules) -> executor (steps) -> engine (runs)
  const devices = new DeviceRegistry({ createConnection });
  const guard = new TxGuard({ clock, timer, devices });
  const runLog = new JsonlRunLog(path.join(dataDir, 'log'), { clock });
  const executor = new StepExecutor({ guard, devices, http: new FetchHttpClient(clock), log });
  const engine = new ExecutionEngine({
    config, executor, timer, clock, guard, log: runLog, onLogError: (e) => log(`run log: ${e.message}`),
  });
  const onLogError = (e) => log(`run log: ${e.message}`);
  const switcher = new BankSwitcher({ config, devices, guard, engine, log: runLog, clock, onLogError });
  const snapshots = new SnapshotService({ store, config, devices, engine, clock, log: runLog, onLogError });
  const applyDevices = (cfg) => {
    guard.configure(cfg.devices); // first: the guard must know a device before its link events arrive
    devices.configure(cfg.devices);
  };
  applyDevices(config.get());
  config.onChange((cfg) => applyDevices(cfg));

  const router = buildApiRoutes({ health, users, sessions, throttle, config });
  addExecRoutes(router, { devices, guard, engine, config, runLog });
  addStationRoutes(router, { switcher, engine, snapshots });
  const server = new HttpServer({ router, publicDir, sessions, users, sharedFiles: SHARED_FILES, log });
  const live = new LiveHub({ httpServer: server, devices, guard, engine, config, log });
  return {
    config, users, sessions, server, devices, guard, engine, runLog, switcher, snapshots,
    listen: (port, host) => server.listen(port, host),
    async close() {
      live.close();
      await engine.close();
      await devices.close();
      await server.close();
    },
  };
}

module.exports = { createApp };
