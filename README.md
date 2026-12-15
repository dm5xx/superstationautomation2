# SuperStationAutomation²

One click changes the whole station: a button runs a chain of switching steps over many controllers (antenna,
filter, BPF and amplifier switches), with a delay after each step. Whole station states can be stored and loaded
again (e.g. `cqww2025cw`), and buttons can be fired from outside (StreamDeck, Node-RED).

Successor of [SuperStationAutomation](https://github.com/dm5xx/SuperStationAutomation): one Node.js server as the
only runtime, a browser UI in the caesar style, a TX guard that never switches a relay while transmitting, and
FlexRadio automation by frequency rules.

## Install
- **Windows:** installer from the [latest release](https://github.com/dm5xx/superstationautomation2/releases/latest),
  updates itself.
- **Docker (Linux):** `compose.yml` + `update.sh` from [docker/](docker/).
- StreamDeck / scripts: `http://<host>:<port>/execute?command=<button>&token=<token>`.

Details: [docs/INSTALL.md](docs/INSTALL.md). User manual: [docs/manual/](docs/manual/README.md).

## Try it without hardware
At the first start SSA² offers a **demo setup**: simulated relay boards and a simulated FlexRadio run in the
built-in simulator on the same computer. Any device or radio can be marked **Simulated** (Settings).

## Supported devices
- qro.cz controllers with DM5XX firmware (porcellus) and WT32-ETH01 boards with DeviceClass3 / caesar firmware
  (WebSocket `/xxws` and HTTP, port 59)
- FlexRadio FLEX-6000/8000 (SmartSDR TCP API, port 4992)
- any HTTP(S) URL as a step or as a check

## Run (development)
Requires Node.js 22 or newer.

```
npm install
npm start            # http://127.0.0.1:3000
```

The first visit asks for the first admin account. Environment variables:

| Variable | Default | Meaning |
|---|---|---|
| `SSA_DATA_DIR` | `./data` | configuration, users, snapshots, logs |
| `SSA_HOST` | from Settings > Network (`127.0.0.1`) | `0.0.0.0` makes the UI reachable in the LAN |
| `PORT` | from Settings > Network (`3000`) | HTTP port |

`npm run app` starts the Windows app (Electron) from the sources; `npm run dist` builds the installer into `dist/`.

## Roles
- **Admin:** everything.
- **Operator (Bediener):** fire buttons, switch banks in the bank view, load and save snapshots.

## Tests
```
npm test             # unit + API tests (node:test) with coverage gate, code index check
npm run test:fast    # the same tests without coverage
npm run test:ui      # browser tests (Playwright)
npm run manual       # screenshots for docs/manual (after every UI change)
```
The device simulator [station-sim](https://github.com/dm5xx/station-sim) provides DC3 controllers, a FlexRadio and
an HTTP test service for development without hardware; SSA² also uses it as its built-in simulator.

## License
See [LICENSE](LICENSE) (personal, educational and research use; no commercial use; modifications go back to this
repository). The logo mark comes from the caesar UI of DeviceClass3 (same author).

The built-in simulator is [station-sim](https://github.com/dm5xx/station-sim) (same author), licensed under
GPL-2.0-only (its license text ships in `node_modules/station-sim/LICENSE`). It runs as a separate program that
SSA² starts and talks to over the network only; its source code is available at the link above.
