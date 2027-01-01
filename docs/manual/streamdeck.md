# StreamDeck

A StreamDeck is a small box with keys, and every key is a little screen. SSA² shows your dashboards and your relay banks
on these keys. You see what is switched on, and one press switches.

[Video: Control SSA² with keys on your desk](video/streamdeck.en.webm)

You do not build the keys yourself. SSA² draws them, always from what it has now: add a button in SSA², and it is on the
StreamDeck a moment later. When somebody switches in a browser, the keys change too.

## Set it up

You need the **Stream Deck software** of Elgato, version 7.1 or newer, on the computer where the StreamDeck is plugged in.

1. On **this** computer open SSA² in the browser and go to the dashboard. Press **StreamDeck ...** (or **Settings >
   StreamDeck > Set up a StreamDeck ...**).
2. Press **Download for the StreamDeck**. You get one file, made for your SSA².
3. Double-click the file. The Elgato software asks twice: once for the plugin, once for the profile. Say yes to both.

The keys appear. The file puts everything into the right folder and already knows the address of your SSA².

![The StreamDeck dialog](img/streamdeck-dialog.png)

- **Start with** is the dashboard the StreamDeck shows first.
- **Address of SSA²** must be the address the computer with the StreamDeck can reach. `127.0.0.1` or `localhost` means
  "this computer". When SSA² runs on another one, use its address in the network, for example
  `http://192.168.1.10:3000`.
  The name of a computer works too, for example `shack-pc:3000`.
- **The StreamDeck is on another computer?** SSA² must allow it: **Settings > Network > Allow access from other computers
  in the LAN**, then restart SSA². The dialog tells you when this is missing.
- You opened SSA² over the Caesar Portal? The StreamDeck cannot go that way. Enter the address SSA² has in your own network.
- Ready profiles are inside for the StreamDeck with 15 keys (every version, also Mk.1 and Scissor Keys), the Mini, the XL,
  the +, the + XL and the Neo.
- **Another model**, for example the Studio, or the StreamDeck app on a phone: there is no ready profile, but the plugin works
  there too. In the Elgato software pull **SSA² key** from the list onto every key SSA² may use, four or more. SSA² fits
  itself to the size. The Pedal has no screens and is not supported.
- Did the address change? Download again and double-click, or click an SSA² key in the Elgato software and type the new
  address there. A new file replaces the old one.

**Try it here** in the dialog shows a StreamDeck on the screen, in the size you choose. It is real: a click on a key
switches your station. So you can see how it looks before you buy one.

## What the keys mean

The first page shows the groups of the dashboard (gold) and then your devices (blue). Press a group to get its
buttons, or a device to get its relays. If the dashboard has only one group, its buttons are there at once.

![The buttons of the group Bands on a StreamDeck](img/streamdeck-keys.png)

| Key | Meaning |
|---|---|
| Dark with a colored frame | Off. Press it to switch. The colors are those of the button. |
| Filled with the color, white tick | Active: the relays are set like this now. |
| Blue frame, round arrow | The chain is running. |
| Orange frame, red TX | The chain waits until nobody transmits. |
| Dashed orange frame, clock | The relay is ordered; the board switches it on later (a pause or delay set there). Press again to take it back. |
| Orange frame, "?" | The chain waits because SSA² cannot see whether you transmit. Confirm it in SSA² in the browser. |
| Green frame, green tick | Just finished. |
| Red frame, "!" | It did not work. The reason is in SSA² under **Runs**. Pressing the key again starts the chain again. |
| Blue device, red TX | This device is transmitting now. |
| Gray, red TX | This relay cannot be switched while its device transmits. |
| Gray and dashed | Cannot be pressed now. A cross means: the device is not connected. |

Press a gray key and it tells you **why**, for example "PA main relay is on".

The keys at the bottom:

- **Home** goes to the first page, **Back** one step back, and the arrows turn the pages.
- **STOP** is the [emergency stop](overview.md#the-emergency-stop). It stops every running chain. It is always
  the last key, on every page, and it says what it did: "stopped" or "nothing was running".
- **Dashboards** chooses another dashboard. It is there when you have more than one.

The small ones (Mini, Neo, +) have no room for a whole row. There, **STOP** is the last key, **Back** the one before it,
and an arrow appears when there is more than one page. After the last page comes the first one again.

## Short texts and icons

A key is small. Short names are easier to read from a distance: "20 m" is better than "20 m Yagi north".

In the [button editor](chains.md#make-and-change-buttons) the line **StreamDeck** has a short text and an icon only for the
StreamDeck. The little picture beside it shows the key. Leave both as they are and SSA² takes the title and chooses an
icon that fits.

![The StreamDeck line in the button editor](img/streamdeck-editor.png)

## Good to know

- **In your own network no login is needed.** Everybody who can use the StreamDeck, and every program in your network,
  can switch. Give guests a separate guest WLAN.
- The same safety rules apply as on the dashboard. A single relay is never switched while its device transmits. When
  SSA² does not know whether the device transmits, it refuses; confirm it in the browser then.
- After a key has changed its meaning, it does not switch for a short moment. A double press on a group does not fire the
  first button inside.
- **SSA² not connected** and it stays so? Check three things: SSA² is running, the address is right (click an SSA² key in
  the Elgato software to see it), and other computers are allowed (**Settings > Network**).
- When SSA² cannot be reached, the StreamDeck says **SSA² not connected** and shows no old state. It comes back by itself.
- You can use some of the keys for other programs: delete the SSA² keys there in the Elgato software. SSA² needs at
  least four.
- The knobs of the + and the + XL and the two touch keys of the Neo are free for other things.
