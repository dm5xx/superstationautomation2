# Progress (resume point; update after every finished sub-step)

Plan: `plan-ssa2.md`. Phase 0 done (../station-sim, tag v0.1.0).

## Phase 1 - Fundament: DONE 2026-12-15 (committed + pushed)
- pkg removed, LICENSE (old SSA license.txt), README
- core model + validators + Migrations, ConfigService (revision/409), JsonFileStore, ScryptHasher
- auth: Roles, UserService (first-run setup), SessionManager, LoginThrottle; Router/HttpServer/ApiRoutes; App.js
- UI: login/setup, caesar shell with logo.svg + tabs, user management, own password dialog
- tests: npm test 26 green, npm run test:ui 5 green; architecture.md, workflows.md, code-index updated

## Phase 2 - DC3 + Ausführung: NEXT (not started; begin by reading architecture.md + plan-ssa2.md chain/TX sections)
Plan items: Dc3Device, TxGuard, ExecutionEngine, ChainPlanner/ChainRunner, CommandBuilder, ConditionEvaluator;
dashboard with groups + buttons (colors), button/step editor (guided, ShiftHelper, free text), live progress
(WS /live), queue/warnings, log (log/*.jsonl rotating). Tests against station-sim (devDependency
github:dm5xx/station-sim#v0.1.0, startStation() in process).

## Decisions since the plan
- 2026-12-15: all texts in English (UI, server messages, docs); the UI was translated in phase 1.
- 2026-12-15: commit and push all touched repos at the end of a phase (user request).

## Open questions for the user
- (none)

## Notes for the next session
- Data model reference: architecture.md "Data model"; example with every type: test/fixtures.js validConfig().
