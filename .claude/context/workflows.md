# Workflows

| Task | Command | Notes |
|---|---|---|
| Start | `npm start` | http://127.0.0.1:3000 (PORT env overrides) |
| Unit tests | `npm test` | node --test + code-index check |
| UI tests | `npm run test:ui` | Playwright, starts the server itself |
| Code index | `python tools/gen_context.py` | `--check` runs inside `npm test` |
| Build exe | `npm run build:exe` | @yao-pkg/pkg, see ~/knowledge/platform/node-exe-pkg.md |

## Gotchas
