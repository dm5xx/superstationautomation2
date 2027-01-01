'use strict';
const { Issues } = require('./Issues');
const L = require('./Limits');
const DeckArt = require('../shared/DeckArt');
const ScheduleTimes = require('../shared/ScheduleTimes');

const ID = /^[A-Za-z0-9_-]{1,40}$/;
const HOST = /^[A-Za-z0-9.-]{1,253}$/;
const COLOR = /^#[0-9a-fA-F]{6}$/;
// a.b[0].c, optionally with a leading "$."
const JSON_PATH = /^(\$\.)?[A-Za-z_][\w-]*(\.[A-Za-z_][\w-]*|\[\d+\])*$/;
const IPV4 = /^((25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(25[0-5]|2[0-4]\d|1?\d?\d)$/;
const ANTENNA = /^[^\s=|]{1,15}$/; // a value of rxant / txant in the slice status, e.g. ANT1, RX_A, XVTA
const SLICES = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
const LOGGER_RADIOS = ['R1', 'R2'];
const COMPARE = ['eq', 'ne', 'lt', 'gt', 'le', 'ge'];
/** Webhook events (phase 9, user decisions 2026-12-15): device outage/return, failed live run, override, restore. */
const WEBHOOK_EVENTS = ['device-offline', 'device-online', 'run-failed', 'override', 'restore'];

/**
 * Validates the whole station configuration (config.json, schema version CURRENT): devices, Flex radios and contest
 * loggers (at most 8 each), listener rules (any number), buttons with their chains, dashboards (at least one) and their groups, station settings {updateCheck, stationRules, network?, simulator,
 * notifications}. Devices carry their link watch (heartbeat, fail limit) and optional offline / online chains.
 * Cross references (device of a step, bank/pin inside the device limits, button of a rule or group) are checked too,
 * and so are simulated devices/radios (host 127.0.0.1, own unique port, at most 16 banks). Data shapes: architecture.md.
 */
class ConfigValidator {
  /** @returns {{path:string,message:string}[]} */
  validate(config) {
    const is = new Issues();
    if (!is.object(config, '$')) return is.list;
    is.int(config.schemaVersion, 'schemaVersion', 1, Number.MAX_SAFE_INTEGER);
    const devices = this.#list(is, config.devices, 'devices', (d, p) => this.#device(is, d, p));
    devices.forEach((d, i) => { // the same port twice: two names that switch the same antenna
      const same = d && d.kind === 'ag' && devices.slice(0, i).find((x) => x && x.kind === 'ag' && x.agPort === d.agPort && x.port === d.port && String(x.host).toLowerCase() === String(d.host).toLowerCase());
      if (same) is.add(`devices[${i}].agPort`, `port ${d.agPort === 2 ? 'B' : 'A'} of this Antenna Genius is "${same.name}" already`);
    });
    const radios = this.#list(is, config.flexRadios, 'flexRadios', (r, p) => this.#radio(is, r, p));
    if (radios.length > L.MAX_FLEX_RADIOS) is.add('flexRadios', `at most ${L.MAX_FLEX_RADIOS} Flex radios`);
    const loggers = this.#list(is, config.loggers, 'loggers', (l, p) => this.#logger(is, l, p));
    if (loggers.length > L.MAX_LOGGERS) is.add('loggers', `at most ${L.MAX_LOGGERS} loggers`);
    is.unique(loggers, 'station', 'loggers');
    const ctx = {
      // first entry wins for a duplicate id (the duplicate itself is reported by #list)
      devices: new Map(devices.filter((d) => d && typeof d.id === 'string').reverse().map((d) => [d.id, d])),
      radios: new Set(radios.filter((r) => r && typeof r.id === 'string').map((r) => r.id)),
    };
    const buttons = this.#list(is, config.buttons, 'buttons', (b, p) => this.#button(is, b, p, ctx));
    const buttonIds = new Set(buttons.filter((b) => b && typeof b.id === 'string').map((b) => b.id));
    const grouped = new Map(); // button id -> group name (a button belongs to one group at most)
    const dashboards = this.#list(is, config.dashboards, 'dashboards', (d, p) => {
      is.string(d.id, `${p}.id`, { pattern: ID });
      is.string(d.name, `${p}.name`, { max: 60 });
    });
    if (Array.isArray(config.dashboards) && !dashboards.length) is.add('dashboards', 'needs at least one dashboard');
    const dashboardIds = new Set(dashboards.filter(Boolean).map((d) => d.id));
    this.#list(is, config.groups, 'groups', (g, p) => {
      this.#group(is, g, p, buttonIds, grouped);
      if (is.string(g.dashboardId, `${p}.dashboardId`, { pattern: ID }) && !dashboardIds.has(g.dashboardId)) is.add(`${p}.dashboardId`, `dashboard "${g.dashboardId}" does not exist`);
    });
    if (is.object(config.settings, 'settings')) {
      is.bool(config.settings.updateCheck, 'settings.updateCheck');
      is.string(config.settings.stationRules, 'settings.stationRules', { max: L.MAX_STATION_RULES, allowEmpty: true });
      if (is.string(config.settings.locator, 'settings.locator', { max: 6, allowEmpty: true }) && config.settings.locator && !ScheduleTimes.LOCATOR.test(config.settings.locator)) is.add('settings.locator', 'must be a locator such as JO62 or JO62qm');
      const net = config.settings.network; // optional (phase 6): where the server listens after the next start
      if (net !== undefined && is.object(net, 'settings.network')) {
        is.bool(net.lan, 'settings.network.lan');
        is.int(net.port, 'settings.network.port', 1, 65535);
      }
      if (is.object(config.settings.logger, 'settings.logger')) {
        is.bool(config.settings.logger.enabled, 'settings.logger.enabled');
        is.int(config.settings.logger.port, 'settings.logger.port', 1, 65535);
      }
      if (is.object(config.settings.simulator, 'settings.simulator')) {
        is.int(config.settings.simulator.controlPort, 'settings.simulator.controlPort', 1, 65535);
      }
      if (is.object(config.settings.notifications, 'settings.notifications')) this.#webhooks(is, config.settings.notifications.webhooks);
    }
    this.#simPorts(is, config);
    devices.forEach((d, i) => this.#deviceChains(is, d, `devices[${i}]`, buttons));
    const sources = { flex: ctx.radios, logger: new Set(loggers.filter((l) => l && typeof l.id === 'string').map((l) => l.id)) };
    this.#list(is, config.rules, 'rules', (rule, p) => this.#rule(is, rule, p, sources, buttonIds));
    const schedules = this.#list(is, config.schedules, 'schedules', (s, p) => this.#schedule(is, s, p, buttonIds, config.settings));
    if (schedules.length > L.MAX_SCHEDULES) is.add('schedules', `at most ${L.MAX_SCHEDULES} schedules`);
    return is.list;
  }

  /** See shared/ScheduleTimes.js; every field is always there, `kind` says which ones count. */
  #schedule(is, s, p, buttonIds, settings) {
    is.string(s.id, `${p}.id`, { pattern: ID });
    is.string(s.name, `${p}.name`, { max: 60 });
    is.bool(s.enabled, `${p}.enabled`);
    is.bool(s.utc, `${p}.utc`);
    if (is.string(s.buttonId, `${p}.buttonId`, { pattern: ID }) && !buttonIds.has(s.buttonId)) is.add(`${p}.buttonId`, `button "${s.buttonId}" does not exist`);
    is.oneOf(s.kind, `${p}.kind`, ['weekly', 'once', 'sun']);
    is.string(s.time, `${p}.time`, { pattern: /^([01]\d|2[0-3]):[0-5]\d$/ });
    if (is.array(s.days, `${p}.days`)) {
      if (s.days.some((d) => !Number.isInteger(d) || d < 0 || d > 6) || new Set(s.days).size !== s.days.length) is.add(`${p}.days`, 'must be days from 0 (Sunday) to 6');
      else if (s.kind !== 'once' && !s.days.length) is.add(`${p}.days`, 'choose at least one day');
    }
    if (is.string(s.date, `${p}.date`, { max: 10, allowEmpty: s.kind !== 'once' }) && s.date) {
      const t = /^\d{4}-\d{2}-\d{2}$/.test(s.date) ? new Date(`${s.date}T00:00:00Z`) : new Date(NaN);
      if (Number.isNaN(t.getTime()) || t.toISOString().slice(0, 10) !== s.date) is.add(`${p}.date`, 'must be a date YYYY-MM-DD');
    }
    is.oneOf(s.event, `${p}.event`, ['rise', 'set']);
    is.int(s.offsetMin, `${p}.offsetMin`, -L.MAX_SUN_OFFSET_MIN, L.MAX_SUN_OFFSET_MIN);
    if (s.kind === 'sun' && !(settings && settings.locator)) is.add(`${p}.event`, 'needs your locator (sunrise and sunset depend on the place)');
  }

  assertValid(config) {
    const issues = this.validate(config);
    if (issues.length) {
      const is = new Issues();
      is.list = issues;
      is.throwIfAny();
    }
    return config;
  }

  #list(is, v, path, each) {
    if (!is.array(v, path)) return [];
    v.forEach((item, i) => {
      if (is.object(item, `${path}[${i}]`)) each(item, `${path}[${i}]`);
    });
    is.unique(v, 'id', path);
    return v;
  }

  #device(is, d, p) {
    is.string(d.id, `${p}.id`, { pattern: ID });
    is.string(d.name, `${p}.name`, { max: 60 });
    is.oneOf(d.kind, `${p}.kind`, ['dc3', 'ag']);
    const ag = d.kind === 'ag'; // one port of a 4O3A Antenna Genius: relay n of its only bank = antenna n
    if (ag) is.string(d.host, `${p}.host`, { pattern: HOST });
    else this.#host(is, d.host, `${p}.host`);
    is.int(d.port, `${p}.port`, 1, 65535);
    is.oneOf(d.transport, `${p}.transport`, ag ? ['tcp'] : ['ws', 'http']);
    is.int(d.banks, `${p}.banks`, 1, ag ? 1 : L.MAX_BANKS);
    if (ag) is.int(d.agPort, `${p}.agPort`, 1, 2);
    else if (d.agPort !== undefined) is.add(`${p}.agPort`, 'is only for an Antenna Genius');
    is.oneOf(d.txSource, `${p}.txSource`, ['none', 'ptt']);
    is.int(d.holdMs, `${p}.holdMs`, 0, L.MAX_HOLD_MS);
    is.int(d.heartbeatMs, `${p}.heartbeatMs`, L.MIN_HEARTBEAT_MS, L.MAX_HEARTBEAT_MS);
    is.int(d.failLimit, `${p}.failLimit`, 1, L.MAX_FAIL_LIMIT);
    is.int(d.offlineAfterMs, `${p}.offlineAfterMs`, 0, L.MAX_TIMEOUT_MS);
    this.#pos(is, d.pos, `${p}.pos`);
    if (is.bool(d.simulated, `${p}.simulated`) && d.simulated) {
      if (ag) is.add(`${p}.simulated`, 'the built-in simulator has no Antenna Genius');
      if (d.host !== L.SIM_HOST) is.add(`${p}.host`, `a simulated device runs on ${L.SIM_HOST}`);
      if (Number.isInteger(d.banks) && d.banks > L.MAX_SIM_BANKS) is.add(`${p}.banks`, `a simulated device has at most ${L.MAX_SIM_BANKS} banks`);
    }
  }

  /**
   * Host name or IPv4 address of a DC3 device. Its connection builds ws:// and http:// addresses from it, so
   * everything the URL parser refuses is refused here (192.168.1.300, 1.2.3.4.5, wt32.1: a last part made of digits
   * must be an IPv4 address); `new WebSocket()` would throw on it. Antenna Genius and Flex radios use plain TCP,
   * where such a host is merely offline: they keep the pattern only (a stricter rule would send a station with
   * such a stored host into recovery mode).
   */
  #host(is, host, path) {
    if (!is.string(host, path, { pattern: HOST })) return false;
    try {
      new URL(`ws://${host}:1/`);
      return true;
    } catch {
      return is.add(path, 'must be a host name or an IPv4 address such as 192.168.1.30');
    }
  }

  /**
   * offlineButtonId / onlineButtonId: null or an existing button. The offline chain must not switch the device
   * itself (it is offline when the chain runs).
   */
  #deviceChains(is, d, p, buttons) {
    if (!d) return;
    for (const key of ['offlineButtonId', 'onlineButtonId']) {
      const id = d[key];
      if (id === null) continue;
      if (!is.string(id, `${p}.${key}`, { pattern: ID })) continue;
      const b = buttons.find((x) => x && x.id === id);
      if (!b) is.add(`${p}.${key}`, `button "${id}" does not exist`);
      else if (key === 'offlineButtonId' && switchesDevice(b, d.id)) {
        is.add(`${p}.${key}`, `"${b.title}" switches ${d.name || d.id} itself, which is offline when the chain runs`);
      }
    }
  }

  #webhooks(is, list) {
    if (!is.array(list, 'settings.notifications.webhooks')) return;
    if (list.length > L.MAX_WEBHOOKS) is.add('settings.notifications.webhooks', `at most ${L.MAX_WEBHOOKS} webhooks`);
    list.forEach((w, i) => {
      const p = `settings.notifications.webhooks[${i}]`;
      if (!is.object(w, p)) return;
      is.string(w.id, `${p}.id`, { pattern: ID });
      is.string(w.name, `${p}.name`, { max: 60 });
      is.url(w.url, `${p}.url`);
      is.bool(w.enabled, `${p}.enabled`);
      if (!is.array(w.events, `${p}.events`)) return;
      w.events.forEach((e, j) => is.oneOf(e, `${p}.events[${j}]`, WEBHOOK_EVENTS));
      if (new Set(w.events).size !== w.events.length) is.add(`${p}.events`, 'an event is listed twice');
    });
    is.unique(list, 'id', 'settings.notifications.webhooks');
  }

  /** Every simulated device/radio needs its own port, different from the simulator page. */
  #simPorts(is, config) {
    const seen = new Map();
    const control = config.settings && config.settings.simulator && config.settings.simulator.controlPort;
    const check = (list, path) => (Array.isArray(list) ? list : []).forEach((x, i) => {
      if (!x || x.simulated !== true || !Number.isInteger(x.port)) return;
      const p = `${path}[${i}].port`;
      if (x.port === control) is.add(p, `port ${x.port} is used by the simulator page`);
      else if (seen.has(x.port)) is.add(p, `port ${x.port} is already used by simulated ${seen.get(x.port)}`);
      else seen.set(x.port, `"${x.name}"`);
    });
    check(config.devices, 'devices');
    check(config.flexRadios, 'flexRadios');
  }

  /** Place in the Overview topology (phase 11): null (automatic) or {x, y}, both 0-1 of the drawing area. */
  #pos(is, pos, p) {
    if (pos === null) return;
    if (!is.object(pos, p)) return;
    for (const k of ['x', 'y']) {
      if (typeof pos[k] !== 'number' || !Number.isFinite(pos[k]) || pos[k] < 0 || pos[k] > 1) is.add(`${p}.${k}`, 'must be a number from 0 to 1');
    }
    const extra = Object.keys(pos).filter((k) => k !== 'x' && k !== 'y');
    if (extra.length) is.add(p, `unknown field ${extra.join(', ')}`);
  }

  #radio(is, r, p) {
    is.string(r.id, `${p}.id`, { pattern: ID });
    is.string(r.name, `${p}.name`, { max: 60 });
    is.string(r.host, `${p}.host`, { pattern: HOST });
    is.int(r.port, `${p}.port`, 1, 65535);
    is.int(r.settleMs, `${p}.settleMs`, 0, L.MAX_SETTLE_MS);
    is.int(r.quietMs, `${p}.quietMs`, 0, L.MAX_QUIET_MS);
    is.bool(r.rulesEnabled, `${p}.rulesEnabled`);
    is.bool(r.enabled, `${p}.enabled`);
    if (r.program !== null && is.object(r.program, `${p}.program`)) { // multiFLEX: rules follow this program only
      is.string(r.program.clientId, `${p}.program.clientId`, { max: 80 });
      is.string(r.program.name, `${p}.program.name`, { max: 80 });
    }
    if (r.rules !== undefined) is.add(`${p}.rules`, 'rules belong into the common list "rules"');
    this.#pos(is, r.pos, `${p}.pos`);
    if (is.bool(r.simulated, `${p}.simulated`) && r.simulated && r.host !== L.SIM_HOST) {
      is.add(`${p}.host`, `a simulated radio runs on ${L.SIM_HOST}`);
    }
  }

  /** Contest logger: `station` is the station name in its packets, or "ip <address>". */
  #logger(is, l, p) {
    is.string(l.id, `${p}.id`, { pattern: ID });
    is.string(l.name, `${p}.name`, { max: 60 });
    is.string(l.station, `${p}.station`, { max: 40 });
    is.int(l.quietMs, `${p}.quietMs`, 0, L.MAX_QUIET_MS);
    is.bool(l.rulesEnabled, `${p}.rulesEnabled`);
  }

  /**
   * Listener rule: source 'flex' (FlexRadios) or 'logger' (radioIds = loggers, slices = its radios R1 / R2, rxAnt = the antenna
   * number it reports, run / role = what the operator does there, '' = any). radioIds null = all radios, slices 'tx' = the TX slice or a list of slice letters, rxAnt / txAnt
   * '' = any antenna, offButtonId null = nothing to switch off. Overlapping ranges are allowed (first rule wins).
   */
  #rule(is, r, p, sources, buttonIds) {
    is.string(r.id, `${p}.id`, { pattern: ID });
    is.string(r.name, `${p}.name`, { max: 60 });
    is.bool(r.enabled, `${p}.enabled`);
    is.oneOf(r.source, `${p}.source`, Object.keys(sources));
    const logger = r.source === 'logger';
    const radioIds = logger ? sources.logger : sources.flex;
    const what = logger ? 'logger' : 'radio';
    this.#hzRange(is, r, p);
    if (r.radioIds !== null && is.array(r.radioIds, `${p}.radioIds`)) {
      if (!r.radioIds.length) is.add(`${p}.radioIds`, `needs at least one ${what} (or null for all)`);
      r.radioIds.forEach((id, i) => { if (!radioIds.has(id)) is.add(`${p}.radioIds[${i}]`, `${what} "${id}" does not exist`); });
      if (new Set(r.radioIds).size !== r.radioIds.length) is.add(`${p}.radioIds`, `a ${what} is listed twice`);
    }
    if (r.slices !== 'tx' && is.array(r.slices, `${p}.slices`)) {
      if (!r.slices.length) is.add(`${p}.slices`, 'needs at least one slice (or "tx")');
      r.slices.forEach((s, i) => is.oneOf(s, `${p}.slices[${i}]`, logger ? LOGGER_RADIOS : SLICES));
      if (new Set(r.slices).size !== r.slices.length) is.add(`${p}.slices`, 'a slice is listed twice');
    }
    is.oneOf(r.run, `${p}.run`, logger ? ['', 'run', 'sp'] : ['']);
    if (!logger) is.oneOf(r.role, `${p}.role`, ['']);
    else if (r.role !== '') is.string(r.role, `${p}.role`, { max: 15 });
    if (logger && r.txAnt !== '') is.add(`${p}.txAnt`, 'a logger reports one antenna only: use rxAnt');
    for (const k of ['rxAnt', 'txAnt']) if (r[k] !== '') is.string(r[k], `${p}.${k}`, { pattern: ANTENNA });
    for (const k of ['onButtonId', 'offButtonId']) {
      if (k === 'offButtonId' && r[k] === null) continue;
      if (is.string(r[k], `${p}.${k}`, { pattern: ID }) && !buttonIds.has(r[k])) is.add(`${p}.${k}`, `button "${r[k]}" does not exist`);
    }
  }

  #hzRange(is, o, p) {
    const a = is.int(o.minHz, `${p}.minHz`, 0, L.MAX_HZ);
    const b = is.int(o.maxHz, `${p}.maxHz`, 0, L.MAX_HZ);
    if (a && b && o.minHz >= o.maxHz) is.add(`${p}.maxHz`, 'must be above minHz');
  }

  #group(is, g, p, buttonIds, grouped) {
    is.string(g.id, `${p}.id`, { pattern: ID });
    is.string(g.name, `${p}.name`, { max: 60 });
    is.bool(g.collapsed, `${p}.collapsed`);
    if (!is.array(g.buttonIds, `${p}.buttonIds`)) return;
    const seen = new Set();
    g.buttonIds.forEach((id, i) => {
      if (typeof id !== 'string' || !buttonIds.has(id)) is.add(`${p}.buttonIds[${i}]`, `button "${id}" does not exist`);
      else if (seen.has(id)) is.add(`${p}.buttonIds[${i}]`, `button "${id}" is listed twice`);
      else if (grouped.has(id)) is.add(`${p}.buttonIds[${i}]`, `button "${id}" is already in group "${grouped.get(id)}"`);
      else grouped.set(id, g.name);
      seen.add(id);
    });
  }

  #button(is, b, p, ctx) {
    is.string(b.id, `${p}.id`, { pattern: ID });
    is.string(b.title, `${p}.title`, { max: 60 });
    is.string(b.alt, `${p}.alt`, { max: 200, allowEmpty: true });
    if (is.object(b.style, `${p}.style`)) {
      for (const k of ['accent', 'bg', 'fg']) is.string(b.style[k], `${p}.style.${k}`, { pattern: COLOR });
    }
    if (b.deck !== undefined && is.object(b.deck, `${p}.deck`)) { // optional: how the key on a StreamDeck looks
      is.string(b.deck.text, `${p}.deck.text`, { max: L.MAX_DECK_TEXT, allowEmpty: true });
      is.oneOf(b.deck.icon, `${p}.deck.icon`, ['', 'none', ...DeckArt.ICONS]); // '' = chosen from the title
    }
    if (is.array(b.steps, `${p}.steps`)) {
      if (b.steps.length === 0) is.add(`${p}.steps`, 'needs at least one step');
      if (b.steps.length > L.MAX_STEPS) is.add(`${p}.steps`, `at most ${L.MAX_STEPS} steps`);
      b.steps.forEach((s, i) => this.#step(is, s, `${p}.steps[${i}]`, ctx, true));
    }
    if (is.array(b.errorSteps, `${p}.errorSteps`)) {
      if (b.errorSteps.length > L.MAX_STEPS) is.add(`${p}.errorSteps`, `at most ${L.MAX_STEPS} steps`);
      b.errorSteps.forEach((s, i) => this.#step(is, s, `${p}.errorSteps[${i}]`, ctx, true));
    }
  }

  #step(is, s, p, ctx, allowSub) {
    if (!is.object(s, p)) return;
    const types = allowSub ? ['dc3', 'flex', 'http', 'sub'] : ['dc3', 'flex', 'http'];
    if (!is.oneOf(s.type, `${p}.type`, types)) return;
    is.int(s.delayMs, `${p}.delayMs`, 0, L.MAX_DELAY_MS);
    if (s.type === 'dc3') this.#dc3Step(is, s, p, ctx);
    else if (s.type === 'flex') {
      this.#radioRef(is, s.radioId, `${p}.radioId`, ctx);
      is.string(s.command, `${p}.command`, { max: 500 });
    } else if (s.type === 'http') is.url(s.url, `${p}.url`);
    else if (s.type === 'sub' && is.array(s.checks, `${p}.checks`)) {
      if (s.checks.length === 0) is.add(`${p}.checks`, 'needs at least one check');
      s.checks.forEach((c, i) => this.#check(is, c, `${p}.checks[${i}]`, ctx));
    }
  }

  #dc3Step(is, s, p, ctx) {
    const dev = this.#deviceRef(is, s.deviceId, `${p}.deviceId`, ctx);
    if (!is.oneOf(s.action, `${p}.action`, ['pin', 'bank', 'off', 'button', 'code'])) return;
    this.#bank(is, s.bank, `${p}.bank`, dev);
    if (s.ignoreState !== undefined) is.bool(s.ignoreState, `${p}.ignoreState`);
    if (s.onlyIf !== undefined && is.array(s.onlyIf, `${p}.onlyIf`)) {
      if (s.onlyIf.length > L.PINS_PER_BANK) is.add(`${p}.onlyIf`, `at most ${L.PINS_PER_BANK} conditions`);
      s.onlyIf.forEach((c, i) => {
        const q = `${p}.onlyIf[${i}]`;
        if (!is.object(c, q)) return;
        // optional: relays of another device than the one the step switches
        this.#bank(is, c.bank, `${q}.bank`, c.deviceId === undefined ? dev : this.#deviceRef(is, c.deviceId, `${q}.deviceId`, ctx));
        is.int(c.pin, `${q}.pin`, 0, L.PINS_PER_BANK - 1);
        is.bool(c.on, `${q}.on`);
      });
    }
    if (L.KEY_FIELDS[s.action]) {
      for (const [field, max] of Object.entries(L.KEY_FIELDS[s.action])) is.int(s[field], `${p}.${field}`, 0, max);
      is.bool(s.on, `${p}.on`);
    } else if (s.action === 'off') {
      if (!is.array(s.pins, `${p}.pins`)) return;
      if (s.pins.length === 0) is.add(`${p}.pins`, 'needs at least one relay');
      if (new Set(s.pins).size !== s.pins.length) is.add(`${p}.pins`, 'names a relay twice');
      s.pins.forEach((pin, i) => is.int(pin, `${p}.pins[${i}]`, 0, L.PINS_PER_BANK - 1));
    } else {
      is.int(s.value, `${p}.value`, 0, L.MAX_BANK_VALUE);
      if (s.buttons !== undefined) is.add(`${p}.buttons`, 'is only for the steps of a snapshot');
    }
  }

  #deviceRef(is, id, path, ctx) {
    if (!is.string(id, path, { pattern: ID })) return null;
    const dev = ctx.devices.get(id);
    if (!dev) is.add(path, `device "${id}" does not exist`);
    return dev || null;
  }

  #radioRef(is, id, path, ctx) {
    if (is.string(id, path, { pattern: ID }) && !ctx.radios.has(id)) is.add(path, `radio "${id}" does not exist`);
  }

  #bank(is, bank, path, dev) {
    const max = dev && Number.isInteger(dev.banks) ? dev.banks - 1 : L.MAX_BANKS - 1;
    if (is.int(bank, path, 0, L.MAX_BANKS - 1) && bank > max) is.add(path, `device has only banks 0-${max}`);
  }

  #check(is, c, p, ctx) {
    if (!is.object(c, p)) return;
    is.int(c.delayMs, `${p}.delayMs`, 0, L.MAX_DELAY_MS);
    is.bool(c.skipInTest, `${p}.skipInTest`);
    is.bool(c.fireAndForget, `${p}.fireAndForget`);
    if (!is.object(c.source, `${p}.source`)) return;
    const kind = c.source.kind;
    if (!is.oneOf(kind, `${p}.source.kind`, ['get', 'post', 'dc3', 'flex', 'ping'])) return;
    this.#source(is, c.source, `${p}.source`, ctx);
    const isHttp = kind === 'get' || kind === 'post';
    if (c.fireAndForget === true) {
      if (!isHttp) is.add(`${p}.fireAndForget`, 'only for HTTP GET/POST checks');
      if (Array.isArray(c.conditions) && c.conditions.length) is.add(`${p}.conditions`, 'fire-and-forget has no conditions');
      return;
    }
    if (is.oneOf(c.mode, `${p}.mode`, ['once', 'repeat'])) {
      const t = is.int(c.timeoutMs, `${p}.timeoutMs`, 1, L.MAX_TIMEOUT_MS);
      if (c.mode === 'repeat' && is.int(c.intervalMs, `${p}.intervalMs`, L.MIN_INTERVAL_MS, L.MAX_TIMEOUT_MS)
        && t && c.timeoutMs <= c.intervalMs) {
        is.add(`${p}.timeoutMs`, 'must be longer than the interval');
      }
    }
    if (!is.array(c.conditions, `${p}.conditions`)) return;
    if (c.conditions.length === 0) is.add(`${p}.conditions`, 'needs at least one condition');
    c.conditions.forEach((cond, i) => this.#condition(is, cond, `${p}.conditions[${i}]`, kind));
  }

  #source(is, s, p, ctx) {
    if (s.kind === 'get' || s.kind === 'post') is.url(s.url, `${p}.url`);
    if (s.kind === 'post') {
      is.string(s.body, `${p}.body`, { max: L.MAX_BODY, allowEmpty: true });
      if (is.object(s.headers, `${p}.headers`)) {
        for (const [k, v] of Object.entries(s.headers)) {
          is.string(k, `${p}.headers`, { pattern: /^[A-Za-z0-9-]{1,100}$/ });
          is.string(v, `${p}.headers.${k}`, { max: 2000, allowEmpty: true });
        }
      }
    }
    if (s.kind === 'dc3') this.#bank(is, s.bank, `${p}.bank`, this.#deviceRef(is, s.deviceId, `${p}.deviceId`, ctx));
    // an IPv4 address only: a name that does not resolve must never count as "does not answer"
    if (s.kind === 'ping') is.string(s.host, `${p}.host`, { max: 15, pattern: IPV4 });
    if (s.kind === 'flex') this.#radioRef(is, s.radioId, `${p}.radioId`, ctx);
  }

  #condition(is, c, p, sourceKind) {
    if (!is.object(c, p)) return;
    const kinds = {
      get: ['status', 'json', 'text'], post: ['status', 'json', 'text'],
      dc3: ['pin', 'bankValue'], flex: ['txFreq', 'mode', 'txOff'], ping: ['reply'],
    }[sourceKind];
    if (!is.oneOf(c.kind, `${p}.kind`, kinds)) return;
    switch (c.kind) {
      case 'status':
        if (is.oneOf(c.op, `${p}.op`, ['eq', '2xx']) && c.op === 'eq') is.int(c.value, `${p}.value`, 100, 599);
        break;
      case 'json':
        is.string(c.path, `${p}.path`, { max: 200, pattern: JSON_PATH });
        this.#compare(is, c, p, true);
        break;
      case 'text':
        if (is.oneOf(c.op, `${p}.op`, ['contains', 'equals', 'regex'])) {
          if (c.op === 'regex') is.regex(c.value, `${p}.value`);
          else is.string(c.value, `${p}.value`, { max: 500 });
        }
        break;
      case 'pin':
        is.int(c.pin, `${p}.pin`, 0, L.PINS_PER_BANK - 1);
        is.bool(c.on, `${p}.on`);
        break;
      case 'bankValue':
        this.#compare(is, c, p, false);
        if (Number.isInteger(c.value)) is.int(c.value, `${p}.value`, 0, L.MAX_BANK_VALUE);
        break;
      case 'txFreq':
        this.#hzRange(is, c, p);
        break;
      case 'mode':
        is.string(c.value, `${p}.value`, { max: 20 });
        break;
      case 'reply':
        is.bool(c.on, `${p}.on`);
        break;
      default: // txOff has no parameters
    }
  }

  #compare(is, c, p, allowText) {
    if (!is.oneOf(c.op, `${p}.op`, COMPARE)) return;
    const numeric = c.op !== 'eq' && c.op !== 'ne';
    if (numeric || !allowText) is.number(c.value, `${p}.value`);
    else if (typeof c.value !== 'number' && typeof c.value !== 'string') is.add(`${p}.value`, 'is required (number or text)');
  }
}

/** True when a dc3 step of the main or error chain (sub-chain checks do not switch) targets `deviceId`. */
function switchesDevice(button, deviceId) {
  const steps = [...(Array.isArray(button.steps) ? button.steps : []), ...(Array.isArray(button.errorSteps) ? button.errorSteps : [])];
  return steps.some((s) => s && s.type === 'dc3' && s.deviceId === deviceId);
}

module.exports = { ConfigValidator, JSON_PATH, WEBHOOK_EVENTS };
