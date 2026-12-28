# Backups, moving and resetting your station

Everything you set up in SSA² (devices, buttons, users, snapshots) is stored on the computer that runs SSA². This
chapter shows how to keep it safe, how to take parts of it to another SSA², and how to start again.

All of this is under **Settings**. Only an admin sees these parts.

## Backups

![The backup card with the automatic backups](img/backup-card.png)

- **Download backup** saves one file with everything: configuration, users, API tokens and snapshots. Keep it in a
  safe place, for example on a USB stick.
- **Restore from file ...** puts such a file back. SSA² first shows what is in the file, then asks once more.
  Everybody is logged out afterwards; log in with a user from the backup.

A restore, an import, a reset or a clone only starts while no chain runs (stop it first or wait). While it works
(a few seconds) SSA² starts no chain and switches no relay, not even from a frequency rule, an offline chain or
/execute: those are refused with "restore is in progress" (or import, reset) and the log keeps an entry.

### Automatic backups

SSA² also saves backups by itself, without asking, right **before** it changes a lot at once:

- before an **update** of SSA² changes the stored data (the last 5 are kept),
- before a **restore**, an **import**, a **reset** or a **clone** (the last 10 of each are kept).

Each line has **Download**, **Restore** and **Delete**. So if something went wrong, pick the backup from just before
it and press **Restore**.

## Taking parts to another SSA²

![Export and import](img/transfer-card.png)

You can save parts of your station as a file and load them into another SSA² (or into the same one later):

- **Export all chains**: every button and group.
- **Export devices + network**: your relay boards, Flex radios and contest loggers with the listener rules, and the network setting.
- A **single button**: press **Export** in the button list (Settings > Buttons).
- A **single snapshot**: press **Export** on the Snapshots tab.

**Import from file ...** reads such a file. Your SSA² may have different devices than the one the file came from,
so SSA² asks which of your devices a button should switch. It only offers devices with enough banks:

![The import dialog: choose your device, decide about names that exist already](img/import-dialog.png)

- **Which of your devices should it use?** SSA² picks a device with the same name when it finds one. Check it!
- **These names exist already**: keep yours and add the new one as a copy ("20 m (2)"), or replace yours.
- For all chains you can choose **Add to my chains** or **Replace all my chains and groups**.
- **Will be left out**: things that cannot come along, for example a Flex rule whose button does not exist here.

Before every import SSA² makes an automatic backup.

## Cloning a whole station

Do you run SSA² on two computers (for example at home and at a contest site)? You can copy the whole station from
one to the other over the network.

1. On the **other** SSA², create an API token (Settings > API tokens > New token, choose **Another SSA² (clone)**) with the **Clone** right. This token is
   very powerful: whoever has it can read and replace the whole station. Keep it secret and delete it when you are
   done.

   ![A new API token with the clone right](img/token-clone.png)

2. On **this** SSA², enter the address of the other one and the token:

   ![Clone to or from another SSA²](img/clone-card.png)

3. **Pull from there ...** makes this SSA² a copy of the other one. **Push to there ...** makes the other one a copy
   of this one. Both show first what will be copied and ask again.

The SSA² that receives the copy keeps its own network setting and makes an automatic backup first. Everybody on it
is logged out; log in with a user of the copied station.

## Reset

![Factory reset asks you to type RESET](img/reset-dialog.png)

- **Reset all chains** deletes every button, group and frequency rule. Your devices stay.
- **Reset devices + network** deletes every device and Flex radio and the network setting. Because buttons and
  snapshots need the devices, they are deleted too.
- **Factory reset** deletes everything. SSA² then starts like new and asks for the first admin. To be sure you
  mean it, type **RESET**.

There is always an automatic backup first, so even a factory reset can be undone: create the new first admin,
then restore the backup "before a factory reset".

## Audit log: who changed what

![The audit log](img/audit-log.png)

The audit log lists every change to the setup: who changed which button or device, who added a user or a token,
and every restore, import, reset and clone. It keeps 12 months. It never shows passwords or addresses, only what
was changed.

## When SSA² cannot start: the recovery page

After an update SSA² converts your stored data to the new version. It makes an automatic backup first. If
something is wrong with the data, or if you installed an **older** SSA² than the one that wrote the data, SSA² does
not start normally. It shows the recovery page instead, and nothing is switched:

![The recovery page with the matching backup](img/recovery-page.png)

- The red text says what is wrong.
- The list shows the backups SSA² has. After going back to an older version, the backup that fits this version is
  marked **matches**.
- Choose a backup, log in with an admin name and password, and press **Restore and start**. SSA² restores the
  backup (your current data is saved as a backup first) and starts normally.

## Updating in Docker

When SSA² runs in Docker, the update notice under **Settings > Update** shows the command to run on the Docker
computer, in the folder with `compose.yml`: `./update.sh`. Your data stays.
