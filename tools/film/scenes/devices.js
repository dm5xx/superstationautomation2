'use strict';
const { startStation, loadConfig } = require('station-sim');
const { AgSim } = require('../../ag-sim');
const { startLaterBoard, LATER_ID } = require('../../later-board');
const { RED, GREEN, RUN, button, lit, dialog, sending } = require('./common');

const state = (id) => `#devRows tr[data-device="${id}"] td:nth-child(7)`;
const offline = (s, id) => s.page.locator(`${state(id)}`, { hasText: 'offline' }).waitFor({ timeout: 90000 });
const key = (pin) => `#bankList .devblock[data-device="demo-ant"] .key[data-pin="${pin}"]`;

/** The Antenna Genius of the film: a simulator too. */
const GENIUS = { host: '192.168.1.60', port: 9007 };
const genius = '#bankList .devblock[data-device="antennas-radio-1"]';

/** The board whose preamplifier comes 15 seconds after the order. */
const late = `#bankList .devblock[data-device="${LATER_ID}"]`;
const preamp = `${late} .key[data-pin="1"]`;

/** The board "192.168.1.53" of the film: a simulator beside SSA²; what is typed on the page never leaves this computer. */
const BOARD = { host: '192.168.1.53', port: 59 };
async function board(st) {
  const cfg = loadConfig();
  cfg.dc3 = cfg.dc3.filter((d) => d.name === 'WT32').map((d) => ({ ...d, port: 0 }));
  cfg.flex.radios = [];
  cfg.flex.discovery = { enabled: false };
  cfg.web.port = 0;
  cfg.control = { ...(cfg.control || {}), port: 0 };
  st.board = await startStation(cfg, { holdMs: 300 });
}
const toBoard = (s) => redirect(s, BOARD, s.station.board.devices[0].port);
/** Requests of the page that name `address` go to `port` on this computer. */
async function redirect(s, address, port) {
  const real = { host: '127.0.0.1', port };
  const swap = (o) => {
    if (!o || typeof o !== 'object') return o;
    if (o.host === address.host) Object.assign(o, real);
    Object.values(o).forEach(swap);
    return o;
  };
  const turn = (route) => {
    const body = route.request().postData();
    return body ? route.continue({ postData: JSON.stringify(swap(JSON.parse(body))) }) : route.continue();
  };
  await s.page.route('**/api/discovery/probe', turn);
  await s.page.route('**/api/config', turn);
}

module.exports = {
  'bank-view': {
    tab: 'devices',
    steps: [
      ['Hier lernst du: Ein einzelnes Relais von Hand schalten.', 'You will learn: switch a single relay by hand.'],
      ['Ein Relais ist ein Schalter, den SSA² für dich umlegt.', 'A relay is a switch that SSA² flips for you.', (s) => s.ring('#bankList .devblock[data-device="demo-ant"]')],
      ['Jede Taste ist ein Relais. Grün heißt: an.', 'Every key is one relay. Green means: on.', (s) => s.ring(key(0))],
      ['Ein Klick schaltet es ein ...', 'One click switches it on ...', (s) => s.click(key(3))],
      ['... und noch ein Klick wieder aus.', '... and one more click switches it off again.', (s) => s.click(key(3))],
      ['Das Funkgerät sendet. Jetzt ist Umschalten verboten.', 'The radio transmits. Switching is forbidden now.', async (s) => { await sending(s); await s.station.ptt('demo-ant', true); await s.wait(600); await s.click(key(3)); }],
      ['SSA² lehnt den Klick ab und sagt, warum.', 'SSA² refuses the click and tells you why.', (s) => s.ring('#toasts .toast')],
      ['Fertig! Für jeden Tag nimmst du besser die Knöpfe.', 'Done! For every day, the buttons are the better way.', async (s) => { await s.station.ptt('demo-ant', false); await s.sign(); await s.ring(); }],
    ],
  },
  'relay-later': {
    tab: 'devices',
    before: async (st) => {
      st.late = await startLaterBoard(15000);
      await st.configure((c) => c.devices.push(st.late.device(c.devices.find((d) => d.id === 'demo-ant'))));
    },
    ready: (s) => s.page.locator(`${preamp}:enabled`).waitFor(),
    after: (st) => st.late && st.late.station.stop(),
    steps: [
      ['Hier lernst du: Was "on later" auf einer Taste heißt.', 'You will learn: what "on later" on a key means.'],
      ['Dieses Board schaltet den Vorverstärker erst nach 15 Sekunden ein.', 'This board switches the preamplifier on only after 15 seconds.', (s) => s.ring(late)],
      ['Die Zeit stellst du auf der Webseite des Boards ein, nicht in SSA².', 'You set this time on the web page of the board, not in SSA².', (s) => s.ring(preamp)],
      ['Ein Klick bestellt nur: Rahmen orange gestrichelt, noch nicht an.', 'A click only places the order: dashed orange frame, not on yet.', async (s) => { await s.click(preamp); await s.page.locator(`${preamp}.later`).waitFor(); await s.glide(420, 585); }],
      ['Doch nicht? Noch ein Klick nimmt sie zurück.', 'Changed your mind? One more click takes it back.', async (s) => { await s.click(preamp); await s.page.locator(`${preamp}:not(.later)`).waitFor(); }],
      ['Noch einmal bestellt. Nach 15 Sekunden ...', 'Ordered again. After 15 seconds ...', async (s) => { await s.click(preamp); await s.page.locator(`${preamp}.later`).waitFor(); await s.glide(420, 585); }],
      ['... ist die Taste grün. Erst jetzt ist das Relais wirklich an.', '... the key is green. Only now the relay is really on.', async (s) => { await s.cut(() => s.page.locator(`${preamp}.on`).waitFor({ timeout: 30000 })); await s.ring(preamp); }],
      ['Fertig! Auch ein Ablauf geht erst weiter, wenn das Relais an ist.', 'Done! A chain, too, goes on only when the relay is on.', (s) => s.ring()],
    ],
  },
  'new-device': {
    tab: 'settings',
    before: board,
    ready: toBoard,
    after: (st) => st.board && st.board.stop(),
    steps: [
      ['Hier lernst du: Ein neues Relais-Board anmelden.', 'You will learn: add a new relay board.'],
      ['Ein Relais-Board ist die Platine, die wirklich schaltet.', 'A relay board is the circuit board that really switches.', (s) => s.card('devices')],
      ['Klick auf "New device" und wähle "Real board".', 'Click "New device" and choose "Real board".', async (s) => { await s.click('#devAdd'); await s.click('#devWizard [data-choice="real"]'); await s.click('#devWizardNext'); }],
      ['Gib ihm einen Namen, der sagt, was es tut.', 'Give it a name that says what it does.', async (s) => { await s.type('#wdName', 'Rotator box'); await s.click('#devWizardNext'); }],
      ['Jetzt die Adresse. Sie ist wie eine Hausnummer im Netz.', 'Now the address. It is like a house number in the network.', async (s) => { await s.type('#wdHost', BOARD.host); await s.type('#wdPort', String(BOARD.port)); }],
      ['"Test connection" fragt das Board: Bist du da?', '"Test connection" asks the board: are you there?', async (s) => { await s.click('#wdTest'); await s.page.locator('#wdProbe', { hasText: 'OK' }).waitFor(); await s.ring('#wdProbe'); }],
      ['Hier sagst du, ob das Board merkt, wann du sendest.', 'Here you say whether the board notices when you transmit.', async (s) => { await s.click('#devWizardNext'); await s.ring('#devWizard .wizbody'); }],
      ['Alles richtig? Dann speichern.', 'Everything right? Then save.', async (s) => { await s.click('#devWizardNext'); await s.wait(900); await s.click('#devWizardNext'); await s.page.locator('dialog[open]').waitFor({ state: 'detached' }); }],
      ['Das Board ist da: "online".', 'The board is there: "online".', async (s) => { const row = { css: '#devRows tr', text: 'Rotator box' }; await s.page.locator('#devRows tr', { hasText: 'Rotator box' }).filter({ hasText: 'online' }).waitFor(); await s.ring(row); }],
      ['Fertig! Jetzt kannst du Knöpfe dafür bauen.', 'Done! Now you can build buttons for it.', (s) => s.ring()],
    ],
  },
  'antenna-genius': {
    tab: 'settings',
    before: async (st) => { st.ag = new AgSim(); st.agPort = await st.ag.listen(); },
    ready: (s) => redirect(s, GENIUS, s.station.agPort),
    after: (st) => st.ag && st.ag.close(),
    steps: [
      ['Hier lernst du: Den Antenna Genius mit SSA² schalten.', 'You will learn: switch the Antenna Genius with SSA².'],
      ['Er hat zwei Anschlüsse für zwei Funkgeräte: Port A und Port B.', 'It has two connectors for two radios: port A and port B.', (s) => s.card('devices')],
      ['Klick auf "New device" und wähle "Antenna Genius".', 'Click "New device" and choose "Antenna Genius".', async (s) => { await s.click('#devAdd'); await s.click('#devWizard [data-choice="ag"]'); await s.click('#devWizardNext'); }],
      ['Gib ihm einen Namen.', 'Give it a name.', async (s) => { await s.type('#wdName', 'Antennas radio 1'); await s.click('#devWizardNext'); }],
      ['Dann seine Adresse, und welcher Port gemeint ist.', 'Then its address, and which port you mean.', async (s) => { await s.type('#wdHost', GENIUS.host); await s.ring({ css: '#devWizard select' }); }],
      ['"Test connection" fragt: Bist du da? Ja, mit 8 Antennen.', '"Test connection" asks: are you there? Yes, with 8 antennas.', async (s) => { await s.click('#wdTest'); await s.page.locator('#wdProbe', { hasText: 'OK' }).waitFor(); await s.ring('#wdProbe'); }],
      ['Ist die Sendetaste dort angeschlossen, schaltet SSA² nie beim Senden.', 'With the PTT connected there, SSA² never switches while you transmit.', async (s) => { await s.click('#devWizardNext'); await s.pick('#wdTx', 'ptt'); }],
      ['Alles richtig? Dann speichern.', 'Everything right? Then save.', async (s) => { await s.click('#devWizardNext'); await s.wait(900); await s.click('#devWizardNext'); await s.page.locator('dialog[open]').waitFor({ state: 'detached' }); }],
      ['Unter "Devices" siehst du jetzt deine Antennen mit Namen.', 'Under "Devices" you now see your antennas with their names.', async (s) => { await s.tab('devices'); await s.page.locator(`${genius} .key[data-pin="1"]`, { hasText: 'Yagi' }).waitFor(); await s.ring(genius); }],
      ['Ein Klick wählt die Antenne ...', 'One click chooses the antenna ...', (s) => s.click(`${genius} .key[data-pin="1"]`)],
      ['... und die nächste löst sie ab. Es ist immer nur eine an.', '... and the next one takes its place. Only one is on at a time.', (s) => s.click(`${genius} .key[data-pin="2"]`)],
      ['Fertig! Deine Knöpfe können ihn jetzt schalten wie jedes Gerät.', 'Done! Your buttons can switch it now like any other device.', (s) => s.ring()],
    ],
  },
  'device-offline': {
    tab: 'settings',
    runs: true,
    before: (st) => st.fire('demo-amp-on'),
    steps: [
      ['Hier lernst du: Was passiert, wenn ein Gerät ausfällt.', 'You will learn: what happens when a device fails.'],
      ['"online" heißt: Das Gerät antwortet.', '"online" means: the device answers.', async (s) => { await s.card('devices'); await s.ring(state('demo-ant')); }],
      ['Fällt der Antennenschalter aus, soll der Verstärker ausgehen.', 'If the antenna switch fails, the amplifier shall go off.', async (s) => { await s.click({ css: '#devRows tr[data-device="demo-ant"] button', text: 'Edit' }); await s.pick('#dOffChain', 'demo-amp-off'); }],
      ['Es geht los, wenn das Gerät 5 Sekunden "offline" ist. Speichern.', 'It starts when the device has been "offline" for 5 seconds. Save.', async (s) => { await s.type('#dOffAfter', '5'); await s.click(dialog('button.p')); await s.page.locator('dialog[open]').waitFor({ state: 'detached' }); }],
      ['Jemand zieht den Stecker. Das merkt SSA² nach etwa 15 bis 30 Sekunden.', 'Somebody pulls the plug. SSA² notices it after about 15 to 30 seconds.', async (s) => { await s.sign('Stecker gezogen', 'Plug pulled', RED); await s.station.sim('dc3/demo-ant', { online: false }); await s.cut(() => offline(s, 'demo-ant')); await s.ring(state('demo-ant')); }],
      ['SSA² hat den Verstärker von selbst ausgeschaltet.', 'SSA² has switched the amplifier off by itself.', async (s) => { await s.tab('dashboard'); await s.cut(() => s.page.locator('#groups .bw.lit[data-button="demo-amp-off"]').waitFor({ timeout: 60000 })); await s.ring(button('demo-amp-off')); }],
      ['Der Stecker ist wieder drin: Das Gerät kommt von selbst zurück.', 'The plug is back in: the device comes back by itself.', async (s) => { await s.ring(); await s.sign('Stecker steckt wieder', 'Plug is back in', GREEN); await s.station.sim('dc3/demo-ant', { online: true }); await s.cut(() => s.page.locator('#devBadges .dev[data-device="demo-ant"].connected').waitFor({ timeout: 60000 })); await s.ring('#devBadges .dev[data-device="demo-ant"]'); }],
      ['Fertig! SSA² passt auch auf, wenn du nicht hinschaust.', 'Done! SSA² keeps watch even when you do not look.', async (s) => { await s.sign(); await s.ring(); }],
    ],
  },
  simulator: {
    tab: 'settings',
    runs: true,
    steps: [
      ['Hier lernst du: Üben ohne echte Geräte.', 'You will learn: practise without real devices.'],
      ['Der Simulator spielt Relais-Boards und ein Funkgerät.', 'The simulator plays relay boards and a radio.', async (s) => { await s.card('simulator'); await s.ring('#simCard'); }],
      ['Er hat eine eigene Seite. Dort spielst du die Technik.', 'It has a page of its own. There you play the hardware.', async (s) => { await s.click('#simPage').catch(() => {}); await s.goto(`http://127.0.0.1:${s.station.control}/`); }],
      ['"PTT" ist die Sendetaste. Drück sie.', '"PTT" is the transmit key. Press it.', (s) => s.click({ css: 'button', text: 'PTT' })],
      ['Zurück zu SSA²: Der Antennenschalter meldet Senden.', 'Back to SSA²: the antenna switch reports transmitting.', async (s) => { await s.goto(`${s.station.url}/#dashboard`); await s.ring('#devBadges .dev[data-device="demo-ant"]'); }],
      ['Darum wartet der Knopf 40 m, genau wie in echt.', 'So the 40 m button waits, just like in real life.', async (s) => { await s.click(button('demo-40m')); await s.ring(RUN); }],
      ['Lässt du PTT los, schaltet SSA² sofort weiter.', 'When you let PTT go, SSA² goes on at once.', async (s) => { await s.sign('PTT losgelassen', 'PTT released', GREEN); await s.station.ptt('demo-ant', false); await lit(s, 'demo-40m'); await s.ring(button('demo-40m')); }],
      ['Fertig! Später tauschst du mit "Make real" nur die Adresse.', 'Done! Later, "Make real" only swaps the address.', async (s) => { await s.sign(); await s.ring(); }],
    ],
  },
};
