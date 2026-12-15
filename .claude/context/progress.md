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
