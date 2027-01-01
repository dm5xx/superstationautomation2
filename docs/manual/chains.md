# Buttons and chains

## What is a button?

A button does a job for you that would take many clicks by hand, for example "switch the station to 20 m". Behind
every button there is a **chain**: a list of steps that SSA² works off one after the other, from top to bottom.

A step can be:

- **Relay**: switch one relay on or off, switch several relays off, or set a whole bank of 16 relays at once.
  Boards with [virtual buttons or BCD groups](devices.md#virtual-buttons-and-bcd-groups) offer two more kinds:
  **Virtual button** and **BCD code**.
- **FlexRadio**: send a command to your radio, for example "tune to 14.200 MHz".
- **Web address**: call an address (HTTP), for example to wake up another device.
- **Sub-chain**: one or more **checks**. The chain only goes on when every check is met, for example "the amplifier
  says it is ready". See [Checks](wizards.md#checks).

Every step can wait a little **after** it is done, for example 100 ms between two relay commands.

## Press a button

[Video: Switch the station with one click](video/press-button.en.webm)

The buttons are on the **Dashboard**. Groups such as **Bands** or **Amplifier** keep them in order; click the name
of a group to fold it.

- Click the big part of a button and SSA² starts the chain. This is called a **run**.
- Hover over a button to read its second line, a short explanation.
- Click the small **test** corner for a **dry run**: SSA² shows every step but switches nothing. Use it to try a new
  button safely.

### Glowing and gray buttons

[Video: Test safely, and what gray buttons tell you](video/test-button.en.webm)

![40 m glows because it is set; the gray button cannot be pressed now](img/gray-button.png)

A button **glows** and shows a green dot while the relays are set the way it sets them. So you see at once what is switched
now: with one station one band glows, with two stations two bands. Rest the mouse on it to see when it ran last and who
pressed it.

- SSA² looks at the relays, not at who pressed what. If a relay is switched somewhere else, for example in the bank view, the
  button goes dark; if everything fits again, it glows again.
- "Off" buttons glow too, while everything they switch off is off.
- A button that only calls web addresses or sends FlexRadio commands never glows: it sets no relay.

A button turns **gray** when its chain would fail right now, for example because the other station uses that band, a board
is locked or a device is offline. Rest the mouse on the button to read the reason, for example "Blocked: TX to PA: Flex to
OM is on". On a tablet, tap the button. As soon as the reason is gone, the button gets its color back by itself.

- **test** still works on a gray button and shows every step.
- A button whose chain only has to wait until TX is over stays in color: the run waits in the
  [TX queue](#never-switch-while-transmitting).
- SSA² cannot look ahead into checks that ask a web address or that wait for something. Such a button stays in color and
  the chain finds out when it runs.

The small **⏱** in the corner presses the button later, for example in 30 minutes: see [The timetable](schedules.md).

## Watch a run

The **Runs** card at the bottom of the dashboard shows the last 5 runs. It is folded: click its heading to open it (your
browser remembers that). While it is folded, the heading still says when a run is going or waiting. Click a run to see its
steps:

![A finished run: every step is green](img/run-done.png)

- A step turns **green** when the device has confirmed it. SSA² does not just send a command and hope; it waits
  until the board reports the new relay state (at most 3 seconds). If the board itself
  [switches the relay on later](devices.md#relays-that-the-board-switches-on-later), the step waits until it is on.
- A step turns **red** when it failed. The run then stops (see below).
- **Stop** cancels a run that is still going; SSA² then switches back what it had switched.
- **Clear finished** hides finished runs in this browser. The [log](settings.md#the-log) still has them.

## Never switch while transmitting

[Video: Nothing is switched while you transmit](video/tx-safety.en.webm)

Switching a relay while your transmitter sends power can burn the relay contacts or the amplifier. So SSA² follows
one rule above all others: **a device is never switched while it transmits.**

SSA² knows that a device transmits from its **TX source**:

- **PTT of the device**: the PTT line of your transceiver is wired to the board.
- **FlexRadio**: a device that a frequency rule of a FlexRadio switches gets that radio as TX source by itself
  ([The Listener](listener.md)).

If you press a button while a device of that chain transmits, the run waits in the **TX queue**:

![A run waiting until TX is over](img/run-queued.png)

The header shows "1 waiting for TX". As soon as TX is over (and the device's **TX hold** time has passed), the run
starts by itself. While SSA² switches for a FlexRadio, the radio is held at "not ready", so you cannot start to
transmit in the middle of it.

Sometimes SSA² does not know if a device transmits, for example right after it lost the connection. Then the TX state
is **unknown** and the run waits. The run then shows an **Override…** button: click it only when you are sure that
nothing transmits, and SSA² switches anyway (for the rest of this run). Every override is written to the log.

## When something goes wrong

[Video: What happens when something goes wrong](video/when-it-fails.en.webm)

If a step fails (a device is offline, a relay did not switch, a check is not met), SSA² does three things:

1. It stops the run.
2. It **rolls back**: every relay the run switched goes back to the state it had before, last one first.
   Virtual buttons go back too.
3. It runs the **error chain** of the button, if it has one, for example "switch the amplifier off".

A device that is offline (or whose TX state is unknown) at that moment cannot be rolled back: SSA² leaves it as it
is, shows a yellow message "bank … of … not restored" and goes on with the other devices and the error chain. Check
that device when it is back.

When you stop a run yourself, or with the red STOP button ([emergency stop](overview.md#the-emergency-stop)), SSA²
rolls back but runs no error chain.

Two buttons that switch the same device never run at the same time. If you press button B while button A still
switches a device that B needs, A is stopped and rolled back first, then B starts. A yellow message tells you so.

The [Listener](listener.md) is a little more relaxed: buttons that its rules press for two different radios may run at the
same time on one relay board, as long as they switch different banks.

## Make and change buttons

[Video: A button that checks first, then switches](video/edit-button.en.webm)

Admins make buttons under **Settings > Buttons**:

![The list of buttons in the settings](img/buttons-card.png)

- **New button** starts a wizard with ready-made templates, see [Wizards: buttons](wizards.md#buttons).
- **Edit** opens the editor. **Copy** starts a new button from an existing one. **Export** saves it as a file
  ([export and import](backup-and-data.md)). **Delete** removes it.

The editor shows the whole chain:

![The button editor with its steps and a sub-chain](img/button-editor.png)

- **Title** is the text on the button, **Second line** a short explanation, **Group** where it appears on the
  dashboard. The colors (accent, background, text) make it easy to find; the preview shows how it will look.
- **Steps**: each step is a line. Rest the mouse on a relay step to see the bank name and the relay label stored in the
  device, for example "TX to PA: Flex to OM → off". **Edit** changes it, the arrows move it up and down, **x** deletes it. To add a
  step, pick its kind (DC3 relay, FlexRadio, web address, sub-chain) and click **Add step**. **Add a check
  (guided) ...** adds a check with the [check wizard](wizards.md#checks).
- **Error chain**: the steps that run after a failure, for example "amplifier off".
- **Test (dry run)** tries the chain right in the editor without switching anything. **Save** stores it. SSA² checks
  every step before it saves and marks the step that has a mistake.

**Only if** in a relay step makes the step depend on other relays (of the same or another device), for example "only if pin 6 of bank 2 is
off". If that is not true at that moment, SSA² skips the step and goes on. This is different from a check in a sub-chain: a
check that is not met stops the run and switches everything back.

**Button glow** in a relay step: choose **does not count** for a relay that should not decide whether the button glows. The step
still switches the relay. Example: a PTT relay that is wired but not in use.

### Two stations without taking each other's band

Two radios that share two amplifiers on one relay board should never take a band or an amplifier away from each other. Build
every band button in this order:

1. **Check** (sub-chain): no other radio is connected to the amplifier you want.
2. Disconnect **your own** radio from the other amplifier.
3. **Several relays off**: all antennas of the other amplifier, **only if** no radio is connected to it any more.
4. **Check**: the other amplifier does not use the band you want.
5. Connect your radio to the amplifier, then the amplifier to the antenna.

If one band of both amplifiers goes to a second antenna switch, the button switches the relay there too: check first that the
other amplifier does not have this antenna, and give your own relay back when you leave the band. If this antenna has a tuning
relay for several bands (for example 80 m SSB, 80 m CW and 160 m), make one button per band and switch the tuning relay after
that check, before you connect the antenna.

If several bands share one feed line, list all of them in the check of step 4. Example: 10, 15 and 20 m share a line with WARC. The
WARC button then checks that the other amplifier uses neither WARC nor 10, 15 or 20 m, and the buttons for 10, 15 and 20 m
check their own band and WARC.

If the band or the amplifier is in use, the run fails at the check, SSA² switches back, and both radios stay where they were.
Never switch the other amplifier's antenna off without a condition: that is how one station loses its band.

**Groups** (also under Settings) decide which buttons appear together on the dashboard and in which order. A button
belongs to one group at most: if you add a button that is already in another group, it moves.

When two admins change the settings at the same time, nobody overwrites the other one by mistake: if somebody changed
the same button, device or radio while your dialog was open, **Save** says so and keeps your dialog open. Close it
and open it again to see the other change.
