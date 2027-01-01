# When a device goes offline

SSA² keeps an eye on every relay board. It notices when a board stops answering, tells you, and can switch the
rest of your station to a safe state by itself. It can also send you a message, for example to your chat.

## Is my device online?

**Settings > Devices** shows the state of every device. The same color is used in the header at the top.

![Device list with online states and latency](img/device-states.png)

- **online · 12 ms**: everything is fine. The number tells you how long the device took to answer.
- **HTTP fallback** (orange): the fast connection (WebSocket) is gone, but the device still answers normal web
  requests. Buttons still work; SSA² sends the commands the slower way. If the device reports your PTT, SSA² does
  not hear the PTT in this state, so it does not know whether you transmit: switching that device waits until
  someone confirms it ("Override").
- **connecting**: SSA² has just started and has no answer yet.
- **offline** (grey): the device answers neither way.

### Which firmware does my device run?

Move the mouse over the state of a device to see its **API version**: the version of the language SSA² and the
board speak with each other.

- **API 1.0** (or 1.1, 1.2, ...): the board runs DeviceClass3 firmware that SSA² knows. All fine.
- **API before 1.0**: an older board (for example qro.cz boards with the porcellus firmware). SSA² works with it
  as before.
- **API 2.0?** (orange, also in the state text): the board speaks a newer language that this SSA² does not know
  yet. SSA² still tries to switch it, but some commands may not work. Update SSA², or ask the person who updated
  the board. SSA² also writes a warning into the log.

![A device with an API version SSA² does not know](img/device-api.png)

SSA² asks a board for its version once after it comes online, and only while the board is not locked: very old
firmware unlocks a locked board when it is asked.

## How SSA² notices it

Every few seconds SSA² asks each device "how are you?" (the **heartbeat**). You can set this per device under
**Settings > Devices > Edit**, in the part **Connection watch**:

![The connection watch of a device, with an offline chain](img/device-watch.png)

- **Heartbeat (ms)**: how often SSA² asks. 5000 ms (5 seconds) is a good value.
- **Misses until lost**: how many answers in a row may be missing before SSA² gives up on the fast connection.
  With 3 and 5 seconds, SSA² notices a dead device after about 15 to 30 seconds.

## Offline chain and online chain

[Video: What happens when a device fails](video/device-offline.en.webm)

A chain is the list of steps behind a button. A device can have two extra chains:

- **Offline chain**: runs once when the device has been offline for **Run after (s)** seconds. Use it to switch
  the rest of the station to something safe, for example "Amp off" when the antenna switch is gone. It must not
  switch the offline device itself (that device cannot hear it). SSA² refuses to save such a setting.
- **Online chain**: runs when the device is back, but only if the offline chain ran before. A short hiccup that
  was over before **Run after** does nothing.

Both chains follow the normal TX rules: they never switch while you transmit, they wait in the TX queue.

If a device is already offline when SSA² starts, that counts as an outage too.

Everything is written to the **Log** tab: "device offline", "device back online" (with how long it was gone) and
"device transport" when the fast connection drops or comes back.

## Messages (webhooks)

Under **Settings > Notifications** an admin adds **webhooks**. A webhook is a web address of another program that
receives a short message: a chat (Slack, Discord, Mattermost), Home Assistant, Node-RED and many more.

![A new webhook](img/webhook-form.png)

- **Name**: anything you like.
- **URL**: the address your chat or program gives you for "incoming webhooks".
- **Send test** sends one test message at once, so you can see if it arrives.
- Tick the events you want: **Device offline**, **Device back online**, **Chain failed**, **TX override**
  (someone switched although the TX state was unknown) and **Backup restored**.

If the other side does not answer, SSA² tries two more times. **Last delivery** in the list shows whether the last
message got through.

For programmers: the message is an HTTP POST with JSON like this:

```json
{ "event": "device-offline", "time": "2026-12-15T10:00:00.000Z", "text": "Antenna switch is offline: link lost",
  "content": "Antenna switch is offline: link lost", "app": "superstationautomation2 0.1.2",
  "device": { "id": "demo-ant", "name": "Antenna switch" } }
```

`text` and `content` hold the same sentence; `run` (chain) and `user` are added when they fit the event.
