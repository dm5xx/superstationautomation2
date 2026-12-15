# Workflows

| Task | Command | Notes |
|---|---|---|
| Start | `npm start` | http://127.0.0.1:3000; env SSA_DATA_DIR (./data), PORT, SSA_HOST |
| Unit tests | `npm test` | node --test + code-index check |
| UI tests | `npm run test:ui` | Playwright; web-tests/serve.js starts port 3100 with a fresh test-results/ui-data |
| Code index | `python tools/gen_context.py` | `--check` runs inside `npm test` |

## Gotchas
- Simulator (phase 0): `../station-sim` (github.com/dm5xx/station-sim, public, tag v0.1.0). `npm run sim` there;
  DC3 devices 127.0.0.1:5901-5906, Flex tcp 4992, test service 5910, sim page 5900. In tests: `startStation()`
  with ports 0 (README there). Decision 2026-12-15: ports 5901-5906 instead of 59 per loopback IP.
- pkg .exe build removed (phase 1); Windows = Electron (phase 6).
- UI specs run serially on one server and build on each other (first test does the admin setup).
- CSP forbids inline <script>/<style> and style="" attributes in public/; set styles via CSS classes or el.style.
- Tests: test/fixtures.js has validConfig() (every step/check type), tempDir(t), fakeHasher, fakeClock.
