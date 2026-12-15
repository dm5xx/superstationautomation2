# Architecture (hand-written)

## Data flow
Browser UI (`public/`) <-REST + WebSocket-> `src/server` <- `src/core` (device-independent logic, host-testable)
<- `src/adapters` (one per device family, behind a common Device interface): qro.cz (HTTP/WS port 59),
DeviceClass3 / WT32-ETH01 (HTTP), FlexRadio (SmartSDR TCP API), MQTT.

## Runtime model
Single Node process (CommonJS, Node >= 22). Core never imports adapters or the server (dependency inversion);
`src/index.js` is the composition root. Packaged as .exe with @yao-pkg/pkg; user config stays outside the exe.

## Persistence
JSON config files next to the exe (devices, buttons/queues). Not yet defined.

## Hardware
Device list, IPs and DeviceClass3 API details: open (to be clarified with the user). qro.cz: see
~/knowledge/proto/qro-cz-devices.md (meaning of `s/<a>/<b>/<c>` unconfirmed).

## Domain rules
Buttons = queues of commands with per-step delay; whole station states can be stored/recalled (from predecessor).
