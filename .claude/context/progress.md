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

## Phase 4 - FlexRadio: NEXT (plan-ssa2.md phase 4: status in header, flex step, frequency rules, interlock)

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
- Phase 4 hooks: StepExecutor 'flex' step/check throw "not available yet (phase 4)"; TxGuard comment "Flex as TX
  source follows in phase 4"; Flex tab placeholder in index.html.
