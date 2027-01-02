# Progress (resume point; update after every finished sub-step)

Plan: `plan-ssa2.md`. Phase 0 done (../station-sim, tag v0.1.0).

## Phase 1 - Fundament: DONE 2026-12-15 (committed + pushed)
- pkg removed, LICENSE (old SSA license.txt), README
- core model + validators + Migrations, ConfigService (revision/409), JsonFileStore, ScryptHasher
- auth: Roles, UserService (first-run setup), SessionManager, LoginThrottle; Router/HttpServer/ApiRoutes; App.js
- UI: login/setup, caesar shell with logo.svg + tabs, user management, own password dialog
- tests: npm test 26 green, npm run test:ui 5 green; architecture.md, workflows.md, code-index updated

## Phase 2 - DC3 + Ausführung: DONE 2026-12-15 (committed + pushed)
- Backend: deps ws + station-sim; core exec/*, shared/StepText; adapters Dc3Connection, FetchHttpClient,
  JsonlRunLog; server ExecRoutes, LiveHub; App wiring (architecture.md "Execution", "API").
- UI: public/js/* (core, live, dashboard, settings, editor, log, app); header device badges + TX dot + queue,
  dashboard groups/buttons/run panel, settings devices/groups/buttons + button editor, log tab (architecture.md "UI").
- Tests: npm test 45 green; npm run test:ui 13 green (serve.js starts station-sim; device, editor with tiles/free
  text/contrast/test run, validation issues, groups + fold, fire + relays, TX queue, refused command + rollback, log).

## Phase 3 - Bank view, snapshots, override dialog: DONE 2026-12-15 (committed + pushed)
- Core: BankSwitcher, SnapshotService, RefusedError (409 + code), ExecutionEngine runAdHoc/override/runOn,
  TxGuard mayOverride + wake, permission tx.override; StationRoutes (architecture.md "API", "Execution").
- UI: Devices tab = bank view (js/devices.js), Snapshots tab (js/snapshots.js), OverrideDialog (core.js) used by the
  bank view and the run panel ("Override…" while a run waits on TX state unknown). Log shows the new events.
- Tests: npm test 51 green (test/station.test.js, test/harness.js, API test); npm run test:ui 17 green.
- No legacy import (user decision below).

## Phase 4 - FlexRadio: DONE 2026-12-15 (committed + pushed)
- User decisions 2026-12-15 (phase 4):
  - Rules fire also on connect/reconnect when the TX frequency is already inside a rule (after quietMs).
  - Interlock: not_ready before the first switch on a device of that Flex, held for the whole run (incl. rollback
    and error chain), ready at run end + settleMs. Bank-view click / single command: per command + settleMs.
  - Flex not connected -> its rule-chain devices are TX state unknown (blocked, override possible) = plan.
  - Rules on/off per radio: `rulesEnabled` in config, toggled in the Flex tab by admin + operator, logged.
- Backend: config schema v2 (migration adds rulesEnabled:false), perm flex.rules, adapters/FlexConnection,
  core/flex/{FlexRegistry, InterlockCoordinator, FrequencyRuleEngine+flexMembership}, TxGuard Flex sources +
  sessions + hold for any source, StepExecutor flex step/check, engine run session, server/FlexRoutes, LiveHub
  (architecture.md "FlexRadio").
- UI: header Flex badges (TX freq/mode, TX dot), Flex tab (js/flex.js), TX dots for Flex-sourced devices, editor
  step "FlexRadio command", log texts.
- Tests: npm test 66 green (flex.test.js, flex-sim.test.js, api phase 4, migration); npm run test:ui 21 green.
- Own choices (tell the user, revert on request): migrated radios start with rules OFF, new radios with rules ON;
  Flex steps do not go through TxGuard (no relays) and are not blocked by TX; overlapping rule ranges: first rule
  in list order wins; maxHz inclusive; TX_FAULT/TIMEOUT/STUCK_INPUT count as TX; PTT_REQUESTED counts as TX unless
  our interlock is confirmed not_ready; enabling the rules while inside a range fires (like connect).

## Phase 5 - Discovery, Backup/Restore, /execute + token, update notice: DONE 2026-12-15 (committed + pushed)
- User decisions 2026-12-15 (phase 5):
  - Discovery: only a "Find devices" scan button (Settings > Devices), ~5 s: mDNS _http._tcp (hits verified with
    Get/ as DC3) + UDP 3334 (DC3 status beacon) + Flex UDP 4992; result list with "Add". Nothing in the background.
  - Backup = one JSON file: config, users (hashes), snapshots, tokens (plain); no log. Restore (admin): preview,
    then replace everything, migrate old schema versions, end all sessions.
  - /execute tokens: several named tokens, stored in PLAIN text (admin can view/copy; rudimentary protection, user
    choice), on/off (temporarily disabled), optional validity from/until, optional weekly time windows (weekdays +
    from-to, server local time); admin page "API tokens"; last use shown. GET /execute?command=<title|id>&token=..
    (or Authorization: Bearer) fires like "fire" (TX rules apply), 202 + run id; outside window/disabled 403 + reason.
  - Update notice: server checks GitHub releases/latest of dm5xx/superstationautomation2 at start + daily; UI shows
    "Version x available" + link; config switch to turn it off; no release = no notice.
- Backend: config schema v3 (settings.updateCheck), perms tokens.manage + backup.manage, core TokenService,
  BackupService, DiscoveryService, UpdateChecker; adapters/UdpDiscovery (dep multicast-dns, MIT); server/SystemRoutes
  (/execute outside /api), LiveHub 'update' (architecture.md "Phase 5").
- UI: js/system.js (Find devices dialog, API tokens card, Backup card, Update card), header update badge, log texts.
- Tests: npm test 73 green (test/system.test.js); npm run test:ui 25 green.
- Own choices (tell the user, revert on request): token texts 32 chars base64url; tokens may fire every button;
  /execute only GET; wrong tokens: 5 per IP in 15 min -> 60 s lock; beacon hits without mDNS get port 59 (packet has
  no port) and are marked "port not confirmed"; restore refused while a live chain runs; a token use writes
  tokens.json (lastUsedAt); token changes are not logged in the run log, restores are.

## Phase 6 - Delivery (Electron + updater, Docker + update.sh, npm run release, docs): IN PROGRESS (plan-ssa2.md phase 6)
- User decisions 2026-12-15 (phase 6):
  - LAN access: admin checkbox in Settings (stored in config), Electron binds 127.0.0.1 or 0.0.0.0; port fixed 3000
    but editable there; applies after app restart (UI says so).
  - Closing the Electron window quits app + server (no tray).
  - `npm run release -- patch|minor|major`: tests, bump, commit + tag, push, NSIS build, PUBLISHED GitHub release via
    gh (installer + latest.yml).
  - Docker: install Docker Desktop here and test; if it fails, use WSL2.
- Done (committed + pushed): settings.network + core/NetworkSettings + GET /api/network + Settings "Network" card;
  electron/main.js, electron-builder config, build/icon.png; tools/release.js; docker/{Dockerfile, compose.yml,
  update.sh}, .dockerignore, .gitattributes; docs/INSTALL.md, README. npm test 78 green, npm run test:ui 26 green.
  Verified: `npm run app` serves on 3000; `npm run dist` builds the installer; Docker image runs (health, TZ, SIGTERM).
- Verified 2026-12-15: `./update.sh master` builds from the Git URL and runs healthy (Docker Desktop; not reachable
  from Windows without host networking, expected).
- Release v0.1.1 PUBLISHED 2026-12-15 (user OK) via `npm run release -- patch`: exe, blockmap, latest.yml;
  releases/latest = v0.1.1. (First try failed before commit: shell split "Release vX"; fixed in tools/release.js.)
- 2026-12-15: user installed v0.1.1; release v0.1.2 PUBLISHED (exe, blockmap, latest.yml) for the n -> n+1 test.
- VERIFIED 2026-12-15 (user): in-app update v0.1.1 -> v0.1.2 worked (Electron updater, unsigned NSIS).
- Open (manual, user): `./update.sh` on a Linux Docker host. Then phase 6 is DONE.
- Own choices (tell the user, revert on request): Electron ignores PORT/SSA_HOST of the desktop env; port busy ->
  free local port + warning; the Electron updater uses the same switch as the update notice and checks daily;
  per-user one-click installer (no admin); uninstall keeps the data; Docker fixes LAN + port by env (SSA_PORT in
  .env), TZ from the host on the first update.sh run, default UTC; network settings optional in config (no schema bump).

## Phase 7 - Knowledge: DONE 2026-12-15 (~/knowledge 7c90399, pushed)
- proto/flexradio-smartsdr-api.md: section "Ethernet (software) interlock" (AMP vs ANT, ready/not_ready, warning
  0x31000003, errors, SSA2 usage; survival across disconnect marked unverified). proto/qro-cz-devices.md: IsPTT
  usage in SSA2 (push only on change, reconnect limit).
- Remaining for the whole plan: manual phase 6 checks (user) + manual Flex check on a real radio (plan "Verifikation").

## Requirements round 2 (pasted catalog 2026-12-15): Q&A DONE -> plan-ssa2.md phases 8-15 (awaiting user OK)
- Q1 rules: new ~/knowledge/practices/node-web-app.md (English, tests, review); manual duty in SSA2 CLAUDE.md.
- Q2 "mocks" = no mocks meant: guided wizards wherever sensible (my choice where).
- Q3 no AI; templates + rule-based wizards.
- Q4a heartbeat: G over open WS; interval + failure count configurable per device (default 5 s / 3); offline =
  neither WS nor HTTP Get/ answers.
- Q4b ws transport: commands fall back to HTTP when WS is down, logged + shown "via HTTP fallback".
- Q4c per device optional "offline chain" (after X s offline, once per outage, debounced) + optional "online chain".
- Q4d no ICMP ping.
- Q5 built-in simulator (DC3 + Flex, also in installer/Docker); first start asks "Start with demo setup?"; demo
  devices point at the simulator, marked "simulated"; also used for the manual.
- Q6 one-shot clone: Push to / Pull from another instance (URL + admin token), full backup + preview + restore,
  network settings not copied.
- Q7a no per-chain reset: export/import/delete per chain/setup; "reset" only for areas (all chains, devices+network,
  whole system) = empty after automatic backup. Q7b import with unknown ids: mapping dialog (bank count checked),
  same-named buttons rename/replace. Q7c factory reset: mandatory backup to data/backups, then everything empty,
  setup wizard.
- Q8 snapshot load (also from file): preview with differences; missing/offline device -> refused unless the user
  picks "reachable devices only"; TX -> queue as today.
- Q9 help icon: "?" cut out of a filled circle, neutral grey (colored on hover).
- Q10 status API GET /api/status OPEN in the LAN (no auth, user choice; read only, no secrets): devices (online,
  transport ws/http-fallback, latency, bank values, PTT + source), Flex (freq, mode, TX, interlock), running + last
  runs, uptime, version, PLUS counters (runs/errors/overrides/reconnects since start and today).
- Q11 /execute also: load snapshot, Flex rules on/off, single relay/bank (TX rules apply). (Chain by name exists.)
- Q12 overview = topology graphic (SSA2 in the middle, lines to devices, color = status, label = latency, movable).
- Q13 PTT source shown for DC3 + Flex now; Remotius/Bumblebxx later when the user gives the interface.
- Q14 DC3 repo may change: ApiVersion in Get/, CHANGELOG_API.md, contract fixtures JSON; SSA2 test compares its
  mocks with the DC3 fixtures, runtime warning on unknown major.
- Q15 coverage gate in npm test: src/core 90 % lines / 85 % branches; adapters + server 80 % lines.
- Q16 manual: docs/manual/*.md + in-app Help tab; screenshots by Playwright against the built-in simulator
  (`npm run manual`); test run flags missing screenshots/chapters.
- Q17 update concept as proposed (plan phase 10); Docker: notice + copyable ./update.sh command, no in-app button.
- Q18 phase order 8-15 as proposed; extras: emergency stop, notifications (webhook only), config audit log.
- No GitHub Actions anywhere (user 2026-12-15): "CI test" means npm test locally.

## Phase 8 - Rules, built-in simulator, demo config: DONE 2026-12-15 (committed + pushed)
- User decisions 2026-12-15 (phase 8):
  - License: station-sim stays GPL-2.0 and runs as a SEPARATE child process; SSA2 talks to it only over the network
    (aggregate). Ship its GPL text + source link.
  - Model: every device / Flex radio may be `simulated` (badge SIM); SSA2 assigns 127.0.0.1 + port and runs the
    simulator process only while simulated devices exist; users may add own simulated devices (banks, PTT yes/no);
    the sim page (press PTT, tune Flex) is linked from SSA2.
- Done: ~/knowledge/practices/node-web-app.md (+ CLAUDE.md points to it, manual duty); station-sim v0.2.0 (cli.js
  child-process mode, IPC ready/error, stop on disconnect; tests) as RUNTIME dependency (tarball URL); config v4
  (simulated, settings.simulator.controlPort 15900); core/sim/{SimSpec, SimulatorService, DemoSetup},
  adapters/SimProcess, server/SimulatorRoutes, LiveHub 'simulator'; UI: Simulated checkbox (device + Flex forms),
  SIM tags (rows, header, bank view, Flex tab), Settings > Simulator card, demo offer after the first admin setup;
  coverage gate (tools/coverage-gate.js in npm test); docs/manual (README, getting-started, simulator) + `npm run manual`
  screenshots + test/manual.test.js; README/INSTALL (GPL note for station-sim).
- Tests: npm test 90 green (gate: core 98.4/85.9, adapters 94.7, server 90.7, app 100); npm run test:ui 29 green
  (main 26 + demo 3). Verified: fork from the packaged asar (dist/win-unpacked, ELECTRON_RUN_AS_NODE) and in the
  Docker image (built here).
- Own choices (tell the user, revert on request): demo = Antenna switch (1 bank, PTT), Band filters (1 bank), Amplifier
  (2 banks, PTT), "FLEX demo" with rules ON (20 m rule fires ~1 s after connect, the radio starts on 14.200 USB),
  buttons 20 m / 40 m / Amp on (with sub-chain check) / Amp off / All off; simulated ports controlPort+1.. (15901..);
  controlPort only in config.json (no UI field); sim device names on the sim page are the SSA² ids; simulated
  devices are caesar boards with PTT on bank 0 when txSource=ptt; a change of the simulated part restarts the
  simulator (all simulated relays back to off); sim page link opens 127.0.0.1 (works only on the SSA² computer);
  demo dialog buttons "Load demo setup" / "Start empty"; `npm run test:ui` runs projects main + demo, `npm run manual`
  the screenshot project (third server, sim page 16900).

## Phase 9 - Heartbeat, HTTP fallback, offline handling, webhooks: DONE 2026-12-15 (committed + pushed)
- User decisions 2026-12-15 (phase 9):
  - onlineChain runs only when the device comes back after its offlineChain ran in that outage.
  - A device already offline at server start counts as an outage from start (offlineChain after offlineAfterMs).
  - Webhook body: generic JSON {event, time, text, device?, run?, user?} plus "text" and "content" (Slack/Discord/
    Mattermost/HA/Node-RED accept it unchanged).
  - Run event for webhooks: only "failed" (step/check error); not replaced, not user cancel.
- Done: config v5 (device heartbeatMs/failLimit/offlineAfterMs/offlineButtonId/onlineButtonId, settings.notifications);
  Dc3Connection heartbeat + HTTP fallback + offline verdict; DeviceRegistry reach/via/latencyMs; core DeviceWatch,
  WebhookNotifier (run-log tap in App); server/NotifyRoutes; UI: badges with latency/fallback, device form
  "Connection watch", Settings > Notifications (js/notify.js), log texts; manual chapter connection-watch.md + 3
  screenshots (architecture.md "Phase 9").
- Tests: npm test 109 green (dc3-link.test.js, watch.test.js, model migrations 4->5); npm run test:ui 30 green
  (main 27 incl. outage + webhook spec, demo 3); npm run manual 3 green.
- Own choices (tell the user, revert on request): offlineAfterMs default 30 s (0-3600 s, UI in seconds), heartbeat
  1-60 s, failLimit 1-10; the offline chain timer counts from the offline verdict; after a heartbeat loss one failed
  Get/ decides offline, after a WS close by the device failLimit Get/ misses; a WS command in flight when the link
  drops fails (not resent over HTTP); the offline chain must not switch its own device (validator), the online chain
  may; webhooks live in config.json (operators can read the URLs via GET /api/config, backups include them), admins
  edit them; webhook retries 2 s + 10 s, last result in memory only (shown when the Settings tab opens, not live);
  fallback switch and return are logged ('device-transport') and toasted; "back online" is an info toast for
  everybody; the webhook test sends event "test"; deleting a button used by a device chain or Flex rule is refused
  in the UI with the list of users.

## Phase 10 - Export/import/reset/clone, update safety, audit log: DONE 2026-12-15 (committed + pushed)
- User decisions 2026-12-15 (phase 10):
  - Failed migration / data newer than the software: server starts in RECOVERY MODE: one page with the error and the
    list of data/backups (matching pre-update backup marked); restore needs an admin login (users of the backup, or
    the current users.json if readable). No devices, no chains run.
  - Clone auth: API tokens get a "clone" right (checkbox); only such a token can read/replace the whole station via
    the API; /execute tokens unchanged.
  - Audit log: own files audit/YYYY-MM.jsonl, kept 12 months, own view in Settings (admin); entries = time, user,
    action, readable summary (no full before/after).
  - Reset "devices + network" also empties chains, groups and snapshots (dialog says so; mandatory backup first).
  - Import devices+network = MERGE: same name -> rename/replace; Flex rules / offline/online chains pointing at
    buttons missing here are dropped/set to none (listed in the preview); network setting only when ticked.
  - Import chain setup: dialog offers "Add to existing" (same names rename/replace per item) or "Replace all chains"
    (backup first).
  - data/backups retention: pre-update last 5, every other kind last 10; Settings > Backup lists them with
    Download / Restore / Delete.
- Done: core/backup/{BackupFormat, BackupStore, DataUpgrade, RecoveryService, TransferService, ResetService,
  CloneService}, core/AuditTrail, app/RecoveryApp, server/{RecoveryRoutes, DataRoutes}, tokens v2 (clone), meta.json,
  JsonlRunLog period month, UpdateChecker.install (SSA_DOCKER=1 in the Dockerfile); UI public/recovery.html +
  js/recovery.js, js/data.js, export buttons (buttons, snapshots), token clone checkbox; manual chapter
  backup-and-data.md + 8 screenshots; INSTALL.md Docker notes (architecture.md "Phase 10").
- Tests: npm test 128 green (backup/audit/transfer tests, fixtures-data per old schema); npm run test:ui 35 green
  (main 27, demo 8); npm run manual 4 green.
- Own choices (tell the user, revert on request): backup names carry a UTC stamp after the label
  (pre-update-<old>-<new>-YYYYMMDD-HHMMSS-mmm.json, never overwritten); a version change alone (also a downgrade with
  the same schemas) makes a pre-update backup and is allowed, only newer SCHEMAS are refused; data without meta.json
  counts as version "unknown"; recovery restores only backups in data/backups (no upload; copy a file there);
  recovery preview shows a user count, not names; clone tokens also work for /execute; a clone pull/push replaces
  users + tokens too (whole station); remote errors come back as 502 (409 when the other side is busy);
  import suggestions only by same id / same name (never "the only device that fits"); an import is checked fully
  before the pre-import backup is made; renamed copies "Name (2)", snapshots "name_2"; imported simulated devices get
  new simulator ports; same-name replace keeps the existing id; reset "chains" also clears Flex rules and device
  offline/online chains; factory reset keeps run log, audit log and backups; reset/import/clone refused while a chain
  runs; audit entries never contain values (URLs, hosts), max 30 lines; JsonlRunLog now keeps keepDays files in all
  (before: one more); Settings > Backup lists automatic backups, Delete is audited.

## Phase 11 - Status API, /execute extension, emergency stop, snapshot preview, topology: IN PROGRESS
- User decisions 2026-12-15 (phase 11):
  - Emergency stop: cancel all running AND queued runs, each rolled back, no error chain; Flex rules unchanged.
    UI: red button always in the header for admin + operator, one click, no confirm; toast + log. Also /execute.
  - Topology: new FIRST tab "Overview"; node positions stored in config.json (shared, in backups), admin + operator
    may move them.
  - Tokens get rights per token (checkboxes): fire buttons, load snapshots, Flex rules, switch relay/bank, emergency
    stop (+ clone as before). Existing tokens keep only "fire buttons" (+ their clone flag).
  - Snapshot from file: choose file -> preview with differences -> load, WITHOUT saving it (saving = import).
  - GET /api/status: CORS Access-Control-Allow-Origin: * (only this route).
  - /execute relay/bank: synchronous like the bank view click (never queued): 200 done, 409 + reason for
    tx/hold/unknown/busy/offline; no override via token.
  - /execute snapshot with missing/offline device: 409 with list; `reachable=1` switches only reachable devices.
  - Demo -> real (user request mid-phase, decision 2026-12-15, build in phase 11): per simulated device / Flex radio
    a "Make real" action: dialog asks host/port (transport, banks stay), simulated flag off; buttons, groups, rules
    keep pointing at the same id, then edit as usual. The dialog says "N buttons and M rules use this device and
    stay". PLUS Settings > Simulator "Take over demo" walks every simulated device/radio through that dialog.
- Status 2026-12-15 (NOT committed yet): BACKEND DONE, npm test 136 green incl. coverage gate + code index.
  Roles emergency.stop + overview.arrange (admin, operator); config v6 devices/flexRadios `pos` {x,y 0-1}|null
  (fixture test/fixtures-data/config-v5.json); tokens v3 `rights` ⊂ fire|snapshot|flex|switch|stop (TOKEN_RIGHTS in
  Migrations; create without rights = ['fire']; RIGHT_TEXT); engine.stopAll({user, source}) (log 'emergency-stop',
  warning); TxGuard.activeSources(id); core/StatusService (observe() via eventLog tap in App; reconnect = online again
  after a loss); core/OverviewLayout.arrange(positions {"device:<id>"|"flex:<id>": pos|null}); SnapshotService
  plan/preview/load({reachableOnly})/loadFile (file devices matched by id then name; title "Snapshot x (file)";
  live load refused 409 code unreachable + extra.unreachable; dry run lists all); TransferService.snapshotOf(file)
  (export envelope or bare doc). Routes: GET /api/status {public, cors}, POST /api/emergency-stop,
  PUT /api/overview/positions (server/OverviewRoutes.js); GET /api/snapshots/:name/preview, POST
  /api/snapshots/:name/load {reachableOnly}, POST /api/snapshot-file/preview|load {file, reachableOnly}
  (StationRoutes); /execute actions command|snapshot(+reachable=1)|flex(+rules=on|off)|device(+bank,+pin+on|+value)|
  stop=all (SystemRoutes). Bug fixed on the way: a run cancelled while QUEUED no longer rolls back the bank it never
  switched (StepExecutor drops the touched entry when guard.switch throws the abort reason).
  Tests: test/overview.test.js (new), station.test.js, model.test.js, backup.test.js updated.
- NEXT (UI, then docs): 1) header red STOP button (data-perm emergency.stop, POST /api/emergency-stop, no confirm);
  2) new FIRST tab "Overview" (js/overview.js): SVG topology, SSA² fixed centre, nodes per device + Flex radio at
  pos or auto circle, drag (overview.arrange) -> PUT positions, line color = reach/TX, label latency, PTT dot +
  source, SIM tag, active + last runs list; 3) snapshot Load -> preview dialog (now/stored per bank, changed
  highlighted, unreachable list + "Load reachable devices only"), "Load from file" button; 4) token form rights
  checkboxes + example URLs per action; 5) "Make real" for simulated device/radio (dialog host/port, "N buttons and
  M rules use this device and stay"), Settings > Simulator "Take over demo" (all, one by one); 6) Playwright specs,
  manual chapters (overview, emergency stop, status API/execute, snapshots, make real) + `npm run manual`;
  architecture.md (phase 11 section, API list, data model pos/rights), workflows.md; gen_context; commit + push.
- UI WRITTEN 2026-12-15 (not tested, not committed; `node --check` ok on all public/js):
  1) header #estop (data-perm emergency.stop) -> emergencyStop() in js/overview.js (no own toast: the server's live
     warning reaches everybody); 2) js/overview.js OverviewView (tab "overview" = FIRST and DEFAULT tab now, app.js
     fallback 'overview'): SVG from GET /api/status + config pos, auto ellipse, drag -> PUT positions, "Automatic
     layout" #ovReset, runs (#ovActive/#ovLast), counters (#ovCounters), #ovUptime; CSS .ov* + .estop in style.css;
     3) snapshots.js snapshotPreviewDialog (#snapPreview, rows data-device/data-state, .snapb.chg, button "Load" or
     "Load reachable devices only") + "Load from file ..." (#snapFromFile/#snapFile -> /api/snapshot-file/preview|load);
     4) system.js TOKEN_RIGHTS (client list) -> rights checkboxes #tRights in the token dialog, rights text in rows
     (.tokrights), example URLs #tokUrls + #statusUrl in index.html; 5) system.js MakeReal.usage/open (dialog #mrHost
     #mrPort #mrUsage, Cancel = "Skip" in the walk) used by Devices rows (button .mkreal), Flex tab tools, Settings >
     Simulator #simTakeOver "Take over demo ..." (#takeOver walks all simulated radios then devices).
- DONE 2026-12-16: a) 6 phase 11 specs in demo.spec.js (overview/drag/automatic layout, emergency stop, snapshot
  preview + file, make real rotator-box -> offline -> "Load reachable devices only", token rights + /api/status CORS,
  take over demo Skip x4); old specs adapted to the new default tab (login helpers open /#dashboard, operator fallback
  = #tab-overview, snapshot Load uses #snapPreview). b) `npm test` green (coverage ok), UI 41/41 green; gen_context run.
- DONE 2026-12-16: c) manual chapters overview.md (overview + STOP), snapshots.md, remote-control.md (tokens,
  /execute, /api/status), simulator.md "Make it real"; README chapter list; manual.spec.js last test makes 8 new
  images; preview bank cell fix (flex moved to an inner div.snapbanks; flex on <td> broke row alignment).
- DONE 2026-12-16: d) architecture.md phase 11 section, workflows.md; e) gen_context, npm test (136, coverage ok),
  UI 41/41, manual 5/5; committed + pushed as "Phase 11". PHASE 11 COMPLETE. NEXT: phase 12 per plan-ssa2.md.
- Own choices so far (tell the user): /execute device=<id or name, case-insensitive>, flex=<id or name>; `stop=all`
  only; status lists no hosts/ports; test runs not in status runs; last 10 finished runs; status "today" = server
  local day; snapshot file body limit 4 MiB; positions rounded to 4 decimals, unchanged = no save; token with no
  rights allowed (e.g. clone only).

## Phase 12 - Wizards + help: DONE 2026-12-16 (committed + pushed)
- User decisions 2026-12-16 (phase 12):
  - "New ..." opens the wizard by default (steps, explanations, prefilled examples); a link "Use the plain form"
    jumps to today's form at any time. Editing an existing item keeps the plain form.
  - "?" help icon: popover next to the icon with the detailed text + "More in the manual" link (manual chapter;
    Help tab comes in phase 14). All help texts in one file public/js/help.js.
  - Chain wizard templates: Band switch, Amp on / off, Antenna select, All off (+ always "Empty chain").
  - First start after the admin setup: "Load demo setup" / "Start empty" / "Guided setup" (network LAN + port,
    first device via wizard, optional Flex radio, first button from a template, done).
- DONE 2026-12-16: src/core/shared/ChainTemplates.js (+ test/templates.test.js), DiscoveryService.probe +
  POST /api/discovery/probe (+ tests), public/js/help.js + help.svg + test/help.test.js, public/js/wizard.js (Wizard,
  Device/Flex/Chain/Check/Token wizards, FirstStart), help icons on every card and the main form fields, Flex rule band
  preset, manual chapter wizards.md + 8 new screenshots (getting-started/simulator/remote-control/backup texts
  updated), specs adapted (.wizplain) + 5 new demo specs. npm test 146 green (coverage ok), UI 46/46, manual 6/6.
  PHASE 12 COMPLETE. NEXT: phase 13 (DC3 API versioning, DeviceClass3 repo) per plan-ssa2.md.
- Own choices (tell the user, revert on request): no snapshot/webhook/rule wizard (snapshot save is one inline form,
  webhooks and rules are short forms; they got help icons, rules a band preset select); "More in the manual" links to
  the manual on GitHub (master) until the Help tab of phase 14; band presets = IARU Region 1 (6 m 50-54 MHz) with a
  "check your licence" note; Flex tune step = "slice tune 0 <MHz>" (slice 0); template relay steps 100 ms apart;
  amp off waits 1 s between operate and power; check "Wait up to" 0 = once, else repeat every 500 ms; device wizard
  defaults port 59 (DC3/qro.cz API port) and WebSocket; new radios from the wizard have rules ON; wizard rules pick the
  button whose title names the band, else the first button; first start "guided" saves the network only when changed;
  Cancel in a guided-setup wizard skips that part; the help on "Running now" explains the emergency stop.

## Phase 13 - DC3 API versioning: DONE 2026-12-16 (committed + pushed)
- User decisions 2026-12-16 (phase 13, deviates from plan text "ApiVersion in Get/"):
  - DC3 reports "ApiVersion":"1.0" ONLY in /ESPStatus (status JSON of /Get/, /Set, WS stays byte for byte);
    SSA2 fetches /ESPStatus once per connect.
  - Start version "1.0": major up only on breaking changes (SSA2 warns on unknown major), minor on additions;
    history before = "unversioned (v1 protocol)" in CHANGELOG_API.md.
  - Contract fixtures live in DeviceClass3 (contract/); SSA2 and station-sim keep a COPY with the DC3 tag/commit
    they come from; a script updates the copy; tests run without the DC3 repo.
- DONE 2026-12-16 (committed locally, NOT pushed): DeviceClass3 f7a93ba (kApiVersion "1.0" in /ESPStatus,
  contract/dc3-api.json + test/test_contract, CHANGELOG_API.md; 174 native tests, wt32_eth01 + d1_mini build ok);
  station-sim 3554799 + a75ee12 = v0.3.0 (NOT tagged yet): /ESPStatus, device apiVersion (null = before 1.0 = kind
  porcellus default, v1 unlock on /ESPStatus), test/contract copy + tools/sync-dc3-contract.js (hash ignores CRLF).
- FOUND: v1 firmware (porcellus/qro.cz) UNLOCKS the device on /ESPStatus -> SSA2 asks /ESPStatus only while the
  status says LockStatus false (tell the user).
- DONE 2026-12-16 (SSA2, NOT committed): Dc3ApiVersion, Dc3Connection /ESPStatus, registry/watch/status/UI,
  test/contract.test.js (+ copy, tools/sync-dc3-contract.js, `npm run contract:sync`, --check in npm test), manual
  section + device-api.png; npm test 155 green (coverage ok), UI 46/46, manual 6/6 (run with the LOCAL sim link).
  ~/knowledge pushed (qro-cz-devices, gotchas).
- DONE 2026-12-16: DeviceClass3 + station-sim pushed, tag v0.3.0; SSA2 package.json -> station-sim v0.3.0,
  npm test 155 green; committed + pushed as "Phase 13". PHASE 13 COMPLETE. NEXT: phase 14 (living manual, Help tab).
- (old) SSA2 uses local sim via `npm install --no-save ../station-sim` until the v0.3.0 tag is pushed at phase end;
  copy tools/sync-dc3-contract.js + test/contract; contract test vs sim + own parser; Dc3Connection /ESPStatus,
  unknown-major warning, UI/status display, manual, docs; then push DC3, sim (+tag v0.3.0), SSA2 (package.json tag).
- Repos: DeviceClass3 = C:/Users/gamer/Documents/PlatformIO/DeviceClass3 (not ../../ from Projects/),
  station-sim = ../station-sim (SSA2 uses its GitHub tag tarball v0.2.0).

## Phase 14 - Living manual + Help tab: DONE 2026-12-16 (committed + pushed)
- User decisions 2026-12-16 (phase 14):
  - Help tab in the app, offline: server delivers docs/manual (also Electron/Docker), browser renders Markdown with
    the 'marked' library (MIT); chapter list left, text + images right.
  - New chapters: Buttons and chains (Dashboard, editor, TX safety), Devices and bank view, Flex radios and band
    rules, Settings + users + log.
  - "More in the manual" in the "?" popovers opens the Help tab at the chapter/section (offline), not GitHub.
- DONE 2026-12-16: marked ^18.4.2 dependency; HttpServer sharedDirs (/manual/), /vendor/marked.esm.js,
  src/core/shared/ManualLinks.js, public/js/manual.js (Help tab), help.js links -> Help tab (all texts now link),
  Electron/Docker ship docs/manual; chapters chains/devices/flex/settings + Help-tab section in wizards.md, README
  renumbered (12 chapters); 13 new screenshots; test/manual.test.js (tabs->chapters, images generated, links/anchors,
  ManualLinks), api static test, demo/ui specs. npm test 159 green (coverage ok), UI 47/47, manual 7/7.
  PHASE 14 COMPLETE. NEXT: phase 15 (full review + fixes) per plan-ssa2.md.
- Own choices (tell the user, revert on request): popover link from inside a dialog opens a new window; unknown
  chapter -> contents page; links with other schemes than http(s)/mailto are shown as plain text; users card text
  in Settings now lists all operator rights; Help tab is visible for every role (also on operator accounts).

## Phase 15 - Full review + fixes: DONE 2026-12-16 (committed + pushed)
- User decisions 2026-12-16: review by 4 parallel subagents (core exec/flex races; adapters+server+app; UI public/js;
  tests/coverage), I verify findings, fix right away, ask only where behaviour must be decided; report at the end.
- FIXED: (C1) ConfigService saves serialized + update(fn) (rule engine, overview, demo use it) + test;
  (C2) InterlockCoordinator: held radios get not_ready re-confirmed before every switch (reconnect) + test;
  core#3 BackupFormat.replaceSnapshots (remove first, then write) + test; core#4 rollback skips unknown device,
  stopAll ends rollback waits (run.rollbackWait/stopWaits), TxGuard throws when onQueued aborted; core#5
  engine.maintenance(what, fn) + assertNoMaintenance (restore/reset/import + bank view), #start refuses when closing;
  core#7 internal error -> #finish; core#9 id before title. Tests in exec.test.js (4 new). npm test green.
  core#6 rename keeps connections; core#8 guard.switch precheck (bank view re-checks runOn); core#10 one group per
  button + DataUpgrade users validateDoc; core#11 NotFoundError in model/Issues, StatusService prunes removed;
  srv#6 public status without user names (publicReason), overview takes names from live runs. 169 green.
  srv#1 route option `auth` (runs before the body; clone routes), oversize body discarded at once (413), refused
  bodies drained unread; srv#2 LoginThrottle.attempt(keys, check, {clear}) + loginKeys(ip, name) in login,
  password change, recovery restore. 171 green.
  srv#3 App.close stops http first + rules.close(); srv#5 Dc3 backoff resets only after 10 s stable link, Flex
  after interlock create; srv#7 NUL path 400; srv#4/#8 electron guard(): exact origin, same-origin _blank = child
  window; srv#9 release.js; srv#10 FetchHttpClient readCapped; srv#12 LiveHub.recheckNow on users.onChange
  (test/live.test.js); srv#13 index.js/electron shutdown guard + forced exit 8 s; srv#14 recovery sharedDirs;
  srv#11 Dockerfile LABEL org.dm5xx.app + prune filter. npm test 175 green.
  UI: live.js auth check on close + cfgSeq; app.js badge/overview.hide/create user/own pw; formDialog + recovery
  busy guard; putItem (multi-admin, settings.js) in device/radio/rule/webhook/button saves; groups by id + move
  from other group; patchChildren(box, nodes, key) (core.js) in bank view, devices card, flex, snapshot pick, run
  list; errors caught (log/audit/demo); snapshot import load(); DeviceLabels shared; CMP_OPS + usesRadio reused;
  test/ui-constants.test.js. UI main 27 green (demo + manual not rerun yet).
- Tests added: routes x roles (test/routes.test.js), LiveHub (test/live.test.js), Flex adapter failures
  (test/flex-link.test.js), UI/server constants (test/ui-constants.test.js), clone throttle + pre-auth, /execute rights
  matrix, tokens-v2 fixture, backup preview validation, /api/chains/test, Dc3 waiter loss + lock + backoff,
  FetchHttpClient cap, JsonFileStore retry, engine races (3 fires, cancel while queued), rename keeps connections,
  rules.close; flaky heartbeat window fixed; weak busy test replaced; appHarness in test/harness.js; coverage gate
  per-file floor 60 % + untested files fail. npm test 188 green (core 99.1/89.0), UI 47/47, manual 7/7.
  Manual: chains (rollback skip, one group per button, multi-admin), overview (STOP ends rollback wait),
  remote-control (no user names), settings (login lock per name + computer), backup-and-data (maintenance).
  ~/knowledge gotchas.md 6f62289. PHASE 15 COMPLETE = whole plan phases 0-15 done.
- Own choices (tell the user, revert on request): rollback skip only for TX state "unknown" (tx/hold still waits);
  STOP ends rollback waits only of runs already rolling back (runs it stops itself roll back normally); maintenance
  refusal is logged as event 'refused'; test runs (dry) may start during maintenance; Dc3 "stable link" = 10 s;
  Flex backoff resets after a successful interlock create; login lock message counts a running check as used
  (429 "try again in 1 s" while 5 checks run); public status cancel reasons become "stopped by a user" /
  "emergency stop"; Overview shows user names only from the live (logged-in) feed; GET /api/update stays open to
  every logged-in user; route `auth` option only on clone routes; group "Add button" moves a button from its
  other group; putItem compares the whole item except pos (devices) / rules, rulesEnabled, pos (radios);
  formDialog OK button disabled while saving; shutdown forced after 8 s (server + Electron); Docker image label
  org.dm5xx.app=superstationautomation2.
- User decisions 2026-12-16 (phase 15 findings):
  - core#4 rollback: skip a device that is offline / TX unknown (warning "not restored"), go on, then error chain;
    emergency stop also ends any wait inside a rollback.
  - core#5 maintenance gate: during restore/reset/import/clone fire/runAdHoc/bank click are REFUSED 409
    "maintenance in progress" (logged).
  - srv#2 login throttle per IP AND per user name, counted before scrypt, success resets only that name; password
    change route throttled too.
  - srv#6 /api/status runs: no user/token name, only source (ui/execute/flex-rule/offline-chain...).
  - srv#4 Electron same-origin help link from a dialog: new app window (same session).
  - srv#11 update.sh prunes only dangling images labelled as SSA2.
  - ui#5 multi-admin: dialog save refused when THAT item changed since opening or a new id is taken meanwhile
    ("changed by someone else"), dialog stays open; changes to other items do not matter.

## Phase 16 - FlexRadio listener (like Bumblebxx): DONE 2026-12-28 (committed + pushed), no release yet
- User decisions: tab "Listener" replaces the rules on the Flex tab, old rules migrated; trigger TX slice or slices A-H,
  optional RX/TX antenna; a rule is for one, several or all radios; ON + optional OFF button of this instance; switch
  "in service" per radio (out of service = no connection, no rules, no block; unexpected offline still blocks). Up to 8
  radios, no limit for rules.
- Own choices (revert on request): OFF only on change into another rule of the same radio; overlaps allowed and shown;
  rules off / out of service forget the active rule; no other sources (CI-V, CAT), no URLs in rules, no rule export.
- User decision after the review: rules off / out of service cancels a listener run that still waits (with rollback).
- Review 2026-12-28 (crew) fixed: stale ON after a long OFF, rule order kept on re-import, one rule after a connect with
  several slices, interlock kept when taken out of service mid-run, click lost while tuning.
- multiFLEX (user decision 2026-12-28, after a recording with two AetherSDR on the real radio): "Rules follow" per radio,
  default all programs; seen programs are remembered; with "all" every program switches on its own, last moved wins.
- Open: listener against the real FlexRadio (antenna names, switching); no release yet.

## Phase 17 - contest loggers as listener source: built 2026-12-28, no release yet
- User decisions: card "Contest loggers" on the Listener tab, one common rule list (a rule is for FlexRadios or for loggers);
  N1MM, DXLog, OpsLog. HAM OFFICE left out (no network output found), Win-Test left out (own, undocumented protocol).
  Rules that switch devices without a TX source are allowed, with a visible warning.
- Own choices (revert on request): listening off by default; admin adds stations from "Stations heard" (nothing is learned by
  itself); radio 1, radio 2 and TX switch on their own; at most 8 loggers; run/S&P, DXLog role and antenna number as
  conditions; same name from a second address refused for 30 s; loggers not in Overview, /api/status, /execute.
- Review 2026-12-28 (crew) fixed: SO2R radios on one controller replaced each other's runs, a running OFF of
  the other source was replaced, ActiveRadioNr 0, N1MM radio 2 gone, DXLog entry focus documented.
- User decision 2026-12-28 (narrows the conflict rule of 2026-12-15): runs of the listener for different radios, programs or
  loggers conflict only on the same bank of a device. Buttons, snapshots, and the same radio: per device as before.
- Open: test with a real N1MM / DXLog / OpsLog.

## Decisions since the plan
- 2026-12-15 (phase 3): NO legacy import of old SSA files (user: not backwards compatible) - drops plan item
  "Import der alten JSON-Dateien" / LegacyImporter.
- 2026-12-15 (phase 3): snapshot load runs like a chain (S/<bank>/<value> per bank through the engine, 100 ms
  after each bank, progress, TX queue, conflict, rollback). Saving is REFUSED when a selected device is offline
  or its status is unknown. Override of TX state "unknown" lasts for the rest of that run and device (bank view:
  one click = one confirmation); every override is logged.
- 2026-12-15: all texts in English (UI, server messages, docs); the UI was translated in phase 1.
- 2026-12-15: commit and push all touched repos at the end of a phase (user request).
- 2026-12-15 (phase 2, deviates from plan rule 6 / "relays stay"):
  - Conflict: chain B sharing a device with running chain A aborts A fully; A is rolled back, warning toast + log.
  - Rollback = every bank A switched is set back to the value it had (live status) before A first switched it,
    bank commands through TxGuard, reverse order; then B starts. No error chain on takeover.
  - Every abort (check failed, timeout, unreachable, command not applied) also rolls back, then the error chain
    runs. The error chain itself is not rolled back. Dry run never rolls back.
  - DC3 command counts as done only when a status (WS broadcast or HTTP reply) shows the requested pin/value
    within 3 s; HTTP Rejected/404 fails at once.
  - Log: one file per day log/YYYY-MM-DD.jsonl, keep 10 days.
  - Own choices (tell the user, revert on request): user cancel = rollback, no error chain; HTTP step fails only
    when unreachable/timeout 10 s (status shown); test run sends HEAD for HTTP steps; Flex steps/checks fail with
    "not available yet (phase 4)" until phase 4.
- 2026-12-15: user wants to /clear after every phase (and at big sub-steps): keep this file a complete resume point.

## Open questions for the user
- (none)

## Notes for the next session
- Data model reference: architecture.md "Data model"; example with every type: test/fixtures.js validConfig().
- Own choices in phase 3 (tell the user, revert on request): bank view refuses a click on a device that a running
  live chain switches ("busy"); after "Load" of a snapshot the UI jumps to the dashboard run panel; snapshot load
  sends every stored bank (also unchanged ones); the Test button of a snapshot is a dry run.

## Station server
- Notes (address, login, update, data) are in `station-server.local.md`: git-ignored, never commit them (public repository).

## Folding header (user decision 2026-12-28)
- public/js/header.js HeaderMenu: mouse outside = small logo + badges only; inside = tabs too (200 ms delay). Unfolded it lies over
  the page (negative margin, nothing moves under the pointer); STOP / user / Log out never unfold it. No mouse = always whole.
- Badge row: every item 24 px high, device badges blue (--blue, text + border) while online (user decision 2026-12-28).
- UI specs open tabs with web-tests/tabs.js openTab() (folded tabs cannot be clicked directly).
- Installed on the station server 2026-12-28 (update = git archive over /opt/ssa2/app, node_modules stays).

## Updates over the web folder + folded settings (user decisions 2026-12-28)
- Source https://dm5xx.hamradioland.de/ssa2/ (public) for the Windows app and Linux servers; Docker stays on GitHub releases.
  `npm run publish:web -- patch` ONLY when the user explicitly asks for a release (2026-12-28: too slow for every upload).
- Linux: "Install" in Settings > Update; signed package, root helper deploy/linux (architecture.md). JSON data is never in a package;
  new attributes come only through a schema migration with defaults (test: keepsValues in backup.test.js).
- Settings cards start folded, the browser remembers open ones (public/js/fold.js).

## Heard drop-downs + quiet badge row (user decisions 2026-12-28)
- public/js/heard.js: New FlexRadio (wizard + plain form) scans UDP 4992 (discovery {flex:true, dc3:false}); New logger lists heard stations,
  POST /api/loggers/listen opens the port for 3 min while the logger input is off (LoggerRegistry.listenFor, no rules run);
  saving a new logger switches the input on (the form names the loggers it wakes up); an open form renews the 3 min.
- UDP 4992 is searched as soon as the form opens, although a field note (Windows 10, unreproduced) says that can disturb a
  running SmartSDR on the same PC: explicit user wish. Open: a radio configured by host name is not recognised as known.
- Badge row: every item the same quiet chip; online devices blue, else color only for offline / TX / STOP (muted).

## Two stations on one board (user decisions 2026-12-28)
- Band buttons never take a band or an amplifier from the other radio: refused instead. Needs onlyIf + action 'off'.
- Generator of the steps: test/fixtures-data/two-stations.js (also used for the station server's buttons); exhaustive test
  test/two-stations.test.js. Live test on the real board 2026-12-28: 140 presses, all as expected after this fix: DC3 clears the
  whole group on ANY pin command, "off" for a relay that is off too -> in a group use action 'off' (sends only what is on), never
  a plain pin off. Not live-tested: Power*, RemFlex, ALL OFF. 40 m, loop and 6 m go through the
  2x10 (relays 4 and 11 of bank 1 may be on together, never the same antenna there); needs onlyIf with a deviceId.

## Restart button + gray dashboard buttons (user decisions 2026-12-28)
- Settings > Restart (admin, asks first, refused while a chain runs / TX). Own choice: not offered where nothing starts SSA² again
  (npm start, Docker with an older compose.yml).
- Dashboard: a button is gray with the reason as tooltip when its chain would certainly fail now. Own choices: TX does not make it gray
  (TX queue), "test" stays usable, a click on a gray button only shows the reason; /execute and rules are unchanged.
- Lit button = relays are as its chain leaves them (state, not "last pressed"; no strand field, user chose this 2026-12-28).
- Runs card: bottom of the dashboard, folded even with runs in it, at most 5 (active ones always); own choice: the heading says
  "1 running" / "1 waiting for TX". UI specs open it with web-tests/tabs.js runsOpen().
- 80 m SSB / 80 m CW / 160 m buttons (user request 2026-12-28): one antenna on 2x10 pin 3, tuned by DK3BK bank 3 pin 9 / 11 / 8 (the
  board keeps 8-11 exclusive; pin 10 "40" is not used by any button). Own choice: the tuning relay stays on when the antenna is given
  back (nobody is connected to it; switching it off would make every button depend on the 2x10 being online).
- Playwright: every call starts all three web servers, so never run the projects as separate parallel calls: one call with --workers=3.

## API tokens removed, remote access over the Caesar Portal (user decisions 2026-12-28)
- Tokens gone (service, UI, wizard, backups); /execute without login in the LAN and over the portal (HTTP Basic, portal login);
  Clone with an admin login of the other side; both logins (portal, then SSA²); portal extended (caesar/relay 1.4.0, tunnel.js).
- Own choices (tell the user, revert on request): /execute refuses internet addresses and foreign pages; tokens.json is deleted at
  start; old `&token=` addresses keep working; no preset portal address (this repository is public); not switched on anywhere yet.
- Residual risk, told the user: a foreign page that hides its origin can still trigger /execute from a browser in the LAN.
- 2026-12-28: version 0.2.0 published (web folder: Windows installer + Linux package) and installed on the station server; portal 1.4.0
  deployed. This SSA² and two DC3 boards are paired; remote access switched off again on user request.
- publish-web uploads the new packages before it deletes the old ones: the web space needs ~130 MB free, otherwise WinSCP hangs.

## Relays that do not count for the lit button (user decision 2026-12-29)
- Relay step option `ignoreState: true` (editor "Button glow: does not count"): the relay is switched, ChainForecast.active() does not
  compare it. Reason: the PTT relays (bank 3 pins 1/2) are not in use, but kept the OM band buttons from being lit when the relays were
  set without them. No schema bump (optional field). two-stations.js sets it on the PTT steps.

## WARC and 10/15/20 m share one feed line (user decision 2026-12-29)
- While one radio is on WARC the other one gets none of 10/15/20 m and the other way round (refused, nothing changes); 10, 15 and 20 m
  together stay allowed. two-stations.js conflicts(): one check on bank 1 of the other amplifier. Only the band buttons know this:
  bank view and snapshots switch single relays without it.
- 2026-12-30: 0.2.1 published (web folder + GitHub release v0.2.1 for Docker, made by hand with `gh` from the same files) and installed on the
  station server, which already has the WARC rule in its 16 buttons. publish:web runs npm test and the UI tests one after the other now.

## Virtual buttons and BCD codes of DC3 boards, API 1.1 (user decision 2026-12-30: full support)
- Bank view, chain steps, forecast, rollback, snapshots, /execute, manual; station-sim 0.4.0 (architecture.md has the rules). Committed, not
  published: the station server still runs 0.2.1.
- Found by the reviews and fixed: restore commands are chosen when they are sent (`restoreBank`), codes are refused before API 1.1 also in
  the bank view and /execute, "code 0 off" is proven by any status; bank view: a click is no longer lost when a status arrives
  between press and release (`Press` in core.js), a refused switch shows the reason instead of "internal error".
- Accepted (user decision 2026-12-30): a TX that starts between "bank off" and the stored value of a restore leaves the bank off until the TX ends.

## Shut down two PCs from the dashboard (2026-12-30)
- Done: ping check, exec/Independence, deploy/windows agent; on the station server with the two power-off buttons
  (details in station-server.local.md). Both agents installed and answering HEAD from the server (2026-12-30). User confirmed it works (2026-12-30).

## Custom dashboards + AI by copy and paste (user decisions 2026-12-30)
- Only buttons on a dashboard (no other tiles); "save as new" copies the view AND the buttons; the login binding is a start view, not a
  lock; AI only by copy and paste (no service, no key, no local model). This replaces Q3 "no AI" of round 2 and "one dashboard page".
- Own choices (revert on request): address form `#dashboard/<id>`; copies keep the titles, so title calls (StreamDeck) press the original;
  rules in a dashboard file arrive switched off; only admins set the start dashboard and use the assistant; station rules at most 20000
  characters, stored in config.json; addresses are hidden from the chat; deleting a dashboard deletes its buttons unless "keep" is chosen.
- Free AI APIs checked 2026-12-30 and not used: small, changing limits; Google allows only paid use for API clients offered to users in the EEA
  (https://aistudio.google.com/docs/terms, effective 2026-03-23).
- Review by the crew 2026-12-31, fixed: false TX statement in the text for the AI, misspelled fields / missing errorSteps accepted, changed
  buttons pressed by rules that are on (now named before the import), rule moved to another button, GET/POST mixed up by the mask,
  fingerprints without a key, relay names in the preview. 336 unit tests, 68 UI tests in Chromium.
- 0.3.0 published 2026-12-31 (web folder + GitHub release v0.3.0) and installed on the station server (config v9 -> v10, only additions).
- Offered, not done: one table "check source -> address fields" (ChainWalk) and TransferService split per export kind.

## Short films in the help (user decisions 2027-01-01)
- 26 films like those of confizius (simple words, a 10-year-old can follow), subtitles German + English, no sound; shipped inside SSA² so they
  work offline. UI and manual stay English; the films say in simple words what the English labels mean.
- Done 2027-01-01, not committed/released yet: 52 film files (31 MB), player in the Help tab, "Watch the video" in 42 help texts, Range/ETag for
  static files. Crew review: false safety promises in captions corrected, Range through the Caesar portal (caesar/relay/tunnel.js changed too:
  the portal must be deployed before films can jump there), window of an answer 1 MB -> 256 KB. 340 unit tests, 61 UI tests in Chromium.

## StreamDeck (user decisions 2027-01-01)
- Plugin for the Elgato software (not USB directly, not WebHID); no login in the LAN; sizes: 15 keys (also Mk.1), XL, Mini, Neo, +. Key pictures
  approved by the user (draft). Always live from SSA², the same for dashboards and single banks.
- Seen in the real software (8.0.1, Windows, its 15-key deck without hardware): double click, two questions, profile installed, keys drawn, live changes,
  "not connected", a newer file over the older one (one question). Not tried: a real device, presses from the Elgato software, the other four
  sizes in that software, macOS.

## Time control (schedules) - user decisions 2027-01-01
- Kinds: weekly, once, countdown at the button, sunrise/sunset with offset (locator). UTC or local time per entry. Missed while
  SSA² was off: left out and reported. Admin writes, operator switches on/off and starts countdowns (`schedule.use`).
- User decision (replaces "wait without limit"): a missed time is never made up for, the next press is the next planned time. So a
  press waits at most 1 minute (computer woke up, TX, maintenance), then it is reported as missed; STOP does not touch plans.
- Only in SSA² itself, not on the StreamDeck.

## Antenna Genius (4O3A) - user decisions 2027-01-01
- A device of its own beside DC3 boards and URL calls; firmware 4 and the old firmware 3. The user has no switch to test with:
  built from the published API and foreign code, proven only against tools/ag-sim.js.

- 0.4.0 published 2027-01-01 (web folder + GitHub release v0.4.0) and installed on the station server; portal 1.4.1.

- API 1.2 (relays that go on later), 2027-01-02: help text, picture `bank-later.png` and film `relay-later` (29 films) added; the board for both
  is `tools/later-board.js` (the built-in simulator has no output rules). Hover kept a green frame on such a key: fixed. In 0.5.0 (published 2027-01-02: web folder and GitHub release v0.5.0).
