'use strict';
const dgram = require('node:dgram');
const { RED, GREEN, button, lit, dialog } = require('./common');
const { setTimeout: sleep } = require('node:timers/promises');
const { freeUdpPort, radioInfo } = require('../../../web-tests/logger-packets');

const onBand = (s, band, mhz) => s.sign(`Funkgerät: ${band}`, `Radio: ${band}`, GREEN).then(() => s.station.tune(mhz));
const slice = '#lsnRadios tr[data-slice="A"]';
const FIFTEEN = {
  id: 'demo-15m', title: '15 m', alt: 'Loop + 15 m filter', style: { accent: '#32cd32', bg: '#24272d', fg: '#ffffff' }, errorSteps: [],
  steps: [{ type: 'dc3', deviceId: 'demo-ant', action: 'bank', bank: 0, value: 4, delayMs: 100 }, { type: 'dc3', deviceId: 'demo-bpf', action: 'bank', bank: 0, value: 8, delayMs: 0 }],
};
const addFifteen = (st) => st.configure((c) => { c.buttons.push(structuredClone(FIFTEEN)); c.groups[0].buttonIds.push(FIFTEEN.id); });

/** The film shows the usual port 12060; on this computer a free one is used (a real logger may run here). */
async function loggerPort(s) {
  s.udp = await freeUdpPort();
  s.socket = dgram.createSocket('udp4');
  s.station.socket = s.socket;
  await s.page.route('**/api/config', (route) => {
    const body = route.request().postData();
    if (!body) return route.continue();
    const doc = JSON.parse(body);
    doc.config.settings.logger.port = s.udp;
    return route.continue({ postData: JSON.stringify(doc) });
  });
}
const hear = (s, hz) => s.socket.send(radioInfo({ station: 'CONTEST-PC', nr: 1, hz, running: true }), s.udp, '127.0.0.1');

module.exports = {
  flex: {
    tab: 'flex',
    steps: [
      ['Hier lernst du: Was SSA² von deinem FlexRadio weiß.', 'You will learn: what SSA² knows about your FlexRadio.'],
      ['Jedes FlexRadio hat hier eine Karte.', 'Every FlexRadio has a card here.', (s) => s.ring('#flexList .devblock')],
      ['Das Funkgerät wechselt die Frequenz. SSA² sieht es sofort.', 'The radio changes its frequency. SSA² sees it at once.', async (s) => { await s.sign('Funkgerät: 14,250 MHz', 'Radio: 14.250 MHz', GREEN); await s.station.tune(14.25); await s.wait(500); await s.ring('#flexBadges .dev'); }],
      ['Es sendet: Jetzt steht hier TX, und SSA² schaltet nichts.', 'It transmits: now it says TX here, and SSA² switches nothing.', async (s) => { await s.sign('Funkgerät sendet', 'Radio transmits', RED); await s.station.sim('flex/1', { ptt: true }); await s.wait(500); await s.ring('#flexList .devblock h2, #flexList .devblock .dhead, #flexList .devblock > :first-child'); }],
      ['Es geht auch andersherum: SSA² kann das Senden sperren.', 'It also works the other way: SSA² can block transmitting.', async (s) => { await s.station.sim('flex/1', { ptt: false }); await s.sign(); await s.ring({ css: '#flexList .devblock *:not(:has(*))', text: 'SSA² interlock' }); }],
      ['Solange Relais schalten, darf das Funkgerät nicht senden.', 'While relays switch, the radio must not transmit.'],
      ['Fertig! Beide passen aufeinander auf.', 'Done! They look after each other.', (s) => s.ring()],
    ],
  },
  listener: {
    tab: 'listener',
    steps: [
      ['Hier lernst du: Die Station folgt deinem Funkgerät.', 'You will learn: the station follows your radio.'],
      ['SSA² hört zu, auf welcher Frequenz du bist.', 'SSA² listens which frequency you are on.', (s) => s.ring(slice)],
      ['Gerade gilt die Regel "20 m band".', 'Right now the rule "20 m band" counts.', (s) => s.ring('#ruleRows tr')],
      ['Du drehst das Funkgerät auf 40 m. Mehr nicht.', 'You turn the radio to 40 m. Nothing else.', async (s) => { await s.ring(); await onBand(s, '40 m', 7.1); await s.page.locator(slice, { hasText: '40 m band' }).waitFor(); }],
      ['SSA² wartet kurz, ob du dort bleibst. Dann schaltet es.', 'SSA² waits a moment to see if you stay. Then it switches.', async (s) => { await s.page.locator('#fireRows tr', { hasText: '40 m' }).first().waitFor(); await s.ring(slice); }],
      ['Der Knopf 40 m leuchtet, und du hast nichts gedrückt.', 'The 40 m button glows, and you did not press anything.', async (s) => { await s.tab('dashboard'); await lit(s, 'demo-40m'); await s.ring(button('demo-40m')); }],
      ['Zurück auf 20 m: Die Station kommt wieder mit.', 'Back to 20 m: the station follows again.', async (s) => { await s.ring(); await onBand(s, '20 m', 14.2); await lit(s, 'demo-20m'); await s.ring(button('demo-20m')); }],
      ['Mit "rules automatic" schaltest du das Folgen aus.', 'With "rules automatic" you switch the following off.', async (s) => { await s.sign(); await s.tab('listener'); await s.ring('#lsnRadios label:has(.rulesOn)'); }],
      ['Fertig! Band wechseln genügt, die Antenne kommt mit.', 'Done! Just change the band, the antenna follows.', (s) => s.ring()],
    ],
  },
  'new-rule': {
    tab: 'listener',
    before: addFifteen,
    steps: [
      ['Hier lernst du: Eine eigene Regel fürs Umschalten.', 'You will learn: make a switching rule of your own.'],
      ['Eine Regel sagt: Auf diesem Band drück diesen Knopf.', 'A rule says: on this band, press this button.', (s) => s.ring('#ruleRows')],
      ['Klick auf "New rule".', 'Click "New rule".', (s) => s.click('#ruleAdd')],
      ['Wähle das Band: 15 m. Die Frequenzen kommen von selbst.', 'Choose the band: 15 m. The frequencies fill in by themselves.', async (s) => { await s.pick('#rBand', { label: '15 m' }); await s.ring('#rMin', '#rMax'); }],
      ['Gib der Regel einen Namen und wähle den Knopf.', 'Give the rule a name and choose the button.', async (s) => { await s.type('#rName', '15 m band'); await s.pick('#rButton', 'demo-15m'); }],
      ['Speichern. Die Regel steht jetzt in der Liste.', 'Save. The rule is in the list now.', async (s) => { await s.click(dialog('button.p')); await s.ring({ css: '#ruleRows tr', text: '15 m band' }); }],
      ['Ausprobieren: Das Funkgerät geht auf 15 m.', 'Try it: the radio goes to 15 m.', async (s) => { await s.ring(); await onBand(s, '15 m', 21.2); await s.tab('dashboard'); await lit(s, 'demo-15m'); await s.ring(button('demo-15m')); }],
      ['Fertig! Passen zwei Regeln, gewinnt die obere.', 'Done! If two rules fit, the upper one wins.', async (s) => { await s.sign(); await s.ring(); }],
    ],
  },
  'contest-logger': {
    tab: 'listener',
    before: async (st) => { await addFifteen(st); await st.call('PUT', '/api/flex/demo-flex/rules', { enabled: false }); },
    ready: loggerPort,
    after: (st) => st.socket && st.socket.close(),
    steps: [
      ['Hier lernst du: Auch dein Logbuch-Programm kann umschalten.', 'You will learn: your logging program can switch too.'],
      ['Das geht mit N1MM, DXLog und OpsLog, auch ohne FlexRadio.', 'It works with N1MM, DXLog and OpsLog, even without a FlexRadio.', (s) => s.ring('#logCard')],
      ['Klick auf "Port ...", hak "Listen" an und speichere.', 'Click "Port ...", tick "Listen" and save.', async (s) => { await s.click('#logSetup'); await s.click('#lgOn'); await s.click(dialog('button.p')); await s.page.locator('#logLink', { hasText: 'listening on' }).waitFor(); }],
      ['Im Logbuch trägst du die Adresse von SSA² ein. Schon ist es da.', 'In the logger you enter the address of SSA². Here it is already.', async (s) => { await s.sign('Logbuch sendet', 'Logger sends', GREEN); hear(s, 14025000); await s.page.locator('#logHeardRows button').waitFor(); await s.ring('#logHeardRows tr'); }],
      ['Klick auf "Add" und speichere.', 'Click "Add" and save.', async (s) => { await s.click('#logHeardRows button'); await s.click(dialog('button.p')); await s.page.locator('#logList .lsnradio').waitFor(); await sleep(500); hear(s, 14025000); await s.ring('#logList .lsnradio'); }],
      ['Eine Regel für das Logbuch: Auf 15 m drück den Knopf 15 m.', 'A rule for the logger: on 15 m, press the 15 m button.', async (s) => { await s.click('#ruleAdd'); await s.pick('#rSource', 'logger'); await s.pick('#rBand', { label: '15 m' }); await s.type('#rName', 'Logger 15 m'); await s.pick('#rButton', 'demo-15m'); await s.click(dialog('button.p')); }],
      ['Im Logbuch wechselt das Band auf 15 m.', 'In the logger the band changes to 15 m.', async (s) => { await s.sign('Logbuch: 15 m', 'Logger: 15 m', GREEN); hear(s, 21025000); await s.tab('dashboard'); await lit(s, 'demo-15m'); await s.ring(button('demo-15m')); }],
      ['Vorsicht: Ohne PTT oder FlexRadio kann SSA² beim Senden schalten.', 'Careful: without PTT or FlexRadio, SSA² may switch while you transmit.', async (s) => { await s.sign(); await s.ring(); }],
      ['Fertig! Schließ darum am besten die PTT am Gerät an.', 'Done! So it is best to wire the PTT to the device.'],
    ],
  },
};
