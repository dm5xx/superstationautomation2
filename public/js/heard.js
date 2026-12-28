'use strict';
/* exported Heard */

/**
 * Drop-downs with what SSA² hears in the network (user decision 2026-12-28), for the forms that add a FlexRadio or a
 * contest logger. Picking an entry fills the form; everything can still be typed by hand.
 */
const Heard = {
  FRESH_MS: 120000, // a logger silent for longer is not offered (PC renamed, program closed)
  RENEW_MS: 60000, // the server stops listening for a form after 3 min; an open form asks again

  /** Radios that announce themselves (UDP 4992). `onPick({name, host, port})`. `memo`: keeps the result while a wizard redraws. */
  radios(onPick, memo = {}) {
    const list = el('select', { className: 'heard', id: 'flexHeard' });
    const again = el('button', { className: 'x', type: 'button', textContent: 'Search again' });
    const show = () => {
      const { found, error } = memo;
      again.disabled = memo.busy;
      list.replaceChildren(opt('', memo.busy ? 'Listening for radios …' : error || (found.length ? `Choose a radio (${found.length} heard)` : 'No radio heard')),
        ...(memo.busy || !found ? [] : found.map((f, i) => opt(String(i), `${f.name} · ${[f.model, f.callsign].filter(Boolean).join(' · ')} · ${f.host}${f.configured ? ` (already here as ${f.configured.name})` : ''}`, false, Boolean(f.configured)))));
      list.disabled = memo.busy || !found || !found.length;
    };
    memo.show = show; // a redrawn form gets the answer of the search that is still running
    const search = async () => {
      Object.assign(memo, { busy: true, error: '' });
      memo.show();
      try {
        const res = await Api.post('/api/discovery/scan', { flex: true, dc3: false });
        memo.found = res.flex;
        if (!res.flex.length && res.errors.length) memo.error = res.errors[0]; // port taken by another program: not "no radio"
      } catch (e) {
        Object.assign(memo, { found: [], error: e.message });
      }
      memo.busy = false;
      memo.show();
    };
    again.addEventListener('click', search);
    list.addEventListener('change', () => { if (list.value !== '') onPick(memo.found[Number(list.value)]); });
    if (memo.found || memo.busy) show(); else search();
    return el('span', { className: 'row tight' }, list, again);
  },

  /** Contest loggers that send and are not set up yet; follows new packets while the form is open. `onPick(station)`. */
  loggers(live, onPick) {
    const { port } = live.config.settings.logger;
    const list = el('select', { className: 'heard', id: 'lgFound' });
    let shown = null;
    const show = () => {
      const { state } = live.loggers;
      const heard = ((state && state.heard) || []).filter((h) => !h.refused && state.now - h.lastAt < Heard.FRESH_MS);
      const key = JSON.stringify([heard.map((h) => [h.station, h.app, h.address]), state && state.error]);
      if (key === shown) return; // an open drop-down is not redrawn by every packet
      shown = key;
      const { value } = list;
      list.replaceChildren(opt('', heard.length ? `Choose a logger (${heard.length} heard)` : state && state.error ? `UDP ${port} not open: ${state.error}` : `Listening on UDP ${port}, nothing heard yet …`),
        ...heard.map((h) => opt(h.station, `${h.station} · ${h.app || 'N1MM format'} · ${h.address}`)));
      list.value = heard.some((h) => h.station === value) ? value : '';
      list.disabled = !heard.length;
    };
    const listen = () => Api.post('/api/loggers/listen').catch((e) => Toast.show(e.message, 'err'));
    const timers = [setInterval(() => (list.isConnected ? show() : timers.forEach(clearInterval)), 500), setInterval(listen, Heard.RENEW_MS)];
    list.addEventListener('change', () => { if (list.value) onPick(list.value); });
    show();
    listen();
    return list;
  },
};
