'use strict';
const { RED, GREEN, button, lit, sending } = require('./common');

module.exports = {
  'first-start': {
    empty: true,
    steps: [
      ['Hier lernst du: SSA² zum ersten Mal starten.', 'You will learn: start SSA² for the first time.'],
      ['Denk dir einen Namen aus. Du wirst der Admin, also der Chef.', 'Think of a name. You become the admin, the boss.', (s) => s.type('#lName', 'admin')],
      ['Dazu ein Passwort mit mindestens 8 Zeichen, zweimal.', 'Add a password with at least 8 characters, twice.', async (s) => { await s.type('#lPass', 'geheim123'); await s.type('#lPass2', 'geheim123'); }],
      ['Ein Klick, und du bist drin.', 'One click and you are in.', async (s) => { await s.click('#loginBtn'); await s.page.locator('#firstStart').waitFor(); }],
      ['Zum Üben nimmst du die Demo: Sie schaltet nichts Echtes.', 'Take the demo to practise: it switches nothing real.', (s) => s.click('#firstStart [data-choice="demo"]')],
      ['Jetzt baut SSA² eine kleine Station zum Ausprobieren.', 'Now SSA² builds a small station to play with.', async (s) => { await s.click('#firstStartNext'); await lit(s, 'demo-20m'); }],
      ['Oben siehst du die Geräte. Blau heißt: Es ist da.', 'At the top you see the devices. Blue means: it is there.', (s) => s.ring('#devBadges')],
      ['Hier sind die Knöpfe. Damit schaltest du die Station.', 'Here are the buttons. They switch the station.', (s) => s.ring('#groups .grp', '#groups .grp:nth-child(2)')],
      ['Fertig! Probier ruhig alles aus, es kann nichts passieren.', 'Done! Try everything, nothing can go wrong here.', (s) => s.ring()],
    ],
  },
  help: {
    tab: 'settings',
    steps: [
      ['Hier lernst du: So bekommst du Hilfe.', 'You will learn: how to get help.'],
      ['Siehst du das kleine Fragezeichen? Klick darauf.', 'Do you see the small question mark? Click it.', (s) => s.click('h2[data-help-at="devices"] .hlp')],
      ['Hier steht kurz, was dieser Teil macht.', 'Here you read in a few words what this part does.', (s) => s.ring('#helpPop')],
      ['Willst du es sehen? Dann klick auf "Watch the video".', 'Do you want to see it? Then click "Watch the video".', (s) => s.ring('#helpPop a.hvid')],
      ['"More in the manual" erklärt es ganz genau.', '"More in the manual" explains it in detail.', (s) => s.click('#helpPop a.hman')],
      ['Das ist das Handbuch. Links stehen alle Kapitel.', 'This is the manual. All chapters are on the left.', (s) => s.ring('#manToc')],
      ['Unter "All videos" findest du jeden Film.', 'Under "All videos" you find every film.', async (s) => { await s.click('#manToc a[data-chapter="videos.md"]'); await s.page.locator('#manText .vid').first().waitFor(); }],
      ['Hier wählst du die Sprache der Untertitel.', 'Here you choose the language of the subtitles.', (s) => s.ring('#manText .vlang')],
      ['Fertig! Die Hilfe geht auch ohne Internet.', 'Done! The help works without internet too.', (s) => s.ring()],
    ],
  },
  overview: {
    tab: 'overview',
    steps: [
      ['Hier lernst du: Die ganze Station auf einem Bild.', 'You will learn: the whole station in one picture.'],
      ['In der Mitte ist SSA². Außen herum sind deine Geräte.', 'SSA² is in the middle. Your devices are around it.', (s) => s.ring('#ovPic')],
      ['Grüne Linie: Das Gerät ist da und antwortet.', 'Green line: the device is there and answers.', (s) => s.ring('#ovSvg g[data-device="demo-amp"]')],
      ['Jemand zieht den Stecker: Die Linie wird grau.', 'Somebody pulls the plug: the line turns grey.', async (s) => {
        await s.ring(); await s.sign('Stecker gezogen', 'Plug pulled', RED); await s.station.sim('dc3/demo-amp', { online: false });
        await s.cut(() => s.page.locator('#ovSvg g[data-device="demo-amp"][data-state="off"]').waitFor({ timeout: 60000 }));
        await s.ring('#ovSvg g[data-device="demo-amp"]');
      }],
      ['Stecker wieder drin: Die Linie wird von selbst grün.', 'Plug back in: the line turns green by itself.', async (s) => {
        await s.ring(); await s.sign('Stecker steckt wieder', 'Plug is back in', GREEN); await s.station.sim('dc3/demo-amp', { online: true });
        await s.cut(() => s.page.locator('#ovSvg g[data-device="demo-amp"][data-state="ok"]').waitFor({ timeout: 60000 }));
      }],
      ['Rot heißt: Hier wird gerade gesendet.', 'Red means: somebody transmits here right now.', async (s) => { await sending(s); await s.station.ptt('demo-ant', true); await s.ring('#ovSvg g[data-device="demo-ant"]'); }],
      ['Du kannst jeden Kasten mit der Maus verschieben.', 'You can move every box with the mouse.', async (s) => { await s.station.ptt('demo-ant', false); await s.sign(); await s.ring(); await s.drag('#ovSvg g[data-device="demo-bpf"]', 90, 30); }],
      ['Fertig! Ein Blick, und du weißt: Alles in Ordnung.', 'Done! One look tells you: everything is fine.'],
    ],
  },
  'emergency-stop': {
    runs: true,
    steps: [
      ['Hier lernst du: Der rote STOP-Knopf.', 'You will learn: the red STOP button.'],
      ['Das Funkgerät sendet. Der Verstärker soll angehen.', 'The radio transmits. The amplifier shall go on.', async (s) => { await sending(s); await s.station.ptt('demo-amp', true); await s.wait(500); await s.click(button('demo-amp-on')); }],
      ['SSA² wartet, bis das Senden zu Ende ist.', 'SSA² waits until the transmission is over.', (s) => s.ring('#queue')],
      ['Halt, das war falsch! Ein Klick auf STOP.', 'Wait, that was wrong! One click on STOP.', (s) => s.click('#estop')],
      ['Alles, was läuft oder wartet, hört sofort auf.', 'Everything that runs or waits stops at once.', (s) => s.ring('#runList details.run')],
      ['Jeder am Bildschirm sieht, wer STOP gedrückt hat.', 'Everybody at a screen sees who pressed STOP.', (s) => s.ring({ css: '#toasts .toast', text: 'Emergency' })],
      ['Was ein Knopf schon geschaltet hat, geht zurück.', 'What a button has already switched goes back.', async (s) => { await s.ring(); await s.station.ptt('demo-amp', false); await s.sign(); }],
      ['Die Regeln bleiben an: Ein Bandwechsel schaltet wieder.', 'The rules stay on: a band change switches again.'],
      ['Wichtig: STOP ersetzt keinen echten Hauptschalter!', 'Important: STOP does not replace a real main switch!', (s) => s.ring('#estop')],
    ],
  },
};
