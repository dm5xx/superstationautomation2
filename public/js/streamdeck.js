'use strict';
// StreamDeck dialog (Dashboard > "StreamDeck ...", Settings > StreamDeck): the plugin file for the Elgato software with the
// address of this SSA², and a StreamDeck on the screen that shows and does what a real one would (WebSocket /deck).

const DECK_RETRY_MS = 3000;

/** A StreamDeck on the page. Same messages as the plugin in src/streamdeck. */
class DeckPicture {
  /** @param {HTMLElement} box @param {(text:string)=>void} tell state of the line, '' = all well */
  constructor(box, tell) {
    this.box = box;
    this.tell = tell;
    this.socket = null;
  }

  show(size, dashboard) {
    this.close();
    const { columns, rows } = size;
    this.dashboard = dashboard;
    this.keys = Array.from({ length: columns * rows }, (_, i) => {
      const img = el('img', { alt: '', draggable: false });
      const key = el('button', { type: 'button', className: 'dkey', disabled: true }, img);
      key.dataset.key = String(i);
      key.addEventListener('click', () => this.socket && this.socket.send(JSON.stringify({ type: 'press', key: i, rev: this.rev })));
      return key;
    });
    this.box.replaceChildren(...this.keys);
    this.box.style.setProperty('--cols', String(columns));
    this.tell('Connecting ...');
    const s = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/deck`);
    s.addEventListener('open', () => {
      if (this.opening !== s) return;
      this.socket = s;
      s.send(JSON.stringify({ type: 'hello', columns, rows, dashboard }));
    });
    s.addEventListener('message', (e) => {
      if (this.socket === s) this.#message(JSON.parse(e.data));
    });
    s.addEventListener('close', () => {
      if (this.opening !== s) return;
      this.socket = null;
      for (const k of this.keys) { // old pictures would be a lie
        k.disabled = true;
        k.removeAttribute('aria-label');
        k.firstChild.removeAttribute('src');
      }
      this.tell('Not connected to SSA². Trying again ...');
      this.retry = setTimeout(() => this.show(size, this.dashboard), DECK_RETRY_MS);
    });
    this.opening = s;
  }

  #message(m) {
    if (m.type === 'place') this.dashboard = m.dashboard; // shown again after a lost connection
    if (m.type !== 'keys') return;
    this.rev = m.rev;
    this.tell('');
    for (const [i, { svg, text, press }] of Object.entries(m.keys)) {
      const key = this.keys[i];
      key.firstChild.src = DeckArt.dataUrl(svg);
      key.setAttribute('aria-label', text || 'empty key');
      key.disabled = !press;
    }
  }

  close() {
    clearTimeout(this.retry);
    const s = this.opening;
    this.opening = null;
    this.socket = null;
    if (s) s.close();
  }
}

const isLocalHost = (host) => ['127.0.0.1', 'localhost', '[::1]'].includes(host);
/** What was typed as an address; "shack-pc:3000" means http://. null = no address. */
function typedAddress(text) {
  const t = text.trim();
  try {
    const url = new URL(/^[a-z]+:\/\//i.test(t) ? t : `http://${t}`);
    const aName = /[.:]/.test(t.replace(/^[a-z]+:\/\//i, '')) || url.hostname === 'localhost'; // one bare word is a typing error
    return /^https?:$/.test(url.protocol) && aName ? url : null;
  } catch {
    return null;
  }
}

const StreamDeckDialog = {
  async open(live, dashboardId = null) {
    let decks;
    let lan;
    let portal;
    try {
      ({ decks, lan, portal } = await Api.get('/api/streamdeck'));
    } catch (e) {
      Toast.show(e.message, 'err');
      return;
    }
    const cfg = live.config;
    const dashboard = el('select', { id: 'sdDash' }, ...cfg.dashboards.map((d) => opt(d.id, d.name, d.id === dashboardId)));
    const address = el('input', { id: 'sdAddress', value: portal ? '' : location.origin, placeholder: 'http://192.168.1.10:3000', spellcheck: false });
    const hint = el('p', { className: 'l warn full', id: 'sdLocal' });
    const get = el('a', { className: 'x p', id: 'sdGet', download: 'SSA2.streamDeckPlugin', textContent: 'Download for the StreamDeck' });
    const size = el('select', { id: 'sdSize' }, ...decks.map((d) => opt(d.id, d.name)));
    const state = el('p', { className: 'l', id: 'sdState', role: 'status' });
    const box = el('div', { className: 'deckbox', id: 'sdKeys' });
    const picture = new DeckPicture(box, (text) => { state.textContent = text; });
    const close = el('button', { className: 'x', type: 'button', textContent: 'Close' });

    const refresh = () => {
      const url = typedAddress(address.value);
      const throughPortal = portal && (!address.value.trim() || (url && url.host === location.host));
      const ok = Boolean(url) && !throughPortal;
      get.classList.toggle('off', !ok);
      if (ok) get.href = `/api/streamdeck/plugin?address=${encodeURIComponent(url.origin)}&dashboard=${encodeURIComponent(dashboard.value)}`;
      else get.removeAttribute('href');
      const allow = 'switch on "Allow access from other computers in the LAN" (Settings > Network) and restart SSA²';
      hint.textContent = throughPortal ? 'You are here over the Caesar Portal. The StreamDeck cannot use the portal: enter the address SSA² has in your own network, for example http://192.168.1.10:3000'
        : !url ? 'This is not an address. Example: http://192.168.1.10:3000'
          : isLocalHost(url.hostname) ? `This address works when the StreamDeck is connected to this computer. For another computer, enter the address of this one in the network${lan ? '' : ` and ${allow}`}.`
            : lan ? '' : `SSA² answers only on its own computer now. First ${allow}. Otherwise the StreamDeck stays at "SSA² not connected".`;
      hint.hidden = !hint.textContent;
    };
    const preview = () => picture.show(decks.find((d) => d.id === size.value), dashboard.value);
    get.addEventListener('click', (e) => { if (get.classList.contains('off')) e.preventDefault(); });
    address.addEventListener('input', refresh);
    dashboard.addEventListener('change', () => { refresh(); preview(); });
    size.addEventListener('change', preview);
    close.addEventListener('click', () => dlg.close());

    const dlg = el('dialog', { className: 'wide', id: 'sdDialog' },
      el('h2', {}, 'StreamDeck', Help.icon('streamdeck')),
      el('ol', { className: 'sdsteps' },
        el('li', { textContent: 'Do this on the computer with the StreamDeck. The StreamDeck software of Elgato (7.1 or newer) must be installed.' }),
        el('li', {}, get, el('span', { className: 'l', textContent: ' one file, made for this SSA²' })),
        el('li', { textContent: 'Double-click the file. Say yes to the questions of the Elgato software. The keys appear.' })),
      el('div', { className: 'form' }, ...field('Start with', dashboard), ...field('Address of SSA²', address), hint),
      el('h3', { textContent: 'Try it here' }),
      el('p', { className: 'l', textContent: 'This StreamDeck is real: a click on a key switches your station.' }),
      el('div', { className: 'form' }, ...field('Size', size)),
      box, state, el('div', { className: 'row' }, close));
    dlg.addEventListener('close', () => { picture.close(); dlg.remove(); });
    document.body.append(dlg);
    refresh();
    dlg.showModal();
    preview();
  },
};
