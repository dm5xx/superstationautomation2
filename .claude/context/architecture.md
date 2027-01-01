# Architecture (hand-written, updated per phase)

Target design and rules: `plan-ssa2.md` (binding). This file describes what exists. State: phases 1-10 done (see sections per phase below) (phase 3: bank view, snapshots, TX override; no legacy import; phase 4: FlexRadio; phase 5:
discovery, backup/restore, /execute, remote access, update notice).

## Layers (dependency inversion)
```
public/ (UI) <-REST /api-> src/server (HttpServer, Router, ApiRoutes)
src/app/App.js createApp({dataDir, clock, publicDir, log})  = composition root, the only place with `new Adapter`
src/core   pure logic, no fs/net: model/ (validators, Limits, Migrations), ConfigService, auth/ (Roles,
           UserService, SessionManager, LoginThrottle), Health, SnapshotService, exec/ (execution, below),
           flex/ (FlexRegistry, InterlockCoordinator, FrequencyRuleEngine + flexMembership), shared/StepText.js
           (UMD, also served to the browser as /shared/StepText.js), net/LanAccess, relay/RelayService, BackupService, DiscoveryService,
           UpdateChecker, ports.js (IStore, IClock, ITimer,
           IPasswordHasher, IRandom, IDeviceConnection, IRadioConnection, IHttpClient, IRunLog)
src/adapters JsonFileStore, ScryptHasher + cryptoRandom, Dc3Connection, AntennaGeniusConnection, FlexConnection, FetchHttpClient, JsonlRunLog,
           UdpDiscovery (DC3 beacon UDP 3334, Flex UDP 4992, Antenna Genius UDP 9007, mDNS via multicast-dns)
src/server HttpServer (+userOf, sharedFiles, ctx.can, ctx.status, route maxBody, /execute), Router, ApiRoutes, ExecRoutes,
           StationRoutes, FlexRoutes, SystemRoutes,
           WebSockets (upgrade: path -> owner), LiveHub (WS /live), DeckHub (WS /deck, StreamDecks)
src/index.js CLI/Docker entry (env SSA_DATA_DIR, PORT, SSA_HOST, SSA_RELEASE_URL ('off'), SSA_BEACON_PORT, SSA_FLEX_DISCOVERY_PORT, SSA_AG_DISCOVERY_PORT);
           createApp defaults: releaseUrl null (no update checks, tests), scanner UdpDiscovery
```
Core never requires adapters or server. It does no I/O; node:crypto there only hashes (UpdatePackage, PluginPackage).

## Persistence (data dir: SSA_DATA_DIR, default ./data, gitignored)
- `config.json` {schemaVersion:10, devices, flexRadios, loggers, rules, buttons, dashboards, groups, settings:{updateCheck, stationRules, logger {enabled, port}, simulator, notifications, network?}}.
  v9 -> v10 (custom dashboards) adds dashboards [{id:'main', name:'Main'}], groups[].dashboardId 'main', settings.stationRules ''.
  v8 -> v9 (contest loggers) adds loggers [], settings.logger {enabled:false, port:12060} and source 'flex', run '', role '' to every rule.
  v7 -> v8 (multiFLEX) adds program:null to every Flex radio.
  v6 -> v7 (listener) moves the rules of the radios into the top-level list `rules`, radios get enabled:true.
  v5 -> v6 (phase 11) adds pos:null to every device and Flex radio.
  v4 -> v5 adds per device heartbeatMs 5000, failLimit 3, offlineAfterMs 30000, offlineButtonId/onlineButtonId null and
  settings.notifications {webhooks:[]}. v3 -> v4
  adds simulated:false + settings.simulator {controlPort:15900}. v1 -> v2 adds
  flexRadios[].rulesEnabled:false; v2 -> v3 adds settings {updateCheck:true}. Owned by ConfigService: load migrates +
  validates (invalid file = start fails with path list), save validates, revision counter; PUT /api/config needs
  the read revision, else 409.
- `users.json` {schemaVersion:2, users:[{name, role, hash, createdAt, dashboardId|null}]} (v1 -> v2 adds dashboardId); hash = `scrypt$N$r$p$salt$key`.
- `snapshots/<name>.json` {schemaVersion:1, name, createdAt, createdBy, devices:[{deviceId, name, banks:[values]}]};
  names `[A-Za-z0-9_-]{1,60}`, unique case-insensitively (Windows). `log/*.jsonl` (phase 2).
- `relay.json` {schemaVersion:1, enabled, url, id 'r-'+8 hex, token 32 hex}: pairing with the Caesar Portal (RelayService). Secret:
  not in backups / clones, removed by a factory reset. (`tokens.json` of versions before 2026-12-28 is deleted at start.)
- `meta.json` {schemaVersion:1, appVersion, startedAt} (phase 10): the version that last ran on the data.
- `backups/<kind>-[<label>-]<UTC stamp>.json` (phase 10): full backups made by SSA² itself; `audit/YYYY-MM.jsonl`.
- JsonFileStore: names `a/b.json` (segments may contain dots, never start with one), temp file + fsync + rename, retry on Windows EPERM/EBUSY,
  writes per file serialized.
- Migrations: `steps[n]` turns v n into n+1; newer schemaVersion than the software is refused.

## Data model (config.json), validated by ConfigValidator, no silent defaults
- device {id, name, kind:'dc3'|'ag' (ag: + agPort 1|2, see Antenna Genius), host, port, transport:'ws'|'http', banks 1-64, txSource:'none'|'ptt', holdMs, simulated,
  heartbeatMs 1000-60000, failLimit 1-10, offlineAfterMs 0-3600000, offlineButtonId|null (must not switch the device
  itself, steps + errorSteps), onlineButtonId|null, pos: {x, y} 0-1 | null (Overview place, null = automatic)}
- flexRadio {id, name, host, port, settleMs, quietMs, enabled (in service), rulesEnabled, program {clientId, name}|null (= all), simulated, pos}, at most 8 (Limits)
- logger {id, name, station (name in its packets, or "ip <address>"; unique), quietMs, rulesEnabled}, at most 8
- rules (no limit, order = priority): {id, name, enabled, source 'flex'|'logger', radioIds [..]|null (all), slices 'tx'|['A'..'H'], rxAnt, txAnt
  ('' = any), minHz, maxHz (inclusive), onButtonId, offButtonId|null,
  run ''|'run'|'sp', role}. Logger rules: radioIds = loggers, slices 'tx'|['R1','R2'], rxAnt = antenna number, txAnt ''. Matching helpers: core/shared/FlexRules.js (UI too)
  (Flex as TX source of a device is derived from the rule chains by flexMembership, not stored on the device)
- button {id, title, alt, style:{accent,bg,fg #rrggbb}, steps[1..200], errorSteps[]}
- step: every step has delayMs (wait AFTER the step).
  dc3 {deviceId, action:'pin', bank, pin 0-15, on} | {deviceId, action:'bank', bank, value 0-65535}
  | {deviceId, action:'off', bank, pins[]} (one pin command per relay that is on)
  | {deviceId, action:'button', bank, button 0-15, on} (virtual button) | {deviceId, action:'code', bank, group 0-3, code 0-15, on}
  (BCD code; both DC3 API 1.1, 2026-12-30, no schema bump);
  any dc3 step may have onlyIf [{bank, pin, on, deviceId?}] (AND, deviceId missing = device of the step, live status right before the step): not met = step
  'skipped', no delay, run goes on; offline = step fails;
  flex {radioId, command}; http {url}; sub {checks[1..]}
- check {source, mode:'once'|'repeat', intervalMs>=100, timeoutMs (> intervalMs), fireAndForget, skipInTest,
  delayMs, conditions (AND)}. source get{url} | post{url, body, headers} | dc3{deviceId, bank} | flex{radioId}.
  conditions: http -> status{op eq|2xx, value} json{path a.b[0] or $.a, op eq ne lt gt le ge, value}
  text{op contains|equals|regex}; dc3 -> pin{pin,on} bankValue{op,value}; flex -> txFreq{minHz,maxHz}
  mode{value} txOff. fireAndForget only HTTP and without conditions/mode.
- dashboard {id, name} (at least one); group {id, dashboardId, name, collapsed, buttonIds}
- settings {updateCheck, simulator: {controlPort}, notifications: {webhooks:[{id, name, url http(s), enabled, events ⊂
  device-offline|device-online|run-failed|override|restore}] (max 20)}, network?: {lan, port 1-65535}} (network optional; missing = local
  only, 3000; no schema bump)
- Example using every type: test/fixtures.js validConfig().

## Execution (phase 2, src/core/exec)
```
DeviceRegistry (one IDeviceConnection per device, follows config) -> TxGuard (only path to send a switch)
StepExecutor (dc3 via guard, http, check samples) <- ChainRunner (sequence, sub-chains, dry run)
ExecutionEngine (runs, conflict, rollback, error chain, queue, run log) <- ExecRoutes / LiveHub
```
- ChainPlanner: button -> step cards (paths "1", "5.2", "E1", summaries from StepText) + switched device set.
- ChainRunner: step, then its delay; sub-chain checks once/repeat (interval, timeout), fire-and-forget not awaited;
  live: first failure -> ChainAbort('failed'); dry run: no switching/firing/delays, HTTP steps as HEAD, goes on.
- TxGuard states idle/tx/hold/unknown per device (txSource none = always idle); switch() waits until idle and
  re-checks right before sending. After reconnect an already pressed PTT is not known (firmware still refuses,
  confirmation then fails the step).
- Engine rules (user decisions 2026-12-15, progress.md): overlap of switched devices -> old run aborted
  ('replaced'), rolled back, warning, then new run. Every abort rolls back touched banks (value before first
  switch, reverse order, via TxGuard); after 'failed' the error chain runs (never rolled back). User cancel:
  rollback, no error chain. Runs: run ids, public run objects (plan, step states, waiting, warnings).
- Dc3Connection: WS /xxws subprotocol cors always (status + PTT pushes; reconnect at once, then 1-30 s); commands
  per WS or HTTP (device.transport); done only when a status shows cmd.expect within 3 s (HTTP Rejected / 404 /
  LockStatus fail at once); labels from caesar /api/settings. Phase 9 link watch: see "Phase 9".
- Log: log/YYYY-MM-DD.jsonl, events start/step/queued/warning/abort/rollback/error-chain/end, 10 days kept;
  phase 3 adds bank, override, snapshot-save, snapshot-delete (entries without run id, title "Bank view"/"Snapshot x").
- Override (TX rule 3, decision 2026-12-15): TxGuard.switch(..., {mayOverride}) lets a command through only in state
  unknown (never tx/hold). Runs: engine.override(runId, deviceId) while the run waits for that device in unknown;
  holds for the rest of the run (run.overrides), guard.wake() re-checks waiters. Permission tx.override (admin, operator).
- BankSwitcher (bank view): one command per click through TxGuard, never queued: tx/hold -> RefusedError code tx,
  unknown -> code override (UI asks, resends override:true), device of a running live chain -> busy, offline.
  RefusedError -> HTTP 409 {error, code, state}.
- SnapshotService: save reads the live status of the chosen devices (refused with code offline if one has none;
  exists -> code exists unless overwrite). load = engine.runAdHoc({id:'snapshot-<name>', title:'Snapshot <name>',
  steps: S/<bank>/<value> per bank, 100 ms after each}) with source 'snapshot': same queue/conflict/rollback rules.
  Devices no longer configured and banks above the device's bank count are skipped (returned as `skipped`).

## FlexRadio (phase 4, src/core/flex, decisions 2026-12-15 in progress.md)
```
FlexConnection (TCP 4992) -> FlexRegistry (info: online, usable, interlock, ssaReady, tx slice, transmitting)
  -> TxGuard (Flex = TX source of rule-chain devices) -> InterlockCoordinator (sessions) ; FrequencyRuleEngine -> engine.fire
```
- FlexConnection (review 2026-12-23): a `ping` unanswered for 20 s drops the socket and reconnects (a dead
  link without FIN/RST stayed "online" until the TCP stack gave up). 20 s on purpose, above the 15 s after which the
  radio drops a silent client: a reconnect swaps the interlock for a new one that starts READY, so a link that only
  stalls must keep its connection. Open (needs a real radio): on reconnect create the new interlock and block it
  before the old one is removed, when a chain run holds the radio. LiveHub: a browser with more than 1 MiB unsent is
  dropped, incoming messages are capped at 1 KiB. LoginThrottle: name keys capped at 41 characters, ended entries swept.
- FlexConnection: V/H, `sub slice all`, `sub radio all`, `keepalive enable` + `ping` 1 s, own interlock
  `interlock create type=ANT name=SSA2 serial=<radio id>` (removes the interlock of a lost connection first; close()
  removes it). Commands `C<seq>|..`, answer code 0 = ok. Reconnect 1-30 s. Slice status partial; TX slice = tx=1.
- FlexRegistry.transmitting: TRANSMITTING, UNKEY_REQUESTED, TX_FAULT, TIMEOUT, STUCK_INPUT; PTT_REQUESTED only while
  our interlock is not confirmed not_ready. usable = online + interlock status known + own interlock created.
- TxGuard: a device's sources = own PTT + every radio of flexMembership (devices of rule buttons, main + error chain).
  Worst wins: tx > hold > unknown (source not connected / radio not usable) > idle. Hold starts when the last TX of
  any source ends (not on link loss). switch(): when allowed, acquire the interlock (not_ready, awaited), re-check,
  then send. Caller session or one per command.
- InterlockCoordinator: counted per radio, commands per radio serialized; last release + settleMs -> ready; re-sends
  not_ready after a reconnect while held. Engine: one session per live run (incl. rollback, error chain), released
  in #finish. BankSwitcher: per command.
- multiFLEX (recorded on a real FLEX 2026-12-28): each operating program has its own slice "A" and its own tx=1 slice.
  FlexConnection maps slice client_handle -> client_id (`sub client all`): sliceList[].owner/station, `programs`; `tx` = TX
  slice moved last (of radio.program when set). The engine keeps channels, start window and the rule that is on per radio
  AND program; OFF is left out while another program is in that rule, and a running OFF is waited for (same rule or shared
  device), never replaced. Checks in a rule's chain read the TX slice of the program that fired it. ProgramMemory (flex-programs.json, cache, not in
  backups) remembers names; PUT /api/flex/:id/program {clientId|null} (flex.rules). TX guard: always the whole radio.
- Listener (config v7, decisions 2026-12-28 in progress.md):
  FlexConnection.sliceList -> FrequencyRuleEngine (which rule) -> RuleSwitcher (OFF, wait, ON) -> engine.fire
  - FrequencyRuleEngine: per radio one channel for the TX slice and one per slice index; first matching rule wins, quietMs
    per channel, the slice moved last wins, no refire while the rule stays. Offline, rules off and out of service
    reset (connecting and switching on count as entering: slices are collected for quietMs, then ONE rule is asked for:
    the one that is on, else TX slice, else lowest index); a moment without TX slice does not.
  - RuleSwitcher: per radio OFF of the active rule, engine.whenDone(runId), then ON. Never both at once: the conflict
    rule of the engine would abort and roll back the OFF run. Only the newest target counts; OFF failed = no ON + warning.
    Before the ON a slice must still match the rule. forget() cancels runs that still wait (engine.cancelWaiting).
  - flexMembership: devices of ON and OFF buttons (main + error chain); radios out of service are no TX source,
    disabled rules still count.
  - RadioService.setInService: 409 while the radio transmits, an interlock is held or the settle time runs. A run
    that gets the interlock during the save: FlexRegistry keeps the connection (`leaving`) until it is free.
- Contest loggers (config v9, decisions 2026-12-28 in progress.md), src/core/logger:
  LoggerUdpReceiver (adapter, reuseAddr, retry 5 s) -> LoggerRegistry (RadioInfo.js parses N1MM / DXLog / OpsLog packets) ->
  second FrequencyRuleEngine (`kind` SOURCES.logger; runs have source 'logger-rule', log events logger-*) -> engine.fire
  - A logger looks like a radio with the slices R1, R2 and TX (copy of the active radio). Each is an OWNER of its own
    (like multiFLEX programs), so with SO2R radio 2 never runs the OFF button of the rule radio 1 is in.
  - Conflict (user decision 2026-12-28): two listener runs of different radios / programs / logger channels (`listener` key of
    engine.fire) conflict per device AND bank; everything else per device. RuleSwitcher `order` (one RuleOrder for both engines): unfired requests on a shared bank
    fire in the order they were asked for (skipping the older one was tried: lost OFF buttons); `order.running`:
    a running OFF is never replaced, whoever needs a bank of it waits.
  - ActiveRadioNr 0 keeps the TX radio; N1MM only: a radio silent for 60 s while the other is sent is dropped.
  - DXLog SO2R reports the ENTRY focus radio as ActiveRadioNr unless its option for the transmit focus is on (manual).
  - Silence switches nothing (OpsLog has no heartbeat): online = heard since listening was switched on.
  - No TX source: FlexRules.unguarded lists devices of logger rules without PTT and without a FlexRadio rule (UI mark only).
  - /live 'loggers' = whole state, at most every 200 ms. GET /api/loggers, PUT /api/loggers/:id/rules (perm flex.rules).
  - Export/import "devices" carries loggers (one per station), not the port setting. Not in /api/status, Overview, /execute.
- Flex step: one command, fails unless code 0 (5 s timeout), not through TxGuard; dry run only checks online.
  Flex check sample {txHz, mode, tx}; needs a usable radio.

## Phase 5 (decisions 2026-12-15 in progress.md)
- API tokens were removed 2026-12-28 (user decision): remote access goes over the Caesar Portal instead, see "Remote access".
- GET /execute: public route, no login. LanAccess (core/net) refuses addresses outside the LAN (also in X-Forwarded-For) and calls
  of foreign web pages (Origin, Referer, Sec-Fetch-Site); over the portal ctx.portalUser is set and the check is skipped. Log user:
  'LAN <ip>' or 'portal "<user>"'. An old `token` parameter is ignored.
- BackupService: export = {ssaBackup:1, app, createdAt, createdBy, config, users (users.json), 
  snapshots[]}; preview/restore validate everything first (migrations, ConfigValidator, UserService.validateDoc incl.
  >= 1 admin, SnapshotValidator, duplicate names); restore refused (409 busy) while a live
  run is active; writes snapshots (removes others), config (ConfigService.replace, revision+1, onChange), log
  'restore', then users.replace -> 'replaced' -> sessions.destroyAll. Route body limit 32 MiB.
- DiscoveryService.scan({flex}) (config.write, one at a time, 5 s): scanner results -> mDNS hits checked with GET /Get/
  (parseStatus; non-DC3 dropped), beacons (no port in the packet -> port 59, verified:false unless /Get/ answers;
  a beacon joins the single mDNS hit of its address), Flex packets (ip, port, nickname, model, serial). Each hit
  carries `configured` {id, name} when host+port match. UdpDiscovery binds with reuseAddr and closes after the scan.
- UpdateChecker: GET releaseUrl (User-Agent superstationautomation2, 10 s) at start + every 24 h while
  settings.updateCheck; 404 = no release; errors kept in state, last result stays; 'state' event -> LiveHub 'update'.
  newer only when enabled and latest > current (semver x.y.z).

## Delivery (phase 6, decisions 2026-12-15 in progress.md)
- Listen address: core/NetworkSettings.resolveListen(settings, env): SSA_HOST / PORT win, else settings.network
  (lan -> 0.0.0.0, else 127.0.0.1; port default 3000). app.start(env) listens there; app.listen records the address
  in use; networkState() -> GET /api/network {lan, port, active, fixed, restartNeeded}. Applied only at a restart.
- Electron (electron/main.js, package.json main): server in the main process, data <userData>/data
  (%APPDATA%\SuperStationAutomation2), log <userData>/ssa.log (adapters/TextLog.rotateLog at start: above 5 MB -> ssa.log.1), ignores the process env for the address; EADDRINUSE ->
  free local port + warning. Window loads http://127.0.0.1:<port>; external links -> shell.openExternal. Closing the
  window quits; before-quit awaits app.close() (interlock remove). Single instance. electron-updater (packaged only)
  at start + every 24 h while settings.updateCheck; autoDownload, dialog "Restart now / Later" (install on quit).
- Build: electron-builder 26 NSIS oneClick per-user, artifact SSA2-Setup-<v>.exe, win.verifyUpdateCodeSignature
  false (unsigned), publish github dm5xx/superstationautomation2 (app-update.yml). build/icon.png = logo mark.
- tools/release.js (`npm run release -- patch|minor|major`): checks, tests, bump, build (--publish never), commit +
  tag, push, `gh release create` with exe, blockmap, latest.yml (published).
- Docker: docker/Dockerfile (node:22-alpine + tzdata, npm ci --omit=dev, user node, ENV SSA_HOST=0.0.0.0 PORT=3000
  SSA_DATA_DIR=/data, healthcheck /api/health), docker/compose.yml (name ssa2, build from Git URL #SSA_VERSION,
  network_mode host, volume ssa-data, TZ, SSA_PORT), docker/update.sh (releases/latest -> .env, build --pull, up -d).
- User docs: docs/INSTALL.md (Windows, Docker, StreamDeck, release).

## Simulator + demo (phase 8, decisions 2026-12-15 in progress.md)
- Config v4: devices[].simulated, flexRadios[].simulated (bool, migration adds false), settings.simulator.controlPort
  (default 15900). Simulated = host 127.0.0.1, own port unique among simulated entries and != controlPort, <= 16 banks.
- core/sim/SimSpec.simSpec(cfg) -> station-sim config (dc3 name = SSA² id, kind caesar, PTT gpio 39 bank 0 when
  txSource ptt; Flex radios id 1.., slices 14.200 USB (TX) + 7.050 CW, discovery off) or null; nextSimPort(cfg).
- core/sim/SimulatorService (configure on every config change): restarts the ISimProcess only when the spec changed,
  stops it when nothing is simulated, crash/failed start -> state error + retry with backoff 1..30 s; state event ->
  LiveHub 'simulator' (also in hello). adapters/SimProcess = station-sim as a CHILD PROCESS (GPL-2.0 stays out of the
  SSA² process): writes <data>/sim/sim.config.json, fork cli.js, IPC ready/error, disconnect to stop (kill after 3 s).
- core/sim/DemoSetup.demoConfig(controlPort): 3 DC3 + 1 Flex (ports +1..+4), 5 buttons, 2 groups, 2 rules (on).
  POST /api/simulator/demo only for an empty station (409 not_empty). UI offers it after the first admin setup.

## Phase 9: heartbeat, HTTP fallback, outages, webhooks (decisions 2026-12-15 in progress.md)
- Dc3Connection: "G" every heartbeatMs over the open WS (first on open); any message resets the miss count, the
  status after a G gives latencyMs; failLimit beats without a message -> ws.terminate() (link lost). WS down:
  HTTP Get/ every heartbeatMs (latency = RTT). online = linked || httpAlive; httpAlive turns false after failLimit
  Get/ misses in a row (after a WS loss it starts true; after a heartbeat loss the count starts at failLimit-1, so
  one failed Get/ decides); a failed reconnect attempt adds no extra poll. checked=false until the first verdict.
  switch() resolves {status, via}: transport http -> 'http'; ws linked -> 'ws'; ws down -> HTTP 'http-fallback'.
- DeviceRegistry.info adds reach (online|offline|connecting), via, latencyMs; 'health' events re-emit 'device'.
  heartbeatMs/failLimit changes recreate the connection.
- StepExecutor: a dc3 step over the fallback gets detail "via HTTP fallback (WebSocket down)"; BankSwitcher logs
  fallback:true.
- core/exec/DeviceWatch (registry 'device' events): reach change to offline -> log device-offline (reason "not
  reachable since the start" when never online) + 'warning'; offline chain armed (timer.sleep from the offline
  verdict, offlineAfterMs, once per outage, re-armed by configure()); back online -> log device-online {ms} +
  'notice', online chain only if the offline chain ran. Chains = engine.fire(id, {source:'offline'|'online',
  user:'<name> offline'|'<name> back online'}). via changes to/from http-fallback -> log device-transport + toast.
- core/WebhookNotifier: App wraps the run log (`eventLog.append` = notifier.observe + JsonlRunLog.append), every
  writer (engine, switcher, watch, snapshots, rules, backup) uses it. Map: device-offline/online, end+failed+!dry ->
  run-failed, override (run or bank view), restore. POST JSON {event, time, text, content, app, device?, run?,
  user?}, 5 s timeout, retries 2 s + 10 s, last result per hook (memory). test() = one 'test' POST.
- server/NotifyRoutes: GET /api/watch (config.read), GET /api/notifications (config.write: results),
  POST /api/notifications/test {url} (config.write; unreachable = 200 {ok:false, error}). LiveHub: watch
  warning/notice -> 'warning'/'notice' messages.
- UI: live.linkState(id) (badge class/text/title: online · N ms, HTTP fallback, connecting, offline) used in the
  header, Settings > Devices and the bank view; device form "Connection watch"; js/notify.js NotifyCard (Settings >
  Notifications, loaded on the settings tab); ButtonsCard.remove refuses buttons used by device chains or rules.

## Phase 10: backups, update safety, recovery, export/import, reset, clone, audit (decisions in progress.md)
```
createApp -> DataUpgrade.run() --ok--> createStation (as before)
                 \--StartupError--> createRecoveryApp (recovery page only) --restore--> createApp again, same address
```
- core/backup/BackupFormat: backup document (envelope, prepareBackup = migrate + validate every part, summarize,
  readRaw = files as on disk, writeParts). BackupService (live) uses it; restore keeps a pre-restore backup first,
  option keepNetwork (clone), audit 'restore'. keep(kind) = export into BackupStore.
- core/backup/BackupStore: data/backups, names parsed (only own names readable), kinds + retention: pre-update 5,
  pre-restore/-reset/-factory-reset/-import/-clone 10 each; saves serialized; same ms -> +1 ms.
- core/backup/DataUpgrade (before any service loads): reads raw files, migrates + validates ALL in memory; newer
  schema / invalid / unreadable -> StartupError (reason newer|invalid|unreadable, part, issues), nothing written.
  Version change or pending migration -> pre-update-<old|unknown>-<new> backup of the RAW files, then migrated files,
  then meta.json. A version downgrade with the same schemas is allowed (backup taken).
- Recovery (app/RecoveryApp + server/RecoveryRoutes + public/recovery.html, js/recovery.js): public API
  GET /api/recovery (error, backups, matching = pre-update label "<this version>-..."), POST /api/recovery/preview
  {name} (user count only), POST /api/recovery/restore {name, user, password} (admin of the backup or of the current
  users.json, login throttle) -> pre-restore backup, writeParts, meta, audit, restart on 'close' of the answer.
  /api/auth/state answers {recovery:true}; app.js redirects to /recovery.html. Facade keeps listen/start/close/config.
- core/AuditTrail: audit/YYYY-MM.jsonl (JsonlRunLog period 'month', keep 12). ConfigService.save/replace take
  meta {user, action}; listeners get (cfg, rev, {prev, user, action}); describeConfigChange = one line per item
  (added/removed/changed fields/renamed/order, settings keys; never values), cut at 30 lines. Routes record users,
  remote access, backups deleted; services record restore, import, reset, clone. Permission audit.read (admin).
- core/backup/TransferService: export kinds chain|setup|devices|snapshot ({ssaExport:1, kind, schemaVersion, parts,
  refs}); preview(file, {mode}) -> refs with suggestions (same id, then same name, enough banks), conflicts
  (type:name lower), dropped; import(file, {mapping, decisions rename|replace, mode merge|replace, network}) builds +
  validates everything, then pre-import backup, then one config save (or snapshot write). Replace keeps the existing
  id; rename = "Name (2)" + free id. Old schema files are migrated as a config doc.
- core/backup/ResetService: chains | devices (+ chains, groups, snapshots, network) | factory (emptyConfig, relay pairing,
  snapshots, users -> setup). Always pre-reset / pre-factory-reset backup first; refused while busy.
- core/backup/CloneService: pull/push with URL + name/password of an admin there (not stored). Remote API (public,
  HTTP Basic + throttle): GET /api/clone/info, GET /api/clone/backup, POST /api/clone/restore (pre-clone, keepNetwork).
  FetchHttpClient maxText 32 MiB for it.
- UpdateChecker.install ('docker' via SSA_DOCKER=1 in the image | 'app' Electron | 'server'): UI shows ./update.sh.
- API (server/DataRoutes): GET /api/backups, GET /api/backups/:name, POST /api/backups/:name/preview|restore,
  DELETE /api/backups/:name (backup.manage); GET /api/export/:kind?id|name, POST /api/import/preview, POST /api/import
  (config.write); POST /api/reset {area, confirm:true}; POST /api/clone/pull|push {url, name, password, apply?}
  (backup.manage); GET /api/audit, GET /api/audit/:month (audit.read).
- UI: js/data.js (confirmRestore, BackupList, TransferCard + import dialog, CloneCard, ResetCard, AuditCard);
  Export buttons in the button list and the snapshot list; core.js copyText().

## Phase 11: overview, emergency stop, status API, /execute rights, snapshot preview, make real (decisions in progress.md)
- core/StatusService: read-only status document for GET /api/status (public, CORS *, no hosts/ports/secrets): app,
  uptime, devices (reach, via, latency, apiVersion/apiState (phase 13), banks, tx, ptt sources from TxGuard.activeSources), flex (txHz, mode, interlock,
  rules), runs {active, last 10, queued} (no dry runs), counters sinceStart/today (server local day): runs, errors,
  overrides, reconnects. Fed by observe() on the event log (tap in App) and device/radio link changes.
- core/OverviewLayout.arrange(positions) -> one config save (rounded 4 decimals; unchanged = no save; audit).
- ExecutionEngine.stopAll({user, source}): every active run aborted as 'cancelled' (rollback, no error chain), log
  'emergency-stop', live warning to everybody. A run cancelled while QUEUED rolls back nothing (StepExecutor).
- SnapshotService.plan/preview/load({reachableOnly})/loadFile: preview = per device state ok|offline|missing and
  banks {now, stored, changed}; live load with an unreachable device -> 409 code 'unreachable' unless reachableOnly.
  File snapshots (TransferService.snapshotOf: export envelope or bare doc) match devices by id, then name; not saved.
- /execute (SystemRoutes): command|snapshot(+reachable=1)|flex(+rules=on|off)|
  device(+bank,+pin+on|+value)|stop=all, exactly one action (400).
- UI: js/overview.js (OverviewView = FIRST and default tab: SVG topology, drag -> PUT /api/overview/positions,
  "Automatic layout"; emergencyStop() for header #estop), snapshots.js snapshotPreviewDialog (#snapPreview) +
  "Load from file", system.js showExecuteCalls (addresses of all actions), MakeReal (host/port only, usage count) used by
  Devices rows, Flex tab and Settings > Simulator "Take over demo".

## Phase 12: wizards + help (decisions in progress.md)
- src/core/shared/ChainTemplates.js (UMD, served as /shared/ChainTemplates.js like StepText): CHAINS (bandSwitch,
  antennaSelect, ampOnOff = 2 buttons, allOff, empty), CHECKS (relay, httpOk, jsonValue, flexTxOff, flexBand, notify),
  BANDS (IARU R1), buildChain(key, params, takenIds) / buildCheck(key, params): plain config objects; test/templates.test.js
  runs every result through ConfigValidator. Missing parameters throw (no silent defaults).
- DiscoveryService.probe({host, port}) -> {reachable, verified, banks, error}: GET /Get/ (2 s) for "Test connection";
  bad host/port = 400.
- UI: js/help.js (UMD; Help.TEXTS = every help text {title, text[], manual 'chapter.md#slug'|null}; Help.icon(key) =
  grey "?" button (CSS mask help.svg), popover via the Popover API placed inside the open dialog (else inert);
  Help.decorate(document) adds icons to `data-help-at` elements; field(label, input, helpKey)). test/help.test.js:
  used keys exist, every text used, manual links hit an existing ASCII heading.
- js/wizard.js: Wizard (step dialog: when/build/leave/nextText, Back/Next/Cancel, "Use the plain form" -> classic form
  with the answers, optional extra button), W helpers, DeviceWizard (kind real/sim, name, address + Test connection,
  banks/TX, summary; watch defaults), FlexWizard (+ band rules -> rules with matching button), ChainWizard (templates,
  details, group, summary; "Open in the editor"), CheckWizard (editor: "Add a check (guided)" = new sub step, "Add
  check (guided)" inside a sub-chain), FirstStart (after
  the first admin: demo / guided / empty; guided = network, then the device, Flex, button wizards in a row).
- "New ..." buttons and Find devices "Add" open the wizards (DevicesCard.add/save, FlexView.addRadio/saveRadio); Edit keeps the plain forms. Flex rule form: band preset select (bandButton picks "<n> m").

## Auth
- First run: no user -> UI shows setup form, POST /api/auth/setup creates the first admin (once, race-safe).
- Session: random id in memory (restart = logout), cookie `ssa_sid` HttpOnly SameSite=Strict, sliding 14 days.
  Only use slides it (user decision 2027-01-01): a changing request (not a route marked `background`), a request with
  `X-SSA-Active: 1` (public/js/core.js sets it after a key or a click) or a StreamDeck press; GET polls, socket
  connects and the 30 s rechecks only look (`touch(id, false)`). A used session gets its cookie renewed once a day
  (`cookieDue`); before, the cookie ended 14 days after the login whatever was done.
  Role looked up per request (role change applies at once); password change/removal ends the user's sessions.
- Roles (core/auth/Roles.js): admin = all; operator = config.read, chain.fire, bank.switch, snapshot.load/save,
  tx.override, flex.rules, log.read, emergency.stop, overview.arrange. Admin only: relay.manage, backup.manage,
  audit.read. Routes declare `{public}` or `{perm}`.
- Login throttle: 5 failures per IP in 15 min -> 60 s lock (429 + Retry-After).
- CSRF: SameSite=Strict + bodies must be application/json (415 otherwise). Body limit 1 MiB.
- Static: only public/, CSP `default-src 'self'` (no inline script/style in the UI).

## API
GET /api/health, GET /api/auth/state, POST /api/auth/{setup,login,logout}, PUT /api/auth/password {current,password},
GET/PUT /api/config, GET/POST /api/users, PUT/DELETE /api/users/:name {role?, password?}.
Phase 2: GET /api/devices (state + tx), GET /api/devices/:id/labels, POST /api/buttons/:id/fire|test (id or title),
POST /api/chains/test {button} (unsaved, validated in the current config), GET /api/runs, POST /api/runs/:id/cancel,
GET /api/log (days), GET /api/log/:day.
Phase 3: POST /api/devices/:id/switch {bank, pin, on | value, override?} (bank.switch), POST /api/runs/:id/override
{deviceId} (tx.override), GET /api/snapshots, GET /api/snapshots/:name, POST /api/snapshots {name, devices, overwrite?}
(snapshot.save), DELETE /api/snapshots/:name (snapshot.save), POST /api/snapshots/:name/load|test (snapshot.load).
Phase 4: GET /api/flex (radios + rule {fired, pending, slices} + fires = last 10), PUT /api/flex/:id/rules {enabled} and
/api/flex/:id/enabled {enabled} (flex.rules). PUT /api/config takes up to 32 MiB (many rules).
Phase 5: GET /execute (LAN or portal), GET/POST /api/relay (relay.manage), GET /api/backup (attachment), POST /api/backup/preview|restore {backup}
(backup.manage), POST /api/discovery/scan {flex} (config.write), GET /api/update (any user), POST /api/update/check
(config.write).
Phase 6: GET /api/network (config.write).
Phase 8: GET /api/simulator (config.read: state + nextPort), POST /api/simulator/demo (config.write).
Phase 9: GET /api/watch, GET /api/notifications, POST /api/notifications/test.
Phase 11: GET /api/status (public, CORS *), POST /api/emergency-stop (emergency.stop), PUT /api/overview/positions
{positions} (overview.arrange), GET /api/snapshots/:name/preview, POST /api/snapshots/:name/load {reachableOnly},
POST /api/snapshot-file/preview|load {file, reachableOnly} (snapshot.load).
Phase 12: POST /api/discovery/probe {host, port} (config.write).
WS /live (session cookie, same Origin): hello (+radios, txSources, update, simulator), device, tx, txSources, flex, run,
warning, notice, config, update, simulator messages.

## UI (public/)
Classic deferred scripts, one shared global scope, load order in index.html: /shared/StepText.js, /shared/ChainTemplates.js, js/core.js, js/help.js (phase 12) ($, el,
Api/ApiError with issues and data (code), Toast, OverrideDialog.ask (safety prompt), Color = WCAG contrast (fg swapped for black/white below 4.5, colors set as CSS
variables via CSSOM because of the CSP), idFrom, pinLabelText), js/live.js (Live: store of config/revision, devices,
tx, runs + /live client with reconnect 1-10 s; saveConfig = PUT with revision), js/dashboard.js (RunView step cards,
Dashboard: groups fold state in localStorage `ssa.fold.<id>`, fire/test, run panel, "Clear finished" in
`ssa.runsCleared`), js/settings.js (mutateConfig = serialized read-modify-PUT, 409 -> reload; formDialog;
DevicesCard, GroupsCard, ButtonsCard), js/editor.js (ButtonEditor: colors, step cards, dc3 tiles = ShiftHelper,
free text via StepText.parseCommand, sub-chain checks/conditions, Save, Test via POST /api/chains/test and live run
updates), js/log.js (LogView), js/devices.js (BankView: device blocks, bank cards with fold state `ssa.bfold.<id>.<bank>`,
relay keys, 409 override -> dialog), js/flex.js (FlexView: radio state, radio form for admin),
js/loggers.js (LoggersCard: contest loggers, stations heard, port), js/listener.js (ListenerView: radios with both switches (flex.rules), filter in localStorage `ssa.ruleFilter`, rule table in
blocks of 200, rule form, one rule per band), js/snapshots.js (SnapshotView: save form with device picks, list with values,
test/load -> run in the dashboard panel, delete), js/system.js (DiscoveryDialog "Find devices" -> DevicesCard.edit /
FlexView.editRadio with a preset; RemoteCard (admin): portal pairing; BackupCard: download via location.href, restore =
file -> preview dialog -> restore -> shell.start(); UpdateCard: settings.updateCheck via mutateConfig, header #updBadge), js/app.js (LoginView, PasswordDialog, UsersCard, Shell: header badges per device with
TX dot (live.hasTx = PTT or Flex source), Flex badges (#flexBadges, TX frequency), queue badge, tabs). live.js: fmtMHz,
radios, txSources, txSourceText. Every settings change is saved at once (no global draft); issues come from the server
validator and are mapped to step cards (humanPath). Tabs via URL hash; `data-perm` hides elements; all texts English.
style.css = caesar CSS + SSA² additions; logo.svg.

## Phase 13: DC3 API versioning (user decisions 2026-12-16 in progress.md)
- DeviceClass3 reports its switching-API version ONLY in /ESPStatus ({"Dev":"Impero","ApiVersion":"1.0",...});
  no ApiVersion = firmware before 1.0 (porcellus / DeviceClass v1). Contract: DeviceClass3 contract/dc3-api.json +
  CHANGELOG_API.md; SSA² keeps a copy in test/contract (+ dc3-api.source.json: commit, sha256 over LF text),
  updated only by `npm run contract:sync` (tools/sync-dc3-contract.js; `--check` runs first in `npm test`).
- core/exec/Dc3ApiVersion: apiVersionOf(ESPStatus obj) -> "x.y" | null (before 1.0) | undefined (no ESPStatus);
  apiVerdict -> {version, state ok|before-1.0|unknown-major, text}; KNOWN_MAJORS [1] (minor additions are fine).
- adapters/Dc3Connection: GET /ESPStatus once per online period at the first status with LockStatus false (v1
  firmware UNLOCKS the device on /ESPStatus); asks again after a link loss / offline verdict (restart after a firmware
  update) and after a failed request; 404 / no ESPStatus keeps the last version. New version -> 'health' event.
- DeviceRegistry.info().api (verdict, null = not known); DeviceWatch: unknown major -> log 'device-api' {version} +
  live warning, once per reported version; StatusService devices[].apiVersion/apiState; UI: device badge title shows
  the API text, an unknown major adds " · API x.y?" (orange); overview node title; log label "unknown device API".
- test/contract.test.js plays the contract against parseStatus/CommandBuilder and the bundled station-sim (>= 0.5.0,
  which simulates /ESPStatus and per-device apiVersion, null default for kind porcellus).

## Relays a board switches on later (API 1.2, user decision 2027-01-01)
- "W<bank>" = ordered, not on yet (outputRules pause / delay, up to 10 min). DeviceStatus.waiting; missing = none. CommandBuilder:
  orderedOf = B|W, progress() done | waiting | no. A relay that waits is NOT off: "off" counts only when W is clear too.
- A chain step waits as long as the board reports W (no time limit); STOP, link loss or a dropped relay end it (Dc3Connection).
  HTTP without WebSocket polls every 500 ms meanwhile. A click, /execute device and a rollback only order (acceptWaiting).
- A relay that waits is neither on nor off for onlyIf, checks (sample.waiting) and ChainForecast.active.
- Flex: when a device still reports W after a command (click, rollback, stopped chain), TxGuard keeps the interlock with a session
  of its own until W is clear, at most 10 min after the last command (TxGuard `locks`).
  All radios of the device count, also ones that connect later (InterlockCoordinator session.hold). Lost answer: the next status
  decides. Not locked: relays ordered at the board itself, and orders from before a restart of SSA².
- A lost WebSocket does not end a wait the board has confirmed: the HTTP poll goes on with it. A virtual button waits for its own relays only.
- Rollback and snapshots store the ordered value; a refused rollback warns about relays that still go on. Key states on | later | off come
  from shared/BankLabels (pinState, buttonState, codeState) for bank view (class `later`) and StreamDeck (mark `later`); a press takes the order back.

## Virtual buttons and BCD codes of DC3 boards (API 1.1, user decision 2026-12-30: full support)
- Key numbers of `s` / `/set` live in shared/StepText (buttonKey, codeKey). DeviceStatus.buttons = "V<bank>" masks (null = bank has
  none, field missing = none at all); CommandBuilder: buttonCommand (proven by the mask), codeCommand (off = "not this code").
- The board refuses a bank value that misses a relay of a virtual button that is on. So rollback and snapshots go through
  restoreCommands(): extra buttons off, missing ones on, then the value; S/<bank>/0 first when a button has to come back while foreign
  relays are on. Snapshots store `buttons` per device (optional, old files load: buttons off, relays as stored). Not restored,
  because the API does not tell it: whether a relay of a button had also been switched on by itself.
- A "whole bank" step stays the plain command `S`: with a virtual button on whose relays are missing in the value it fails.
- ChainForecast: a button step is compared with the V mask; after it the relays of the bank are unknown (the board knows them).
- UI: sections in the bank view, tiles in the editor, names from /api/settings `virtual` / `bcd` (labels()). Tests: test/keys.test.js
  against station-sim boards, contract `keys`, ui.spec (board KEYS in web-tests/serve.js).

## Phase 14: living manual + Help tab (user decisions 2026-12-16 in progress.md)
- docs/manual/*.md is the manual (English, simple). HttpServer `sharedDirs` serves it under /manual/ (path traversal
  -> 404, .md = text/markdown); `/vendor/marked.esm.js` = marked (MIT), `/shared/ManualLinks.js` = slug/anchors
  (GitHub style), Help-tab hashes `#help/<chapter>#<anchor>`, link resolution (chapters + headings in-app, img ->
  /manual/img, ../ and http(s) -> new window, other schemes -> plain text).
- public/js/manual.js ManualView: chapter list from README.md's numbered list (unknown chapter -> contents), renders
  with a local `new Marked({renderer})`: heading ids `man-<anchor>`, links/images via ManualLinks, raw HTML escaped.
  Shell.tabOf(hash) = part before "/" or "#"; tab help -> manual.show(parseHash).
- Help popover "More in the manual" -> `#help/...` in place (closes the popover); inside an open dialog target=_blank
  so the dialog keeps its input. Every help text has a manual link (test/manual.test.js).

## Films in the manual (user decisions 2027-01-01 in progress.md)
- docs/manual/video/<name>.<de|en>.webm + .jpg (first picture). A paragraph that is only `[Video: title](video/<name>.en.webm)` becomes a player
  (manual.js ManualFilms: language buttons, choice in localStorage `ssa.videoLang`, one film at a time). GitHub shows a plain link.
- help.js texts may have `video: '<name>'` -> "Watch the video" -> `#help/videos.md#video-<name>`, which plays the film at once.
- HttpServer static files: one byte range (206, 416 outside the file), needed for seeking. ETag = hash of the content (304, If-Range).
  Through the portal the lists FORWARD/RETURN of RelayTunnel.js and caesar/relay/tunnel.js must both know `range` and `content-range`; an older
  portal passes no range on: films play, but cannot jump. Window of an answer 256 KB so a film does not hold up /live.
- tools/film/: lib.js (Station = app in this process with temp data, Film = screencast -> ffmpeg, Stage = ring/click/type...), overlay.js,
  scenes/*.js = one entry per film `{tab, steps: [[de, en, action]]}`.

## Phase 15: review fixes (user decisions 2026-12-16 in progress.md)
- ConfigService: save/replace/update run one after another (promise queue; the revision check sees every earlier
  save). `update(fn, meta)` = read-modify-write inside the queue (no revision) for internal callers (Flex rules
  on/off, Overview positions, demo); fn returns false = no save.
  A listener that throws is logged, the save stays stored and the other listeners run (2027-01-01).
- UserService (2027-01-01): every change runs in a promise queue on a copy, written first, then swapped in; events after the write.
  create() of a non-admin is refused while the list has no admin (factory reset during hashing).
- users.json with `users: []` (factory reset, restart before the setup) is valid at start (DataUpgrade: validateDoc allowEmpty =
  setup needed); a backup (prepareBackup) still needs an admin.
- ConfigValidator: the host of a `kind: 'dc3'` device must pass `new URL('ws://<host>:1/')`; a stored bad one -> recovery mode.
  Antenna Genius and Flex radios (net.connect: merely offline) keep the plain pattern. Dc3Connection catches a throwing
  `new WebSocket()` (logged once, no retry; the HTTP poll gives the offline verdict).
- ExecutionEngine.maintenance(what, fn): restore, reset, import (and clone pull/push restore) run inside it; refused
  while a live chain runs (409 busy); while it runs every live #start and bank-view click is refused (409
  "maintenance", log event 'refused'). #start also refuses once the server is closing.
- Rollback: a device in TX state unknown (offline, Flex not connected) is skipped with a warning ("not restored"),
  then the error chain runs. stopAll() also ends a rollback that waits (run.rollbackWait, stopWaits). An internal
  error finishes the run as failed. fire(): id before title.
- TxGuard.switch: `precheck()` right before sending (bank view re-checks "busy"); throws when onQueued aborted.
- InterlockCoordinator: a held radio gets not_ready re-confirmed before every switch (after a reconnect).
- Registries: a rename keeps the connection (name not in CONNECTION_KEYS; conn.device / conn.radio updated).
- Reconnect backoff: Dc3 resets only after a link of 10 s, Flex only after "interlock create" worked.
- HttpServer: route option `auth(ctx)` runs before the body is read (clone routes: admin login first); a body over the
  limit is answered 413 at once and the rest discarded; NUL in a static path = 400.
- LoginThrottle.attempt(keys, check, {clear}): keys `ip:<addr>` + `name:<lower>`, a running check counts as pending
  (parallel tries cannot pass), success clears only the name; login, own password change, recovery restore.
- LiveHub.recheckNow() on users.onChange: sockets of ended sessions close at once (4001); the browser then asks
  /api/auth/state and reconnects (still logged in) or shows the login.
- /api/status runs carry no user names (source only; cancel reasons generalised).
- App.close: HTTP stops first, rules.close(), then engine, devices, radios, simulator.
- UI: putItem() refuses a dialog save when that item changed/was deleted meanwhile or a new id is taken (keep fields
  pos/rules/rulesEnabled); patchChildren(box, nodes, key) skips redraws that change nothing (heartbeats);
  formDialog/recovery double-submit guard; DeviceLabels shared cache; group tools act by id, adding a button from
  another group moves it (validator: one group per button).

- Window look (user decision 2026-12-19): lime title bar (`titleBarOverlay`, injected draggable bar with icon, title, menu button), DC3 dark scrollbar, own taskbar icon (DC3 emblem + white letters; "SA"), `electron/titlebar.js` (same file in paxx and dc3-penetration-test), icon source `build/icon.svg` -> `npx electron tools/make-icon.js`.

## Self-update of a Linux server (2026-12-28)
- tools/publish-web.js signs (Ed25519) version + sha256 of the package -> latest.json {tag_name, html_url, linux{file,size,sha256,
  signature}}. UpdateChecker.package -> POST /api/update/install -> UpdateInstaller (quiet station only) -> UpdateInbox
  <data>/update/{package.tar.gz, request.json} -> ssa2-update.path -> deploy/linux/apply-update.js (root): verifies its own copy,
  refuses older versions, swaps /opt/ssa2/app, waits for /api/status; else old program + JSON back. result.json -> state().lastInstall.
  Way back = goBack() (never throws, returns facts programBack/dataBack/stopped/started/newInPlace) + wayBackText() (result text
  from the facts only: "was started again", not "runs": nothing waits for the old version). Program not back: no start, work
  folder with old/ kept, text says where it lies and what to move. JSON data not back: update/keep is kept (RESULT_KEEP) and named.
  RESTORE copies to .restore.tmp first, then swaps.
- Enabled by SSA_SELF_UPDATE=1 (deploy/linux/ssa2.service).

## Gray and lit dashboard buttons (user decisions 2026-12-28)
- core/exec/ChainForecast.blocker(steps) walks a chain on a copy of the relay states (three-valued: a pin command makes other set pins
  of the bank uncertain); only a certain failure blocks, TX/hold/unknown do not. ButtonStates recomputes (100 ms settle) on device /
  TX / radio / config events -> LiveHub 'buttons' {blocked: {id: {text, pin?}}, active: [id]} -> Dashboard gray / lit + title.
  active(steps) = the real relays equal the end state of the chain (last command per relay, onlyIf evaluated now, checks ignored; relays of a dc3 step with
  ignoreState: true are switched but not compared). Display only: /execute, rules and the
  run itself are unchanged.

## Restart button (2026-12-28)
- Settings > Restart: GET/POST /api/restart (config.write) -> RestartService.accept() (quietBlocker, shared with UpdateInstaller) ->
  createApp option `restart` once the answer is out. null = not offered. src/index.js: clean close, then exit 75; systemd
  (Restart=on-failure) / Docker (SSA_RESTART=1 in compose.yml) start it again. Electron: app.relaunch(), or quitAndInstall() when an
  update waits.

## Remote access over the Caesar Portal (user decisions 2026-12-28; replaces the API tokens)
- adapters/RelayTunnel: outbound WSS to `wss://<portal>/dev`, hello like a DC3 board plus `"v":2`. Protocol 2 (frames: header of
  caesar/relay/tunnel.js, portal >= 1.4.0): every HTTP method, cookies, parallel requests, bodies in 8 KB pieces with a 1 MiB
  window and acks both ways, browser WebSockets. DC3 boards keep protocol 1 (one GET/POST at a time, 48 KB).
- Requests of the portal are replayed as HTTP to the own web server (loopback or the bound address) with TUNNEL_HEADERS; they count
  only with the random key of this process. HttpServer then sets ctx.ip = browser address, ctx.portalUser. Login, roles and
  throttles of SSA² apply as in the LAN (both logins, user decision). A DELETE body needs explicit chunked framing in Node.
- Portal side: strips its own cookies, makes device cookies host-only + Secure, checks Origin / Sec-Fetch-Site, takes HTTP Basic with
  the portal login for /execute only and does not pass the password on.
- Retry: 1-60 s; key refused 20 x 30 s, then every 10 min; silence 45 s. Settings saved through the tunnel apply after 500 ms.
- Clone: the other SSA² is called with name + password of one of its admins (HTTP Basic), not stored.
- UI: RemoteCard, showExecuteCalls (system.js). GET/POST /api/relay (relay.manage); the key is only in the POST answer that made it.

## Ping checks and independent chains (user decisions 2026-12-30)
- Check source `ping` {host: IPv4} with condition `reply` {on}. adapters/PingProbe runs the system ping (3 requests); "no answer"
  only when its summary proves they were sent, else the check fails (it may switch mains off). Linux unit: AmbientCapabilities=CAP_NET_RAW.
- exec/Independence: a live run with a ping check does not replace runs that switch OTHER single relays (pin/off steps only) of the
  same device; runs that went side by side roll back only their own relays. Everything else conflicts as before.
- deploy/windows/shutdown-agent.ps1 (+ install script): GET /shutdown?key= from the server only -> shutdown /s /f /t 0; HEAD does nothing.

## Custom dashboards + AI assistant (user decisions 2026-12-30)
- Preview of a dashboard runs putDashboard() on a copy (dropped, ifReplaced = deleted buttons + changed buttons that rules / device
  chains press automatically); the browser words the steps itself (StepText + stationNames with the mapping of the dialog).
- The fingerprints of AddressMask are HMACs with a key per process (plain hashes of IPv4 addresses can be tried out). briefFormat.unknownFields
  refuses fields the format does not have, ConfigValidator does not. The brief says per device "TX known from" / "TX unknown" (flexMembership, txSource).
- core/shared/Dashboards.js (UMD): a dashboard owns groups, groups own buttons (one group per button), so copy() duplicates the
  buttons (same title, new id). Buttons without a group = "Other" on the FIRST dashboard. Equal titles are normal now: fire by title
  takes the first (= original); lists show buttonLabel() "20 m (Contest › Bands)"; import matches id first, then title.
- UI js/dashboards.js: DashboardBar (address `#dashboard/<id>` > chosen in this window > user.dashboardId > first), DashboardDialogs;
  GroupsCard shows one dashboard. Start dashboard: PUT /api/users/:name {dashboardId}; opens after the login form only. No lock.
- Export kind `dashboard` (core/backup/DashboardTransfer.js): dashboard, groups, buttons, rules that press them. Import: replace (ids stay;
  buttons missing in the file go unless a rule / device uses them) or free name. Rules ALWAYS arrive with enabled:false (a rule that is on
  switches the station when it is saved); an unchanged rule stays as it is. Preview: steps in plain words, addresses new to the station.
- core/assistant: AssistantService.brief() = Markdown for any chat (briefFormat RULES + station + settings.stationRules + dashboard + wish),
  read() = JSON of the answer -> dashboard file, checked by TransferService.assertDashboard, then the normal import dialog. AddressMask
  replaces URLs, POST bodies / headers and ping hosts by "kept:<sha256, 16 hex>" and finds them again in the station's own buttons.
  SSA² calls no AI service. A new step or check type must be added to briefFormat.js (test/assistant.test.js plays its forms).
- Routes: POST /api/assistant/brief {mode new|change, dashboardId|null, wish}, POST /api/assistant/answer {text} (config.write).

## StreamDeck (user decisions 2027-01-01)
- SSA² draws, the StreamDeck only shows: src/streamdeck (plugin for the Elgato software, plain Node.js 24, no packages) carries pictures to
  the keys and presses back over WS /deck (messages: header of server/DeckHub.js). New functions need no new plugin.
- core/deck: DeckPages (state -> keys of a place: dashboard, group, device, bank, dashboards; made anew per drawing), DeckLayout (any size;
  bottom row for navigation from 12 keys on, else the last two keys), DeckSession (place per deck, presses). shared/DeckArt draws the SVG (also
  the key picture in the button editor); shared/BankLabels = names of a board, shared/Contrast = readable colors (both used by the browser too).
- Presses: every key carries the picture number (`rev`) of its last change of meaning; an older press does nothing. A key that got another meaning
  less than 400 ms ago does not switch (double press on a group); STOP never waits. Buttons go through ExecutionEngine.fire, relays through
  BankSwitcher.switch without override. A blocked or running key shows why instead of firing.
- Access: session with chain.fire + bank.switch, else LanAccess (like /execute); over the portal only with a session. 20 decks at most.
- STOP is the last key at every place and size (crew review 2027-01-01); small decks show "next page" only when needed.
- A key whose action changed < 400 ms ago does not switch (also the same relay with the other direction). What is shown as
  refused comes from BankSwitcher.refusal(), the same rules as the switching itself. BoardNames reads the names of the boards.
- /deck without a login only for programs: a request with an Origin header is a web page and needs the session (DNS rebinding).
- plugin.js: no press on a key without a picture, none when SSA² was silent for 12 s (it would switch much later).
- core/deck/PluginPackage + zip: GET /api/streamdeck/plugin?address=&dashboard= builds the .streamDeckPlugin for every download: plugin files,
  ssa2.json {address, dashboard, madeAt}, one profile per size (types 0, 1, 2, 7, 9). Fourth number of the version = minutes, so a later
  download replaces an older one. The plugin takes a new ssa2.json once (`taken`), then an address typed into the key's settings counts.
- Lost line: server says "alive" every 10 s, the plugin shows "not connected" after 25 s of silence and never keeps old pictures.
- button.deck {text, icon} is optional (no schema change).

## Time control (user decisions 2027-01-01)
- core/exec/Scheduler: plans are in config.json (`schedules`), its own state {done, missed, countdowns, at} in schedule.json. A press goes
  through ExecutionEngine.fire like a click; entries that share a device (`devicesOf`) are pressed one after another (`#queue`).
- A missed time is never made up for: a press may wait at most 1 minute (`LATE_MS`; also in the TX queue, `maxWaitMs`), then it is
  noted as missed (schedule: until the next press, countdown: until OK). A clock set back presses nothing twice.
- Dashboard only, nothing of it on the StreamDeck (user decision).

## Antenna Genius, 4O3A (user decisions 2027-01-01)
- Each radio port (A/B) is a device of its own: kind 'ag', agPort 1|2, transport 'tcp', one bank, pin n = antenna n (1-15, pin 0 does not
  exist), one antenna at a time, all off = no antenna. So chains, snapshots, rules and the TX guard need no special case.
- adapters/AntennaGeniusConnection: a greeting after the connect = firmware 4 (V4Session, text lines); none = ask in v4, then V3Session.
  TX of the port comes from the switch itself (txSource 'ptt'); a state it does not tell is "lost", never "idle". Before every command both
  ports are read and `mayWrite` checks TX and the other port right at the write; a must-answer without an answer ends the link at once.
  An antenna in use on the other port is refused; the band source is not touched.
- Never simulated by SSA²'s simulator. tools/ag-sim.js stands in for tests, pictures and the film. Never tried with a real switch.
- Protocol facts: ~/knowledge/proto/antenna-genius.md.
