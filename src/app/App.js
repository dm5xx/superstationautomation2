'use strict';
const path = require('node:path');
const os = require('node:os');
const { Health } = require('../core/Health');
const { ConfigService } = require('../core/ConfigService');
const { UserService } = require('../core/auth/UserService');
const { SessionManager, LoginThrottle } = require('../core/auth/SessionManager');
const { systemClock, systemTimer } = require('../core/ports');
const { DeviceRegistry } = require('../core/exec/DeviceRegistry');
const { TxGuard } = require('../core/exec/TxGuard');
const { StepExecutor } = require('../core/exec/StepExecutor');
const { ExecutionEngine } = require('../core/exec/ExecutionEngine');
const { Scheduler } = require('../core/exec/Scheduler');
const { BankSwitcher } = require('../core/exec/BankSwitcher');
const { SnapshotService } = require('../core/SnapshotService');
const { FlexRegistry } = require('../core/flex/FlexRegistry');
const { InterlockCoordinator } = require('../core/flex/InterlockCoordinator');
const { ProgramMemory } = require('../core/flex/ProgramMemory');
const { RadioService } = require('../core/flex/RadioService');
const { LoggerRegistry } = require('../core/logger/LoggerRegistry');
const { FrequencyRuleEngine, flexMembership, SOURCES } = require('../core/flex/FrequencyRuleEngine');
const { RuleOrder } = require('../core/flex/RuleSwitcher');
const { LanAccess } = require('../core/net/LanAccess');
const { RelayService } = require('../core/relay/RelayService');
const { BackupService } = require('../core/BackupService');
const { DiscoveryService } = require('../core/DiscoveryService');
const { UpdateChecker } = require('../core/UpdateChecker');
const { UpdateInstaller } = require('../core/update/UpdateInstaller');
const { resolveListen, networkState } = require('../core/NetworkSettings');
const { SimulatorService } = require('../core/sim/SimulatorService');
const { DeviceWatch } = require('../core/exec/DeviceWatch');
const { WebhookNotifier } = require('../core/WebhookNotifier');
const { BackupStore } = require('../core/backup/BackupStore');
const { DataUpgrade, StartupError } = require('../core/backup/DataUpgrade');
const { createRecoveryApp } = require('./RecoveryApp');
const { AuditTrail } = require('../core/AuditTrail');
const { TransferService } = require('../core/backup/TransferService');
const { ResetService } = require('../core/backup/ResetService');
const { CloneService } = require('../core/backup/CloneService');
const { AssistantService } = require('../core/assistant/AssistantService');
const { addAssistantRoutes } = require('../server/AssistantRoutes');
const { addDataRoutes } = require('../server/DataRoutes');
const { addOverviewRoutes } = require('../server/OverviewRoutes');
const { StatusService } = require('../core/StatusService');
const { OverviewLayout } = require('../core/OverviewLayout');
const { JsonFileStore } = require('../adapters/JsonFileStore');
const { ScryptHasher, cryptoRandom, cryptoDigest } = require('../adapters/ScryptHasher');
const { AntennaGeniusConnection } = require('../adapters/AntennaGeniusConnection');
const { Dc3Connection } = require('../adapters/Dc3Connection');
const { FlexConnection } = require('../adapters/FlexConnection');
const { LoggerUdpReceiver } = require('../adapters/LoggerUdpReceiver');
const { FetchHttpClient } = require('../adapters/FetchHttpClient');
const { JsonlRunLog } = require('../adapters/JsonlRunLog');
const { PingProbe } = require('../adapters/PingProbe');
const { UdpDiscovery } = require('../adapters/UdpDiscovery');
const { UpdateInbox } = require('../adapters/UpdateInbox');
const { RelayTunnel } = require('../adapters/RelayTunnel');
const { SimProcess } = require('../adapters/SimProcess');
const { HttpServer } = require('../server/HttpServer');
const { buildApiRoutes } = require('../server/ApiRoutes');
const { addExecRoutes } = require('../server/ExecRoutes');
const { addStationRoutes } = require('../server/StationRoutes');
const { addFlexRoutes } = require('../server/FlexRoutes');
const { addLoggerRoutes } = require('../server/LoggerRoutes');
const { addSystemRoutes } = require('../server/SystemRoutes');
const { addRelayRoutes } = require('../server/RelayRoutes');
const { addSimulatorRoutes } = require('../server/SimulatorRoutes');
const { addNotifyRoutes } = require('../server/NotifyRoutes');
const { ChainForecast } = require('../core/exec/ChainForecast');
const { ButtonStates } = require('../core/exec/ButtonStates');
const { RestartService } = require('../core/system/RestartService');
const { LiveHub } = require('../server/LiveHub');
const { addScheduleRoutes } = require('../server/ScheduleRoutes');
const { DeckHub } = require('../server/DeckHub');
const { WebSockets } = require('../server/WebSockets');
const { PluginPackage } = require('../core/deck/PluginPackage');
const { addStreamDeckRoutes } = require('../server/StreamDeckRoutes');
const { readFolder } = require('../adapters/readFolder');
const pkg = require('../../package.json');

const PUBLIC_DIR = path.join(__dirname, '..', '..', 'public');
const SHARED_FILES = {
  '/shared/StepText.js': path.join(__dirname, '..', 'core', 'shared', 'StepText.js'),
  '/shared/ChainTemplates.js': path.join(__dirname, '..', 'core', 'shared', 'ChainTemplates.js'),
  '/shared/Dashboards.js': path.join(__dirname, '..', 'core', 'shared', 'Dashboards.js'),
  '/shared/Contrast.js': path.join(__dirname, '..', 'core', 'shared', 'Contrast.js'),
  '/shared/BankLabels.js': path.join(__dirname, '..', 'core', 'shared', 'BankLabels.js'),
  '/shared/DeckArt.js': path.join(__dirname, '..', 'core', 'shared', 'DeckArt.js'),
  '/shared/ScheduleTimes.js': path.join(__dirname, '..', 'core', 'shared', 'ScheduleTimes.js'),
  '/shared/FlexRules.js': path.join(__dirname, '..', 'core', 'shared', 'FlexRules.js'),
  '/shared/ManualLinks.js': path.join(__dirname, '..', 'core', 'shared', 'ManualLinks.js'),
  // Markdown renderer of the Help tab (phase 14; marked exports only its ESM build)
  '/vendor/marked.esm.js': require.resolve('marked'),
};
/** The plugin for the Elgato software; SSA² packs it with its own address (Settings > StreamDeck). */
const PLUGIN_DIR = path.join(__dirname, '..', 'streamdeck');
/** Folders served as they are: the user manual (Help tab, phase 14; shipped in Electron and Docker too). */
const SHARED_DIRS = { '/manual/': path.join(__dirname, '..', '..', 'docs', 'manual') };

/**
 * Composition root: the only place that creates concrete classes and wires them. Used by src/index.js (CLI,
 * Docker) and electron/main.js; tests call it with a temp data dir and a fake clock.
 * `createConnection` / `createRadio` can replace the DC3 / Flex network adapters (tests). `releaseUrl`: GitHub
 * "latest release" API URL for the update notice (null = no checks, the default for tests; src/index.js passes it).
 * `scanner`: IDiscovery for "Find devices" (default UdpDiscovery on 3334/4992/mDNS).
 * `loggerReceiver`: ILoggerReceiver for the contest loggers (default: a UDP port).
 * `createSimProcess`: ISimProcess of the built-in simulator (default: station-sim as a child process, data dir sim/).
 * `ping`: IPing of the "Ping" checks (default: the system's ping).
 * `selfUpdate`: a Linux server with the systemd units of deploy/linux; "Install update" hands over to them.
 * `restart`: ends this process so that its supervisor starts it again (null = none: Settings offers no restart).
 * `install`: 'docker' | 'app' | 'server' (update notice). `version`: software version (default package.json; tests use it to play updates and downgrades).
 * `relayTimes`: waiting times of the portal connection (tests).
 * Data that cannot be used (newer schema, failed migration, broken file) -> recovery app instead (RecoveryApp.js).
 */
const auditLog = (dataDir, clock) => new JsonlRunLog(path.join(dataDir, 'audit'), { period: 'month', keepDays: 12, clock });

async function createApp(opts = {}) {
  if (!opts.dataDir) throw new Error('dataDir is required');
  const clock = opts.clock || systemClock;
  const log = opts.log || ((m) => console.error(m));
  const store = new JsonFileStore(opts.dataDir);
  const backups = new BackupStore({ store, clock });
  const app = { name: pkg.name, version: opts.version || pkg.version };
  let upgrade;
  try {
    // update safety (phase 10): migrate in memory, back up, then write; any doubt -> recovery mode
    upgrade = await new DataUpgrade({ store, backups, clock, app }).run();
  } catch (e) {
    if (!(e instanceof StartupError)) throw e;
    log(`SSA² cannot start on its data (${e.message}): recovery mode`);
    return createRecoveryApp({
      opts, store, backups, error: e, app, audit: new AuditTrail({ log: auditLog(opts.dataDir, clock), clock, onLogError: () => {} }), publicDir: opts.publicDir || PUBLIC_DIR, sharedFiles: SHARED_FILES, sharedDirs: SHARED_DIRS,
      restart: () => createApp(opts),
    });
  }
  if (upgrade.backup) log(`data of ${upgrade.from || 'an older version'} saved as backups/${upgrade.backup}`);
  return createStation({ ...opts, store, backups, appInfo: app, upgrade });
}

async function createStation({
  dataDir, store, backups, appInfo, upgrade, clock = systemClock, timer = systemTimer, publicDir = PUBLIC_DIR,
  log = (m) => console.error(m),
  createConnection = (device) => new (device.kind === 'ag' ? AntennaGeniusConnection : Dc3Connection)(device, { log }),
  createRadio = (radio) => new FlexConnection(radio, { log }),
  loggerReceiver = new LoggerUdpReceiver({ log }), releaseUrl = null, scanner = new UdpDiscovery(), createSimProcess = null, install = 'server', ping = new PingProbe(), selfUpdate = false, updateKey, restart = null, relayTimes = {},
}) {
  const newSimProcess = createSimProcess || (() => new SimProcess({ dir: path.join(dataDir, 'sim') }));
  const config = new ConfigService(store, undefined, undefined, log);
  const users = new UserService(store, new ScryptHasher(), clock);
  await config.load();
  await users.load();
  const sessions = new SessionManager(clock, cryptoRandom);
  users.onChange((event, name) => (event === 'replaced' ? sessions.destroyAll() : sessions.destroyUser(name)));
  const throttle = new LoginThrottle(clock);
  const health = new Health(appInfo.name, appInfo.version, () => clock.now());

  // execution: registries (connections) -> guard (TX rules, interlock) -> executor (steps) -> engine (runs)
  const onLogError = (e) => log(`run log: ${e.message}`);
  const devices = new DeviceRegistry({ createConnection });
  const radios = new FlexRegistry({ createConnection: createRadio });
  const programs = new ProgramMemory({ store, radios, onError: log });
  await programs.load();
  const interlocks = new InterlockCoordinator({ radios, timer, log });
  const guard = new TxGuard({ clock, timer, devices, radios, interlocks });
  const runLog = new JsonlRunLog(path.join(dataDir, 'log'), { clock });
  const http = new FetchHttpClient(clock);
  // config audit log (phase 10): audit/YYYY-MM.jsonl, 12 months, follows every config save
  const audit = new AuditTrail({ log: auditLog(dataDir, clock), clock, onLogError: (e) => log(`audit log: ${e.message}`) });
  audit.watch(config);
  const notifier = new WebhookNotifier({ config, http, clock, timer, app: appInfo, onError: log });
  // every writer logs through this tap: the notifier (webhooks) and the status counters see each entry, the file gets it
  let status = null;
  const eventLog = { append: (entry) => { notifier.observe(entry); if (status) status.observe(entry); return runLog.append(entry); } };
  const executor = new StepExecutor({ guard, devices, radios, http, ping, log });
  const engine = new ExecutionEngine({ config, executor, timer, clock, guard, log: eventLog, onLogError });
  const switcher = new BankSwitcher({ config, devices, guard, engine, log: eventLog, clock, onLogError });
  const watch = new DeviceWatch({ devices, config, engine, timer, clock, log: eventLog, onLogError, onError: log });
  const snapshots = new SnapshotService({ store, config, devices, engine, clock, log: eventLog, onLogError });
  const order = new RuleOrder(); // one for both sources: no OFF button is replaced, who moved last wins
  const rules = new FrequencyRuleEngine({ radios, engine, timer, clock, config, order, log: eventLog, onLogError, onError: log });
  const loggers = new LoggerRegistry({ receiver: loggerReceiver, clock });
  const loggerRules = new FrequencyRuleEngine({ radios: loggers, engine, timer, clock, config, kind: SOURCES.logger, order, log: eventLog, onLogError, onError: log });
  const radioService = new RadioService({ config, radios, interlocks, programs, log: eventLog, clock, onLogError });
  const simulator = new SimulatorService({ createProcess: newSimProcess, timer, log });
  status = new StatusService({ devices, radios, guard, engine, rules, config, clock, app: appInfo });
  const layout = new OverviewLayout({ config });
  const applyDevices = (cfg) => {
    simulator.configure(cfg); // the simulated devices come up while their connections start retrying
    interlocks.configure(cfg.flexRadios);
    guard.configure(cfg.devices, flexMembership(cfg)); // first: the guard must know a device before its link events arrive
    devices.configure(cfg.devices);
    watch.configure();
    radios.configure(cfg.flexRadios);
    rules.configure(cfg.flexRadios, cfg.rules);
    loggers.configure(cfg.loggers, cfg.settings.logger);
    loggerRules.configure(cfg.loggers.map((l) => ({ ...l, enabled: cfg.settings.logger.enabled, program: null })), cfg.rules);
  };
  const backup = new BackupService({ store, config, users, engine, clock, app: appInfo, backups, log: eventLog, audit, onLogError });
  const transfer = new TransferService({ config, store, backup, engine, clock, app: appInfo, audit });
  const assistant = new AssistantService({ config, devices, transfer, digest: cryptoDigest() });
  // address in use (set by start/listen); the Settings "Network" card compares it with the stored settings
  const listening = { host: null, port: null, requestedPort: null, env: {} };
  // remote access over the Caesar Portal: its requests come back in through the own web server, marked with this key
  const tunnelKey = cryptoRandom.token(32);
  const relay = new RelayService({ store, random: cryptoRandom, log, tunnel: new RelayTunnel({ target: () => listening, key: tunnelKey, log, times: relayTimes }) });
  await relay.load();
  const access = new LanAccess({ interfaces: () => os.networkInterfaces() });
  const reset = new ResetService({ config, users, relay, store, backup, engine, audit });
  const clone = new CloneService({ http, backup, audit });
  const discovery = new DiscoveryService({ scanner, http, config, probeAg: (address) => AntennaGeniusConnection.probe(address) });
  const updates = new UpdateChecker({ http, clock, timer, config, current: appInfo.version, url: releaseUrl, install, onError: log });
  const inbox = selfUpdate ? new UpdateInbox(path.join(dataDir, 'update')) : null;
  updates.canInstall = selfUpdate;
  updates.lastInstall = inbox && inbox.result();
  const installer = new UpdateInstaller({ inbox, updates, engine, guard, config, radios, publicKey: updateKey });
  const restarter = new RestartService({ restart, installer, engine, guard, config, radios });
  applyDevices(config.get());
  config.onChange((cfg) => applyDevices(cfg));
  const buttonStates = new ButtonStates({ forecast: new ChainForecast({ devices, guard, radios }), config, devices, guard, radios, timer, onError: log });

  const scheduler = new Scheduler({ config, engine, store, random: cryptoRandom, timer, clock, log: eventLog, onLogError, onError: log });
  await scheduler.start();

  const router = buildApiRoutes({ health, users, sessions, throttle, config, audit });
  addExecRoutes(router, { devices, guard, engine, config, runLog });
  addStationRoutes(router, { switcher, engine, snapshots, transfer });
  addScheduleRoutes(router, { scheduler });
  addFlexRoutes(router, { radios, rules, radioService, programs });
  addLoggerRoutes(router, { loggers, loggerRules });
  const network = () => networkState(config.get().settings, listening);
  addSystemRoutes(router, { access, engine, backup, discovery, updates, installer, restarter, network, audit, snapshots, switcher, rules, config });
  addOverviewRoutes(router, { status, engine, layout });
  addRelayRoutes(router, { relay, audit });
  addSimulatorRoutes(router, { simulator, config });
  addNotifyRoutes(router, { notifier, watch, devices });
  addDataRoutes(router, { backups, backup, transfer, reset, clone, users, throttle, audit });
  addAssistantRoutes(router, { assistant });
  addStreamDeckRoutes(router, { config, network, plugin: new PluginPackage({ files: () => readFolder(PLUGIN_DIR), version: appInfo.version, clock }) });
  const server = new HttpServer({ router, publicDir, sessions, users, sharedFiles: SHARED_FILES, sharedDirs: SHARED_DIRS, tunnelKey, log });
  const sockets = new WebSockets(server.server);
  const decks = new DeckHub({ httpServer: server, sockets, access, config, devices, guard, engine, switcher, buttonStates, clock, log });
  const live = new LiveHub({ httpServer: server, sockets, devices, radios, programs, rules, loggers, loggerRules, guard, engine, config, updates, simulator, watch, buttonStates, scheduler, log });
  users.onChange(() => live.recheckNow()); // after the sessions were ended (listener above): close their sockets now
  updates.start();
  return {
    config, users, sessions, server, router, devices, radios, interlocks, rules, loggers, loggerRules, guard, engine, runLog, switcher, scheduler, snapshots,
    relay, backup, backups, audit, transfer, reset, clone, discovery, updates, simulator, watch, notifier, status, layout, upgrade, live, recovery: false,
    async listen(port, host = '127.0.0.1', env = {}) {
      const actual = await server.listen(port, host);
      Object.assign(listening, { host, port: actual, requestedPort: port, env: { SSA_HOST: env.SSA_HOST, PORT: env.PORT } });
      relay.start();
      return actual;
    },
    /** Listens where config.settings.network (or SSA_HOST / PORT in `env`) says. @returns {{host, port}} */
    async start(env = {}) {
      const { host, port } = resolveListen(config.get().settings, env);
      return { host, port: await this.listen(port, host, env) };
    },
    async close() {
      // first nothing new: no requests (/execute, UI), no rule or device-watch triggers; the engine refuses starts
      await relay.close();
      const httpClosed = server.close();
      updates.stop();
      live.close();
      decks.close();
      sockets.close();
      buttonStates.close();
      await scheduler.close();
      rules.close();
      loggerRules.close();
      await loggers.close();
      watch.close();
      notifier.close();
      await engine.close();
      guard.close();
      await devices.close();
      await radios.close(); // removes the SSA² interlocks (plan: "interlock remove" when SSA² ends)
      await simulator.close();
      await httpClosed;
    },
  };
}

module.exports = { createApp };
