# The Listener: rules by frequency

The **Listener** tab lets your FlexRadios switch the station. SSA² listens to up to 8 radios at the same time. A rule
says: "when a radio is between this and that frequency, press this button". You can make as many rules as you like.

## The radios

![The radios SSA2 listens to](img/listener-radios.png)

Each box is one radio. You see every open slice with its frequency, mode and antenna, the slice that transmits
(**TX**), and the rule a slice is in right now. **entering...** means: the quiet time of the rule still runs.

Two switches belong to each radio. Admins and operators may use them:

- **in service**: switch it off when the radio is turned off. SSA² then does not connect to it, and the radio blocks
  nothing. SSA² refuses this while the radio transmits or while SSA² is switching for it.
- **rules automatic**: stops only the rules of this radio, for example while you test something.

With either switch off, a button that a rule pressed and that still waits (for example for the end of a transmission)
is cancelled. What it has already switched is set back.

Why "in service" matters: if a radio **in service** is not connected, SSA² cannot know whether it transmits. To be
safe, it does not switch the devices of its rules by itself. With a rule for all radios, one radio that is turned off
would stop the switching for the others too. So take it out of service.

## Two programs on one radio

With multiFLEX two programs can use one radio at the same time, for example SmartSDR in the shack and AetherSDR on a
laptop. Each has its own slices and its own TX slice, and both may have a slice A.

As soon as SSA² has seen a program on the radio, the box shows the list **Rules follow**:

- **all programs** (the default): each program switches on its own. If one changes the band, SSA² does not switch off what
  the other one uses. If both need the same devices, the one that moved last wins.
- **one program**: only its slices count for the rules. If it is not connected, the rules of this radio do nothing.

SSA² remembers the programs it has seen, by their station name, so you can also choose one that is not running.
The TX safety always looks at the whole radio: nothing is switched while either program transmits.

## What a rule does

![The form of a rule](img/listener-rule-form.png)

- **Band** fills in the range from the IARU Region 1 band plan. Check your own licence. You can also type **From** and
  **To** yourself.
- **Radios**: all radios, or only the ones you tick. Each radio is watched on its own.
- **Listens to**: the slice you transmit on (**TX slice**, right for antennas and amplifiers), or the slices A to H
  you tick. A ticked slice also counts when you only listen on it.
- **RX antenna / TX antenna**: if you fill this in, the rule only fits while the slice uses that antenna of the radio,
  for example ANT1. Empty means any antenna.

When does a rule fire?

- When a slice enters the range and stays there for the **quiet time** of the radio (normally 500 ms). So turning the
  knob across a band switches nothing.
- Once. It fires again after the slice has left all rules and come back.
- Also when the radio connects, or when you switch the rules on, while a slice is in the range.
- When the radio connects while its slices are in different rules, only one rule fires: the one that is already on, else
  the rule of your TX slice.
- If slices are in different rules, the slice you moved **last** wins.
- If two rules fit, the **upper** one in the list wins. The mark **overlaps** shows you such rules.

## ON and OFF button

The **ON button** is pressed when the rule starts to count. The **OFF button** is optional. It is pressed when the same
radio goes on to **another** rule:

1. SSA² presses the OFF button of the old rule and waits until it has finished.
2. Then it presses the ON button of the new rule.

If you have left the range of the new rule by then, SSA² does not press its ON button.

If the OFF button fails, SSA² does not press the ON button. You get a warning, and the log shows it. Leaving the range
without entering another rule does not press the OFF button.

All of this follows the [TX safety](chains.md#never-switch-while-transmitting): nothing is switched while you transmit.
If you change the band several times during a transmission, SSA² goes straight to the last one afterwards.

## Find rules with the filter

![The list of rules with its filter](img/listener-rules.png)

Fill in one or more fields: radio, frequency range, band, slice, button, state or a text. The list then shows only the
rules that fit all of them. The frequency filter shows every rule that touches the range. Your browser remembers the
filter; **Reset filter** shows everything again. The filter never changes a rule.

Admins can do this in the list:

- the tick **On** switches one rule on or off,
- the arrows move a rule up or down (only when sorted by priority),
- **Edit**, **Copy** (the copy goes right below) and **Delete**,
- **New rule**, and **One rule per band ...** to make the rules for all your bands in one step.

**Last fired** shows the last 10 buttons the rules pressed, and how it went.
