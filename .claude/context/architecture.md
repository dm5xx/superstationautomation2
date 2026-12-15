# Architecture (hand-written, updated per phase)

Target design and rules: `plan-ssa2.md` (binding). This file describes what exists. State: phase 1 done, phase 2 done (backend + UI).

## Layers (dependency inversion)
```
public/ (UI) <-REST /api-> src/server (HttpServer, Router, ApiRoutes)
src/app/App.js createApp({dataDir, clock, publicDir, log})  = composition root, the only place with `new Adapter`
src/core   pure logic, no fs/net: model/ (validators, Limits, Migrations), ConfigService, auth/ (Roles,
           UserService, SessionManager, LoginThrottle), Health, exec/ (execution, below), shared/StepText.js
           (UMD, also served to the browser as /shared/StepText.js), ports.js (IStore, IClock, ITimer,
           IPasswordHasher, IRandom, IDeviceConnection, IHttpClient, IRunLog)
src/adapters JsonFileStore, ScryptHasher + cryptoRandom, Dc3Connection, FetchHttpClient, JsonlRunLog
src/server HttpServer (+userOf, sharedFiles), Router, ApiRoutes, ExecRoutes, LiveHub (WS /live)
src/index.js CLI/Docker entry (env SSA_DATA_DIR, PORT, SSA_HOST)
```
Core never requires adapters or server. node:crypto is only used in adapters.

## Persistence (data dir: SSA_DATA_DIR, default ./data, gitignored)
- `config.json` {schemaVersion:1, devices, flexRadios, buttons, groups}. Owned by ConfigService: load migrates +
  validates (invalid file = start fails with path list), save validates, revision counter; PUT /api/config needs
  the read revision, else 409.
- `users.json` {schemaVersion:1, users:[{name, role, hash, createdAt}]}; hash = `scrypt$N$r$p$salt$key`.
- `snapshots/<name>.json` (validator exists, service in phase 3), `log/*.jsonl` (phase 2).
- JsonFileStore: names `a/b.json` only (no ..), temp file + fsync + rename, retry on Windows EPERM/EBUSY,
  writes per file serialized.
- Migrations: `steps[n]` turns v n into n+1; newer schemaVersion than the software is refused.

## Data model (config.json), validated by ConfigValidator, no silent defaults
- device {id, name, kind:'dc3', host, port, transport:'ws'|'http', banks 1-64, txSource:'none'|'ptt', holdMs}
- flexRadio {id, name, host, port, settleMs, quietMs, rules:[{id, name, minHz, maxHz, buttonId}]}
  (Flex as TX source of a device is derived later from the rule chains, not stored on the device)
- button {id, title, alt, style:{accent,bg,fg #rrggbb}, steps[1..200], errorSteps[]}
- step: every step has delayMs (wait AFTER the step).
  dc3 {deviceId, action:'pin', bank, pin 0-15, on} | {deviceId, action:'bank', bank, value 0-65535};
  flex {radioId, command}; http {url}; sub {checks[1..]}
- check {source, mode:'once'|'repeat', intervalMs>=100, timeoutMs (> intervalMs), fireAndForget, skipInTest,
  delayMs, conditions (AND)}. source get{url} | post{url, body, headers} | dc3{deviceId, bank} | flex{radioId}.
  conditions: http -> status{op eq|2xx, value} json{path a.b[0] or $.a, op eq ne lt gt le ge, value}
  text{op contains|equals|regex}; dc3 -> pin{pin,on} bankValue{op,value}; flex -> txFreq{minHz,maxHz}
  mode{value} txOff. fireAndForget only HTTP and without conditions/mode.
- group {id, name, collapsed, buttonIds}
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
- Dc3Connection: WS /xxws subprotocol cors always (status + PTT pushes, "G" on open, backoff 1-30 s); commands
  per WS or HTTP (device.transport); done only when a status shows cmd.expect within 3 s (HTTP Rejected / 404 /
  LockStatus fail at once); HTTP Get/ polling every 5 s while the WS is down; labels from caesar /api/settings.
- Log: log/YYYY-MM-DD.jsonl, events start/step/queued/warning/abort/rollback/error-chain/end, 10 days kept.

## Auth
- First run: no user -> UI shows setup form, POST /api/auth/setup creates the first admin (once, race-safe).
- Session: random id in memory (restart = logout), cookie `ssa_sid` HttpOnly SameSite=Strict, sliding 14 days.
  Role looked up per request (role change applies at once); password change/removal ends the user's sessions.
- Roles (core/auth/Roles.js): admin = all; operator = config.read, chain.fire, bank.switch, snapshot.load/save,
  log.read. Routes declare `{public}` or `{perm}`.
- Login throttle: 5 failures per IP in 15 min -> 60 s lock (429 + Retry-After).
- CSRF: SameSite=Strict + bodies must be application/json (415 otherwise). Body limit 1 MiB.
- Static: only public/, CSP `default-src 'self'` (no inline script/style in the UI).

## API
GET /api/health, GET /api/auth/state, POST /api/auth/{setup,login,logout}, PUT /api/auth/password {current,password},
GET/PUT /api/config, GET/POST /api/users, PUT/DELETE /api/users/:name {role?, password?}.
Phase 2: GET /api/devices (state + tx), GET /api/devices/:id/labels, POST /api/buttons/:id/fire|test (id or title),
POST /api/chains/test {button} (unsaved, validated in the current config), GET /api/runs, POST /api/runs/:id/cancel,
GET /api/log (days), GET /api/log/:day. WS /live (session cookie, same Origin): hello, device, tx, run, warning,
config messages.

## UI (public/)
Classic deferred scripts, one shared global scope, load order in index.html: /shared/StepText.js, js/core.js ($, el,
Api/ApiError with issues, Toast, Color = WCAG contrast (fg swapped for black/white below 4.5, colors set as CSS
variables via CSSOM because of the CSP), idFrom, pinLabelText), js/live.js (Live: store of config/revision, devices,
tx, runs + /live client with reconnect 1-10 s; saveConfig = PUT with revision), js/dashboard.js (RunView step cards,
Dashboard: groups fold state in localStorage `ssa.fold.<id>`, fire/test, run panel, "Clear finished" in
`ssa.runsCleared`), js/settings.js (mutateConfig = serialized read-modify-PUT, 409 -> reload; formDialog;
DevicesCard, GroupsCard, ButtonsCard), js/editor.js (ButtonEditor: colors, step cards, dc3 tiles = ShiftHelper,
free text via StepText.parseCommand, sub-chain checks/conditions, Save, Test via POST /api/chains/test and live run
updates), js/log.js (LogView), js/app.js (LoginView, PasswordDialog, UsersCard, Shell: header badges per device with
TX dot, queue badge, tabs). Every settings change is saved at once (no global draft); issues come from the server
validator and are mapped to step cards (humanPath). Tabs via URL hash; `data-perm` hides elements; all texts English.
style.css = caesar CSS + SSA² additions; logo.svg.
