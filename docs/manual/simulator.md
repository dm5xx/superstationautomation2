# The simulator

The simulator is a pretend station inside SSA². It behaves like real relay boards (DeviceClass3 / qro.cz
controllers) and a real FlexRadio, but it only exists on your computer. Use it to learn SSA², to try a new button
before you use it on the real station, or to show SSA² to a friend.

## Simulated devices

When you add a device under **Settings > Devices > New device**, choose **Simulated board** in the wizard (see
[Wizards and help](wizards.md)). In the plain form (**Use the plain form**, or **Edit** later) the same is the
**Simulated** box:

![A new device that runs in the simulator](img/device-simulated.png)

- SSA² fills in **Host** (`127.0.0.1`, this computer) and a free **Port** by itself. You cannot change them.
- A simulated device can have up to 16 banks.
- Everything else works like a real device: buttons, the bank view, snapshots, PTT.

FlexRadios work the same way under **Flex > New radio** (**Simulated radio**).

If you untick **Simulated** later, the device becomes a real one again and you type in its real address.

## The simulator card

**Settings > Simulator** tells you whether the simulator runs and how many devices and radios it simulates.

![The simulator card in the settings](img/simulator-card.png)

- The simulator starts by itself as soon as one device or radio is simulated, and stops when none is left.
- **Open simulator page** opens the simulator's own page. It only works on the computer that runs SSA².
- **Load demo setup** is only active while the station is completely empty.

## The simulator page

[Video: Practise without real devices](video/simulator.en.webm)

On the simulator page you play the part of the station:

![The simulator page](img/simulator-page.png)

- Every simulated device shows its banks. A green key is a relay that is on.
- **PTT** presses the transmit key of that device; click it again to let go. Try it: while PTT is pressed, SSA²
  holds every switching step for this device in the TX queue and only goes on after you release PTT.
- **online** switches the device off and on, so you can see what SSA² does when a device disappears.
- On the **Flex** tab you can tune the simulated radio: type a new frequency for the TX slice (the one with the dot
  in the **TX** column). Type `7.100000` and the "40 m band" rule of the demo switches the station to 40 m.

Good to know: when you change a simulated device (for example its banks), the simulator restarts and all simulated
relays start again from "off".

## Make it real

When your real hardware is ready, you do not have to build your buttons again. **Make real** swaps a simulated device
or radio for the real one:

![Make a simulated device real: only the address is asked](img/make-real.png)

- Press **Make real** next to a simulated device (**Settings > Devices**) or radio (**Flex** tab).
- Type the address (host and port) of the real controller or FlexRadio and press **Make real**.
- Everything else stays: the transport, banks, TX source, connection watch, and every button, group and Flex rule that
  uses it. The dialog tells you how many buttons and rules use it: check them afterwards, because from now on they
  switch real hardware.

**Settings > Simulator > Take over demo ...** walks through every simulated radio and device, one dialog each.
**Skip** leaves that one simulated, so you can change over one device at a time.
