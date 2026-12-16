# Remote control: StreamDeck, scripts, status displays

Other programs can control SSA² with one simple web address (an HTTP GET): a StreamDeck button, a home automation
system, a script. They need an **API token**. To only **show** the station state (for example on a second screen),
no token is needed.

## API tokens

Admins create tokens under **Settings > API tokens > New token**. The wizard first asks what will use the token
(StreamDeck, home automation, emergency stop key, another SSA²) and ticks the matching rights for you; see
[Wizards and help](wizards.md#api-tokens). **Use the plain form** (or **Edit** later) shows all fields at once:

![A new token that may fire buttons, load snapshots and press the emergency stop](img/token-rights.png)

- **Name**: so you know later which device uses it (for example "StreamDeck").
- **May**: what this token is allowed to do. Tick only what the program needs:
  - **Fire buttons**: start a chain, like a click on the dashboard.
  - **Load snapshots**: load a [snapshot](snapshots.md).
  - **Switch Flex rules on/off**: the automatic frequency rules of a FlexRadio.
  - **Switch relays and banks**: one relay or a whole bank, like a click in the bank view.
  - **Emergency stop**: like the red STOP button (see [The overview and the emergency stop](overview.md)).
- **Clone** is a different thing: it lets another SSA² copy or replace this whole station (see
  [Backups](backup-and-data.md)). Do not tick it for a StreamDeck.
- **Valid from / until** and **Usage times** limit when the token works, for example only on weekdays from 08:00 to
  20:00.

In the plain form a new token may fire buttons, nothing else, until you tick more.

![The token card with the example addresses](img/token-card.png)

The card lists an example address for every right, ready to copy. Replace the parts in `<...>`, for example:

```
http://192.168.1.10:3000/execute?command=40 m&token=<token>
http://192.168.1.10:3000/execute?snapshot=evening&token=<token>
http://192.168.1.10:3000/execute?device=Antenna switch&bank=0&pin=3&on=1&token=<token>
http://192.168.1.10:3000/execute?stop=all&token=<token>
```

- Buttons, devices and radios can be named by their name (upper/lower case does not matter) or their id.
- `snapshot=<name>&reachable=1` loads the snapshot on the reachable devices only. Without it, SSA² refuses to load
  when a device of the snapshot is offline or missing.
- Instead of `&token=...` a program may send the header `Authorization: Bearer <token>`.

The same safety rules apply as on the dashboard: SSA² never switches a relay while a device transmits. A chain waits in
the TX queue; a single relay or bank is refused while its device transmits (a token cannot say "switch anyway").

What the program gets back:

| Answer | Meaning |
|---|---|
| 202 | The chain or snapshot has started (follow it on the dashboard). |
| 200 | Done (Flex rules, relay or bank switched, emergency stop). |
| 400 | The address is wrong, for example two actions at once or a missing value. |
| 401 | No token, or an unknown token. |
| 403 | The token has no right for this, is switched off, or is outside its valid time. |
| 404 | No button, snapshot, device or radio with this name. |
| 409 | Not possible now, for example the device transmits, is offline, or a chain is switching it. |
| 429 | Too many wrong tokens from this computer: wait a moment. |

Tokens are stored in plain text. Anybody who knows a token can do what it allows: give each program its own token,
and delete a token you no longer use.

## Station status for displays

`http://<address of SSA²>/api/status` returns the current state of the station as JSON: devices (online, latency, bank
values, TX state, API version of the firmware), Flex radios (frequency, mode, TX, interlock), running and last runs, uptime, version and the
counters of the [overview](overview.md). The address is shown on the token card.

- No login and no token needed: everybody in your network can read it. It contains no addresses, passwords, tokens
  or user names (a run shows only where it came from: ui, execute, flex-rule ...).
- Web pages on other computers may read it too (CORS is open), so you can build your own status page.
