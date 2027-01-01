# FlexRadio

## What SSA2 does with your FlexRadio

SSA² connects to a FLEX-6000 or FLEX-8000 radio over its network interface (the SmartSDR API, TCP port 4992). It
then always knows:

- the **TX frequency** and the **mode** of the slice you transmit on,
- whether the radio **transmits** right now.

The header shows a badge with the radio's name and TX frequency. The dot in the badge turns red while it transmits.

With this, SSA² can switch your station to the right band by itself, and it never lets the radio transmit while
relays are moving.

## The radio card

[Video: What SSA² knows about your FlexRadio](video/flex.en.webm)

The **Flex** tab shows a card for each radio:

![The card of a FlexRadio](img/flex-radio.png)

- **online / offline** and the **TX state** of the radio.
- **TX slice**: the slice you transmit on, its frequency and its mode.
- **Radio interlock** and **SSA² interlock**: whether the radio may transmit (see below).
- **Timing**: the settle time and the quiet time of the rules.
- How many frequency rules listen to this radio, with a link to the [Listener tab](listener.md).
- Admins see **Edit radio**, **Delete radio** and, for a simulated radio, **Make real**.

SSA² can work with up to **8 FlexRadios** at the same time.

The rules that switch your station by frequency are on their own tab: see [The Listener](listener.md).

## The interlock: no TX while switching

A FlexRadio has an **interlock**: a "ready / not ready" switch that other programs may use. While SSA² switches
relays for a radio, it sets the interlock to **not ready**, so the radio cannot transmit. After the last relay has
switched, SSA² waits the **settle time** (default 200 ms) and then sets it back to **ready**.

Devices that a rule button switches get the radio as **TX source**: SSA² does not switch them while the radio
transmits ([TX safety](chains.md#never-switch-while-transmitting)).

If the board [switches a relay on later](devices.md#relays-that-the-board-switches-on-later), the interlock stays **not ready**
until the relay is on, at most 10 minutes. Take the order back in the bank view, and the radio is free at once.

## FlexRadio steps and checks

A button can also talk to the radio:

- A **FlexRadio step** sends one command, for example `slice tune 0 14.2` (tune slice 0 to 14.200 MHz).
- A **FlexRadio check** waits for the radio, for example "the TX frequency is in the 20 m band" or "the radio does
  not transmit". See [Checks](wizards.md#checks).

## Add a radio

Admins click **New radio** on the Flex tab. The wizard asks for the address and offers band rules for the buttons
you already have, see [Wizards: FlexRadio](wizards.md#flexradio). **Find devices** under Settings finds radios in
your network.
