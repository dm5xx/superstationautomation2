# Wizards and help

SSA² helps you with three things: **wizards**, **help icons** and the **Help** tab.

- A **wizard** asks you a few simple questions, one page at a time, and then builds the device, radio or button
  for you. Every **New ...** button starts one.
- Every grey **?** icon explains the part next to it. Click it to read the help; click it again, click somewhere
  else or press Esc to close it. **Watch the video** plays a short film about it.
  **More in the manual** opens the matching part of this manual in the Help tab
  (from inside a form it opens in a new window, so your form stays as it is).
- The **Help** tab is this manual, inside SSA². It works without internet, see [The Help tab](#the-help-tab).

![A help text](img/help-popover.png)

Each wizard has the same buttons at the bottom: **Back**, **Next** (on the last page **Save**), **Cancel** and
**Use the plain form**. The plain form shows all fields at once, with what you have already typed. People who know
SSA² well like it better. To change something later, click **Edit**: that always opens the plain form.

## Devices

[Video: Add a new relay board](video/new-device.en.webm)

**Settings > Devices > New device** starts the device wizard.

![The device wizard: what kind of device?](img/wizard-device-kind.png)

1. **Kind.** A real relay board with DC3 firmware in your network, an [Antenna Genius](antenna-genius.md), or a simulated
   board for trying things out.
   **Find devices on the network ...** searches for boards for about 5 seconds; **Add** next to a found board starts
   the wizard with its address already filled in.
2. **Name.** A short name that says what the board does, for example `Antenna switch`. Click an example to use it.
3. **Address.** The IP address or name of the board and its port (DC3 and qro.cz boards use port 59). Click
   **Test connection**: SSA² asks the board for its status. If it answers, SSA² also knows how many banks it has.

   ![Test connection found the board](img/wizard-device-probe.png)

4. **Banks and TX.** How many banks of 16 relays the board has, and whether the PTT line of your transceiver is
   wired to it. With PTT wired, SSA² never switches this board while you transmit.
5. **Check and save.** A list of everything. **Save** adds the device.

## FlexRadio

**Flex > New radio** starts the radio wizard. It lists the radios it hears in the network, so you only
have to pick yours. It asks for the kind (real or simulated), a name, the address and
two times; if you are not sure about the times, keep them. On the page **Band rules** you can tick bands: when the
radio's TX frequency enters a ticked band, SSA² fires the button you chose next to it. SSA² picks a button whose
title names the band (for example `20 m`) by itself.

![Band rules in the radio wizard](img/wizard-flex-rules.png)

The bands come from the IARU Region 1 band plan. Check them against your own licence; you can change every range
later on the [Listener tab](listener.md) (**Edit** next to a rule). **New rule** there has the same band list.

## Buttons

[Video: Build a button of your own](video/new-button.en.webm)

**Settings > Buttons > New button** starts the button wizard. First you pick a **template**:

![The button templates](img/wizard-chain-templates.png)

- **Band switch**: one button that sets the relays of one or more devices for a band, and can tune a FlexRadio.
  For each device bank you click the relays that shall be **on**; all others of that bank go **off**.
- **Antenna select**: one relay of a bank on, all other relays of that bank off.
- **Amp on / off**: makes **two** buttons. "on" switches the power relay, waits for the warm-up and then switches
  the "operate" relay. It can first check that another relay is on, for example that an antenna is selected. "off"
  does it the other way round.
- **All off**: every relay of the chosen devices off.
- **Empty chain**: opens the editor with no steps; you add them yourself.

![A band switch for 20 m](img/wizard-chain-band.png)

Then you choose the dashboard group, and the last page shows every step in the order it will run:

![The steps the wizard made](img/wizard-chain-summary.png)

**Save** adds the button. **Open in the editor** opens the full editor with these steps, so you can change details
(colors, delays, more steps) before you save.

## Checks

A **sub-chain** makes a button wait until something is true, for example "the antenna relay is on" or "the
amplifier says ready". In the button editor, **Add a check (guided) ...** starts the check wizard; inside a
sub-chain, **Add check (guided) ...** adds one more check to it.

![The check wizard](img/wizard-check.png)

Pick what to check, fill in the details and choose **Wait up to**: `0` checks once, a longer time checks every half
second until the check is met or the time is over. If the check is not met, the run stops and SSA² switches back
what it had switched.

### Wait until a computer is off

A check with the source **Ping** asks a computer (IP address) three times whether it is there. With the condition
**no answer** and "repeat until true", the chain goes on only when the computer is gone. Use it to shut a computer
down before its mains are switched off (button editor, sub-chain, **Add check**):

1. **Ping**, "answers", once, timeout 10000 ms: the computer is there and can be seen.
2. **HTTP GET** `http://<computer>:8765/shutdown?key=<key>` (the shutdown agent, `deploy/windows`), "HTTP status is
   2xx", once, timeout 5000 ms, "Not called in a test run": the agent confirms the command.
3. **Ping**, "no answer", repeat every 1000 ms, timeout 180000 ms, delay after 5000 ms (Windows still writes to disk
   for a moment after it stops answering), "Not called in a test run".
4. **Ping**, "no answer", once, timeout 10000 ms, "Not called in a test run": it was not only a short network problem.
5. Behind the sub-chain: the step that switches the relay off.

**Never leave out "Not called in a test run" in point 2: a test run would shut the computer down.** When any check
fails, the run stops and the relay stays on. This is also so when the computer is already off; switch its relay off
in the bank view then.

A chain that waits for a ping does not stop other chains that switch **other** single relays of the same board, so
two computers can be shut down at the same time. This needs a chain that only switches relays **off** and has no
"only if" condition or relay check. The bank view still locks the whole board while such a chain runs.

## The Help tab

[Video: How to get help](video/help.en.webm)

The **Help** tab at the right of the tab bar shows this manual. The chapters are on the left; click one to read it.
Links between chapters stay inside SSA².

![The manual in the Help tab](img/help-tab.png)

The manual comes with SSA², so it always matches your version and works without internet.
