# The Listener: rules by frequency

The **Listener** tab lets your FlexRadios and your contest loggers switch the station. SSA² listens to up to 8 radios
and 8 loggers at the same time. A rule says: "when a radio is between this and that frequency, press this button". You can make as many rules as you like.

## The radios

[Video: The station follows your radio](video/listener.en.webm)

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
  the other one uses. If both need the same bank of a device, the one that moved last wins.
- **one program**: only its slices count for the rules. If it is not connected, the rules of this radio do nothing.

SSA² remembers the programs it has seen, by their station name, so you can also choose one that is not running.
The TX safety always looks at the whole radio: nothing is switched while either program transmits.

## Contest loggers

[Video: Your logging program can switch too](video/contest-logger.en.webm)

![A contest logger, and a station that is not added yet](img/listener-loggers.png)

You have no FlexRadio, or you want to switch by what your logger knows? **N1MM Logger+**, **DXLog.net** and **OpsLog** can
send their radio status over the network: the frequency of radio 1 and radio 2, which one transmits, and whether you
run or search.

1. In SSA², click **Port ...**, tick **Listen** and save. The port is 12060. If Windows asks, allow SSA² in your private
   network.
2. In the logger, enter the IP address of the SSA² computer and the port, for example `192.168.1.20:12060`:
   - N1MM: *Config > Config Ports > Broadcast Data*, the line **Radio**
   - DXLog: *Options > Network configuration*, the radio broadcast
   - OpsLog: *Settings > Connections*, a new outbound line **N1MM RadioInfo**
3. The logger appears under **Stations heard**. Click **Add**. OpsLog only sends when you change the frequency or the
   mode, so turn the knob once.

Does another program on the SSA² computer use port 12060 too? Then let the logger send to the broadcast address of your
network, for example `192.168.1.255:12060`, so that both programs get the data.

Good to know:

- SSA² knows a logger by the **station** name it sends. In N1MM this is the name of the computer.
- If two computers send the same name, SSA² listens to the first one and marks the other: **name used twice**.
- When a logger goes quiet, nothing is switched. The box shows when it was heard last.
- **rules automatic** stops only the rules of this logger. Operators may use it too.
- Win-Test sends its data in another way, and HAM OFFICE has no known way to send the frequency over the network. SSA²
  cannot listen to them.

**New logger** listens to the network and offers every logger it hears in the list **Heard in the network**. Pick one and SSA²
fills in the station. Nothing in the list? Then the logger does not send its radio status to this computer yet: switch it on in
the logger, for example in DXLog under Options > Network configuration, with the address of the SSA² computer and port 12060.
If listening is switched off, saving a new logger switches it on, for the loggers you already have too. The form names them.

## Rules for loggers

![The form of a rule for a logger](img/listener-logger-rule.png)

Choose **Source: Contest logger** in the form of a rule. **Band**, **From** and **To** and the buttons work as for a
FlexRadio (see below). The rest is different:

- **Loggers**: all loggers, or only the ones you tick.
- **Listens to**: **the radio you transmit on** follows the logger when it goes from radio 1 to radio 2. This is right for
  an amplifier that both radios share. Choose **radio 1** or **radio 2** if each has its own antennas and filters. They
  switch on their own: a band change of radio 2 does not press the OFF button of radio 1. Both may use the same relay
  board; if they use the same **bank** of it, the radio that moved last wins.
  A bank that a button only *checks* (a condition in its chain) does not count: another radio may switch it meanwhile.
  Rules that need the same bank run in the order the radios were moved. If the first one has to wait (end of a
  transmission, controller offline), the next one waits too.
  **DXLog with two radios:** DXLog normally reports the radio you type on, not the one that transmits. Switch on the option
  in DXLog that reports the transmit focus radio, or choose radio 1 and radio 2 instead.
- **Run or S&P**: the rule only counts while you run (call CQ), or while you search.
- **Role (DXLog)**: the rule only counts for this kind of station: R, M, R1, R2 or R+.
- **Antenna number**: the antenna the logger has chosen, 0 to 63.

An empty field means: any. If the logger does not send a value that the rule asks for, the rule does not count.

**Be careful with transmitting.** A logger does not tell reliably whether you transmit: it knows nothing about your
microphone or your paddle. So SSA² protects only devices with a PTT input (see [Devices](devices.md)) and devices that a
FlexRadio in service switches too. A rule that switches other devices gets the mark **no TX protection**. It works, but
it may switch while you transmit.

Is the same radio connected as a FlexRadio **and** in the logger? Then use only one of them for the same devices.

## What a rule does

[Video: Make a switching rule of your own](video/new-rule.en.webm)

![The form of a rule](img/listener-rule-form.png)

- **Band** fills in the range from the IARU Region 1 band plan. Check your own licence. You can also type **From** and
  **To** yourself.
- **Source**: FlexRadio or contest logger. You only see it if you have both.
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

For a logger it is the same: each of its radios counts like a slice, and every logger has its own quiet time.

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

Fill in one or more fields: radio or logger, frequency range, band, slice, button, state or a text. The list then shows only the
rules that fit all of them. The frequency filter shows every rule that touches the range. Your browser remembers the
filter; **Reset filter** shows everything again. The filter never changes a rule.

Admins can do this in the list:

- the tick **On** switches one rule on or off,
- the arrows move a rule up or down (only when sorted by priority),
- **Edit**, **Copy** (the copy goes right below) and **Delete**,
- **New rule**, and **One rule per band ...** to make the rules for all your bands in one step.

**Last fired** shows the last 10 buttons the rules pressed, and how it went.
