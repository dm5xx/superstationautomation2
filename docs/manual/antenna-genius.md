# Antenna Genius

The **Antenna Genius** of 4O3A is an antenna switch for two radios and eight antennas. SSA² can switch it like your relay
boards: with your buttons, by the band of your radio, by the clock and from a StreamDeck.

[Video: Switch the Antenna Genius](video/antenna-genius.en.webm)

It has two ports: **port A** for the first radio and **port B** for the second one. In SSA² each port is a device of its
own. So both radios can work at the same time: while radio 1 transmits, you may still switch the antenna of radio 2.

## Add it

1. **Settings > Devices > New device**, then choose **Antenna Genius**. **Find devices** finds it by itself in your network.
2. Give it a name, for example `Antennas radio 1`.
3. Enter its address. The port number is always **9007**. Choose **Port A** or **Port B**.
4. **Test connection** shows the firmware and the number of antennas.
5. Do you have two radios? Then add it a second time and choose the other port.

![The Antenna Genius in the device wizard](img/antenna-genius-wizard.png)

## Choose an antenna

The **Devices** tab shows your antennas with the names you gave them in the Antenna Genius. One click chooses an antenna:

![The antennas of port A](img/antenna-genius.png)

- **The number of the pin is the number of the antenna.** Pin 1 is antenna 1. There is no pin 0.
- **One antenna at a time.** A new antenna takes the place of the old one. Click the green key to have no antenna at all.
- **"in use on port B"** on a gray key: the other radio has this antenna.
- Antennas that are not set up in the Antenna Genius are not shown.
- New names in the Antenna Genius? Reload the page.

## Use it in your buttons

Build a button as always ([buttons and chains](chains.md)). Take the step **Relay**, choose the Antenna Genius and the
antenna, **on**. To have no antenna, choose **Whole bank** and **All off**.

With a rule of [the Listener](listener.md) the antenna follows the band of your radio. But the Antenna Genius can do that
itself too: it remembers an antenna for every band. Let only one of the two do it, else they work against each other. SSA²
never changes this setting of the Antenna Genius.

## Never switch while transmitting

SSA² sees your transmission only when the Antenna Genius sees it: the PTT line of your radio, or a FlexRadio, must be
connected to it. Then answer the question of the wizard with **Yes: PTT or FlexRadio is connected to it** (in the form under
**Edit**: **TX source: PTT of the Antenna Genius**) and SSA² waits until the transmission is over, like
with every other device ([TX safety](chains.md#never-switch-while-transmitting)).

Without this connection the Antenna Genius always says "not transmitting", and SSA² cannot protect you there. So answer **No**
when you are not sure: then SSA² shows no TX state for it at all, instead of a wrong "TX idle".

## When something does not work

| SSA² says | What it means |
|---|---|
| **antenna 1 is in use on port B** | The other radio has this antenna. Two radios never share one. |
| **port A transmits, not switched** | The transmission began at this very moment. Nothing was switched. Press again when it is over. |
| **refused: not allowed or invalid value** | In the Antenna Genius this antenna is not allowed for the band, or not set up. |
| **did not switch to antenna 2** | It took the command, but did not change. Look at its own settings. |
| **gives no usable status** (in the log of the program) | It does not say which antenna is on or whether you transmit. SSA² does not guess and shows it as offline. |
| **offline** | Wrong address, no power, or too many programs are connected: firmware before 4.1.18 allows 5 at a time. SSA² needs one for each port. |
| **asks for a code** (in the log of the program) | It treats SSA² as a visitor from outside. SSA² must be in the same network. |

## Which firmware?

SSA² knows firmware **4** and the old firmware **3**, and finds out by itself which one it is. Firmware 4 is described by
4O3A. Firmware 3 is not, so an update of the Antenna Genius is the better way. SSA² was tested with a simulated Antenna
Genius, not yet with a real one: please try every antenna once without transmitting.
