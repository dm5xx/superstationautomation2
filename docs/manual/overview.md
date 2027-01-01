# The overview and the emergency stop

## The overview

[Video: The whole station in one picture](video/overview.en.webm)

**Overview** is the first tab. It shows your whole station on one picture: SSA² in the middle, and one box for every
device and every FlexRadio around it.

![The overview tab with the demo station](img/overview.png)

- **The line** to a box shows the connection:
  - green: online. The number on the line is how long the device takes to answer (latency).
  - orange: SSA² is still connecting, or the device only answers over HTTP (its WebSocket is lost).
  - grey: offline.
  - red: the device or radio transmits right now.
- **The dot** in a box shows the TX state of a device that has a TX source (PTT or a Flex radio): grey = not
  transmitting, red = transmitting, orange = TX hold, dashed ring = TX state unknown. While a device transmits, its box says who keys it ("TX by PTT"
  or "TX by Flex ...").
- A FlexRadio box shows the TX frequency and mode and its interlock state (for example READY).
- **SIM** marks a device or radio that runs in the [simulator](simulator.md).
- Move the mouse over a box to see more (transport, TX state, Flex rules).

**Arrange the picture:** drag a box with the mouse to another place. SSA² saves the place at once, and every user sees
the same picture. **Automatic layout** (next to the title, only shown after you moved a box) puts every box back on
its automatic place. Admins and operators may both arrange the picture.

Below the picture:

- **Running now** lists the chains that run or wait for TX at this moment.
- **Last runs** lists the last 10 finished runs with their result, who started them and why they stopped.
- **Counters** count runs, failed runs, overrides (a user said "switch anyway" for an unknown TX state) and reconnects
  (a device or radio that was lost and came back), since SSA² started and for today.

The overview updates by itself.

## The emergency stop

[Video: The red STOP button](video/emergency-stop.en.webm)

The red **STOP** button in the header stops **every** chain at once: the ones that run and the ones that wait in the TX
queue. There is no "are you sure?" question: in an emergency every second counts.

![The STOP button in the header while a chain waits for TX](img/estop-header.png)

What STOP does:

- Every running and waiting chain is cancelled.
- Every chain is **rolled back**: the banks it already switched go back to the values they had before.
- The error chains do **not** run.
- Every open browser shows a warning with the name of the user who pressed STOP, and the log keeps an entry.

![After STOP: the run shows "stopped", the warning names the user](img/estop-done.png)

Admins and operators may press STOP. A [StreamDeck](streamdeck.md) or a [script](remote-control.md#scripts-and-other-programs) can press it too.

Good to know: STOP never switches a relay while a device transmits. The rollback goes through the same TX rules as
every other switching step. If a rollback already waits (for example for a device that transmits), pressing STOP
ends that wait too: that bank stays as it is and a yellow message tells you which one.
