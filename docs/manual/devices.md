# Devices and the bank view

## What is a device?

A **device** is a relay board in your station: a WT32-ETH01 board with DeviceClass3 firmware or a qro.cz
controller. SSA² talks to it over your network. A port of an [Antenna Genius](antenna-genius.md) is a device too.

You have no board yet? You get one from [DM5XX at cost price](https://remoteswitch.hamradioland.de/en/contact.html), or you use a controller from [qro.cz](https://www.qro.cz).

The relays of a board are grouped in **banks**. One bank has 16 relays, numbered **0 to 15**. A board can have up
to 64 banks; the first bank is bank 0.

A bank also has a **value**: a single number that tells which relays are on. Every relay that is on adds its own
number: relay 0 adds 1, relay 1 adds 2, relay 2 adds 4, relay 3 adds 8, and so on (each one doubles). So the value 5
means "relay 0 and relay 2 are on" (1 + 4). You rarely need this; SSA² shows the relays for you.

## Add or change a device

Admins add devices under **Settings > Devices**:

- **New device** starts a wizard that tests the connection and reads the number of banks, see
  [Wizards: devices](wizards.md#devices).
- **Find devices** searches your network for boards and radios for about 5 seconds.
- **Edit** opens the form of a device:

![The form of a device](img/device-form.png)

- **Host** and **Port**: the address of the board. DeviceClass3 and qro.cz boards use port **59**.
- **Transport**: **WebSocket** is best; the board tells SSA² at once when something changes. **HTTP** only when
  WebSocket does not work in your network.
- **Banks**: how many banks the board has.
- **TX source**: **PTT of the device** when the PTT line of your transceiver is wired to this board. Then SSA² never
  switches it while you transmit ([TX safety](chains.md#never-switch-while-transmitting)).
- **TX hold**: how long SSA² still waits after TX ends, for example 500 ms for a slow amplifier relay.
- **Heartbeat**, **offline chain** and **online chain**: see [When a device goes offline](connection-watch.md).
- **Simulated**: the board runs in the built-in [simulator](simulator.md).

## The bank view

[Video: Switch a single relay by hand](video/bank-view.en.webm)

The **Devices** tab shows every device with its banks. Here you can switch single relays by hand:

![A device with its banks and relay keys](img/bank-view.png)

- The top line shows the name, the connection state (with the answer time), the TX state and the address.
- Each bank shows its name and its value. Click the bank line to fold or unfold it.
- Each key is one relay with its number and name. A **green** key is **on**. One click switches that one relay at
  once.

### Relays that the board switches on later

A board can hold a relay back: a **pause** between two antennas (up to 0.1 seconds) or a **delay** (up to 10 minutes), set in
the web page of the board (firmware with API 1.2). SSA² shows such a relay with a dashed orange frame and "on later" until it is really on. A virtual button or BCD code is
shown the same way while one of its relays waits.

![Relay 1 is ordered: dashed orange frame and "on later"](img/bank-later.png)

[Video: A relay that goes on later](video/relay-later.en.webm)

- A click in the bank view only gives the order. Click again to take it back (not while you transmit or while a chain uses
  the device).
- If a FlexRadio belongs to the device, it cannot transmit until the relay is on, at most 10 minutes. When you take the
  order back, it is free at once.
- Conditions: a relay that waits counts neither as on nor as off.
- A chain waits until the relay is on, as long as the board says that it is coming. So the next step, for example the
  amplifier, never comes before the antenna. STOP ends the wait and rolls the chain back.
- If the board drops the relay meanwhile, for example because of its emergency stop, the step fails and says so.

### Virtual buttons and BCD groups

A board with DeviceClass3 firmware 1.1 or newer (API 1.1) can have two more kinds of keys. You set them up in the web
page of the board; SSA² shows them with their names, in sections above the relays:

![A bank with virtual buttons, a BCD group and relays](img/bank-keys.png)

- A **virtual button** switches several relays of the bank with one click: all of them or none. A relay that two virtual
  buttons need stays on until both are off. While a virtual button is on, its relays cannot be switched off one by one;
  SSA² then says which virtual button is on.
- A **BCD group** is four relays that together show a number, for example for an antenna switch with BCD inputs. Click a
  code to set it; the new code replaces the old one. The four relays have no keys of their own.

The bank view follows the same safety rules as the buttons, but it never waits:

- While the device transmits or is in its TX hold time, the click is **refused**. Try again after TX.
- If the TX state is **unknown**, SSA² asks you first.
- If a running button is switching this device right now, the click is refused ("chain ... running").
- A device that is offline cannot be switched.

Every click is written to the [log](settings.md#the-log).
