# Workflows

| Task | Command | Notes |
|---|---|---|
| Start | `npm start` | http://127.0.0.1:3000; env SSA_DATA_DIR (./data), PORT, SSA_HOST, SSA_RELEASE_URL (`off` = no update check), SSA_BEACON_PORT, SSA_FLEX_DISCOVERY_PORT |
| Unit tests | `npm test` | node --test + code-index check |
| UI tests | `npm run test:ui` | Playwright; web-tests/serve.js starts station-sim (free ports, control API) and SSA² on 3100 with a fresh test-results/ui-data; sim addresses in test-results/ui-sim.json |
| App (Electron, sources) | `npm run app` | data in %APPDATA%\SuperStationAutomation2\data; no updater when unpackaged |
| Installer | `npm run dist` | dist/SSA2-Setup-<v>.exe + latest.yml (no publish) |
| Release | `npm run release -- patch\|minor\|major` | tests, bump, build, tag, push, published GitHub release (gh) |
| Docker image | `docker build -f docker/Dockerfile -t ssa2:test .` | Docker Desktop installed here (2026-12-15); docker.exe in C:\Program Files\Docker\Docker\resources\bin (not on Git-Bash PATH) |
| Code index | `python tools/gen_context.py` | `--check` runs inside `npm test` |

## Gotchas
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
- Flex tests: test/flex.test.js (fakeRadio + flexHarness, fake clock), test/flex-sim.test.js (real station-sim radio).
  UI: POST <control>/api/flex/1 {slice:{index,hz}, ptt}; ui-sim.json has flex ports. Sim interlocks survive a
  disconnect (FlexConnection removes the old one after reconnect).
- Phase 5 tests: test/system.test.js (tokens with an injected localParts = UTC, /execute, backup, update checker with
  fakeHttp + fakeTimer, discovery with a fake scanner, UdpDiscovery against station-sim beacon + Flex discovery on free
  UDP ports and a fake mDNS). serve.js: K9AY beacon + Flex discovery on free UDP ports, SSA_RELEASE_URL = sim test
  service route /release (v9.9.9). UI: the op password is `bediener2` after the password spec; the backup spec runs
  last (restore logs everybody out).
- createApp() has no update source unless `releaseUrl` is passed (src/index.js passes GitHub): tests never hit GitHub.
- Reading node_modules/ is blocked for Claude here: read station-sim from ../station-sim instead.
- Electron: keep electron-updater 6 with electron-builder 26. electron-updater 7 rejects updates when app-update.yml
  has no publisherName (unsigned); upgrade both together (builder 27 writes verifyUpdateCodeSignature:false).
- Electron 45 = Node 24.23 inside; npm 11 blocks install scripts (electron downloads its binary on first run).
- Git Bash turns /data into C:/Program Files/Git/data in `docker exec`: set MSYS_NO_PATHCONV=1.
- UI tests run with PORT=3100, so the Network card shows the port as "set by the environment".
