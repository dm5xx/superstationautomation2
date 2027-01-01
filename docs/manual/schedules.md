# The timetable: buttons by the clock

SSA² can press a button for you: every Wednesday at 18:00, once when the contest starts, 15 minutes before sunset, or
simply "in 30 minutes".

[Video: Press buttons by the clock](video/timetable.en.webm)

It is the same as a click on the button. The [TX safety](chains.md#never-switch-while-transmitting) applies too: when somebody
transmits at that moment, the button waits, but **one minute at most**. After that the time counts as missed.

![The timetable on the dashboard](img/timetable.png)

## In 30 minutes: the countdown

Every button on the dashboard has a small **⏱** in the corner. Click it, choose the minutes, press **Start**. Good for
"switch the amplifier off in 30 minutes, I am going to bed".

The countdown is shown in the card **Timetable** and on the button itself. **Cancel** stops it. A button has one countdown:
a new one takes the place of the old one. Admins and operators can start countdowns.

## Fixed times

Admins press **New entry** in the card **Timetable**:

| When | Example |
|---|---|
| **On days of the week** | Every Wednesday at 18:00 the button for the club evening |
| **Once, on a date** | The contest station on 30 October at 00:00 UTC |
| **At sunrise or sunset** | 15 minutes before sunset to the 80 m antenna |

![A new entry](img/timetable-entry.png)

- **Time zone**: **UTC**, like in your log, or the **local time** of the computer SSA² runs on. Local time follows summer and
  winter time by itself.
- **Your locator** is needed for sunrise and sunset, for example `JO62`. The times are right to about two minutes.
- The switch in front of an entry turns it off and on again. Operators can use it too, for example when the club evening is
  cancelled.

## Good to know

- **A missed time is never made up for.** The button is pressed again only at the next planned time, so nothing switches by
  surprise. A time is missed when SSA² was not running, or when the button could not be pressed within a minute: somebody
  transmitted, or the device was not connected. The timetable and the [log](settings.md#the-log) then say "missed" and why.
  A missed countdown stays in the list until you press **OK**.
- Two entries at the same time for the same device are pressed one after the other.
- The time of the computer counts. Is its clock wrong, the buttons come at the wrong time.
- A chain that fails is set back as always, and you find it under **Runs**.
- The [emergency stop](overview.md#the-emergency-stop) stops what is running now. It does not change the timetable: switch
  an entry off or cancel a countdown there.
- A button in the timetable cannot be deleted. Delete the entry first.
- Nobody is at the station when the clock presses a button. Plan only what is safe without you.
