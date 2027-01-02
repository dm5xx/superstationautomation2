# Workflows

| Task | Command | Notes |
|---|---|---|
| Start | `npm start` | http://127.0.0.1:3000; env SSA_DATA_DIR (./data), PORT, SSA_HOST, SSA_RELEASE_URL (`off` = no update check), SSA_BEACON_PORT, SSA_FLEX_DISCOVERY_PORT, SSA_AG_DISCOVERY_PORT |
| Unit tests | `npm test` | node --test with coverage (lcov -> coverage/lcov.info) + tools/coverage-gate.js (core 90/85, adapters/server/app 80 lines; every file >= 60 % lines; every src/<layer> file must be loaded by a test; src/index.js + electron/ are outside the gate) + code-index check |
| Unit tests, fast | `npm run test:fast` | node --test without coverage |
| UI tests | `npm run test:ui` | Playwright projects main + demo. main: web-tests/serve.js starts station-sim (free ports, control API) and SSA² on 3100 with a fresh test-results/ui-data; sim addresses in test-results/ui-sim.json. demo: web-tests/serve-demo.js, fresh SSA² on 3101 (built-in simulator, page 15900) |
| Manual screenshots | `npm run manual` | Playwright project manual (serve-demo.js on 3102, sim page 16900) writes docs/manual/img/*.png; test/manual.test.js checks chapters/images (every tab has a chapter via TAB_CHAPTER, every image made by manual.spec.js, chapter links + anchors, every help text has a manual link). Run after every UI change |
| Films of the manual | `npm run films -- [name ...] [--lang de\|en] [--jobs n] [--draft folder]` | tools/film.js plays tools/film/scenes/*.js in the real app (demo setup, built-in simulator) and writes docs/manual/video/<name>.<lang>.webm + .jpg. Real time: all 58 take about 10 min with 4 jobs, run in the background. `--draft` = one picture per step, all in about a minute: look at it first. Record `help` last (it shows the other films). test/manual.test.js checks that every film exists, is in videos.md and in a chapter |
| App (Electron, sources) | `npm run app` | data in %APPDATA%\SuperStationAutomation2\data; no updater when unpackaged |
| Installer | `npm run dist` | dist/SSA2-Setup-<v>.exe + latest.yml (no publish) |
| Release | `npm run release -- patch\|minor\|major` | tests, bump, build, tag, push, published GitHub release (gh) |
| Docker image | `docker build -f docker/Dockerfile -t ssa2:test .` | Docker Desktop installed here (2026-12-15); docker.exe in C:\Program Files\Docker\Docker\resources\bin (not on Git-Bash PATH) |
| Code index | `python tools/gen_context.py` | `--check` runs inside `npm test` |
| DC3 contract | `npm run contract:sync` | copies DeviceClass3 contract/dc3-api.json (default ../../DeviceClass3 = PlatformIO/DeviceClass3) into test/contract + source.json; never edit the copy (`--check` first in `npm test`, sha256 over LF text). Same script in station-sim |

## Gotchas
- Antenna Genius without hardware: `node tools/ag-sim.js [port] [--v3]` (class AgSim in tests, pictures and the film).
- Films: captions are burnt in, so a changed UI or caption needs a new recording of that film (both languages). The overlay (caption, ring,
  pointer) hides local addresses (127.0.0.1 -> 192.168.1.x); addresses typed in a film are rewritten to simulators, no real device is asked.
  A dialog covers the page's top layer: the overlay raises itself above every new dialog. Radio ids in the simulator API are `flex/1`.
- station-sim from a local checkout (before its tag is pushed): `npm install --no-save ../station-sim` (links it,
  package.json/lock untouched); `npm install` restores the tagged tarball.
- Simulator (phase 0): `../station-sim` (github.com/dm5xx/station-sim, public, tag v0.1.0). `npm run sim` there;
  DC3 devices 127.0.0.1:5901-5906, Flex tcp 4992, test service 5910, sim page 5900. In tests: `startStation()`
  with ports 0 (README there). Decision 2026-12-15: ports 5901-5906 instead of 59 per loopback IP.
- pkg .exe build removed (phase 1); Windows = Electron (phase 6).
- UI specs run serially on one server and build on each other (first test does the admin setup).
- CSP forbids inline <script>/<style> and style="" attributes in public/; set styles via CSS classes or el.style.
- Tests: test/fixtures.js has validConfig() (every step/check type), tempDir(t), fakeHasher, fakeClock.
- UI specs: finished runs from earlier specs stay in the run panel (hello message); locate the own run with
  `liveRun()` / "Clear finished", never `details.run` first().
- station-sim REMOTIUS: banks 0-3 have exclusive pin groups (bank 2 = pins 0-5); a bank value with two pins of a
  group is refused (status unchanged -> step fails after 3 s). Bank 4 has no group.
- PTT in UI specs: POST <control>/api/dc3/REMOTIUS {ptt:{index:0, pressed}}.
- station-sim v0.1.0 cannot drop only the WebSocket ({online:false} stops WS and HTTP), so a successful override
  (TX state unknown while HTTP still works) is covered by unit tests (test/station.test.js) only.
- Browser logs every 4xx response as a console error: specs that expect a refusal filter "status of 409".
- test/harness.js: guardHarness/engineHarness + dev/pin/bankStep/btn helpers shared by exec and station tests.
- Browser tests faster: `npx playwright test --project=main --project=demo --project=manual --workers=3` (own server and
  data per project, 1.4 min for all).
- multiFLEX tests: test/fake-multiflex.js (TCP radio with two programs, lines recorded on a real radio); station-sim has
  no client status.
- Contest logger tests: test/logger.test.js (packets, flexHarness with `loggers`, real UDP socket); UI specs send packets with
  web-tests/logger-packets.js to a free UDP port set in the "Port ..." dialog (never 12060).
- Flex tests: test/flex.test.js + test/listener.test.js (fakeRadio + flexHarness in test/flex-harness.js, fake clock), test/flex-sim.test.js (real station-sim radio).
  UI: POST <control>/api/flex/1 {slice:{index,hz}, ptt}; ui-sim.json has flex ports. Sim interlocks survive a
  disconnect (FlexConnection removes the old one after reconnect).
- Phase 5 tests: test/system.test.js (/execute, backup, update checker with
  fakeHttp + fakeTimer, discovery with a fake scanner, UdpDiscovery against station-sim beacon + Flex discovery on free
  UDP ports and a fake mDNS). serve.js: K9AY beacon + Flex discovery on free UDP ports, SSA_RELEASE_URL = sim test
  service route /release (v9.9.9). UI: the op password is `bediener2` after the password spec; the backup spec runs
  last (restore logs everybody out).
- createApp() has no update source unless `releaseUrl` is passed (src/index.js passes GitHub): tests never hit GitHub.
- Reading node_modules/ is blocked for Claude here: read station-sim from ../station-sim instead.
- station-sim is a RUNTIME dependency since phase 8 (tarball URL github.com/dm5xx/station-sim/archive/refs/tags/v0.2.0.tar.gz,
  no git needed in Docker). New sim version: tag there, then `npm install <tarball url of the tag>`.
- Built-in simulator: SimProcess forks station-sim/src/cli.js (IPC ready message, stops on disconnect); fork works from
  the packaged asar (checked with ELECTRON_RUN_AS_NODE + dist/win-unpacked) and in the Docker image.
- Two Playwright servers must not share a simulator page port (serve-demo.js: SSA_SIM_PORT writes config.json first).
- Demo tests: the demo Flex starts on 14.200 MHz with rules on, so the "20 m band" rule fires ~1 s after connect;
  wait for it before firing another button, or the rule run wins.
- Electron: keep electron-updater 6 with electron-builder 26. electron-updater 7 rejects updates when app-update.yml
  has no publisherName (unsigned); upgrade both together (builder 27 writes verifyUpdateCodeSignature:false).
- Electron 45 = Node 24.23 inside; npm 11 blocks install scripts (electron downloads its binary on first run).
- Git Bash turns /data into C:/Program Files/Git/data in `docker exec`: set MSYS_NO_PATHCONV=1.
- UI tests run with PORT=3100, so the Network card shows the port as "set by the environment".
- Phase 9 tests: test/dc3-link.test.js (own small DC3 server: ws ok/silent/refuse, HTTP on/off) for heartbeat,
  fallback and offline verdict; test/watch.test.js (DeviceWatch on engineHarness, WebhookNotifier with fakes, API).
  UI: serve.js adds sim web route /hook (webhook sink, calls in control /api/state web.calls).
- Device rows contain two `.b` badges with simulated devices (SIM tag): pick the state cell (`td` nth 6).
- dc3-sim end-to-end failed once under coverage load (run not final within 5 s, not reproduced in 6 runs);
  wait raised to 10 s, until() now names the condition.
- Phase 10 tests: test/backup.test.js (BackupStore, DataUpgrade with test/fixtures-data/*-v<n>.json = one fixture per
  old schema version, recovery e2e), test/audit.test.js, test/transfer.test.js (two stations: import, reset, clone).
  UI: demo.spec.js ends with export/import, reset + restore, clone (pull from itself), factory reset, recovery page
  (own in-process createApp on a temp dir). New schema version -> add a fixture file + loop entry.
- createApp({version}) plays updates/downgrades in tests; the real version comes from package.json.
- ExecutionEngine.busy is a getter: tests fake it with Object.defineProperty(engine, 'busy', {value:1, configurable:true}).
- serve-demo.js writes config.json without meta.json, so the demo/manual servers start with a pre-update-unknown backup.
- Phase 11: Overview is the default tab. UI specs that need the dashboard open `/#dashboard` (login helpers in all three
  specs). demo.spec.js phase 11 block: sim control of the demo server = http://127.0.0.1:15900 (manual: 16900),
  PTT via /api/dc3/<device id>. "Make real" to 127.0.0.1:9 gives a reliably offline device.
- Never put display:flex on a <td>: the cell leaves the table row alignment; wrap the content in a div.
- Manual screenshots: remove `.toast` before a card shot; full-page shots for tall tabs (sticky header hides the top
  of a scrolled element screenshot).
- Phase 12: "New ..." opens a wizard; specs that use the classic form click `dialog[open] .wizplain` after the New
  button. Wizard ids: #firstStart #devWizard #flexWizard #chainWizard #checkWizard #tokWizard, next = `#<id>Next`,
  choice cards `[data-choice=..]`. Input limits (max/required) are enforced by the browser before leave() runs.
- New help text: add it to public/js/help.js AND use it (Help.icon / data-help-at / field 3rd arg / wizard `help:`),
  else test/help.test.js fails; manual anchors only to ASCII headings (GitHub slug of "SSA²" is unsure).
- Phase 14 Help tab: docs/manual is served under /manual/ (HttpServer sharedDirs) and shipped in Electron
  (build.files docs/manual/**) and Docker (COPY docs/manual). marked exports ONLY its ESM build -> served as
  /vendor/marked.esm.js (require.resolve) and loaded with import() from the classic script manual.js.
- New tab -> add it to TAB_CHAPTER in test/manual.test.js with its chapter. New chapter -> numbered line in
  docs/manual/README.md (the Help tab reads its chapter list from there). Manual headings: ASCII only (anchors).
- Global CSS `h1{line-height:0}` (logo) collapses other h1: give them their own line-height (.mantext h1).
- Reading node_modules is blocked for Claude here (auto-mode rule): check package facts with `npm view <pkg>`.
- Test helpers: test/harness.js `appHarness(t, opts)` = whole app on a free port + fake devices + admin; route x role
  table test in test/routes.test.js (a new route must be in the PUBLIC / ANY_USER lists or have a perm).
- Real-socket timing tests: wait for a positive marker (`until(...)`), never count events in a fixed window.
- Remote access: test/relay.test.js plays a small portal; the real counterpart is `../caesar/relay` (`npm test` there). Frame changes
  need both repos. Portal server: `relay-server.local.md`.
- 2026-12-29: `download.saveAs: canceled` in all three projects although `/download-check` is all ok (it only tests data: links). A bare HTTP
  server without SSA² fails too (attachment and blob:, headless shell and Edge): this PC, not the app. Rest of the specs checked by a
  temporary copy that fetches `download.url()` instead of saveAs (64 passed).
- Chromium downloads hang on this PC (~/knowledge/gotchas.md, 2026-12-30; not SSA²): `SSA_UI_BROWSER=firefox` for the UI tests and
  publish:web, plus once in Chromium with the temporary copy above. Do not leave the download tests out: later specs need their files.
  The user's browser is Chrome (2026-12-30): the Chromium run is the one that counts.

## StreamDeck plugin
- Without hardware: the dialog "StreamDeck ..." is a full deck (same WebSocket). The Elgato software also shows a 15-key deck when no device is there.
- Check a package: download it, unpack, `npx @elgato/cli validate <folder>.sdPlugin`. Logs: %APPDATA%\Elgato\StreamDeck\logs.
- `img/*.png` are drawn once from simple SVG; plugin.png = build/icon.png.
