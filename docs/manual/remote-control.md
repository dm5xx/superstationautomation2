# Remote control: from anywhere, StreamDeck, scripts, status displays

This chapter has three parts:

- open SSA² in a browser **from anywhere**, over a [Caesar Portal](#remote-access-over-the-caesar-portal),
- let a **home automation or a script** [press buttons](#scripts-and-other-programs) (a StreamDeck has [its own chapter](streamdeck.md)),
- only **show** the [station state](#station-status-for-displays), for example on a second screen.

## Remote access over the Caesar Portal

[Video: Use SSA² while you are away](video/remote-access.en.webm)

A Caesar Portal is a small server on the internet, the same one the DeviceClass3 / caesar boards use. SSA² connects
**out** to the portal and keeps that line open. You need no port forwarding, no VPN and no fixed IP address at home.

![The remote access card while SSA² is connected](img/remote-card.png)

1. In SSA², open **Settings > Remote access**. Tick **Connect to the portal**, enter the **portal address** you got from
   the person who runs the portal (it looks like `wss://relay.example.org/dev`) and click **Save**.
2. SSA² shows its **id** and its **key**. Give both to the portal: on its admin page, or with the command SSA² shows
   you. The key is shown **only this once**. If you lose it, click **New key ...** and enter the new one at the portal.

   ![The id and the key for the portal](img/remote-pairing.png)

3. Within half a minute the card says **Connected to the portal**. From now on you reach SSA² at
   `https://<name>.relay.example.org/`. The portal gives it the name.

You log in **twice**: first at the portal, then at SSA² with your normal user. Your role (admin or operator) is the
same as at home. Choose good passwords for both.

- If the card says **Not connected**, it also shows the last problem. SSA² keeps trying by itself.
- "The portal does not know this id and key yet" is normal until step 2 is done.
- The portal must be version 1.4.0 or newer.
- The key is not part of a backup or a clone. After a factory reset, or on a new computer, pair again.

## Scripts and other programs

Other programs can control SSA² with one simple web address (an HTTP GET). The card **Settings > Scripts and
other programs** lists an example address for every action. Replace the parts in `<...>`:

![The card with the example addresses](img/execute-card.png)

```
http://192.168.1.10:3000/execute?command=40 m
http://192.168.1.10:3000/execute?snapshot=evening
http://192.168.1.10:3000/execute?device=Antenna switch&bank=0&pin=3&on=1
http://192.168.1.10:3000/execute?device=Antenna switch&bank=0&button=2&on=1
http://192.168.1.10:3000/execute?device=Antenna switch&bank=0&group=0&code=5&on=1
http://192.168.1.10:3000/execute?flex=Flex 6600&rules=on
http://192.168.1.10:3000/execute?stop=all
```

- **In your own network no login is needed.** So everybody in your network can use these addresses. If guests use
  your network, give them a separate guest WLAN.
- Calls from the internet are refused, and so are calls that a foreign web page makes in your browser when the browser
  tells SSA² where they come from.
- Buttons, devices and radios can be named by their name (upper/lower case does not matter) or their id.
- `button=2` is virtual button 2 of the bank, `group=0&code=5` is code 5 of BCD group 0
  (see [Virtual buttons and BCD groups](devices.md#virtual-buttons-and-bcd-groups)).
- `snapshot=<name>&reachable=1` loads the snapshot on the reachable devices only. Without it, SSA² refuses to load
  when a device of the snapshot is offline or missing.
- Older versions of SSA² needed an API token here. Addresses that still end with `&token=...` keep working; the token is
  ignored.

**From outside** the same paths work over the portal. The program sends the user and password **of the portal** with
the call (HTTP Basic). The portal checks them and does not hand the password on:

```
curl -u <portal user>:<password> "https://<name>.relay.example.org/execute?command=40%20m"
```

The same safety rules apply as on the dashboard: SSA² never switches a relay while a device transmits. A chain waits in
the TX queue; a single relay or bank is refused while its device transmits (there is no "switch anyway" here).

What the program gets back:

| Answer | Meaning |
|---|---|
| 202 | The chain or snapshot has started (follow it on the dashboard). |
| 200 | Done (Flex rules, relay or bank switched, emergency stop). For a relay: `value` = what is on in the bank now, `waiting` = relays that are ordered and [go on later](devices.md#relays-that-the-board-switches-on-later) (a number like `value`; missing when there are none). |
| 400 | The address is wrong, for example two actions at once or a missing value. |
| 401 | Over the portal only: portal user or password missing or wrong. |
| 403 | The call comes from the internet or from a foreign web page. |
| 404 | No button, snapshot, device or radio with this name. |
| 409 | Not possible now, for example the device transmits, is offline, or a chain is switching it. |
| 429 | Over the portal only: too many wrong passwords, wait 15 minutes. |
| 502 | Over the portal only: SSA² is not connected to the portal. |

## Station status for displays

`http://<address of SSA²>/api/status` returns the current state of the station as JSON: devices (online, latency, bank
values, TX state, API version of the firmware), Flex radios (frequency, mode, TX, interlock), running and last runs, uptime, version and the
counters of the [overview](overview.md). The address is shown on the card **Scripts and other programs**.

- No login needed: everybody in your network can read it. It contains no addresses, passwords
  or user names (a run shows only where it came from: ui, execute, flex-rule ...).
- Web pages on other computers may read it too (CORS is open), so you can build your own status page.
