'use strict';
const { EventEmitter } = require('node:events');

const TIMEOUT_MS = 5000;
const RETRY_MS = [2000, 10000]; // own choice (phase 9): two more tries, then the failure is kept and logged

/**
 * Webhook notifications (phase 9, user decisions 2026-12-15): settings.notifications.webhooks[] {id, name, url,
 * enabled, events}. Fed with every run-log entry (observe), it maps the entries to events:
 *   device-offline / device-online (DeviceWatch), run-failed (live run ended 'failed', not dry, not replaced or
 *   cancelled), override (run or bank view), restore (backup restore).
 * Body: JSON {event, time, text, content, app, device?, run?, user?}; "text" and "content" carry the same sentence
 * so Slack, Discord, Mattermost, Home Assistant and Node-RED accept it unchanged.
 * Delivery: POST, 5 s timeout, 2xx = ok, else two retries (2 s, 10 s). Last result per webhook in state().
 *
 * Events: 'state' (webhook id, result).
 */
class WebhookNotifier extends EventEmitter {
  /**
   * @param {{config:{get:()=>object}, http:import('./ports').IHttpClient, clock:import('./ports').IClock,
   *          timer:import('./ports').ITimer, app:{name:string, version:string}, onError?:(m:string)=>void,
   *          retryMs?:number[]}} deps
   */
  constructor({ config, http, clock, timer, app, onError = () => {}, retryMs = RETRY_MS }) {
    super();
    Object.assign(this, { config, http, clock, timer, app, onError, retryMs });
    this.results = new Map(); // webhook id -> {at, ok, status?, error?, event}
    this.closing = new AbortController();
  }

  /** Run-log entry -> notification (never throws; delivery runs in the background). */
  observe(entry) {
    const n = this.#map(entry);
    if (!n) return;
    const hooks = this.#hooks().filter((w) => w.enabled && w.events.includes(n.event));
    for (const w of hooks) this.#deliver(w, this.#payload(n, entry.t)).catch((e) => this.onError(`webhook ${w.name}: ${e.message}`));
  }

  /** Sends a test notification to `webhook` ({url, name}) once, without retries. @returns {{ok, status, ms}} */
  async test(webhook, { user } = {}) {
    const body = this.#payload({ event: 'test', text: `Test notification from SSA² (sent by ${user || 'a user'})` }, new Date(this.clock.now()).toISOString());
    const r = await this.#post(webhook.url, body);
    return { ok: r.status >= 200 && r.status < 300, status: r.status, ms: r.ms };
  }

  /** Last delivery result per webhook id. */
  state() {
    return Object.fromEntries(this.results);
  }

  close() {
    this.closing.abort(new Error('server stops'));
  }

  #hooks() {
    const n = this.config.get().settings.notifications;
    return n && Array.isArray(n.webhooks) ? n.webhooks : [];
  }

  #deviceName(id) {
    const d = this.config.get().devices.find((x) => x.id === id);
    return d ? d.name : id;
  }

  #map(e) {
    switch (e.event) {
      case 'device-offline':
        return { event: e.event, text: `${e.title} is offline: ${e.reason}`, device: { id: e.device, name: e.title } };
      case 'device-online':
        return { event: e.event, text: `${e.title} is back online after ${Math.round((e.ms || 0) / 1000)} s`, device: { id: e.device, name: e.title } };
      case 'end':
        if (e.result !== 'failed' || e.dry) return null;
        return {
          event: 'run-failed', text: `"${e.title}" failed${e.reason ? `: ${e.reason}` : ''}`, user: e.user || null,
          run: { id: e.run, buttonId: e.button, title: e.title },
        };
      case 'override': {
        const who = e.by || e.user || 'a user';
        const where = e.run ? `in "${e.title}"` : `(${e.reason || 'bank view'})`;
        return {
          event: 'override', text: `${who} overrode the unknown TX state of ${this.#deviceName(e.device)} ${where}`, user: who,
          device: { id: e.device, name: this.#deviceName(e.device) }, ...(e.run ? { run: { id: e.run, buttonId: e.button, title: e.title } } : {}),
        };
      }
      case 'restore':
        return { event: 'restore', text: `Backup restored by ${e.user || 'a user'}${e.from ? ` (backup from ${e.from})` : ''}`, user: e.user || null };
      default:
        return null;
    }
  }

  #payload(n, time) {
    return { event: n.event, time, text: n.text, content: n.text, app: `${this.app.name} ${this.app.version}`, ...(n.device ? { device: n.device } : {}), ...(n.run ? { run: n.run } : {}), ...(n.user ? { user: n.user } : {}) };
  }

  async #deliver(w, body) {
    let last = null;
    for (let i = 0; i <= this.retryMs.length; i++) {
      if (i > 0) {
        try {
          await this.timer.sleep(this.retryMs[i - 1], this.closing.signal);
        } catch {
          return; // server stops
        }
      }
      try {
        const r = await this.#post(w.url, body);
        if (r.status >= 200 && r.status < 300) {
          this.#result(w, { ok: true, status: r.status, event: body.event });
          return;
        }
        last = `HTTP ${r.status}`;
      } catch (e) {
        last = e.message;
      }
    }
    this.#result(w, { ok: false, error: last, event: body.event });
    this.onError(`webhook "${w.name}" failed for ${body.event}: ${last}`);
  }

  #post(url, body) {
    return this.http.request({
      method: 'POST', url, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' }, timeoutMs: TIMEOUT_MS,
    });
  }

  #result(w, r) {
    const res = { at: new Date(this.clock.now()).toISOString(), ...r };
    this.results.set(w.id, res);
    this.emit('state', w.id, res);
  }
}

module.exports = { WebhookNotifier };
