'use strict';
const { RUN, button, lit, dialog } = require('./common');
const { LOGIN } = require('./common');

/** The manual shows the same: no real portal is used, its answers are played. */
async function portal(s) {
  let on = false;
  const answer = () => ({ enabled: on, url: on ? 'wss://relay.example.org/dev' : '', id: on ? 'r-1a2b3c4d' : '', tokenSet: on, state: on ? 'connected' : 'off', error: null });
  await s.page.route('**/api/relay', (r) => {
    if (r.request().method() !== 'POST') return r.fulfill({ json: answer() });
    on = true;
    return r.fulfill({ json: { ...answer(), state: 'connecting', token: '0123456789abcdef0123456789abcdef' } });
  });
  await s.page.evaluate(() => { location.hash = '#dashboard'; });
  await s.wait(200);
  await s.page.evaluate(() => { location.hash = '#settings'; });
}
/** Plays the AI chat: takes the text SSA² wrote and answers with a dashboard of two buttons. */
async function chat(s) {
  const text = await s.page.locator('#aiText').inputValue();
  const doc = JSON.parse([...text.matchAll(/```json\n([\s\S]*?)\n```/g)].at(-1)[1]);
  const buttons = doc.buttons.filter((b) => ['20 m', '40 m'].includes(b.title)).map((b) => ({
    ...b, steps: [{ type: 'dc3', deviceId: 'demo-amp', action: 'pin', bank: 0, pin: 0, on: false, delayMs: 500 }, ...b.steps],
  }));
  return JSON.stringify({ ...doc, groups: [{ name: 'Bands', buttonIds: buttons.map((b) => b.id) }], buttons }, null, 2);
}
async function login(s) {
  await s.type('#lName', LOGIN.name);
  await s.type('#lPass', LOGIN.password);
  await s.click('#loginBtn');
}

module.exports = {
  users: {
    tab: 'settings',
    steps: [
      ['Hier lernst du: Wer darf was in SSA²?', 'You will learn: who may do what in SSA²?'],
      ['Der Admin darf alles, auch umbauen.', 'The admin may do everything, also change the setup.', async (s) => { await s.card('users'); await s.ring('#users tr'); }],
      ['Ein Freund soll nur funken. Leg einen Benutzer an.', 'Your friend shall only operate. Create a user for them.', (s) => s.type('#uName', 'friend')],
      ['Dazu gehört ein eigenes Passwort.', 'They get a password of their own.', (s) => s.type('#uPass', 'sommer2027')],
      ['"Operator" heißt: Knöpfe drücken ja, umbauen nein.', '"Operator" means: press buttons yes, change things no.', async (s) => { await s.pick('#uRole', 'operator'); await s.click('#userForm button.p'); await s.ring({ css: '#users tr', text: 'friend' }); }],
      ['Hier wählst du, welche Seite zuerst erscheint.', 'Here you choose which page they see first.', (s) => s.ring('#users tr:nth-child(2) .ustart')],
      ['Fertig! Nie zu zweit dasselbe Passwort nehmen.', 'Done! Never share one password between two people.', (s) => s.ring()],
    ],
  },
  backup: {
    tab: 'settings',
    steps: [
      ['Hier lernst du: Alles sichern und zurückholen.', 'You will learn: save everything and bring it back.'],
      ['"Download backup" speichert deine ganze Station in eine Datei.', '"Download backup" saves your whole station in one file.', async (s) => { await s.card('backup'); await s.ring('#bkDownload'); }],
      ['Heb sie gut auf, zum Beispiel auf einem USB-Stick.', 'Keep it safe, for example on a USB stick.'],
      ['Jetzt löschen wir zur Probe alle Knöpfe.', 'Now we delete all buttons as a trial.', async (s) => { await s.card('reset'); await s.click('#rsChains'); await s.wait(700); await s.click(dialog('button.p')); }],
      ['Alles weg! Keine Panik.', 'All gone! Do not panic.', async (s) => { await s.tab('dashboard'); await s.ring('#dashEmpty'); }],
      ['SSA² hat vorher von selbst ein Backup gemacht.', 'SSA² made a backup by itself before.', async (s) => { await s.tab('settings'); await s.ring('#bkRows tr'); }],
      ['Klick auf "Restore" und bestätige.', 'Click "Restore" and confirm.', async (s) => { await s.click({ css: '#bkRows tr button', text: 'Restore' }); await s.wait(900); await s.click(dialog('button.p')); await s.page.locator('#login').waitFor(); }],
      ['Alle müssen sich neu anmelden.', 'Everybody has to log in again.', (s) => login(s)],
      ['Die Knöpfe sind wieder da!', 'The buttons are back!', async (s) => { await s.page.locator('#shell').waitFor(); await s.tab('dashboard'); await s.ring('#groups .grp', '#groups .grp:nth-child(2)'); }],
      ['Fertig! Trotzdem ab und zu selbst ein Backup laden.', 'Done! Still, download a backup yourself now and then.', (s) => s.ring()],
    ],
  },
  'remote-access': {
    tab: 'settings',
    ready: portal,
    steps: [
      ['Hier lernst du: SSA² von unterwegs bedienen.', 'You will learn: use SSA² while you are away.'],
      ['Dazu gibt es das Caesar Portal. Es ist wie ein Pförtner im Internet.', 'The Caesar Portal does this. It is like a doorman on the internet.', (s) => s.card('remote')],
      ['Hak "Connect to the portal" an.', 'Tick "Connect to the portal".', (s) => s.click('#rmOn')],
      ['Die Adresse bekommst du von dem, der das Portal betreibt.', 'You get the address from the person who runs the portal.', async (s) => { await s.type('#rmUrl', 'wss://relay.example.org/dev'); await s.click('#rmSave'); await s.page.locator('#rmPairKey').waitFor(); }],
      ['SSA² zeigt jetzt Id und Schlüssel, aber nur dieses eine Mal!', 'SSA² now shows an id and a key, but only this once!', (s) => s.ring('#rmPair')],
      ['Beides trägst du am Portal ein. Dann kennen sich die zwei.', 'You enter both at the portal. Then the two know each other.'],
      ['Danach meldest du dich zweimal an: am Portal und bei SSA².', 'After that you log in twice: at the portal and at SSA².', (s) => s.ring()],
      ['Fertig! Am Router musst du nichts öffnen.', 'Done! You need not open anything in your router.'],
    ],
  },
  'ai-assistant': {
    tab: 'settings',
    steps: [
      ['Hier lernst du: Eine KI baut Knöpfe für dich.', 'You will learn: an AI builds buttons for you.'],
      ['SSA² schreibt den Text für die KI. Du kopierst ihn nur.', 'SSA² writes the text for the AI. You only copy it.', async (s) => { await s.card('assistant'); await s.pick('#aiWhat', 'new:main'); await s.ring('#aiWhat'); }],
      ['Schreib deinen Wunsch in normalen Worten.', 'Write your wish in plain words.', (s) => s.type('#aiWish', s.lang === 'de' ? 'Nur 20 m und 40 m. Vorher Verstärker aus.' : 'Only 20 m and 40 m. Amplifier off first.')],
      ['Ganz wichtig: die Regeln deiner Station.', 'Very important: the rules of your station.', (s) => s.type('#aiRules', s.lang === 'de' ? '- Verstärker aus, bevor die Antenne wechselt.' : '- Amplifier off before the antenna changes.')],
      ['"Make the text", kopieren und in deinen KI-Chat einfügen.', '"Make the text", copy it and paste it into your AI chat.', async (s) => { await s.click('#aiMake'); await s.page.locator('#aiOut').waitFor(); await s.ring('#aiOut'); }],
      ['Die Antwort der KI kommt hier hinein.', 'The answer of the AI goes in here.', async (s) => { await s.paste('#aiAnswer', await chat(s)); await s.click('#aiCheck'); await s.page.locator('dialog.import').waitFor(); }],
      ['SSA² prüft sie und zeigt, was jeder Knopf tun würde. Lies es!', 'SSA² checks it and shows what each button would do. Read it!', async (s) => { await s.click('#impDetails details summary'); await s.ring('#impDetails'); }],
      ['Erst wenn du zustimmst, wird etwas geändert.', 'Nothing is changed until you agree.', async (s) => { await s.ring(dialog('button.p')); }],
      ['Fertig! Eine KI kann sich irren: erst lesen, dann testen.', 'Done! An AI can be wrong: read first, then test.', (s) => s.ring()],
    ],
  },
  log: {
    before: async (st) => { await st.sim('dc3/demo-bpf', { reject: true }); await st.fire('demo-40m'); await st.sim('dc3/demo-bpf', { reject: false }); await st.fire('demo-amp-on'); },
    runs: true,
    steps: [
      ['Hier lernst du: Das Tagebuch von SSA² lesen.', 'You will learn: read the diary of SSA².'],
      ['Jemand drückt einen Knopf, zum Beispiel 40 m.', 'Somebody presses a button, for example 40 m.', async (s) => { await s.click(button('demo-40m')); await lit(s, 'demo-40m'); await s.ring(RUN); }],
      ['Im Log steht alles, was SSA² getan hat.', 'The log lists everything SSA² has done.', async (s) => { await s.tab('log'); await s.page.locator('#logRows tr').first().waitFor(); await s.ring('#logRows'); }],
      ['Wann, welcher Knopf, wer hat gedrückt.', 'When, which button, who pressed it.', (s) => s.ring('#logRows tr')],
      ['Rot heißt: Da ging etwas schief. Rechts steht, was.', 'Red means: something went wrong. On the right you read what.', (s) => s.ring('#logRows tr.err, #logRows tr:has(.err)')],
      ['Oben wählst du einen anderen Tag, bis zu 10 Tage zurück.', 'At the top you choose another day, up to 10 days back.', (s) => s.ring('#logDay')],
      ['Fertig! So findest du schnell heraus, was los war.', 'Done! This is how you find out quickly what happened.', (s) => s.ring()],
    ],
  },
};
