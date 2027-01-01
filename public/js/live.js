'use strict';
// Client state of the station: config (REST), devices, Flex radios, TX states and runs (WebSocket /live, see LiveHub).

/** "14.074" / "14.0745" MHz: at least three decimals, trailing zeros beyond them dropped. */
const fmtMHz = (hz) => (Number.isInteger(hz) ? (hz / 1e6).toFixed(6).replace(/(\.\d{3}\d*?)0+$/, '$1') : '?');

/**
 * Store + /live client. Events (CustomEvent, detail): 'link' (state 'online'|'connecting'|'offline'),
 * 'devices' (devices or TX states changed), 'radios', 'runs', 'run' (run), 'warning' (text), 'notice' (text), 'config' (config),
 * 'schedules' (timetable, countdowns), 'buttons' (blocked / active buttons), 'loggers' (contest loggers changed), 'loggedout', 'update' (UpdateChecker state), 'simulator' (built-in simulator state).
 */
class Live extends EventTarget {
  constructor() {
    super();
    this.devices = new Map(); // id -> {id, name, online, linked, status, ...}
    this.tx = {}; // id -> idle|tx|hold|unknown
    this.txSources = {}; // device id -> {ptt:boolean, flex:radioIds[]}
    this.radios = new Map(); // id -> {id, name, online, usable, interlock, ssaReady, tx, slices, transmitting, enabled, rule}
    this.runs = new Map(); // id -> public run object
    this.queued = 0;
    this.buttons = { blocked: {}, active: [] }; // blocked: id -> {text, pin?}, the chain would fail now; active: ids, relays are as the chain leaves them
    this.simulator = null; // {status, controlUrl, error, devices, radios}
    this.loggers = { state: null, at: 0 }; // contest loggers: LoggerRegistry.state() with rules, and when it came (Date.now)
    this.schedules = { zone: 'UTC', schedules: [], countdowns: [], missedCountdowns: [] }; // Scheduler.state() of the server: next times in ms
    this.config = null;
    this.revision = null;
    this.ws = null;
    this.running = false;
    this.retryMs = 1000;
    this.timer = null;
    this.ping = null;
  }

  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  on(type, fn) {
    this.addEventListener(type, (e) => fn(e.detail));
  }

  start() {
    this.running = true;
    this.#connect();
    this.loadConfig().catch(() => {});
  }

  stop() {
    this.running = false;
    clearTimeout(this.timer);
    clearInterval(this.ping);
    if (this.ws) this.ws.close();
    this.ws = null;
    this.devices.clear();
    this.radios.clear();
    this.runs.clear();
    this.config = null;
    this.revision = null;
  }

  async loadConfig() {
    const seq = (this.cfgSeq = (this.cfgSeq || 0) + 1);
    const r = await Api.get('/api/config');
    if (seq !== this.cfgSeq) return r; // a newer load or a save finished meanwhile: this answer may be older
    this.config = r.config;
    this.revision = r.revision;
    this.emit('config', this.config);
    return r;
  }

  /** Writes a changed config (needs the revision it was read with). Updates the store on success. */
  async saveConfig(config, revision = this.revision) {
    const r = await Api.put('/api/config', { revision, config });
    this.cfgSeq = (this.cfgSeq || 0) + 1; // a load that started before this save must not win
    this.config = config;
    this.revision = r.revision;
    this.emit('config', this.config);
    return r;
  }

  deviceName(id) {
    const d = this.config && this.config.devices.find((x) => x.id === id);
    return d ? d.name : id;
  }

  radioName(id) {
    const r = this.config && this.config.flexRadios.find((x) => x.id === id);
    return r ? r.name : id;
  }

  /** Live state of a contest logger, or undefined. */
  logger(id) {
    return this.loggers.state ? this.loggers.state.loggers.find((l) => l.id === id) : undefined;
  }

  /** Name of what a listener rule of `source` listens to. */
  sourceName(id, source) {
    if (source !== 'logger') return this.radioName(id);
    const l = this.config && this.config.loggers.find((x) => x.id === id);
    return l ? l.name : id;
  }

  /**
   * Link of a device for badges (phase 9): online with latency, HTTP fallback (WebSocket down), connecting (no
   * verdict yet) or offline. The DC3 API version (phase 13) goes into the title; an unknown major also into the text.
   * @returns {{cls:string, text:string, title:string, online:boolean}}
   */
  linkState(id) {
    const i = this.devices.get(id);
    if (!i || i.reach === 'connecting') return { cls: 'connecting', text: 'connecting', title: 'no answer yet', online: false };
    if (!i.online) return { cls: 'disconnected', text: 'offline', title: i.kind === 'ag' ? 'the Antenna Genius does not answer (see the log of SSA²)' : 'neither the WebSocket nor HTTP Get/ answers', online: false };
    const ms = Number.isFinite(i.latencyMs) ? ` · ${i.latencyMs} ms` : '';
    const api = i.api ? `; ${i.api.text}` : '';
    const odd = i.api && i.api.state === 'unknown-major' ? ` · API ${i.api.version}?` : '';
    if (i.via === 'http-fallback') {
      return { cls: 'connecting', text: `HTTP fallback${ms}${odd}`, title: `WebSocket down: commands go via HTTP, PTT pushes are missing${api}`, online: true };
    }
    return { cls: odd ? 'connecting' : 'connected', text: `online${ms}${odd}`, title: `online via ${{ http: 'HTTP', tcp: 'TCP' }[i.via] || 'WebSocket'}${ms ? `, latency${ms.slice(2)}` : ''}${api}`, online: true };
  }

  /** True when the device has a TX source (own PTT or a Flex of a rule chain): it can be blocked. */
  hasTx(id) {
    const s = this.txSources[id];
    return Boolean(s && (s.ptt || s.flex.length));
  }

  /** "PTT, hold 1000 ms · Flex: FLEX-6600" for a device. */
  txSourceText(d) {
    const s = this.txSources[d.id] || { ptt: d.txSource === 'ptt', flex: [] };
    const parts = [];
    if (s.ptt) parts.push(`PTT`);
    if (s.flex.length) parts.push(`Flex: ${s.flex.map((r) => this.radioName(r)).join(', ')}`);
    return parts.length ? `${parts.join(' · ')}, hold ${d.holdMs} ms` : 'none';
  }

  activeRunOf(buttonId) {
    for (const r of this.runs.values()) if (!r.final && !r.dryRun && r.buttonId === buttonId) return r;
    return null;
  }

  #connect() {
    if (!this.running) return;
    this.emit('link', 'connecting');
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/live`);
    this.ws = ws;
    ws.onopen = () => {
      this.retryMs = 1000;
      this.emit('link', 'online');
      clearInterval(this.ping);
      this.ping = setInterval(() => { if (ws.readyState === 1) ws.send('ping'); }, 25000);
    };
    ws.onmessage = (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      this.#message(m);
    };
    ws.onclose = async () => {
      clearInterval(this.ping);
      if (this.ws !== ws) return;
      this.ws = null;
      if (!this.running) return;
      this.emit('link', 'offline');
      // 4001 = this session ended; after a server restart the upgrade is refused (1006). Still logged in (e.g. own
      // password changed: new session cookie)? Then reconnect, else back to the login.
      const state = await Api.get('/api/auth/state').catch(() => null);
      if (!this.running || this.ws) return;
      if (state && !state.user) {
        this.emit('loggedout');
        return;
      }
      this.timer = setTimeout(() => this.#connect(), this.retryMs);
      this.retryMs = Math.min(this.retryMs * 2, 10000);
    };
  }

  #message(m) {
    switch (m.type) {
      case 'hello':
        this.devices = new Map(m.devices.map((d) => [d.id, d]));
        this.tx = m.tx || {};
        this.txSources = m.txSources || {};
        this.radios = new Map((m.radios || []).map((r) => [r.id, r]));
        this.runs = new Map(m.runs.map((r) => [r.id, r]));
        this.queued = m.queued;
        if (m.buttons) this.buttons = m.buttons;
        this.loggers = { state: m.loggers || null, at: Date.now() };
        this.emit('devices');
        this.emit('radios');
        this.emit('loggers');
        this.emit('runs');
        this.emit('buttons');
        if (m.update) this.emit('update', m.update);
        this.simulator = m.simulator || null;
        this.emit('simulator', this.simulator);
        if (m.schedules) this.schedules = m.schedules;
        this.emit('schedules');
        if (m.revision !== this.revision) this.loadConfig().catch(() => {});
        break;
      case 'device':
        if (m.device.online && !(this.devices.get(m.device.id) || {}).online) DeviceLabels.refresh(m.device.id);
        this.devices.set(m.device.id, m.device);
        this.emit('devices');
        break;
      case 'tx':
        this.tx[m.id] = m.state;
        this.emit('devices');
        break;
      case 'txSources':
        this.txSources = m.sources;
        this.emit('devices');
        break;
      case 'flex':
        this.radios.set(m.radio.id, m.radio);
        this.emit('radios');
        break;
      case 'schedules':
        this.schedules = m.schedules;
        this.emit('schedules');
        break;
      case 'loggers':
        this.loggers = { state: m.loggers, at: Date.now() };
        this.emit('loggers');
        break;
      case 'run':
        this.runs.set(m.run.id, m.run);
        this.queued = m.queued;
        this.#trim();
        this.emit('run', m.run);
        break;
      case 'buttons':
        this.buttons = m.buttons;
        this.emit('buttons');
        break;
      case 'warning':
        this.emit('warning', m.text);
        break;
      case 'notice':
        this.emit('notice', m.text);
        break;
      case 'update':
        this.emit('update', m.update);
        break;
      case 'simulator':
        this.simulator = m.simulator;
        this.emit('simulator', m.simulator);
        break;
      case 'config':
        if (m.revision !== this.revision) this.loadConfig().catch(() => {});
        break;
      default:
    }
  }

  /** Keeps the newest 30 finished runs, like the server. */
  #trim() {
    const finished = [...this.runs.values()].filter((r) => r.final).sort((a, b) => b.endedAt - a.endedAt);
    for (const r of finished.slice(30)) this.runs.delete(r.id);
  }
}
