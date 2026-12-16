# FlexRadio and band rules

## What SSA2 does with your FlexRadio

SSA² connects to a FLEX-6000 or FLEX-8000 radio over its network interface (the SmartSDR API, TCP port 4992). It
then always knows:

- the **TX frequency** and the **mode** of the slice you transmit on,
- whether the radio **transmits** right now.

The header shows a badge with the radio's name and TX frequency. The dot in the badge turns red while it transmits.

With this, SSA² can switch your station to the right band by itself, and it never lets the radio transmit while
relays are moving.

## The radio card

The **Flex** tab shows a card for each radio:

![A FlexRadio with its band rules](img/flex-radio.png)

- **online / offline** and the **TX state** of the radio.
- **TX slice**: the slice you transmit on, its frequency and its mode.
- **Radio interlock** and **SSA² interlock**: whether the radio may transmit (see below).
- **Timing**: the settle time and the quiet time of the rules.
- **Frequency rules**: the list of band rules. **active** marks the rule whose range you are in. The **automatic**
  tick turns all rules of this radio on or off; operators may use it too, for example while you test something.
- Admins see **New rule**, **Edit radio**, **Delete radio** and, for a simulated radio, **Make real**.

## Band rules

A band rule says: "when the TX frequency is between **From** and **To**, press this button". For example: from 14.000
to 14.350 MHz, press the button "20 m".

![The form of a band rule](img/flex-rule-form.png)

- Pick a **band** to fill in From and To from the IARU Region 1 band plan. Check your own licence.
- The rule only fires when the frequency has stayed in the range for the **quiet time** (default 500 ms; the demo
  radio uses 1000 ms). So turning the VFO knob across a band does not switch anything.
- A rule fires only once while you stay in its range. It fires again after you have left the range and come back.
- It also fires when the radio connects or when you switch the rules on while you are in its range.
- If two ranges overlap, the first rule in the list wins.

## The interlock: no TX while switching

A FlexRadio has an **interlock**: a "ready / not ready" switch that other programs may use. While SSA² switches
relays for a radio, it sets the interlock to **not ready**, so the radio cannot transmit. After the last relay has
switched, SSA² waits the **settle time** (default 200 ms) and then sets it back to **ready**.

Devices that a rule button switches get the radio as **TX source**: SSA² does not switch them while the radio
transmits ([TX safety](chains.md#never-switch-while-transmitting)).

## FlexRadio steps and checks

A button can also talk to the radio:

- A **FlexRadio step** sends one command, for example `slice tune 0 14.2` (tune slice 0 to 14.200 MHz).
- A **FlexRadio check** waits for the radio, for example "the TX frequency is in the 20 m band" or "the radio does
  not transmit". See [Checks](wizards.md#checks).

## Add a radio

Admins click **New radio** on the Flex tab. The wizard asks for the address and offers band rules for the buttons
you already have, see [Wizards: FlexRadio](wizards.md#flexradio). **Find devices** under Settings finds radios in
your network.
