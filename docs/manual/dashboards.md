# Your own dashboards

A dashboard is one view with groups and buttons. You can have as many as you like: a big one with everything, a small one
for a contest, one for the tablet at the second radio. Every dashboard has its **own** buttons, so you can change one
without breaking another.

## Choose a dashboard

![The bar above the dashboard](img/dashboard-bar.png)

Pick a dashboard in the list above the buttons. The address in your browser changes with it. **Copy address** gives you that
address, for example `http://192.168.1.20:3000/#dashboard/contest`. Use it as a bookmark, or on a tablet that should always
show this dashboard. You still have to log in. An address that starts with `http://127.0.0.1` or `http://localhost` works on
this computer only.

If the address names a dashboard that does not exist any more, SSA² tells you and shows your start dashboard, or the first one.

## Make a new one from a big one

[Video: A page with only your buttons](video/dashboards.en.webm)

1. Open the big dashboard and press **Save as new ...**.
2. Give it a name, for example "Contest".
3. Go to Settings, "Dashboards and groups", choose "Contest" and delete, move or rename what you do not need. Change the
   chains with "Edit" in the button list.

![Dashboards and groups in the Settings](img/dashboard-settings.png)

Good to know:

- The copy has **its own buttons** with the same titles. If you correct a chain in one dashboard, the other one keeps the old
  chain. Correct it there too if you need it.
- Rules and device chains (offline, online) keep pressing the buttons of the original.
- Scripts (`/execute`): the title of a button presses the original. To press the copy, use its id from the button list.
- Both buttons can glow at the same time: they show the state of the same relays.
- Buttons without a group are shown on the first dashboard under "Other".

**Delete ...** asks what should happen to the buttons. The first dashboard also counts the buttons under "Other". Buttons that a rule or a device uses cannot be deleted; you can keep
them without a group. The last dashboard always stays.

## Save and load

**Save as a file** stores one dashboard with its buttons and the rules that press them. **Load from a file ...** brings it
back, here or in another SSA². If the name exists already, you choose: add it as a copy, or replace yours. Before anything
changes, SSA² saves a backup and shows you in plain words what every button does, with the names of your relays.

If you replace a dashboard, read **Because you replace yours**: which buttons are deleted, and which ones get other steps although
a rule or a device chain presses them **automatically**. Such a button switches with its new steps the next time, without
anybody pressing it. Switch the rule off first if you want to try it out.

Rules from a file always arrive **switched off**. Look at them on the [Listener tab](listener.md) and switch them on yourself.

## A start dashboard for every user

In Settings, "Users", an admin chooses the **Start dashboard** of a user. It opens after the login. An address that names
another dashboard wins. The user can still choose the other dashboards: this is a comfort, not a lock.

## Let an AI build it

[Video: An AI builds buttons for you](video/ai-assistant.en.webm)

You can let an AI chat build or change a dashboard, with its buttons and rules. SSA² does not talk to the AI itself: you copy
a text into the chat of your choice, and copy the answer back. Any chat works, also a free one, and SSA² needs no key.

![The AI assistant](img/ai-assistant.png)

1. In Settings, open **AI assistant**. Choose the task: a new dashboard, a new one with an existing one as an example, or a
   change.
2. Write your wish, in any language.
3. Write the **rules of your station**. They are saved and go into every request. This is the most important part: the AI only
   knows what you tell it. For example:
   - Never connect both amplifiers to the same antenna.
   - Switch the amplifier off and wait 500 ms before the antenna changes.
   - Which devices must not switch while you transmit. SSA² tells the AI for every device whether it knows when you transmit
     (PTT input, or a FlexRadio with a rule). For the others nothing holds a relay back.
4. Press **Make the text**, copy it and paste it into the chat. If the chat asks a question, answer it there.
5. Copy the answer back and press **Check the answer ...**.

If something is wrong, SSA² lists every mistake. Press **Copy the errors**, paste them into the chat, and try the next answer.

If all is well, you see what every button would do, step by step. Read it before you import.

![Read before you import](img/ai-import.png)

What the chat gets to see: the names of your devices, relays, radios, loggers, buttons and groups, and your rules. It does
**not** see addresses: web addresses, ping addresses and passwords in web calls are replaced by "kept:..." and put back
afterwards. What you write yourself into the wish and the rules is sent as it is, and so are the titles of buttons and
commands to a FlexRadio. After a restart of SSA², make the text again before you paste an old answer.

> An AI can be wrong. SSA² checks that every device and relay exists, but it cannot know whether the step makes sense for your
> station. Read the steps, press **test** first, and try a new button without power.
