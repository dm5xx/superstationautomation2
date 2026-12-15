'use strict';

/** Webhook events with the texts the admin sees (server: ConfigValidator WEBHOOK_EVENTS). */
const WEBHOOK_EVENTS = [
  ['device-offline', 'Device offline'],
  ['device-online', 'Device back online'],
  ['run-failed', 'Chain failed'],
  ['override', 'TX override'],
  ['restore', 'Backup restored'],
];

/**
 * Settings > Notifications (phase 9, admin): webhooks in config settings.notifications.webhooks. Each one gets an
 * HTTP POST with JSON {event, time, text, content, ...} for the events it has ticked. "Test" sends one test message
 * (POST /api/notifications/test); the last delivery result comes from GET /api/notifications.
 */
class NotifyCard {
  constructor(live) {
    this.live = live;
    this.results = {};
    $('whAdd').addEventListener('click', () => this.edit(null));
    live.on('config', () => this.render());
  }

  async load() {
    try {
      this.results = (await Api.get('/api/notifications')).results;
    } catch (e) {
      Toast.show(e.message, 'err');
    }
    this.render();
  }

  #hooks() {
    const cfg = this.live.config;
    return cfg ? cfg.settings.notifications.webhooks : [];
  }

  render() {
    const hooks = this.#hooks();
    $('whEmpty').hidden = hooks.length > 0;
    $('whRows').replaceChildren(...hooks.map((w) => {
      const r = this.results[w.id];
      const last = r ? `${new Date(r.at).toLocaleString()}: ${r.ok ? `OK (HTTP ${r.status})` : `failed (${r.error})`}` : 'nothing sent yet';
      const test = el('button', { className: 'x', type: 'button', textContent: 'Test' });
      test.addEventListener('click', () => this.test(w.url, test));
      const edit = el('button', { className: 'x', type: 'button', textContent: 'Edit' });
      edit.addEventListener('click', () => this.edit(w));
      const del = el('button', { className: 'x d', type: 'button', textContent: 'Delete' });
      del.addEventListener('click', () => this.remove(w));
      const row = el('tr', {}, el('td', { textContent: w.name }), el('td', { className: 'pv br', textContent: w.url }),
        el('td', { className: 'l', textContent: w.events.map((e) => (WEBHOOK_EVENTS.find((x) => x[0] === e) || [e, e])[1]).join(', ') || 'no events' }),
        el('td', {}, el('span', { className: `b ${w.enabled ? 'connected' : 'disconnected'}`, textContent: w.enabled ? 'on' : 'off' })),
        el('td', { className: `l ${r && !r.ok ? 'err' : ''}`, textContent: last }),
        el('td', { className: 'w1' }, test), el('td', { className: 'w1' }, edit), el('td', { className: 'w1' }, del));
      row.dataset.webhook = w.name;
      return row;
    }));
  }

  async test(url, btn) {
    btn.disabled = true;
    try {
      const r = await Api.post('/api/notifications/test', { url });
      if (r.ok) Toast.show(`Test sent: HTTP ${r.status} in ${r.ms} ms.`);
      else Toast.show(`Test failed: ${r.error || `HTTP ${r.status}`}`, 'err', 8000);
    } catch (e) {
      Toast.show(e.message, 'err');
    } finally {
      btn.disabled = false;
    }
  }

  edit(hook) {
    const w = hook ? clone(hook) : { id: '', name: '', url: '', enabled: true, events: ['device-offline', 'device-online', 'run-failed'] };
    const name = el('input', { id: 'whName', value: w.name, required: true, maxLength: 60, placeholder: 'e.g. Shack chat' });
    const url = el('input', { id: 'whUrl', value: w.url, required: true, type: 'url', placeholder: 'https://...' });
    const enabled = el('input', { type: 'checkbox', id: 'whOn', checked: w.enabled });
    const boxes = WEBHOOK_EVENTS.map(([id, text]) => {
      const box = el('input', { type: 'checkbox', checked: w.events.includes(id) });
      box.dataset.event = id;
      return el('label', { className: 'chk' }, box, ` ${text}`);
    });
    const test = el('button', { className: 'x', type: 'button', textContent: 'Send test' });
    test.addEventListener('click', () => (url.reportValidity() ? this.test(url.value.trim(), test) : null));
    formDialog({
      title: hook ? `Webhook ${hook.name}` : 'New webhook',
      rows: [...field('Name', name), ...field('URL', url), el('span'), el('div', { className: 'row' }, test),
        el('span'), el('label', { className: 'chk' }, enabled, ' enabled'),
        el('span'), el('div', { className: 'evts' }, ...boxes),
        el('span'), el('p', { className: 'l', textContent: 'SSA² sends an HTTP POST with JSON: {event, time, text, content, device, run, user}. "text" and "content" hold the same sentence, so Slack, Discord, Mattermost, Home Assistant and Node-RED webhooks work without changes. A failed delivery is tried two more times.' })],
      onOk: async () => {
        const events = boxes.map((l) => l.querySelector('input')).filter((b) => b.checked).map((b) => b.dataset.event);
        Object.assign(w, { name: name.value.trim(), url: url.value.trim(), enabled: enabled.checked, events });
        await mutateConfig(this.live, (c) => {
          const list = c.settings.notifications.webhooks;
          if (!w.id) w.id = idFrom(w.name, list.map((x) => x.id), 'webhook');
          const i = list.findIndex((x) => x.id === w.id);
          if (i >= 0) list[i] = w;
          else list.push(w);
        });
        Toast.show(`${w.name} saved.`);
      },
    });
  }

  async remove(w) {
    if (!confirm(`Delete webhook ${w.name}?`)) return;
    try {
      await mutateConfig(this.live, (c) => {
        c.settings.notifications.webhooks = c.settings.notifications.webhooks.filter((x) => x.id !== w.id);
      });
      Toast.show(`${w.name} deleted.`);
    } catch (e) {
      Toast.show(e.message, 'err', 7000);
    }
  }
}
