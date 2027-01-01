'use strict';
// Settings of the SSA² key in the Elgato software: one address for all keys.
window.connectElgatoStreamDeckSocket = (port, uuid, event) => {
  const input = document.getElementById('address');
  const note = document.getElementById('note');
  const host = new WebSocket(`ws://127.0.0.1:${port}`);
  let settings = {};
  const send = (m) => host.send(JSON.stringify(m));
  host.addEventListener('open', () => {
    send({ event, uuid });
    send({ event: 'getGlobalSettings', context: uuid });
  });
  host.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.event !== 'didReceiveGlobalSettings') return;
    settings = m.payload.settings || {};
    if (document.activeElement !== input) input.value = settings.address || '';
  });
  input.addEventListener('change', () => {
    const text = input.value.trim();
    let address = null;
    try {
      const url = new URL(/^https?:\/\//i.test(text) ? text : `http://${text}`);
      address = url.origin;
    } catch { /* told below */ }
    note.textContent = address ? 'Saved.' : 'This is not an address. Example: http://192.168.1.10:3000';
    if (!address) return;
    input.value = address;
    settings = { ...settings, address };
    send({ event: 'setGlobalSettings', context: uuid, payload: settings });
  });
};
