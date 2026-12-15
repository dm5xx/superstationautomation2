'use strict';
const { parseStatus } = require('./exec/CommandBuilder');
const { RefusedError } = require('./exec/RefusedError');

const SCAN_MS = 5000;
const DC3_PORT = 59; // API port of real devices (DeviceClass3, qro.cz); the beacon does not carry it
const PROBE_TIMEOUT_MS = 2000;
const MAX_PROBES = 64;

/**
 * "Find devices" (user decision 2026-12-15): one scan on request, nothing in the background. The scanner (port
 * IDiscovery) listens ~5 s for DC3 status beacons (UDP 3334), asks mDNS for _http._tcp and, when asked to, listens
 * for FlexRadio discovery packets (UDP 4992). DC3 candidates are checked with HTTP GET /Get/ (a status with B0 =
 * DC3 / qro.cz device, its bank count). Results say which configured device or radio they already are.
 */
class DiscoveryService {
  /**
   * @param {{scanner:{scan:(o:{durationMs:number, flex:boolean})=>Promise<object>}, http:import('./ports').IHttpClient,
   *          config:{get:()=>object}, scanMs?:number}} deps
   */
  constructor({ scanner, http, config, scanMs = SCAN_MS }) {
    Object.assign(this, { scanner, http, config, scanMs });
    this.running = null;
  }

  /** @returns {Promise<{dc3:object[], flex:object[], errors:string[], ms:number}>} */
  async scan({ flex = false } = {}) {
    if (this.running) throw new RefusedError('a scan is running already', { code: 'busy' });
    this.running = this.#scan(Boolean(flex));
    try {
      return await this.running;
    } finally {
      this.running = null;
    }
  }

  async #scan(flex) {
    const raw = await this.scanner.scan({ durationMs: this.scanMs, flex });
    const cfg = this.config.get();
    const cands = new Map(); // host:port|src -> candidate
    for (const m of raw.mdns || []) {
      cands.set(`${m.address}:${m.port}`, { name: m.name, host: m.address, port: m.port, via: ['mdns'], beacon: null });
    }
    for (const b of raw.beacons || []) {
      // a beacon has no port: join it with the one mDNS hit of that address, else assume the default API port
      const sameHost = [...cands.values()].filter((c) => c.host === b.address && c.via.includes('mdns'));
      if (sameHost.length === 1 && !sameHost[0].beacon) {
        sameHost[0].via.push('beacon');
        sameHost[0].beacon = b;
      } else {
        cands.set(`${b.address}|${b.src}`, { name: b.src, host: b.address, port: DC3_PORT, via: ['beacon'], beacon: b });
      }
    }
    const list = [...cands.values()].slice(0, MAX_PROBES);
    const dc3 = (await Promise.all(list.map((c) => this.#probe(c)))).filter(Boolean).map((c) => ({
      ...c, configured: this.#configured(cfg.devices, c.host, c.port),
    }));
    const flexList = (raw.flex || []).map((f) => ({
      name: f.nickname || f.model || 'FlexRadio', model: f.model || null, serial: f.serial || null,
      host: f.ip || f.address, port: Number(f.port) || 4992, callsign: f.callsign || null, status: f.status || null,
    })).map((f) => ({ ...f, configured: this.#configured(cfg.flexRadios, f.host, f.port) }));
    return { dc3, flex: flexList, errors: raw.errors || [], ms: this.scanMs };
  }

  // mDNS hits that do not answer /Get/ with a DC3 status are other web servers and dropped; beacon hits stay
  // (their port is a guess) with verified:false and the bank count from the beacon.
  async #probe(c) {
    let status = null;
    try {
      const res = await this.http.request({ method: 'GET', url: `http://${c.host}:${c.port}/Get/`, timeoutMs: PROBE_TIMEOUT_MS });
      if (res.status === 200) status = parseStatus(JSON.parse(res.text));
    } catch { /* not reachable or not JSON: not verified */ }
    if (!status && !c.beacon) return null;
    const fromBeacon = c.beacon ? parseStatus(c.beacon.status) : null;
    const banks = (status || fromBeacon || { values: [] }).values.length || null;
    return { name: c.name, host: c.host, port: c.port, via: c.via, verified: Boolean(status), banks };
  }

  #configured(list, host, port) {
    const hit = (list || []).find((x) => String(x.host).toLowerCase() === String(host).toLowerCase() && x.port === port);
    return hit ? { id: hit.id, name: hit.name } : null;
  }
}

module.exports = { DiscoveryService, DC3_PORT };
