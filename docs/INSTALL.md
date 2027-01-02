# Installing SuperStationAutomation²

> **Software only.** Runs on your PC or server, Windows or Linux. To switch relays you need a box: from [DM5XX at cost price](https://remoteswitch.hamradioland.de/en/contact.html), or a controller from [qro.cz](https://www.qro.cz).
> To try SSA² you need no hardware at all, a demo station is built in.

There are three ways to run SSA²: as a Windows app, as a service on a Linux server, or as a Docker container. All run
the same server.
On the first visit SSA² asks you to create the first admin account.

## Windows app

1. Download `SSA2-Setup-<version>.exe` from the [download page](https://dm5xx.hamradioland.de/ssa2/) and run it. It installs for
   the current user; no admin rights are needed.
2. The installer is not code-signed, so Windows SmartScreen may warn you. Click "More info", then "Run anyway".
3. Start "SuperStationAutomation²" from the Start menu. The window shows the UI. If you close the window, the app
   and the server stop.

- **Data:** `%APPDATA%\SuperStationAutomation2\data` holds the configuration, users, snapshots and logs.
  To open the folder, use the menu SSA² > Open data folder. Uninstalling keeps this folder.
- **LAN access:** by default only this computer can reach SSA². To let other PCs, a StreamDeck PC or a tablet use
  it, go to Settings > Network, tick "Allow access from other computers in the LAN", choose a port if needed
  (default 3000), click Save and restart the app. Windows Defender Firewall then asks once whether to allow
  SSA². Allow it for private networks. Other devices use `http://<this PC>:<port>`.
- **Port in use:** if another program already uses the port, SSA² starts on a free local port for this session and
  tells you. Pick another port in Settings > Network.
- **Updates:** while Settings > Update > "Check once a day" is on, the app looks for a new release when it starts
  and once a day after that. It downloads a new version in the background and asks before it restarts. If you
  choose "Later", the update is installed when you quit SSA². A restart stops running chains and disconnects all
  devices and radios, so do not restart while you are transmitting.
- **Contest loggers** (N1MM, DXLog, OpsLog) send to UDP port 12060 of this PC. SSA² opens the port only after you have
  switched it on in the Listener tab; allow it in the Windows firewall for private networks.
- **Log of the app itself:** `%APPDATA%\SuperStationAutomation2\ssa.log`. Above 5 MB it starts again at the next start;
  the part before is kept as `ssa.log.1`.

## Linux server (systemd)

For a Debian-like server without Docker. As root:

```sh
useradd --system --home /var/lib/ssa2 --shell /usr/sbin/nologin ssa2
mkdir -p /opt/ssa2/app && install -d -o ssa2 -g ssa2 -m 700 /var/lib/ssa2
# put a Node.js (22 or newer) into /opt/ssa2/node, so that /opt/ssa2/node/bin/node exists
tar -xzf ssa2-<version>-linux.tar.gz -C /opt/ssa2/app --no-same-owner --no-same-permissions   # from the download page
cp /opt/ssa2/app/deploy/linux/ssa2* /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now ssa2 ssa2-update.path
```

- **Data:** `/var/lib/ssa2`. **URL:** `http://<server>:3000` (change `PORT` in both `.service` files).
- **Updates:** Settings > Update > Install. SSA² itself cannot write its program files. It downloads the package and leaves a
  request; `ssa2-update.service` checks the signature as root, swaps the program and restarts SSA². If the new version
  does not answer, the old program and the JSON data from before come back. Log: `journalctl -u ssa2-update`.

## Docker (Linux host)

Docker needs a Linux host such as a Raspberry Pi, a NAS or a server. The container uses the host network, so that
"Find devices" can receive the UDP broadcasts of the controllers (port 3334), of the Antenna Genius (port 9007) and of FlexRadios (port 4992) and the
mDNS answers, and so that contest loggers reach it (port 12060). Docker Desktop on Windows or macOS can run the image, but "Find devices" only works if Docker
Desktop's host networking option is enabled.

You need Docker with the compose plugin, plus `curl` or `wget`.

```sh
mkdir ssa2 && cd ssa2
curl -fsSLO https://raw.githubusercontent.com/dm5xx/superstationautomation2/master/docker/compose.yml
curl -fsSLO https://raw.githubusercontent.com/dm5xx/superstationautomation2/master/docker/update.sh
chmod +x update.sh
./update.sh            # newest release; ./update.sh v1.2.0 for a given one, ./update.sh master for the dev state
```

`update.sh` looks up the latest release on GitHub and writes it as `SSA_VERSION` to `.env`. It then builds the
image straight from that Git tag and (re)starts the `ssa2` container. On the first run it also writes your time zone
to `.env` as `TZ`. To update later, run `./update.sh` again. Your data stays in the Docker volume `ssa2_ssa-data`.

- **URL:** `http://<host>:3000`. To use another port, set `SSA_PORT=8080` in `.env` and run `./update.sh`.
  The port and LAN access are fixed by the container, so the Network card in Settings shows
  "Set by the environment".
- **Time zone:** the log and the daily counters use the server's local time. If the time is wrong, set `TZ` in `.env` (for
  example `TZ=Europe/Berlin`) and run `docker compose up -d`.
- **Update notice:** the UI shows "Version x available" when a newer release exists; Settings > Update then shows
  the command `./update.sh` (with a Copy button). The container cannot update itself.
- **Update safety:** before a new version changes the stored data, SSA² saves a backup in `backups/` of the data
  volume (Settings > Backup > Automatic backups). If the data cannot be used (for example after going back to an
  older version), SSA² opens a recovery page instead of starting; restore the backup marked "matches" there.
- **Backup:** use Settings > Backup in the UI (one JSON file). To copy the raw files instead:
  `docker run --rm -v ssa2_ssa-data:/data -v "$PWD":/out alpine tar czf /out/ssa-data.tgz -C /data .`
- **Logs:** `docker logs ssa2`.
- **Simulator:** simulated devices run inside the container on `127.0.0.1` (ports from 15900). Its page
  (Settings > Simulator) opens only in a browser on the Docker host itself.

## StreamDeck

In SSA² press **StreamDeck ...** on the dashboard (on the computer with the StreamDeck), download the file and double-click it.
It brings the plugin and a profile for your size; the keys show your dashboards and relay banks live. All about it:
[StreamDeck](manual/streamdeck.md). The StreamDeck is on another computer than SSA²? On Windows, turn on LAN access (see
above); in Docker it is always on.

## Fire buttons from a script or another program

1. Call `http://<ssa-host>:<port>/execute?command=<button title or id>` from a computer in your own network. No login is
   needed there; calls from the internet are refused. SSA² answers `202` with the run id. Settings > Scripts and other programs
   lists the addresses of all actions.
   The TX rules apply exactly as on the dashboard: a button that would switch while you transmit waits in the queue.
2. Any program that can send an HTTP GET works, for example Node-RED, curl or a home automation system. Also the "Website"
   action of the Elgato software (tick "GET request in background"), when you want a single key without the plugin.

Make sure the other computer can reach SSA²: on Windows, turn on LAN access (see above); in Docker it is always on.
URL-encode titles that contain spaces or special characters (for example, `40m%20CW`), or use the button id.

## Making a release (maintainer)

On the development PC (Windows, `gh` logged in, clean `master` that matches `origin`):

```
npm run release -- patch      # or minor / major
```

The command runs `npm test` and `npm run test:ui`, raises the version, builds the NSIS installer, commits
"Release vX.Y.Z", tags it, pushes both, and publishes the GitHub release with `SSA2-Setup-X.Y.Z.exe`, its
`.blockmap` and `latest.yml`. The Docker update notice and
`update.sh` read the latest release.

Windows app and Linux servers get their updates from the project's web folder:

```
npm run publish:web -- patch  # or minor / major
```

It runs all tests, raises the version, builds the installer and the signed Linux package, commits, pushes and uploads them with
`latest.json` / `latest.yml` (WinSCP). It needs `~/.ssh/ssa2-update.key` (signing key) and `~/.ssh/ssa2-publish.json`
(`{"session": "<WinSCP session>", "path": "<remote folder>"}`).

## Reach SSA² from outside (Caesar Portal)

Settings > Remote access connects SSA² to a Caesar Portal (version 1.4.0 or newer): an outbound connection to TCP port 443,
no port forwarding. Steps: [manual, Remote control](manual/remote-control.md#remote-access-over-the-caesar-portal).
The pairing is stored in `relay.json` in the data folder; it is not part of a backup. Do not forward the port of SSA²
in your router: the connection there is not encrypted.
