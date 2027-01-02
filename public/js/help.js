/* Help texts and the "?" help icon (phase 12, user decisions 2026-12-16): every text lives here; a click on the grey
 * icon opens a popover with the text and a "More in the manual" link to the matching chapter in the Help tab (phase 14;
 * from inside a dialog in a new window, so the dialog keeps its input). Also loaded by
 * test/help.test.js (node), which checks that every key used in the UI exists, every text is used and every manual
 * link points at an existing chapter and heading. */
(function factory(root, make) {
  if (typeof module === 'object' && module.exports) module.exports = make();
  else root.Help = make();
}(typeof self !== 'undefined' ? self : this, () => {
  'use strict';

  // key -> {title, text: paragraphs, manual: 'chapter.md#heading-slug' | null, video?: name of a film in docs/manual/video}
  const TEXTS = {
    // ---------- tabs and cards ----------
    overview: {
      title: 'Overview',
      text: ['The picture shows SSA² in the middle and a line to every device and FlexRadio. Green = online, orange = connecting or reached only over HTTP (fallback), grey = offline, red = transmitting. The number on a line is the answer time (latency).',
        'Admins and operators can drag the boxes to a better place; the places are saved for everybody. "Automatic layout" puts every box back on the circle.'],
      manual: 'overview.md#the-overview',
      video: 'overview',
    },
    estop: {
      title: 'Emergency stop',
      text: ['STOP in the header cancels every running and waiting run at once. Each run is rolled back: the relays it switched go back to the state from before. No error chain runs.',
        'FlexRadio frequency rules stay on. STOP needs no confirmation, so it is always one click away.'],
      manual: 'overview.md#the-emergency-stop',
      video: 'emergency-stop',
    },
    runs: {
      title: 'Runs',
      text: ['Every button you press starts a run: its steps are worked off one after the other. Unfold the card to see the last 5 runs with each step, what it waits for (TX, a check) and the result.',
        'If a run must wait because a device is transmitting, it shows "queued" and starts by itself when TX is over. "Clear finished" hides finished runs on this browser only.'],
      manual: 'chains.md#watch-a-run',
      video: 'press-button',
    },
    bankview: {
      title: 'Devices (bank view)',
      text: ['Every device with its banks. A bank is a group of 16 relays; a click on a relay key switches that single relay at once.',
        'While the device transmits (TX) or in its hold time, clicks are refused. If the TX state is unknown, SSA² asks before it switches anything.',
        'A key with a dashed orange frame and "on later" is ordered but not on yet. The board switches it on after the pause or delay set on its web page. Until then a FlexRadio of this device cannot transmit (at most 10 minutes). Click again to take the order back (not while you transmit or a chain uses the device).'],
      manual: 'devices.md#the-bank-view',
      video: 'bank-view',
    },
    snapSave: {
      title: 'Save the current state',
      text: ['A snapshot remembers the current value of every bank of the ticked devices. Later "Load" sets all those banks back to the stored values in one go.',
        'Devices without a live status (offline) cannot be saved: their values are unknown. Use a short name like "contest" or "night".'],
      manual: 'snapshots.md#save',
      video: 'snapshots',
    },
    snapshots: {
      title: 'Snapshots',
      text: ['"Load" first shows what would change (stored value against the current one). Then it switches like a button: TX rules apply, it can wait in the TX queue.',
        '"Test" checks the snapshot without switching. "Load from file" previews a snapshot file and loads it without saving it here.'],
      manual: 'snapshots.md#load-see-what-changes-first',
      video: 'snapshots',
    },
    flex: {
      title: 'FlexRadio',
      text: ['SSA² connects to the radio over the SmartSDR API (TCP port 4992) and sees its TX frequency, mode and whether it transmits.',
        'Rules on the Listener tab fire a button when the frequency enters a range. While SSA² switches, the radio\'s interlock is held at "not ready", so it cannot transmit into a half-switched station.'],
      manual: 'flex.md',
      video: 'flex',
    },
    listener: {
      title: 'Listener: radios',
      text: ['SSA² listens to up to 8 FlexRadios at the same time. Each box shows the open slices of a radio, their frequency and antenna, and the rule a slice is in.',
        'Switch "in service" off for a radio that is turned off: it then blocks no device. "rules automatic" stops only the rules of this radio.'],
      manual: 'listener.md#the-radios',
      video: 'listener',
    },
    'listener.program': {
      title: 'Rules follow',
      text: ['Two programs can operate one FlexRadio at the same time (multiFLEX). With "all programs" each of them switches on its own: where both need the same bank of a device, the one that moved last wins.',
        'Choose one program and the rules listen only to its slices. SSA² remembers every program it has seen, so you can also choose one that is not connected; until it connects, the rules of this radio do nothing.'],
      manual: 'listener.md#two-programs-on-one-radio',
    },
    loggers: {
      title: 'Contest loggers',
      text: ['N1MM Logger+, DXLog.net and OpsLog can send their radio status over the network. SSA² then knows the frequency of radio 1 and radio 2, which one transmits, and whether you run or search.',
        'Switch the listening on with "Port ...". Every station that sends appears under "Stations heard"; add it with one click. When a logger goes quiet, nothing is switched.'],
      manual: 'listener.md#contest-loggers',
      video: 'contest-logger',
    },
    'listener.rules': {
      title: 'Listener: rules',
      text: ['Each rule fires a button when a slice enters its frequency range. There is no limit on the number of rules. The list is also the priority: if two rules fit, the upper one wins.',
        'The filter shows only the rules you look for, e.g. of one radio or one frequency range. It changes nothing in the rules.'],
      manual: 'listener.md#find-rules-with-the-filter',
      video: 'new-rule',
    },
    buttons: {
      title: 'Buttons (chains)',
      text: ['A button is a chain of steps: switch relays, send a FlexRadio command, call a web address, or check something before going on (sub-chain).',
        '"New button" starts the wizard with ready-made templates. "Edit" opens the full editor; "Copy" starts a new button from an existing one.'],
      manual: 'chains.md#make-and-change-buttons',
      video: 'new-button',
    },
    dashboards: {
      title: 'Dashboards',
      text: ['Choose which dashboard you see. Each one has its own groups and buttons. "Copy address" gives you a link that always opens this one, e.g. for a tablet at the second radio.',
        '"Save as new" makes a copy with buttons of its own, which you can change without touching the original. An admin can give every user a start dashboard (Settings, Users).'],
      manual: 'dashboards.md',
      video: 'dashboards',
    },
    assistant: {
      title: 'AI assistant',
      text: ['SSA² writes a text with the rules, your devices and your wish. Paste it into any AI chat, also a free one, and paste the answer back. SSA² checks it and shows what every button would do before anything is saved.',
        'The text holds the names of your devices, buttons and relays. Web and network addresses are hidden from the chat. An AI can be wrong: read the steps and use "test" before you press a new button.'],
      manual: 'dashboards.md#let-an-ai-build-it',
      video: 'ai-assistant',
    },
    groups: {
      title: 'Dashboards and groups',
      text: ['A dashboard is one view with its own groups and buttons. "Save as new" copies all of it, "Save as a file" and "Load from a file" move one dashboard to another SSA².', 'Groups arrange the buttons on the dashboard, e.g. "Bands", "Antennas", "Amplifier". A button can be in one group; a button without a group is shown under "Other".',
        '"starts folded" shows the group closed when the dashboard opens. Deleting a group keeps its buttons.'],
      manual: 'wizards.md#buttons',
      video: 'dashboards',
    },
    devices: {
      title: 'Devices',
      text: ['A device is a relay board with DC3 firmware (WT32-ETH01, qro.cz boards). SSA² talks to it over the network and switches its banks of 16 relays.',
        '"New device" starts the wizard. "Find devices" looks for boards and radios on the local network for about 5 seconds.'],
      manual: 'wizards.md#devices',
      video: 'new-device',
    },
    users: {
      title: 'Users',
      text: ['Admin: may change everything. Operator: may press buttons, switch relays, save and load snapshots, switch Flex rules on and off, use the override and the emergency stop and move the overview boxes, but not change the setup, users, remote access or backups.'],
      manual: 'settings.md#users-and-roles',
      video: 'users',
    },
    remote: {
      title: 'Remote access',
      text: ['SSA² opens a line to a Caesar Portal on the internet. You then reach it in any browser under the name the portal gives it, without port forwarding or VPN.',
        'After the first save, enter the id and the key at the portal. The key is shown only once; "New key" makes another one.'],
      manual: 'remote-control.md#remote-access-over-the-caesar-portal',
      video: 'remote-access',
    },
    schedules: {
      title: 'Timetable',
      text: ['SSA² presses a button by the clock: on days of the week, once on a date, or at sunrise and sunset. It is the same as a click. If somebody transmits then, the button waits for one minute at most.',
        'The switch in front turns an entry off for a while. A missed time is never made up for: it is shown as "missed", and the button is pressed again only at the next planned time.'],
      manual: 'schedules.md',
      video: 'timetable',
    },
    'schedules.countdown': {
      title: 'Press it later',
      text: ['SSA² presses this button once when the minutes are over, for example the amplifier off in 30 minutes. You can cancel it in the card "Timetable".'],
      manual: 'schedules.md#in-30-minutes-the-countdown',
    },
    'schedules.locator': {
      title: 'Your locator',
      text: ['Sunrise and sunset depend on the place. Four or six characters are enough, for example JO62 or JO62qm. It stays in your SSA².'],
      manual: 'schedules.md#fixed-times',
    },
    streamdeck: {
      title: 'StreamDeck',
      text: ['A StreamDeck is a small box with keys that are little screens. SSA² draws the keys: first your groups and devices, then the buttons and relays inside. You download one file and double-click it.',
        'A filled key with a tick is active. A gray, dashed key cannot be pressed now; press it and it tells you why. TX means: somebody transmits. An orange "?" waits for your answer in SSA². STOP is the emergency stop and always the last key.'],
      manual: 'streamdeck.md',
      video: 'streamdeck',
    },
    'editor.deck': {
      title: 'On the StreamDeck',
      text: ['The keys of a StreamDeck are small. A short text here is shown there instead of the title, for example "20 m" instead of "20 m Yagi north". Leave it empty to show the title.',
        'The icon is chosen from the title. You can choose another one, or none.'],
      manual: 'streamdeck.md#short-texts-and-icons',
    },
    execute: {
      title: 'Scripts and other programs',
      text: ['A script or a home automation starts things in SSA² with one web address (GET /execute). In your own network no login is needed, so everybody there can use it.',
        'From outside it works over the portal, with the user and password of the portal.'],
      manual: 'remote-control.md#scripts-and-other-programs',
    },
    webhooks: {
      title: 'Notifications (webhooks)',
      text: ['SSA² sends a short JSON message to a web address when something important happens: a device goes offline or comes back, a run fails, somebody overrides the TX safety, a backup is restored.',
        'Slack, Discord, Mattermost, Home Assistant and Node-RED take the message as it is. "Test" sends a test message.'],
      manual: 'connection-watch.md#messages-webhooks',
    },
    backup: {
      title: 'Backup',
      text: ['A backup is one file with the whole station: devices, radios, buttons, groups, snapshots and users. Keep it somewhere safe.',
        'Restore replaces everything with the content of the file and logs everybody out. The run log is not part of a backup.'],
      manual: 'backup-and-data.md#backups',
      video: 'backup',
    },
    backupsAuto: {
      title: 'Automatic backups',
      text: ['SSA² makes a backup by itself before an update changes the data and before an import, a reset, a restore or a clone. These are kept in the data folder (last 5 before updates, last 10 of the others).'],
      manual: 'backup-and-data.md#automatic-backups',
      video: 'backup',
    },
    transfer: {
      title: 'Export and import',
      text: ['Export saves a part of the station as a file: one chain, all chains, the devices, or the snapshots. Import takes such a file into this station.',
        'When the file names devices that do not exist here, a dialog asks which device here takes their place.'],
      manual: 'backup-and-data.md',
    },
    clone: {
      title: 'Clone',
      text: ['Copies the WHOLE station from or to another SSA² over the network. You need the address of the other SSA² and the name and password of an admin there; they are not stored.',
        'You see a preview first; the station that receives is backed up before it is replaced. Network settings are not copied.'],
      manual: 'backup-and-data.md#cloning-a-whole-station',
    },
    reset: {
      title: 'Reset',
      text: ['Empties a part of the station (all chains, devices + network, or everything). A backup is always made first, so a reset can be undone with a restore.'],
      manual: 'backup-and-data.md#reset',
      video: 'backup',
    },
    audit: {
      title: 'Audit log',
      text: ['Who changed what and when: setup changes, users, remote access, imports, restores, resets. One list per month, kept for 12 months. Values such as addresses are not written here.'],
      manual: 'backup-and-data.md#audit-log-who-changed-what',
    },
    network: {
      title: 'Network',
      text: ['"Allow access from the LAN" lets other computers, tablets and phones in your network open SSA². Without it only this computer can.',
        'The port is part of the address (http://computer:3000). Changes apply after SSA² is restarted.'],
      manual: 'settings.md#network',
    },
    restart: {
      title: 'Restart',
      text: ['Ends SSA² and starts it again, for example after a change of the network settings. It takes about 10 seconds; the relays stay as they are and everybody logs in again.',
        'SSA² refuses while a chain runs or a device transmits.'],
      manual: 'settings.md#restart',
    },
    simulator: {
      title: 'Simulator',
      text: ['The built-in simulator plays relay boards and a FlexRadio on this computer, so you can try everything without real hardware. Simulated items carry the SIM tag.',
        'When the real hardware arrives, "Make real" (or "Take over demo") changes only the address; buttons, groups and rules stay.'],
      manual: 'simulator.md#simulated-devices',
      video: 'simulator',
    },
    update: {
      title: 'Update',
      text: ['SSA² looks once a day whether a newer version is published and shows it in the header. On a Linux server an admin installs it here with one click. An update never replaces your configuration; before it changes the data, a backup is made automatically.'],
      manual: 'settings.md#updates',
    },
    log: {
      title: 'Log',
      text: ['Everything SSA² did, per day: runs with every step, waits for TX, warnings, overrides, rollbacks, snapshots and outages. The last 10 days are kept.'],
      manual: 'settings.md#the-log',
      video: 'log',
    },

    // ---------- device form ----------
    'device.simulated': {
      title: 'Simulated',
      text: ['The device runs inside the built-in simulator on this computer instead of being real hardware. Good for learning and testing chains. You can make it real later without changing your buttons.'],
      manual: 'simulator.md#simulated-devices',
      video: 'simulator',
    },
    'device.host': {
      title: 'Host and port',
      text: ['The network address of the board: an IP address such as 192.168.1.50 or a name such as relay1.local. The API port of DC3 and qro.cz boards is 59.',
        '"Test connection" in the wizard asks the board for its status and also reads how many banks it has.'],
      manual: 'wizards.md#devices',
      video: 'new-device',
    },
    'device.agPort': {
      title: 'Port of the Antenna Genius',
      text: ['The Antenna Genius has two ports for two radios: A and B. In SSA² each port is a device of its own. Add it twice to use both.',
        'Pin 1 is antenna 1, pin 2 is antenna 2 and so on. One antenna at a time: a new one puts the old one off.'],
      manual: 'antenna-genius.md',
      video: 'antenna-genius',
    },
    'device.agTx': {
      title: 'TX source of an Antenna Genius',
      text: ['"PTT of the Antenna Genius": while its port shows TX, SSA² does not switch the antenna. This works only when the PTT line of your radio, or a FlexRadio, is connected to the Antenna Genius.',
        'Without that it never shows TX, and SSA² cannot protect you there.'],
      manual: 'antenna-genius.md#never-switch-while-transmitting',
    },
    'device.transport': {
      title: 'Transport',
      text: ['WebSocket: the board tells SSA² at once when a relay or the PTT changes. Best choice for DC3 firmware.',
        'HTTP: SSA² asks the board again and again. Use it only when WebSocket does not work in your network. With WebSocket, commands go over HTTP by themselves while the WebSocket is down (HTTP fallback).'],
      manual: 'connection-watch.md',
    },
    'device.banks': {
      title: 'Banks',
      text: ['How many banks of 16 relays the board has (1 to 64). A bank is switched as one 16-bit number; bank 0 is the first. The wizard reads the number from the board when you test the connection.'],
      manual: 'devices.md#what-is-a-device',
    },
    'device.txSource': {
      title: 'TX source',
      text: ['"PTT of the device": the board has the PTT line of the transceiver wired. While it shows TX, nothing on this board is switched; commands wait in the TX queue. This protects relays from hot switching.',
        '"none": no PTT wired. A FlexRadio becomes TX source by itself when one of its rules switches this device.'],
      manual: 'chains.md#never-switch-while-transmitting',
      video: 'tx-safety',
    },
    'device.hold': {
      title: 'TX hold',
      text: ['After TX ends, switching still waits this many milliseconds, e.g. 500 ms for a slow amplifier relay. 0 = switch as soon as TX ends.'],
      manual: 'chains.md#never-switch-while-transmitting',
      video: 'tx-safety',
    },
    'device.heartbeat': {
      title: 'Heartbeat',
      text: ['SSA² asks the device for its status every heartbeat (default 5 s). After "Misses until lost" missed answers in a row the WebSocket counts as lost and commands go over HTTP. The device counts as offline only when HTTP does not answer either.'],
      manual: 'connection-watch.md',
      video: 'device-offline',
    },
    'device.offlineChain': {
      title: 'Offline and online chain',
      text: ['Optional. The offline chain is a button that runs once per outage when the device has been offline for the given time, e.g. to put other devices into a safe state. It must not switch this device.',
        'The online chain runs when the device comes back, but only if the offline chain ran.'],
      manual: 'connection-watch.md#offline-chain-and-online-chain',
      video: 'device-offline',
    },

    // ---------- FlexRadio form ----------
    'flex.host': {
      title: 'Radio address',
      text: ['IP address or name of the FLEX-6000/8000 radio. The SmartSDR API port is 4992 (TCP); you rarely need to change it. "Find devices" finds radios in the local network.'],
      manual: 'wizards.md#flexradio',
    },
    'flex.settle': {
      title: 'Settle time',
      text: ['While SSA² switches relays for this radio, its interlock is set to "not ready" so the radio cannot transmit. After the last switching command it stays "not ready" for the settle time (default 200 ms) so the relays can settle.'],
      manual: 'flex.md#the-interlock-no-tx-while-switching',
      video: 'flex',
    },
    'flex.quiet': {
      title: 'Rule quiet time',
      text: ['A frequency rule fires only when the frequency has stayed inside its range for this long (default 500 ms). This avoids switching while you turn the VFO knob across a band.'],
      manual: 'listener.md#what-a-rule-does',
      video: 'listener',
    },
    // ---------- listener rules ----------
    'listener.rule': {
      title: 'Frequency rule',
      text: ['When a slice of the radio enters the range From-To (MHz, "To" included) and stays there for the quiet time, the chosen button fires. Pick a band to fill in the range of the IARU Region 1 band plan; check your own licence.',
        'If ranges overlap, the first rule in the list wins.'],
      manual: 'listener.md#what-a-rule-does',
      video: 'new-rule',
    },
    'listener.source': {
      title: 'Source of the rule',
      text: ['A rule listens either to your FlexRadios or to your contest loggers. If a radio is in both, use only one of them for the same devices: otherwise both switch.'],
      manual: 'listener.md#rules-for-loggers',
      video: 'contest-logger',
    },
    'logger.port': {
      title: 'Port for contest loggers',
      text: ['The loggers send to UDP port 12060. In N1MM: Config > Config Ports > Broadcast Data, Radio. In DXLog: Options > Network configuration. In OpsLog: Settings > Connections, "N1MM RadioInfo".',
        'If another program on this computer uses the port too, let the logger send to the broadcast address of your network (for example 192.168.1.255:12060), so that both get the data.'],
      manual: 'listener.md#contest-loggers',
      video: 'contest-logger',
    },
    'logger.station': {
      title: 'Station',
      text: ['The station name the logger sends: the computer name in N1MM, the station in DXLog, usually your call in OpsLog. Upper and lower case count. A logger that sends no name is called "ip" and its address, for example "ip 192.168.1.5".'],
      manual: 'listener.md#contest-loggers',
      video: 'contest-logger',
    },
    'logger.channel': {
      title: 'Which radio of the logger',
      text: ['"The radio you transmit on" follows the logger when it changes between radio 1 and radio 2. This is right for an amplifier that both radios share.',
        'Choose radio 1 or radio 2 if each has its own antennas and filters. They switch on their own: a band change of radio 2 does not touch what radio 1 has switched.',
        'DXLog with two radios normally reports the radio you type on, not the one that transmits. Switch on its option to report the transmit focus radio.'],
      manual: 'listener.md#rules-for-loggers',
    },
    'logger.run': {
      title: 'Run or S&P',
      text: ['Optional: the rule only fits while the logger reports Run (you call CQ) or S&P (you search). With DXLog you can also ask for the role of the station: R, M, R1, R2 or R+.'],
      manual: 'listener.md#rules-for-loggers',
    },
    'listener.slices': {
      title: 'Which slice',
      text: ['"The TX slice" follows the slice you transmit on, whichever letter it has. This is right for antennas and amplifiers.',
        'With chosen slices the rule also follows a slice you only listen on, e.g. to switch a receive antenna. If several slices are in different rules, the one you moved last wins.'],
      manual: 'listener.md#what-a-rule-does',
    },
    'listener.antenna': {
      title: 'Antenna',
      text: ['Optional: the rule only fits while the slice uses this antenna of the radio, e.g. ANT1. Empty means any antenna. The list offers the names your radios report right now.'],
      manual: 'listener.md#what-a-rule-does',
    },
    'listener.off': {
      title: 'OFF button',
      text: ['Optional: this button runs before another rule of the same radio switches on. SSA² waits until it has finished. If it fails, the new rule is not switched on and you get a warning.',
        'Leaving the range without entering another rule does not run it.'],
      manual: 'listener.md#on-and-off-button',
    },

    // ---------- button editor ----------
    'editor.steps': {
      title: 'Steps',
      text: ['The steps run strictly one after the other. Each step can wait a delay AFTER it, e.g. 100 ms between two relay commands.',
        'If a step fails (device offline, relay did not switch, check not met), the run stops, the relays it switched go back, and the error chain runs.'],
      manual: 'chains.md#make-and-change-buttons',
      video: 'edit-button',
    },
    'editor.onlyIf': {
      title: 'Only if',
      text: ['The step runs only if these relays (of this or another device) are on or off at that moment. Otherwise it is skipped and the run goes on.',
        'Example: switch the antennas of amplifier 2 off only if this radio is connected to amplifier 2.'],
      manual: 'chains.md#two-stations-without-taking-each-others-band',
    },
    'editor.glow': {
      title: 'Button glow',
      text: ['A dashboard button glows while the relays are set the way its steps leave them. "Does not count": this step still switches its relay, but the button glows no matter how that relay is set.',
        'Example: a PTT relay that is wired but not in use.'],
      manual: 'chains.md#make-and-change-buttons',
      video: 'press-button',
    },
    'editor.errorChain': {
      title: 'Error chain',
      text: ['Optional steps that run after a failed step, e.g. switch the amplifier off. They are not rolled back. A run you cancel yourself does not run the error chain.'],
      manual: 'chains.md#when-something-goes-wrong',
      video: 'when-it-fails',
    },
    'editor.sub': {
      title: 'Sub-chain (checks)',
      text: ['A sub-chain is a list of checks: the chain goes on only when every check is met, e.g. "antenna relay is on" or "amplifier answers ready". "Add check (guided)" offers ready-made checks.'],
      manual: 'wizards.md#checks',
      video: 'edit-button',
    },
    'check.mode': {
      title: 'Once or repeat',
      text: ['Once: the condition is checked one time; if it is not met, the run fails.',
        'Repeat: the condition is checked every interval until it is met or the timeout is reached, e.g. "wait up to 30 s until the amplifier is warm".'],
      manual: 'wizards.md#checks',
    },
    'check.options': {
      title: 'Fire and forget, skip in test',
      text: ['Fire and forget: the address is called and the chain goes on without waiting for the answer (only HTTP, no conditions). Good for notices.',
        'Skip in test: the check is not done in a dry run, e.g. because it would wake up a device.'],
      manual: 'wizards.md#checks',
    },
    'check.conditions': {
      title: 'Conditions',
      text: ['All conditions must be met (AND). HTTP: status code, a value in the JSON answer (path like state or $.amp.temp) or the text. DC3: a relay or the bank value. FlexRadio: TX frequency range, mode, or not transmitting. Ping: a computer answers or does not answer, e.g. "wait until it is off" before its mains are switched off.'],
      manual: 'wizards.md#checks',
    },

    // ---------- wizards ----------
    'wizard.chain': {
      title: 'Chain templates',
      text: ['Templates write the steps for you from a few answers. The result is a normal button: open it with "Edit" afterwards to change anything.',
        'Band switch: relays of one or more devices for a band, optionally tune the radio. Antenna select: one relay of a bank on, the others off. Amp on / off: two buttons with a safe order. All off: every relay of the chosen devices off.'],
      manual: 'wizards.md#buttons',
      video: 'new-button',
    },
    'wizard.pins': {
      title: 'Relays of a bank',
      text: ['Tick the relays that shall be ON for this band; every relay you do not tick is switched OFF. Relay numbers start at 0 like on the bank view.'],
      manual: 'wizards.md#buttons',
      video: 'new-button',
    },
    'wizard.check': {
      title: 'Check templates',
      text: ['Pick what the chain should wait for. "Wait up to" 0 checks once; a longer time checks every half second until the condition is met or the time is up.'],
      manual: 'wizards.md#checks',
      video: 'edit-button',
    },
    'wizard.firstStart': {
      title: 'How to start',
      text: ['Demo setup: simulated devices, a simulated FlexRadio and some buttons, to try things out at once. Guided setup: the wizards walk you through network, your first device, a radio and a first button. Start empty: you set up everything yourself.'],
      manual: 'getting-started.md#2-demo-setup-or-empty-start',
      video: 'first-start',
    },
  };

  /** Popover element (one, reused); lives inside the open modal dialog so it is not inert. */
  let pop = null;
  let owner = null;

  function close() {
    if (pop && pop.matches(':popover-open')) pop.hidePopover();
  }

  function show(btn, key) {
    const h = TEXTS[key];
    if (!h) return;
    if (owner === btn && pop && pop.matches(':popover-open')) { close(); return; }
    if (!pop) {
      pop = document.createElement('div');
      pop.className = 'hpop';
      pop.id = 'helpPop';
      pop.setAttribute('popover', 'auto');
      pop.addEventListener('toggle', (e) => {
        if (e.newState === 'closed') { if (owner) owner.classList.remove('open'); owner = null; }
      });
    }
    close();
    (btn.closest('dialog[open]') || document.body).append(pop);
    const kids = [Object.assign(document.createElement('b'), { textContent: h.title })];
    for (const p of h.text) kids.push(Object.assign(document.createElement('p'), { textContent: p }));
    if (h.manual) {
      const a = Object.assign(document.createElement('a'), {
        href: ManualLinks.resolve(h.manual, 'README.md').href, className: 'hman', textContent: 'More in the manual',
      });
      const links = [a];
      if (h.video) {
        links.unshift(Object.assign(document.createElement('a'), {
          href: ManualLinks.videoHash(h.video), className: 'hvid', textContent: '▶ Watch the video',
        }));
      }
      for (const x of links) {
        if (btn.closest('dialog[open]')) Object.assign(x, { target: '_blank', rel: 'noopener' });
        else x.addEventListener('click', () => close());
      }
      const row = Object.assign(document.createElement('div'), { className: 'hlinks' });
      row.append(...links);
      kids.push(row);
    }
    pop.replaceChildren(...kids);
    pop.dataset.help = key;
    owner = btn;
    btn.classList.add('open');
    pop.showPopover();
    // place it below the icon, kept inside the window (CSSOM: the CSP forbids style attributes)
    const r = btn.getBoundingClientRect();
    const w = pop.offsetWidth;
    const hgt = pop.offsetHeight;
    const left = Math.max(8, Math.min(r.left - 12, innerWidth - w - 8));
    const top = r.bottom + 6 + hgt > innerHeight - 8 ? Math.max(8, r.top - hgt - 6) : r.bottom + 6;
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  }

  /** The "?" icon for `key` (a button, so it works with the keyboard too). */
  function icon(key) {
    if (!TEXTS[key]) throw new Error(`help text ${key} missing`);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'hlp';
    b.dataset.help = key;
    b.title = `Help: ${TEXTS[key].title}`;
    b.setAttribute('aria-label', `Help: ${TEXTS[key].title}`);
    b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); show(b, key); });
    return b;
  }

  /** Puts an icon into every element with data-help-at="key" (static page parts). */
  function decorate(root) {
    for (const n of root.querySelectorAll('[data-help-at]')) {
      if (n.querySelector(':scope > .hlp')) continue;
      const first = n.firstChild; // right after the heading text, before buttons in the heading
      n.insertBefore(icon(n.dataset.helpAt), first && first.nodeType === 3 ? first.nextSibling : first);
    }
  }

  return { TEXTS, icon, decorate, close };
}));
