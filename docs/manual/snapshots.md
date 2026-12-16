# Snapshots

A snapshot stores the state of your station (the value of every bank of the chosen devices) under a name, for example
"evening" or "contest". Loading it later switches every bank back to the stored value.

## Save

On the **Snapshots** tab tick the devices to store (all are ticked at first), type a name and press **Save**. Every
chosen device must be online and report its status, otherwise SSA² refuses to save.

![The list of snapshots](img/snapshot-list.png)

In the list:

- the small arrow in front of the name shows the stored values,
- **Test** checks every device and bank without switching anything,
- **Load** switches the station (see below),
- **Export** saves the snapshot as a file (admins only), **Delete** removes it.

## Load: see what changes first

**Load** first shows what will happen:

![Before loading: which banks change](img/snapshot-preview.png)

- Every device of the snapshot with its state (online, offline, or "not configured here").
- Per bank the stored value. A bank that changes is shown in orange as "now → stored".
- SSA² sends every stored bank, also the ones that do not change.

Press **Load** to start. The run appears on the dashboard like a chain: with the TX queue (nothing is switched while a
device transmits), with a rollback if something fails, and it shows up in the log.

**A device is offline or missing?** Then the dialog lists it under "Not reachable" and the button says **Load
reachable devices only**: SSA² switches the devices that answer and skips the others. If you prefer to wait, press
**Cancel** and try again later.

## Load from a file

**Load from file ...** (next to the title) opens a snapshot file, for example one exported on another SSA². You see the
same preview, and **Load** switches the station, but the file is **not** saved as a snapshot here. To keep it, import
it under **Settings > Export and import** (see [Backups](backup-and-data.md)).

The devices of the file are matched to your devices by their id first, then by their name.

A StreamDeck or a script can load snapshots too: see [Remote control](remote-control.md).
