# SuperStationAutomation²

> **Software only.** Runs on your PC or server, Windows or Linux. To switch relays you need a box: from [DM5XX at cost price](https://remoteswitch.hamradioland.de/en/contact.html), or a controller from [qro.cz](https://www.qro.cz).
> To try SSA² you need no hardware at all, a demo station is built in.

One click changes the whole station: a button runs a chain of switching steps over many controllers (antenna,
filter, BPF and amplifier switches), with a delay after each step. Whole station states can be stored and loaded
again (e.g. `cqww2025cw`), and buttons can be fired from outside (StreamDeck, Node-RED).

Successor of [SuperStationAutomation](https://github.com/dm5xx/SuperStationAutomation): one Node.js server as the
only runtime, a browser UI in the caesar style, a TX guard that never switches a relay while transmitting, and
FlexRadio automation by frequency rules. A timetable presses buttons by the clock, and a 4O3A Antenna Genius is switched like a
relay board.

![The dashboard with the demo station](docs/manual/img/dashboard-demo.png)

## Contents

- Getting started: [In simple words](#in-simple-words) · [Words you will meet](#words-you-will-meet) ·
  [Try it in five minutes](#try-it-in-five-minutes-no-hardware-needed) · [Step by step examples](#step-by-step-examples)
- Reference: [Install](#install) · [Supported devices](#supported-devices) · [Run (development)](#run-development) ·
  [Roles](#roles) · [Tests](#tests) · [License](#license)
- The full user manual with a picture for every screen: [docs/manual](docs/manual/README.md) (also inside the app,
  **Help** tab).

---

## In simple words

A radio station has many switches: which antenna is connected, which filter is in the line, whether the amplifier
is on. These switches are **relays** on small network boxes (relay boards). To change from the 20 m band to the
40 m band you would have to click several relays on several boxes, in the right order.

**SSA² does that for you.** You make a **button** once, for example "40 m". Behind it is a list of steps (a
**chain**): "antenna switch: relay 1 on, wait 100 ms, band filter: relay 1 on". One click on the button, and SSA²
works off the list, checks after every step that the box really switched, and stops and undoes everything if
something goes wrong.

And one rule is always on: **SSA² never switches a relay while the station transmits**, because that can burn the
relay contacts or the amplifier.

You do not need any hardware to learn it: SSA² has a **demo station** with pretend boxes and a pretend radio.

## Words you will meet

| Word | What it means |
|---|---|
| **Relay** | An electric switch in a relay board. It goes *click* when it turns on or off. |
| **Device** | One relay board in your network (WT32-ETH01 with DeviceClass3 / caesar firmware, or a qro.cz controller), or one radio port of a 4O3A Antenna Genius. |
| **Bank** | 16 relays of a device, numbered 0 to 15. The first bank is bank 0. |
| **Bank value** | One number for a whole bank: relay 0 counts 1, relay 1 counts 2, relay 2 counts 4, relay 3 counts 8, ... Value 5 = relays 0 and 2 on (1 + 4). |
| **Button** | What you click on the dashboard. It starts a chain. |
| **Chain / step** | The list of things a button does, one step after the other. |
| **Timetable** | Presses buttons by the clock: every week, once, at sunset, or in 30 minutes. |
| **Run** | One time a chain is worked off. You can watch it step by step. |
| **Dry run (test)** | SSA² shows the steps but switches nothing. |
| **Transmit (TX), PTT** | The radio is sending. PTT ("push to talk") is the transmit key. |
| **TX queue** | Where a run waits until the transmitting is over. |
| **Rollback** | After a failure SSA² switches everything back to how it was. |
| **FlexRadio** | A radio that SSA² can read over the network (frequency, mode, transmitting or not). |
| **Band rule** | "When the radio is between 14.000 and 14.350 MHz, press the button 20 m." |
| **Snapshot** | A saved state of the whole station under a name, to load again later. |
| **Caesar Portal** | A small server on the internet that lets you open SSA² from anywhere. |
| **Simulated / SIM** | A pretend device or radio that only exists inside SSA² on your computer. |

## Try it in five minutes (no hardware needed)

**You need:** either the Windows app (installer from the
[latest release](https://github.com/dm5xx/superstationautomation2/releases/latest)), or Node.js 22 or newer and
this folder.

1. Start SSA².
   - Windows app: start *SuperStationAutomation²* from the Start menu. The window shows the page.
   - From this folder: open a terminal and type

     ```bash
     npm install
     npm start
     ```

     Then open <http://127.0.0.1:3000> in your browser.

2. **Create the first admin.** Type a name (for example `admin`) and a password with at least 8 characters, twice.
   Click **Create and log in**. Keep the password safe.

   ![Create the first admin](docs/manual/img/first-admin.png)

3. **Choose the demo.** Click **Load demo setup**, then the green **Load demo setup** button at the bottom right.

   ![SSA² asks how to start](docs/manual/img/demo-offer.png)

4. **Look around.** The demo has three pretend relay boards (*Antenna switch*, *Band filters*, *Amplifier*), a
   pretend FlexRadio, and buttons for 20 m, 40 m and the amplifier. The badges at the top right turn green and show
   **SIM**. The pretend radio is on 14.200 MHz, so the band rule "20 m band" already pressed the **20 m** button by
   itself; you see that run in **Runs**.

5. Click the **Overview** tab: your whole station on one picture. Green lines are online devices, the number on the
   line is how fast the device answers.

   ![The overview with the demo station](docs/manual/img/overview.png)

More about the first start: [Getting started](docs/manual/getting-started.md).

## Step by step examples

All examples work with the demo station from *Try it*.

### Example 1: Press a button and watch it work

1. On the **Dashboard** click the big part of the **40 m** button.
2. A new run appears in **Runs**. Click it to see the steps. Each step turns **green** when the device has reported
   back that it really switched (SSA² waits up to 3 seconds for that).

   ![A finished run: every step is green](docs/manual/img/run-done.png)

3. Want to try a button without switching anything? Click its small **test** corner: a **dry run**.

If a step fails, the run stops, every relay it switched goes back (rollback), and the button's error chain runs, if
it has one. Details: [Buttons and chains](docs/manual/chains.md).

### Example 2: Play transmitter and see the TX safety

**With:** the simulator page, where you play the part of the station.

1. **Settings** → **Simulator** → **Open simulator page** (works on the computer that runs SSA²).

   ![The simulator page](docs/manual/img/simulator-page.png)

2. At the device *demo-amp* click **PTT 1 (B0)**: the pretend amplifier now "transmits".
3. Back in SSA² click the button **Amp on**. The run does not start, it waits in the **TX queue**:

   ![A run waiting until TX is over](docs/manual/img/run-queued.png)

4. Click **PTT** on the simulator page again to let go. The run starts by itself.
5. In an emergency the red **STOP** button at the top stops every run at once and switches back what they had
   switched. There is no "are you sure?" question. See [The overview and the emergency stop](docs/manual/overview.md).

### Example 3: Let the radio choose the band

1. On the simulator page open the **Flex** tab.
2. Type `7.100000` as the new frequency of the TX slice (the one with the dot in the **TX** column).
3. After the quiet time (1 second for the demo radio) the band rule "40 m band" presses the **40 m** button. In
   **Runs** you see who started it, for example `FLEX demo rule "40 m band"`.

A rule fires only once while the radio stays in its range, so turning the VFO knob across a band does not switch
anything. See [The Listener](docs/manual/listener.md).

### Example 4: Make your own button for 15 m

1. **Settings** → **Buttons** → **New button**, pick the template **Band switch**.
2. Title `15 m`. For each device bank click the relays that shall be **on** for 15 m; all other relays of that bank
   go **off**. Tick **Also tune a FlexRadio** and type `21.2` if the radio should go there too.

   ![A band switch for 15 m in the wizard](docs/manual/img/wizard-chain-band.png)

3. Choose the dashboard group (for example *Bands*), check the list of steps on the last page, click **Save**.
4. The new button is on the dashboard. Try it with the **test** corner first.

See [Wizards and help](docs/manual/wizards.md#buttons).

### Example 5: Switch one relay by hand

1. Open the **Devices** tab. Every device shows its banks with one key per relay; a **green** key is on.

   ![A device with its banks and relay keys](docs/manual/img/bank-view.png)

2. Click key **3**. Relay 3 switches at once, and the bank value on the right changes: in this picture it is 2
   (only relay 1 on); relay 3 counts 8.

While the device transmits, the click is refused. See [Devices and the bank view](docs/manual/devices.md).

### Example 6: Save the station and load it again later

1. **Snapshots** tab: type a name, for example `evening`, and click **Save**.
2. Switch something else (for example the **20 m** button).
3. Click **Load** next to `evening`. SSA² first shows what will change, in orange "now → stored":

   ![Before loading: which banks change](docs/manual/img/snapshot-preview.png)

4. Click **Load**. The station is back as it was. See [Snapshots](docs/manual/snapshots.md).

### Example 7: Press a button from a StreamDeck or a script

**Goal:** a key on a StreamDeck presses **40 m** and shows that 40 m is on.

Press **StreamDeck ...** on the dashboard, download the file, double-click it. The keys show your dashboards, live:

![The buttons of the group Bands on a StreamDeck](docs/manual/img/streamdeck-keys.png)

See [StreamDeck](docs/manual/streamdeck.md).

**Goal:** any other program that can open a web address presses **40 m**.

1. **Settings** → **Scripts and other programs** shows a ready-made address for every action. In your own network no login
   is needed:

   ![The card with the example addresses](docs/manual/img/execute-card.png)

2. Open this address (`%20` is a space):

   ```bash
   curl "http://127.0.0.1:3000/execute?command=40%20m"
   ```

   Answers from a real try with the demo:

   ```text
   202 {"run":"rmxv13eac2","button":"demo-40m","title":"40 m","state":"running"}     the run has started
   404 {"error":"button \"80 m\" does not exist"}                                   command=80 m: no such button
   ```

3. On the dashboard the run shows who started it: `LAN` and the address of the computer (the run below it was started by the band
   rule of the radio):

A display that only shows the station opens `http://127.0.0.1:3000/api/status`: it answers with JSON, for
example (shortened):

```json
{"app":{"name":"superstationautomation2","version":"0.1.2"},
 "devices":[{"id":"demo-ant","name":"Antenna switch","simulated":true,"online":true,"latencyMs":1,"banks":[2],"tx":"idle", ...}],
 "flex":[{"id":"demo-flex","name":"FLEX demo","txHz":14200000,"mode":"USB","transmitting":false,"interlock":"READY", ...}], ...}
```

All addresses and answer codes: [Remote control](docs/manual/remote-control.md). Other computers in your LAN
(for example the StreamDeck PC) need **Settings > Network** "Allow access from other computers in the LAN", see
[INSTALL.md](docs/INSTALL.md).

### Example 8: From the demo to your real station

Your buttons do not have to be built again. **Make real** swaps a simulated device or radio for the real one: press
**Make real** next to it (**Settings > Devices**, or the **Flex** tab for a radio), type the address of the real box
(DeviceClass3 and qro.cz boards use port **59**), and every button, rule and snapshot that used it now switches the
real hardware. Check those buttons afterwards. **Settings > Simulator > Take over demo ...** walks through all of
them. See [The simulator](docs/manual/simulator.md).

![Make a simulated device real: only the address is asked](docs/manual/img/make-real.png)

---

# Reference

## Install
- **Windows:** installer from the [latest release](https://github.com/dm5xx/superstationautomation2/releases/latest),
  updates itself.
- **Docker (Linux):** `compose.yml` + `update.sh` from [docker/](docker/).
- StreamDeck / scripts: `http://<host>:<port>/execute?command=<button>` in the LAN; from outside over the Caesar Portal.

Details: [docs/INSTALL.md](docs/INSTALL.md). User manual: [docs/manual/](docs/manual/README.md).

## Try it without hardware
At the first start SSA² offers a **demo setup**: simulated relay boards and a simulated FlexRadio run in the
built-in simulator on the same computer. Any device or radio can be marked **Simulated** (Settings).

## Supported devices
- qro.cz controllers with DM5XX firmware (porcellus) and WT32-ETH01 boards with DeviceClass3 / caesar firmware
  (WebSocket `/xxws` and HTTP, port 59)
- 4O3A Antenna Genius, each of its two ports as a device (TCP 9007, firmware 4; the old firmware 3 as far as it is known)
- FlexRadio FLEX-6000/8000 (SmartSDR TCP API, port 4992)
- Contest loggers as frequency source: N1MM Logger+, DXLog.net, OpsLog (RadioInfo over UDP, port 12060)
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
