# Settings, users and the log

## The Settings tab

Only admins see the **Settings** tab. It holds everything that sets up your station, one card each:

| Card | What it does | Read more |
| --- | --- | --- |
| Buttons, Groups | make and arrange the buttons | [Buttons and chains](chains.md) |
| Devices | relay boards | [Devices and the bank view](devices.md) |
| Users | who may log in and what they may do | below |
| Remote access | SSA² from anywhere over the Caesar Portal | [Remote control](remote-control.md#remote-access-over-the-caesar-portal) |
| StreamDeck | Your dashboards on the keys of a StreamDeck | [StreamDeck](streamdeck.md) |
| Scripts and other programs | Addresses for other programs | [Remote control](remote-control.md#scripts-and-other-programs) |
| Notifications | messages to Slack, Discord, Home Assistant | [When a device goes offline](connection-watch.md) |
| Backup, Export and import, Clone, Reset, Audit log | keep and move your data | [Backups](backup-and-data.md) |
| Network | access from other computers | below |
| Simulator | test without hardware | [The simulator](simulator.md) |
| Update | new versions | below |

The cards are folded at first: click a heading to open or close a card. Your browser remembers which cards you opened.

Every change is saved at once; there is no extra "save all" button.

## Users and roles

[Video: Who may do what in SSA²](video/users.en.webm)

![The list of users](img/users-card.png)

There are two **roles**:

- **Admin** may do everything.
- **Operator** may run the station: press buttons, switch relays, save and load snapshots, switch the Flex rules and
  the entries of the timetable on and off, start countdowns, answer the TX question, use the emergency stop and move the boxes of the overview. An operator cannot
  change the setup, users, remote access or backups.

To add a user, type a name and a password (at least 8 characters), pick the role and click **Create**. In the list
you can change the role, set a new **Password** or **Delete** the user. There is always at least one admin.

Everybody can change their own password: click your name at the top right.

After 5 wrong passwords in 15 minutes SSA² waits one minute before it accepts the next try, for that user name and
for that computer. A correct login of another user does not lift this.

You stay logged in as long as you use SSA²: every click, every key and every press on a StreamDeck counts. A page that
is only open, for example a dashboard on a screen in the shack, does not count. 14 days after the last use the login
appears again. A restart of SSA² also logs everybody out.

## Network

![The network card](img/network-card.png)

- **Allow access from other computers in the LAN**: without it, SSA² only works on the computer it runs on. Switch it
  on to use SSA² from a tablet, a phone or a StreamDeck in your network.
- **Port**: part of the address, for example `http://shack-pc:3000`.

Click **Save**. Both changes apply after SSA² is restarted ([Restart](#restart)). The line below shows what is in use right now. If SSA²
was started with a fixed address or port (Docker, or the settings `SSA_HOST` / `PORT`), it says "Set by the
environment": change it there.

## Restart

![The restart card](img/restart-card.png)

An admin clicks **Restart SSA² ...** and confirms. SSA² is away for about 10 seconds. The relays stay as they are. When
the login appears, log in again.

- SSA² refuses while a chain runs or a device transmits. Wait until it has ended and click again.
- If you changed the port, SSA² has a new address afterwards. The question before the restart shows it.
- No button? Then SSA² was started by hand (`npm start`) or by an older Docker setup, and nothing would start it again.
  Stop it and start it on its computer. Docker: use the new `compose.yml`.

## Updates

SSA² looks once a day whether a newer version exists and shows it in the header. You can switch the daily check off in
the **Update** card; **Check now** looks at once. How the new version gets installed:

- **Windows app**: it downloads the new version by itself and asks before it restarts.
- **Linux server**: an admin clicks **Install ...** in the **Update** card. SSA² checks that the package is genuine,
  restarts and is back after about 10 seconds; then log in again. SSA² refuses while a chain runs or a device
  transmits. If the new version does not start, the old one comes back by itself.
- **Docker**: the card shows the command that updates SSA².

**Your configuration stays.** An update never contains or replaces your settings, buttons, devices, users or snapshots.
When a new version knows additional settings, SSA² adds them to your data with their default values. It makes a backup
first ([automatic backups](backup-and-data.md#automatic-backups)).

## The log

[Video: Read the diary of SSA²](video/log.en.webm)

The **Log** tab shows what SSA² did, one day at a time. The last 10 days are kept.

![The log of one day](img/log-tab.png)

- **Time**, the **Button** (or "Bank view", a snapshot, a rule), the **User** and the **Event**.
- **Details** tells more: the step, the device and bank, how long it took, why it stopped.
- **Red** lines are errors (a run stopped, a device went offline). **Orange** lines are warnings: a run waited for
  TX, somebody answered the TX question, a rollback, the HTTP fallback.

Pick another day at the top. The log is not part of a backup.
