'use strict';

const LAST_RUNS = 10;
const pad = (n) => String(n).padStart(2, '0');
const localDay = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const zero = () => ({ runs: 0, errors: 0, overrides: 0, reconnects: 0 });

/**
 * Read-only station status for GET /api/status (phase 11, user decision Q10: open in the LAN, no secrets): devices,
 * Flex radios, runs, uptime, version and counters since the start and for today (server local day).
 * Counters: runs = live runs started; errors = live runs that ended "failed"; overrides = confirmed overrides
 * (runs and bank view); reconnects = a device or radio that was online, lost its link and is online again
 * (a WebSocket loss covered by the HTTP fallback is no reconnect: the device stayed online).
 * No hosts, ports, tokens, webhook URLs or user lists.
 */
/** Run reasons may name the user who stopped or replaced a run; the public status keeps only what happened. */
function publicReason(r) {
  if (r.state !== 'cancelled') return r.reason;
  return /emergency stop/.test(r.reason) ? 'emergency stop' : 'stopped by a user';
}

class StatusService {
  /**
   * @param {{devices:object, radios:object, guard:object, engine:object, rules:object, config:{get:()=>object},
   *          clock:import('./ports').IClock, app:{name:string, version:string}, dayOf?:(ms:number)=>string}} deps
   */
  constructor({ devices, radios, guard, engine, rules, config, clock, app, dayOf = localDay }) {
    Object.assign(this, { devices, radios, guard, engine, rules, config, clock, app, dayOf });
    this.startedAt = clock.now();
    this.total = zero();
    this.todayKey = dayOf(this.startedAt);
    this.today = zero();
    this.seen = new Map(); // "device:<id>" | "flex:<id>" -> {online, lost}
    devices.on('device', (info) => info && this.#link(`device:${info.id}`, info.online));
    radios.on('radio', (info) => info && this.#link(`flex:${info.id}`, info.online));
    devices.on('removed', (id) => this.seen.delete(`device:${id}`));
    radios.on('removed', (id) => this.seen.delete(`flex:${id}`));
  }

  /** Run-log tap (App): counts runs, failures and overrides. */
  observe(entry) {
    if (!entry || entry.dry) return;
    if (entry.event === 'start') this.#count('runs');
    else if (entry.event === 'end' && entry.result === 'failed') this.#count('errors');
    else if (entry.event === 'override') this.#count('overrides');
  }

  status() {
    const now = this.clock.now();
    this.#roll(now);
    const cfg = this.config.get();
    const devices = cfg.devices.map((d) => {
      const info = this.devices.info(d.id) || {};
      const status = info.status || null;
      const src = this.guard.activeSources(d.id) || { ptt: [], flex: [] };
      return {
        id: d.id, name: d.name, simulated: d.simulated, reach: info.reach || 'connecting', online: Boolean(info.online),
        transport: d.transport, via: info.via || null, latencyMs: info.latencyMs ?? null,
        apiVersion: info.api ? info.api.version : null, apiState: info.api ? info.api.state : null,
        banks: status ? status.values.slice(0, d.banks) : null,
        tx: this.guard.state(d.id), ptt: { active: src.ptt.length > 0 || src.flex.length > 0, pttBanks: src.ptt, flex: src.flex },
      };
    });
    const flex = cfg.flexRadios.map((r) => {
      const info = this.radios.info(r.id) || {};
      const tx = info.tx || null;
      return {
        id: r.id, name: r.name, simulated: r.simulated, enabled: r.enabled, online: Boolean(info.online), usable: Boolean(info.usable),
        txHz: tx ? tx.hz : null, mode: tx ? tx.mode : null, transmitting: Boolean(info.transmitting),
        interlock: info.interlock || null, ssaReady: info.ssaReady ?? null,
        rulesEnabled: r.rulesEnabled, rule: this.rules.current(r.id),
      };
    });
    const runs = this.engine.runs().filter((r) => !r.dryRun).map((r) => ({
      // public route: no login or token names (user decision 2026-12-16), only the source of the run
      id: r.id, title: r.title, source: r.source, state: r.state, phase: r.phase, final: r.final,
      reason: publicReason(r), waiting: r.waiting, startedAt: new Date(r.startedAt).toISOString(),
      endedAt: r.endedAt ? new Date(r.endedAt).toISOString() : null,
    }));
    return {
      app: { name: this.app.name, version: this.app.version }, time: new Date(now).toISOString(),
      startedAt: new Date(this.startedAt).toISOString(), uptimeS: Math.floor((now - this.startedAt) / 1000),
      devices, flex,
      runs: { active: runs.filter((r) => !r.final), last: runs.filter((r) => r.final).slice(0, LAST_RUNS), queued: this.engine.queued },
      counters: { sinceStart: { ...this.total }, today: { day: this.todayKey, ...this.today } },
    };
  }

  #link(key, online) {
    const s = this.seen.get(key) || { online: false, lost: false };
    if (online && !s.online && s.lost) this.#count('reconnects');
    if (!online && s.online) s.lost = true;
    s.online = online;
    this.seen.set(key, s);
  }

  #count(key) {
    this.#roll(this.clock.now());
    this.total[key] += 1;
    this.today[key] += 1;
  }

  #roll(now) {
    const key = this.dayOf(now);
    if (key !== this.todayKey) {
      this.todayKey = key;
      this.today = zero();
    }
  }
}

module.exports = { StatusService };
