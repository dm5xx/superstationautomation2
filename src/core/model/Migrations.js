'use strict';

/**
 * Brings a stored document up to the current schemaVersion, one step at a time. `steps[n]` turns version n into
 * version n + 1 and must not mutate its input. A document newer than the software is refused: it was written by
 * a later release and an older one could lose data by saving it.
 */
class Migrations {
  constructor(kind, current, steps = {}) {
    this.kind = kind;
    this.current = current;
    this.steps = steps;
  }

  /** @returns {{doc: object, migrated: boolean, from: number}} */
  run(doc) {
    const from = doc.schemaVersion;
    if (!Number.isInteger(from) || from < 1) throw new Error(`${this.kind}: schemaVersion missing or invalid`);
    if (from > this.current) {
      throw new Error(`${this.kind}: schemaVersion ${from} is newer than this software (${this.current}); update SSA²`);
    }
    let out = doc;
    for (let v = from; v < this.current; v++) {
      const step = this.steps[v];
      if (!step) throw new Error(`${this.kind}: no migration from schemaVersion ${v}`);
      out = { ...step(out), schemaVersion: v + 1 };
    }
    return { doc: out, migrated: out !== doc, from };
  }
}

const CONFIG_VERSION = 11;
/** The dashboard every station starts with; there is always at least one. */
const MAIN_DASHBOARD = Object.freeze({ id: 'main', name: 'Main' });
/** Contest loggers (N1MM format over UDP): off until the admin switches the listening on. */
const LOGGER_DEFAULTS = Object.freeze({ enabled: false, port: 12060 });
const SIM_CONTROL_PORT = 15900; // default port of the simulator page (phase 8); simulated devices use the ports above it
/** Link watch of a device (phase 9, user decision 2026-12-15): "G" every 5 s, 3 misses = link lost. */
const DEVICE_LINK_DEFAULTS = Object.freeze({
  heartbeatMs: 5000, failLimit: 3, offlineAfterMs: 30000, offlineButtonId: null, onlineButtonId: null,
});
const USERS_VERSION = 2;
const SNAPSHOT_VERSION = 1;

const configMigrations = new Migrations('config', CONFIG_VERSION, {
  // v2 (phase 4): automatic frequency rules can be switched off per radio; existing radios start with them off
  1: (doc) => ({ ...doc, flexRadios: (doc.flexRadios || []).map((r) => ({ rulesEnabled: false, ...r })) }),
  // v3 (phase 5): station-wide settings; the daily update check starts switched on (user decision 2026-12-15)
  2: (doc) => ({ ...doc, settings: { updateCheck: true, ...(doc.settings || {}) } }),
  // v4 (phase 8): built-in simulator; existing devices and radios are real ones
  3: (doc) => ({
    ...doc,
    devices: (doc.devices || []).map((d) => ({ simulated: false, ...d })),
    flexRadios: (doc.flexRadios || []).map((r) => ({ simulated: false, ...r })),
    settings: { simulator: { controlPort: SIM_CONTROL_PORT }, ...(doc.settings || {}) },
  }),
  // v5 (phase 9): heartbeat + offline handling per device, webhook notifications (none configured)
  4: (doc) => ({
    ...doc,
    devices: (doc.devices || []).map((d) => ({ ...DEVICE_LINK_DEFAULTS, ...d })),
    settings: { notifications: { webhooks: [] }, ...(doc.settings || {}) },
  }),
  // v6 (phase 11): position in the Overview topology (null = automatic place)
  5: (doc) => ({
    ...doc,
    devices: (doc.devices || []).map((d) => ({ pos: null, ...d })),
    flexRadios: (doc.flexRadios || []).map((r) => ({ pos: null, ...r })),
  }),
  // v7 (listener, user decisions 2026-12-28): the rules of each radio move into one list for all radios (they keep
  // listening to the TX slice of their radio, order = priority); every radio starts "in service"
  6: (doc) => {
    const taken = new Set();
    const uniqueId = (id) => {
      let out = id;
      for (let i = 2; taken.has(out); i++) out = `${String(id).slice(0, 34)}-${i}`;
      taken.add(out);
      return out;
    };
    const rules = [...(doc.rules || [])];
    for (const r of doc.flexRadios || []) {
      for (const x of (r && Array.isArray(r.rules) ? r.rules : [])) {
        rules.push({
          id: uniqueId(x.id), name: x.name, enabled: true, radioIds: [r.id], slices: 'tx', rxAnt: '', txAnt: '',
          minHz: x.minHz, maxHz: x.maxHz, onButtonId: x.buttonId, offButtonId: null,
        });
      }
    }
    return { ...doc, rules, flexRadios: (doc.flexRadios || []).map(({ rules: _old, ...r }) => ({ enabled: true, ...r })) };
  },
  // v8 (multiFLEX): the operating program the listener rules follow; null = all programs
  7: (doc) => ({ ...doc, flexRadios: (doc.flexRadios || []).map((r) => ({ program: null, ...r })) }),
  // v9 (contest loggers, user decisions 2026-12-28): a second source of the listener rules; existing rules listen to FlexRadios
  8: (doc) => ({
    ...doc, loggers: doc.loggers || [],
    rules: (doc.rules || []).map((r) => ({ source: 'flex', run: '', role: '', ...r })),
    settings: { logger: { ...LOGGER_DEFAULTS }, ...(doc.settings || {}) },
  }),
  // v10 (custom dashboards, user decisions 2026-12-30): the groups so far are the dashboard "Main"; settings.stationRules =
  // the station's own rules (Markdown) for the AI assistant
  9: (doc) => ({
    ...doc,
    dashboards: [{ ...MAIN_DASHBOARD }],
    groups: (doc.groups || []).map((g) => ({ dashboardId: MAIN_DASHBOARD.id, ...g })),
    settings: { stationRules: '', ...(doc.settings || {}) },
  }),
  // v11 (schedules, user decisions 2027-01-01): buttons pressed by the clock; settings.locator for sunrise and sunset
  10: (doc) => ({ ...doc, schedules: doc.schedules || [], settings: { locator: '', ...(doc.settings || {}) } }),
});
const usersMigrations = new Migrations('users', USERS_VERSION, {
  // v2 (custom dashboards): the dashboard a user sees after the login, null = none
  1: (doc) => ({ ...doc, users: Array.isArray(doc.users) ? doc.users.map((u) => ({ dashboardId: null, ...u })) : doc.users }),
});
const snapshotMigrations = new Migrations('snapshot', SNAPSHOT_VERSION);

function emptyConfig() {
  return {
    schemaVersion: CONFIG_VERSION, devices: [], flexRadios: [], loggers: [], rules: [], buttons: [], schedules: [],
    dashboards: [{ ...MAIN_DASHBOARD }], groups: [],
    settings: { updateCheck: true, stationRules: '', locator: '', logger: { ...LOGGER_DEFAULTS }, simulator: { controlPort: SIM_CONTROL_PORT }, notifications: { webhooks: [] } },
  };
}

module.exports = {
  Migrations, configMigrations, usersMigrations, snapshotMigrations, emptyConfig,
  CONFIG_VERSION, MAIN_DASHBOARD, DEVICE_LINK_DEFAULTS, LOGGER_DEFAULTS, USERS_VERSION, SIM_CONTROL_PORT, SNAPSHOT_VERSION,
};
