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
const { FlexRegistry } = require('../core/flex/FlexRegistry');
const { InterlockCoordinator } = require('../core/flex/InterlockCoordinator');
const { FrequencyRuleEngine, flexMembership } = require('../core/flex/FrequencyRuleEngine');
const { TokenService } = require('../core/auth/TokenService');
const { BackupService } = require('../core/BackupService');
const { DiscoveryService } = require('../core/DiscoveryService');
const { UpdateChecker } = require('../core/UpdateChecker');
const { resolveListen, networkState } = require('../core/NetworkSettings');
const { SimulatorService } = require('../core/sim/SimulatorService');
const { DeviceWatch } = require('../core/exec/DeviceWatch');
const { WebhookNotifier } = require('../core/WebhookNotifier');
const { JsonFileStore } = require('../adapters/JsonFileStore');
const { ScryptHasher, cryptoRandom } = require('../adapters/ScryptHasher');
const { Dc3Connection } = require('../adapters/Dc3Connection');
const { FlexConnection } = require('../adapters/FlexConnection');
const { FetchHttpClient } = require('../adapters/FetchHttpClient');
const { JsonlRunLog } = require('../adapters/JsonlRunLog');
const { UdpDiscovery } = require('../adapters/UdpDiscovery');
const { SimProcess } = require('../adapters/SimProcess');
const { HttpServer } = require('../server/HttpServer');
const { buildApiRoutes } = require('../server/ApiRoutes');
const { addExecRoutes } = require('../server/ExecRoutes');
const { addStationRoutes } = require('../server/StationRoutes');
const { addFlexRoutes } = require('../server/FlexRoutes');
const { addSystemRoutes } = require('../server/SystemRoutes');
const { addSimulatorRoutes } = require('../server/SimulatorRoutes');
const { addNotifyRoutes } = require('../server/NotifyRoutes');
const { LiveHub } = require('../server/LiveHub');
const pkg = require('../../package.json');

const PUBLIC_DIR = path.join(__dirname, '..', '..', 'public');
const SHARED_FILES = { '/shared/StepText.js': path.join(__dirname, '..', 'core', 'shared', 'StepText.js') };

/**
 * Composition root: the only place that creates concrete classes and wires them. Used by src/index.js (CLI,
 * Docker) and electron/main.js; tests call it with a temp data dir and a fake clock.
 * `createConnection` / `createRadio` can replace the DC3 / Flex network adapters (tests). `releaseUrl`: GitHub
 * "latest release" API URL for the update notice (null = no checks, the default for tests; src/index.js passes it).
 * `scanner`: IDiscovery for "Find devices" (default UdpDiscovery on 3334/4992/mDNS).
 * `createSimProcess`: ISimProcess of the built-in simulator (default: station-sim as a child process, data dir sim/).
 */
async function createApp({
  dataDir, clock = systemClock, timer = systemTimer, publicDir = PUBLIC_DIR, log = (m) => console.error(m),
  createConnection = (device) => new Dc3Connection(device, { log }),
  createRadio = (radio) => new FlexConnection(radio, { log }),
  releaseUrl = null, scanner = new UdpDiscovery(), createSimProcess = null,
} = {}) {
  if (!dataDir) throw new Error('dataDir is required');
  const newSimProcess = createSimProcess || (() => new SimProcess({ dir: path.join(dataDir, 'sim') }));
  const store = new JsonFileStore(dataDir);
  const config = new ConfigService(store);
  const users = new UserService(store, new ScryptHasher(), clock);
  await config.load();
  await users.load();
  const tokens = new TokenService(store, cryptoRandom, clock);
  await tokens.load();
  const sessions = new SessionManager(clock, cryptoRandom);
  users.onChange((event, name) => (event === 'replaced' ? sessions.destroyAll() : sessions.destroyUser(name)));
  const throttle = new LoginThrottle(clock);
  const tokenThrottle = new LoginThrottle(clock); // wrong /execute tokens per IP
  const health = new Health(pkg.name, pkg.version, () => clock.now());

  // execution: registries (connections) -> guard (TX rules, interlock) -> executor (steps) -> engine (runs)
  const onLogError = (e) => log(`run log: ${e.message}`);
  const devices = new DeviceRegistry({ createConnection });
  const radios = new FlexRegistry({ createConnection: createRadio });
  const interlocks = new InterlockCoordinator({ radios, timer, log });
  const guard = new TxGuard({ clock, timer, devices, radios, interlocks });
  const runLog = new JsonlRunLog(path.join(dataDir, 'log'), { clock });
  const http = new FetchHttpClient(clock);
  const appInfo = { name: pkg.name, version: pkg.version };
  const notifier = new WebhookNotifier({ config, http, clock, timer, app: appInfo, onError: log });
  // every writer logs through this tap: the notifier sees each entry (webhooks), the file gets it
  const eventLog = { append: (entry) => { notifier.observe(entry); return runLog.append(entry); } };
  const executor = new StepExecutor({ guard, devices, radios, http, log });
  const engine = new ExecutionEngine({ config, executor, timer, clock, guard, log: eventLog, onLogError });
  const switcher = new BankSwitcher({ config, devices, guard, engine, log: eventLog, clock, onLogError });
  const watch = new DeviceWatch({ devices, config, engine, timer, clock, log: eventLog, onLogError, onError: log });
  const snapshots = new SnapshotService({ store, config, devices, engine, clock, log: eventLog, onLogError });
  const rules = new FrequencyRuleEngine({ radios, engine, timer, clock, config, log: eventLog, onLogError, onError: log });
  const simulator = new SimulatorService({ createProcess: newSimProcess, timer, log });
  const applyDevices = (cfg) => {
    simulator.configure(cfg); // the simulated devices come up while their connections start retrying
    interlocks.configure(cfg.flexRadios);
    guard.configure(cfg.devices, flexMembership(cfg)); // first: the guard must know a device before its link events arrive
    devices.configure(cfg.devices);
    watch.configure();
    radios.configure(cfg.flexRadios);
    rules.configure(cfg.flexRadios);
  };
  const backup = new BackupService({ store, config, users, tokens, engine, clock, app: appInfo, log: eventLog, onLogError });
  const discovery = new DiscoveryService({ scanner, http, config });
  const updates = new UpdateChecker({ http, clock, timer, config, current: pkg.version, url: releaseUrl, onError: log });
  applyDevices(config.get());
  config.onChange((cfg) => applyDevices(cfg));

  const router = buildApiRoutes({ health, users, sessions, throttle, config });
  addExecRoutes(router, { devices, guard, engine, config, runLog });
  addStationRoutes(router, { switcher, engine, snapshots });
  addFlexRoutes(router, { radios, rules });
  // address in use (set by start/listen); the Settings "Network" card compares it with the stored settings
  const listening = { host: null, port: null, requestedPort: null, env: {} };
  const network = () => networkState(config.get().settings, listening);
  addSystemRoutes(router, { tokens, engine, throttle: tokenThrottle, backup, discovery, updates, clock, network });
  addSimulatorRoutes(router, { simulator, config });
  addNotifyRoutes(router, { notifier, watch, devices });
  const server = new HttpServer({ router, publicDir, sessions, users, sharedFiles: SHARED_FILES, log });
  const live = new LiveHub({ httpServer: server, devices, radios, rules, guard, engine, config, updates, simulator, watch, log });
  updates.start();
  return {
    config, users, sessions, server, devices, radios, interlocks, rules, guard, engine, runLog, switcher, snapshots,
    tokens, backup, discovery, updates, simulator, watch, notifier,
    async listen(port, host = '127.0.0.1', env = {}) {
      const actual = await server.listen(port, host);
      Object.assign(listening, { host, port: actual, requestedPort: port, env: { SSA_HOST: env.SSA_HOST, PORT: env.PORT } });
      return actual;
    },
    /** Listens where config.settings.network (or SSA_HOST / PORT in `env`) says. @returns {{host, port}} */
    async start(env = {}) {
      const { host, port } = resolveListen(config.get().settings, env);
      return { host, port: await this.listen(port, host, env) };
    },
    async close() {
      updates.stop();
      live.close();
      watch.close();
      notifier.close();
      await engine.close();
      await devices.close();
      await radios.close(); // removes the SSA² interlocks (plan: "interlock remove" when SSA² ends)
      await simulator.close();
      await server.close();
    },
  };
}

module.exports = { createApp };
