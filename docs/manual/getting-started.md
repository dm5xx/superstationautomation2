# Getting started

## 1. Create the first admin

[Video: Start SSA² for the first time](video/first-start.en.webm)

When SSA² starts for the very first time, nobody has an account yet. SSA² asks you to create the first **admin**.
The admin may change everything: devices, buttons, users and settings.

![The form for the first admin](img/first-admin.png)

1. Type a name, for example `admin`.
2. Type a password with at least 8 characters, twice.
3. Click **Create and log in**.

Keep the password somewhere safe. Without an admin password nobody can change the settings any more.

## 2. Demo setup or empty start?

Right after that, SSA² asks how you want to start.

![SSA² asks how to start](img/demo-offer.png)

- **Load demo setup** fills SSA² with an example station: three relay boards, one FlexRadio, buttons for 20 m and
  40 m, buttons for an amplifier, and two frequency rules. All of it is **simulated**: it runs inside SSA² on your
  computer, so no real relay moves. This is the best way to look around and learn.
- **Guided setup** walks you through your real station: first network access (may other computers in your LAN use
  SSA²?), then your first device, a FlexRadio if you have one, and your first button. Each part is a short
  wizard; see [Wizards and help](wizards.md). Cancel a wizard to skip that part.
- **Start empty** gives you an empty station. You then add your real devices under **Settings**.

Click a card, then the button at the bottom right. You can change or delete everything later. If you started empty,
you can still load the demo from **Settings > Simulator**, as long as the station is empty.

## 3. The dashboard

After loading the demo you see the dashboard:

![The dashboard with the demo setup](img/dashboard-demo.png)

- **The menu** (Overview, Dashboard, Devices ...) shows when you move the mouse to the top of the page, and hides when you
  move it away. On a tablet or phone it always shows. It does not open while the mouse is on **STOP**, so STOP never
  moves away from you.
- **At the top right** every device and radio has a small badge. A blue badge means "online", an orange one
  "connecting", a dashed grey one "offline", a red one "transmits". **SIM** means "simulated".
- **Runs** at the bottom shows what SSA² is doing or just did; click it to open it. Here the simulated FlexRadio is on 14.200 MHz, so the frequency
  rule "20 m band" switched the station to 20 m by itself. Each step turned green when the device confirmed it.
- **Bands** and **Amplifier** are groups of buttons. Click a button and SSA² runs its steps one after the other.
  The small **test** corner runs the button as a dry run: SSA² shows the steps but switches nothing.
