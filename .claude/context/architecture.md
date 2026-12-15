# Architecture (hand-written, updated per phase)

Target design and rules: `plan-ssa2.md` (binding). This file describes what exists. State: phase 1 done.

## Layers (dependency inversion)
```
public/ (UI) <-REST /api-> src/server (HttpServer, Router, ApiRoutes)
src/app/App.js createApp({dataDir, clock, publicDir, log})  = composition root, the only place with `new Adapter`
src/core   pure logic, no fs/net: model/ (validators, Limits, Migrations), ConfigService, auth/ (Roles,
           UserService, SessionManager, LoginThrottle), Health, ports.js (IStore, IClock, IPasswordHasher, IRandom)
src/adapters JsonFileStore (IStore), ScryptHasher + cryptoRandom (IPasswordHasher, IRandom)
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

## Auth
- First run: no user -> UI shows setup form, POST /api/auth/setup creates the first admin (once, race-safe).
- Session: random id in memory (restart = logout), cookie `ssa_sid` HttpOnly SameSite=Strict, sliding 14 days.
  Role looked up per request (role change applies at once); password change/removal ends the user's sessions.
- Roles (core/auth/Roles.js): admin = all; operator = config.read, chain.fire, bank.switch, snapshot.load/save,
  log.read. Routes declare `{public}` or `{perm}`.
- Login throttle: 5 failures per IP in 15 min -> 60 s lock (429 + Retry-After).
- CSRF: SameSite=Strict + bodies must be application/json (415 otherwise). Body limit 1 MiB.
- Static: only public/, CSP `default-src 'self'` (no inline script/style in the UI).

## API (phase 1)
GET /api/health, GET /api/auth/state, POST /api/auth/{setup,login,logout}, PUT /api/auth/password {current,password},
GET/PUT /api/config, GET/POST /api/users, PUT/DELETE /api/users/:name {role?, password?}.

## UI (public/)
index.html + app.js (classes Api, LoginView, PasswordDialog, UsersCard, Shell) + style.css (caesar CSS from
DeviceClass3/web/index.html + SSA² additions) + logo.svg (caesar mark + "SuperStationAutomation²"/"NG Automation").
Tabs via URL hash; elements with `data-perm` are hidden without that permission. All texts (UI and server) in English
(user decision 2026-12-15); server validation messages are shown as they are.
