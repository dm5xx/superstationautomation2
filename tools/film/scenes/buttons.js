'use strict';
const { GREEN, RUN, button, lit, dialog, sending, silent } = require('./common');

const done = (s) => s.page.locator(`${RUN}.done`).first().waitFor();
/** A button that only works while the dipole (relay 1 of the antenna switch) is free. */
const SECOND = {
  id: 'second', title: 'Radio 2: 40 m', alt: 'Needs the dipole', style: { accent: '#4da6ff', bg: '#24272d', fg: '#ffffff' }, errorSteps: [],
  steps: [{ type: 'sub', delayMs: 0, checks: [{ source: { kind: 'dc3', deviceId: 'demo-ant', bank: 0 }, conditions: [{ kind: 'pin', pin: 1, on: false }], mode: 'once', intervalMs: 500, timeoutMs: 1000, fireAndForget: false, skipInTest: false, delayMs: 0 }] }],
};

const deckKey = (label) => `#sdKeys .dkey[aria-label^="${label}"]`;

module.exports = {
  'press-button': {
    runs: true,
    steps: [
      ['Hier lernst du: Die Station mit einem Klick umschalten.', 'You will learn: switch the station with one click.'],
      ['Der Knopf 20 m leuchtet: Die Station steht auf 20 m.', 'The 20 m button glows: the station is on 20 m.', (s) => s.ring(button('demo-20m'))],
      ['Klick auf 40 m.', 'Click 40 m.', async (s) => { await s.click(button('demo-40m')); await done(s); }],
      ['SSA² macht jetzt alle Schritte für dich, einen nach dem anderen.', 'SSA² now does all the steps for you, one after the other.', (s) => s.ring(RUN)],
      ['Grün heißt: Das Gerät hat gemeldet, dass es geklappt hat.', 'Green means: the device has reported that it worked.', (s) => s.ring(`${RUN} li.sc`)],
      ['Jetzt leuchtet 40 m, und 20 m ist dunkel.', 'Now 40 m glows and 20 m is dark.', (s) => s.ring(button('demo-40m'))],
      ['Zurück? Einfach auf 20 m klicken.', 'Back again? Just click 20 m.', async (s) => { await s.click(button('demo-20m')); await lit(s, 'demo-20m'); }],
      ['Fertig! Ein Klick schaltet Antenne und Filter zusammen.', 'Done! One click switches antenna and filter together.', (s) => s.ring(button('demo-20m'))],
    ],
  },
  'test-button': {
    runs: true,
    before: async (st) => { await st.configure((c) => { c.buttons.push(SECOND); c.groups[0].buttonIds.push(SECOND.id); }); await st.fire('demo-40m'); },
    ready: (s) => s.page.evaluate(() => document.getElementById('runsClear').click()),
    steps: [
      ['Hier lernst du: Gefahrlos testen, und was graue Knöpfe sagen.', 'You will learn: test safely, and what gray buttons tell you.'],
      ['Klick in die kleine Ecke "test" am Knopf 20 m.', 'Click the small corner "test" on the 20 m button.', async (s) => { await s.click('#groups .bw[data-button="demo-20m"] .tst:not(.later)'); await done(s); }],
      ['SSA² zeigt alle Schritte, schaltet aber nichts.', 'SSA² shows all the steps but switches nothing.', (s) => s.ring(RUN)],
      ['Siehst du? 40 m leuchtet immer noch.', 'See? 40 m still glows.', (s) => s.ring(button('demo-40m'))],
      ['Dieser Knopf ist grau: Er geht gerade nicht.', 'This button is gray: it does not work right now.', (s) => s.ring(button('second'))],
      ['Klick darauf: SSA² sagt dir, warum.', 'Click it: SSA² tells you why.', async (s) => { await s.click(button('second')); await s.ring('#toasts .toast'); }],
      ['Die Antenne wird frei, und der Knopf bekommt wieder Farbe.', 'The antenna becomes free and the button gets its color back.', async (s) => { await s.click(button('demo-20m')); await lit(s, 'demo-20m'); await s.ring(button('second')); }],
      ['Fertig! Erst testen, dann schalten.', 'Done! Test first, then switch.', (s) => s.ring()],
    ],
  },
  'tx-safety': {
    runs: true,
    steps: [
      ['Hier lernst du: Beim Senden wird nie geschaltet.', 'You will learn: nothing is switched while you transmit.'],
      ['Warum? Sonst können Relais und Verstärker kaputtgehen.', 'Why? Relays and amplifiers could break.'],
      ['SSA² muss das Senden sehen: über PTT am Gerät oder ein FlexRadio.', 'SSA² must see that you transmit: by PTT at the device or by a FlexRadio.'],
      ['Das Funkgerät sendet. SSA² merkt es sofort.', 'The radio transmits. SSA² notices it at once.', async (s) => { await sending(s); await s.station.ptt('demo-ant', true); await s.wait(500); await s.ring('#devBadges .dev[data-device="demo-ant"]'); }],
      ['Trotzdem klickt jemand auf 40 m.', 'Still, somebody clicks 40 m.', (s) => s.click(button('demo-40m'))],
      ['Nichts schaltet. Der Auftrag wartet.', 'Nothing switches. The job waits.', (s) => s.ring(RUN)],
      ['Auch hier oben steht: 1 wartet auf das Ende.', 'It also says so up here: 1 is waiting.', (s) => s.ring('#queue')],
      ['Das Senden ist zu Ende: Jetzt schaltet SSA² von selbst.', 'The transmission is over: now SSA² switches by itself.', async (s) => { await s.ring(); await silent(s); await s.station.ptt('demo-ant', false); await lit(s, 'demo-40m'); await s.ring(button('demo-40m')); }],
      ['Fertig! Steht da "Override", klick es nur, wenn sicher keiner sendet.', 'Done! If you see "Override", click it only when surely nobody transmits.', async (s) => { await s.sign(); await s.ring(); }],
    ],
  },
  'when-it-fails': {
    runs: true,
    before: (st) => st.sim('dc3/demo-bpf', { reject: true }),
    steps: [
      ['Hier lernst du: Was passiert, wenn etwas schiefgeht.', 'You will learn: what happens when something goes wrong.'],
      ['Die Station steht auf 20 m. Der Filter klemmt heute.', 'The station is on 20 m. The filter is stuck today.', (s) => s.sign('Filter klemmt', 'Filter is stuck')],
      ['Klick auf 40 m.', 'Click 40 m.', async (s) => { await s.click(button('demo-40m')); await s.page.locator(`${RUN}.failed`).first().waitFor({ timeout: 15000 }); }],
      ['Schritt 1, die Antenne, hat geklappt.', 'Step 1, the antenna, has worked.', (s) => s.ring({ css: `${RUN} li.sc`, nth: 0 })],
      ['Schritt 2 ist rot: Der Filter hat nicht geschaltet.', 'Step 2 is red: the filter did not switch.', (s) => s.ring({ css: `${RUN} li.sc`, nth: 1 })],
      ['SSA² hört auf und stellt die Antenne zurück.', 'SSA² stops and puts the antenna back.', (s) => s.ring(`${RUN} summary`)],
      ['Darum leuchtet wieder 20 m, als wäre nichts gewesen.', 'So 20 m glows again, as if nothing had happened.', async (s) => { await lit(s, 'demo-20m'); await s.ring(button('demo-20m')); }],
      ['Fertig! SSA² räumt auf. Nur ein Gerät, das nicht antwortet, bleibt, wie es ist.', 'Done! SSA² tidies up. Only a device that does not answer stays as it is.', async (s) => { await s.sign(); await s.ring(); }],
    ],
  },
  'new-button': {
    tab: 'settings',
    steps: [
      ['Hier lernst du: Einen eigenen Knopf bauen.', 'You will learn: build a button of your own.'],
      ['Klick auf "New button". Ein Helfer fragt dich alles.', 'Click "New button". A helper asks you everything.', (s) => s.click('#btnAdd')],
      ['Wir wollen ein Band schalten: "Band switch".', 'We want to switch a band: "Band switch".', async (s) => { await s.click('#chainWizard [data-choice="bandSwitch"]'); await s.click('#chainWizardNext'); }],
      ['Gib dem Knopf einen Namen, hier 15 m.', 'Give the button a name, here 15 m.', (s) => s.click({ css: '#chainWizard .chip', text: '15 m' })],
      ['Welches Relais gehört zur Antenne? Hier Nummer 2.', 'Which relay belongs to the antenna? Here number 2.', (s) => s.click('#chainWizard .wsw[data-sw="0"] .chip[data-pin="2"]')],
      ['Dazu noch ein Gerät: der Filter, Relais 3.', 'Add one more device: the filter, relay 3.', async (s) => { await s.click('#wcAddSw'); await s.pick('#chainWizard .wsw[data-sw="1"] select', 'demo-bpf'); await s.click('#chainWizard .wsw[data-sw="1"] .chip[data-pin="3"]'); await s.click('#chainWizardNext'); }],
      ['In welche Gruppe soll er? Zu den Bändern.', 'Which group shall it go to? To the bands.', async (s) => { await s.pick('#chainWizard select', 'demo-g-bands'); await s.click('#chainWizardNext'); }],
      ['Hier steht, was der Knopf tun wird. Speichern!', 'Here you read what the button will do. Save!', async (s) => { await s.ring('#chainWizard .wsum'); await s.wait(1800); await s.click('#chainWizardNext'); }],
      ['Er ist schon da. Gleich ausprobieren!', 'It is already there. Try it at once!', async (s) => { await s.tab('dashboard'); await s.click({ css: '#groups .mbtn.ssa', text: '15 m' }); }],
      ['Fertig! Dein erster eigener Knopf.', 'Done! Your first button of your own.', (s) => s.ring({ css: '#groups .mbtn.ssa', text: '15 m' })],
    ],
  },
  'edit-button': {
    tab: 'settings',
    before: (st) => st.fire('demo-amp-off'),
    steps: [
      ['Hier lernst du: Ein Knopf prüft erst, dann schaltet er.', 'You will learn: a button that checks first, then switches.'],
      ['40 m soll nur gehen, wenn der Verstärker aus ist.', '40 m shall only work while the amplifier is off.', async (s) => { await s.card('buttons'); await s.click({ css: '#btnRows tr[data-button="demo-40m"] button', text: 'Edit' }); }],
      ['Das sind die Schritte. SSA² macht sie von oben nach unten.', 'These are the steps. SSA² does them from top to bottom.', (s) => s.ring('#eSteps')],
      ['Klick auf "Add a check". Wir prüfen ein Relais.', 'Click "Add a check". We check a relay.', async (s) => { await s.click('#eGuidedCheck'); await s.click('#checkWizard [data-choice="relay"]'); await s.click('#checkWizardNext'); }],
      ['Das Relais 0 vom Verstärker muss aus sein.', 'Relay 0 of the amplifier must be off.', async (s) => { await s.pick({ css: '#checkWizard select', nth: 0 }, 'demo-amp'); await s.pick('#checkWizard select:has(option[value="false"])', 'false'); await s.click('#checkWizardNext'); await s.click('#checkWizardNext'); }],
      ['Die Prüfung muss ganz nach oben.', 'The check must go to the very top.', async (s) => { for (let n = 2; n > 0; n--) await s.click({ css: '#eSteps > li > .ehead button[title="Move up"]', nth: n }); }],
      ['Speichern.', 'Save.', async (s) => { await s.click({ css: '#btnEditor button.p', text: 'Save' }); await s.page.locator('#btnEditor').waitFor({ state: 'hidden' }); }],
      ['Der Verstärker geht an, und 40 m wird grau.', 'The amplifier goes on and 40 m turns gray.', async (s) => { await s.tab('dashboard'); await s.click(button('demo-amp-on')); await s.page.locator('#groups .bw.blocked[data-button="demo-40m"]').waitFor(); await s.ring(button('demo-40m')); }],
      ['Verstärker aus: 40 m geht wieder.', 'Amplifier off: 40 m works again.', async (s) => { await s.click(button('demo-amp-off')); await s.page.locator('#groups .bw:not(.blocked)[data-button="demo-40m"]').waitFor(); await s.ring(button('demo-40m')); }],
      ['Fertig! Der Knopf passt jetzt selbst auf.', 'Done! Now the button watches out by itself.', (s) => s.ring()],
    ],
  },
  dashboards: {
    steps: [
      ['Hier lernst du: Eine eigene Seite nur mit deinen Knöpfen.', 'You will learn: a page of your own with only your buttons.'],
      ['Die große Seite hat alles. Mach eine Kopie davon.', 'The big page has everything. Make a copy of it.', (s) => s.click('#dashCopy')],
      ['Gib ihr einen Namen, zum Beispiel "Contest".', 'Give it a name, for example "Contest".', async (s) => { await s.type('#dbName', 'Contest'); await s.click(dialog('button.p')); await s.page.locator('#dashPick option:checked', { hasText: 'Contest' }).waitFor({ state: 'attached' }); }],
      ['In den Einstellungen räumst du die Kopie auf.', 'In the settings you tidy up the copy.', async (s) => { await s.tab('settings'); await s.card('buttons'); }],
      ['Die letzten Zeilen gehören zur Kopie. "All off" brauchst du hier nicht.', 'The last rows belong to the copy. You do not need "All off" here.', async (s) => { const n = await s.page.locator('#btnRows tr').count(); await s.click({ css: '#btnRows tr:last-child button', text: 'Delete' }); await s.page.waitForFunction((x) => document.querySelectorAll('#btnRows tr').length < x, n); }],
      ['Auf deiner Contest-Seite fehlt der Knopf jetzt.', 'The button is gone from your contest page now.', async (s) => { await s.tab('dashboard'); await s.ring('#groups .grp'); }],
      ['Hier wechselst du zurück. Die große Seite ist noch ganz.', 'Here you change back. The big page is still complete.', async (s) => { await s.pick('#dashPick', 'main'); }],
      ['"Copy address" holt den Link, zum Beispiel fürs Tablet.', '"Copy address" gets the link, for example for a tablet.', (s) => s.ring('#dashLink')],
      ['Fertig! Jeder bekommt genau seine Knöpfe.', 'Done! Everybody gets exactly their buttons.', (s) => s.ring()],
    ],
  },
  snapshots: {
    tab: 'snapshots',
    steps: [
      ['Hier lernst du: Den Zustand der Station merken.', 'You will learn: remember the state of the station.'],
      ['Gerade ist 20 m an. Gib dem Zustand einen Namen.', '20 m is on now. Give this state a name.', (s) => s.type('#snapName', 'evening')],
      ['Speichern. Das ist wie ein Foto von allen Relais.', 'Save. It is like a photo of all relays.', async (s) => { await s.click('#snapForm button.p'); await s.ring('#snapRows tr[data-snapshot="evening"]'); }],
      ['Jetzt schaltet jemand um auf 40 m.', 'Now somebody switches to 40 m.', async (s) => { await s.tab('dashboard'); await s.click(button('demo-40m')); await lit(s, 'demo-40m'); }],
      ['Du willst zurück? Klick auf "Load".', 'You want to go back? Click "Load".', async (s) => { await s.tab('snapshots'); await s.click({ css: '#snapRows tr[data-snapshot="evening"] button', text: 'Load' }); }],
      ['SSA² zeigt erst, was sich ändert. Orange ändert sich.', 'SSA² first shows what will change. Orange changes.', (s) => s.ring('#snapPreview .snapb.chg')],
      ['Noch ein Klick, und alles ist wie auf dem Foto.', 'One more click and all is as in the photo.', async (s) => { await s.click({ css: '#snapPreview button.p', text: 'Load' }); await s.tab('dashboard'); await lit(s, 'demo-20m'); await s.ring(button('demo-20m')); }],
      ['Fertig! Sieht SSA², dass du sendest, wartet auch das Laden.', 'Done! If SSA² sees that you transmit, loading waits too.', (s) => s.ring()],
    ],
  },
  timetable: {
    steps: [
      ['Hier lernst du: Knöpfe nach der Uhr drücken lassen.', 'You will learn: let the clock press your buttons.'],
      ['Jeder Knopf hat unten links eine kleine Uhr. Klick sie an.', 'Every button has a small clock at the bottom left. Click it.', (s) => s.click('#groups .bw[data-button="demo-amp-off"] .later')],
      ['Der Verstärker soll in 30 Minuten ausgehen. Start!', 'The amplifier shall go off in 30 minutes. Start!', async (s) => { await s.ring('#cdMin'); await s.click(dialog('button.p')); await s.page.locator('tr[data-countdown]').waitFor(); }],
      ['Hier siehst du, was als Nächstes kommt. Mit "Cancel" stoppst du es.', 'Here you see what comes next. "Cancel" stops it.', (s) => s.ring('tr[data-countdown]')],
      ['Für feste Zeiten: "New entry".', 'For fixed times: "New entry".', (s) => s.click('#ttAdd')],
      ['Welcher Knopf? Wir nehmen 40 m.', 'Which button? We take 40 m.', (s) => s.pick('#scButton', 'demo-40m')],
      ['Jeden Tag um 18 Uhr UTC, oder nur an deinen Tagen.', 'Every day at 18:00 UTC, or only on your days.', (s) => s.ring('#scDays')],
      ['Oder kurz vor Sonnenuntergang: SSA² rechnet die Zeit aus.', 'Or just before sunset: SSA² works out the time.', async (s) => { await s.pick('#scKind', 'sun'); await s.type('#scOffset', '15'); await s.pick('#scSide', 'before'); }],
      ['Dafür braucht es deinen Locator. Dann speichern.', 'It needs your locator for that. Then save.', async (s) => { await s.type('#scLocator', 'JO62'); await s.click(dialog('button.p')); await s.page.locator('tr[data-schedule]').waitFor(); }],
      ['Der Haken davor schaltet den Eintrag aus und wieder an.', 'The tick in front turns the entry off and on again.', (s) => s.ring('tr[data-schedule] input')],
      ['Verpasst? Dann zählt erst der nächste geplante Termin.', 'Missed? Then only the next planned time counts.', (s) => s.ring()],
      ['Fertig! Plane nur, was auch ohne dich sicher ist.', 'Done! Plan only what is safe without you.'],
    ],
  },
  streamdeck: {
    steps: [
      ['Hier lernst du: SSA² mit Tasten auf dem Tisch steuern.', 'You will learn: control SSA² with keys on your desk.'],
      ['Ein StreamDeck ist ein Kasten mit Tasten. Jede Taste ist ein kleiner Bildschirm.', 'A StreamDeck is a box with keys. Every key is a little screen.', (s) => s.ring('#dashDeck')],
      ['Klick auf "StreamDeck ...", am Computer mit dem StreamDeck.', 'Click "StreamDeck ...", on the computer with the StreamDeck.', async (s) => { await s.click('#dashDeck'); await s.page.locator(deckKey('Bands')).waitFor(); }],
      ['Diese Datei herunterladen und doppelt anklicken. Zweimal Ja sagen, fertig.', 'Download this file and double-click it. Say yes twice, that is all.', (s) => s.ring('#sdGet')],
      ['So sieht es dann aus. Gold sind deine Gruppen, blau deine Geräte.', 'This is how it looks then. Gold are your groups, blue your devices.', (s) => s.ring('#sdKeys')],
      ['Drück auf "Bands". Dahinter sind die Knöpfe.', 'Press "Bands". The buttons are behind it.', async (s) => { await s.click(deckKey('Bands')); await s.page.locator(deckKey('40 m')).waitFor(); await s.ring(deckKey('20 m, active')); }],
      ['Ausgefüllt mit Haken heißt: Das ist gerade an.', 'Filled with a tick means: this is on now.', (s) => s.ring(deckKey('20 m, active'))],
      ['Drück auf 40 m. SSA² schaltet um.', 'Press 40 m. SSA² switches over.', async (s) => { await s.click(deckKey('40 m')); await s.page.locator(deckKey('40 m, active')).waitFor(); await s.ring(deckKey('40 m, active')); }],
      ['Jemand schaltet am anderen Computer 20 m. Die Tasten merken es sofort.', 'Somebody switches 20 m on another computer. The keys notice at once.', async (s) => { await s.sign('Anderer Computer: 20 m', 'Other computer: 20 m', GREEN); await s.station.call('POST', '/api/buttons/demo-20m/fire'); await s.page.locator(deckKey('20 m, active')).waitFor(); await s.ring(deckKey('20 m, active')); }],
      ['"Home" geht zurück. STOP hält alles an, was gerade läuft.', '"Home" goes back. STOP stops everything that is running.', async (s) => { await s.sign(); await s.click(deckKey('Home')); await s.ring(deckKey('STOP')); }],
      ['Im eigenen Netz geht das ohne Anmelden. Gäste gehören ins Gäste-WLAN.', 'It needs no login in your own network. Guests belong in a guest WLAN.', (s) => s.ring()],
      ['Fertig! Auch hier wartet SSA², wenn es sieht, dass du sendest.', 'Done! Here too, SSA² waits if it sees that you transmit.'],
    ],
  },
};
