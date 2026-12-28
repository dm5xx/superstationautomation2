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

const CONFIG_VERSION = 9;
/** Contest loggers (N1MM format over UDP): off until the admin switches the listening on. */
const LOGGER_DEFAULTS = Object.freeze({ enabled: false, port: 12060 });
const SIM_CONTROL_PORT = 15900; // default port of the simulator page (phase 8); simulated devices use the ports above it
/** Link watch of a device (phase 9, user decision 2026-12-15): "G" every 5 s, 3 misses = link lost. */
const DEVICE_LINK_DEFAULTS = Object.freeze({
  heartbeatMs: 5000, failLimit: 3, offlineAfterMs: 30000, offlineButtonId: null, onlineButtonId: null,
});
const USERS_VERSION = 1;
const SNAPSHOT_VERSION = 1;
const TOKENS_VERSION = 3;
/** Actions of an API token at /execute (phase 11, user decision 2026-12-15); `clone` stays a flag of its own. */
const TOKEN_RIGHTS = Object.freeze(['fire', 'snapshot', 'flex', 'switch', 'stop']);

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
});
const usersMigrations = new Migrations('users', USERS_VERSION);
const snapshotMigrations = new Migrations('snapshot', SNAPSHOT_VERSION);
const tokensMigrations = new Migrations('tokens', TOKENS_VERSION, {
  // v2 (phase 10): a token may carry the clone right; existing tokens do not
  1: (doc) => ({ ...doc, tokens: (doc.tokens || []).map((t) => ({ clone: false, ...t })) }),
  // v3 (phase 11): rights per token; existing tokens keep what they could do: fire buttons
  2: (doc) => ({ ...doc, tokens: (doc.tokens || []).map((t) => ({ rights: ['fire'], ...t })) }),
});

function emptyConfig() {
  return {
    schemaVersion: CONFIG_VERSION, devices: [], flexRadios: [], loggers: [], rules: [], buttons: [], groups: [],
    settings: { updateCheck: true, logger: { ...LOGGER_DEFAULTS }, simulator: { controlPort: SIM_CONTROL_PORT }, notifications: { webhooks: [] } },
  };
}

module.exports = {
  Migrations, configMigrations, usersMigrations, snapshotMigrations, tokensMigrations, emptyConfig,
  CONFIG_VERSION, DEVICE_LINK_DEFAULTS, LOGGER_DEFAULTS, USERS_VERSION, SIM_CONTROL_PORT, SNAPSHOT_VERSION, TOKENS_VERSION, TOKEN_RIGHTS,
};
