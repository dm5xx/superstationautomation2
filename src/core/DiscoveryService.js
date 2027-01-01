'use strict';
const { parseStatus } = require('./exec/CommandBuilder');
const { RefusedError } = require('./exec/RefusedError');

const SCAN_MS = 5000;
const RADIO_SCAN_MS = 2500;
const DC3_PORT = 59; // API port of real devices (DeviceClass3, qro.cz); the beacon does not carry it
const PROBE_TIMEOUT_MS = 2000;
const MAX_PROBES = 64;
const badInput = (msg) => Object.assign(new Error(msg), { status: 400 });
const HOST = /^[A-Za-z0-9._:-]{1,253}$/; // IPv4, IPv6 or host name; nothing that could change the URL

/**
 * "Find devices" (user decision 2026-12-15): one scan on request, nothing in the background. The scanner (port
 * IDiscovery) listens ~5 s for DC3 status beacons (UDP 3334), asks mDNS for _http._tcp and, when asked to, listens
 * for FlexRadio discovery packets (UDP 4992). DC3 candidates are checked with HTTP GET /Get/ (a status with B0 =
 * DC3 / qro.cz device, its bank count). Results say which configured device or radio they already are.
 */
class DiscoveryService {
  /**
   * @param {{scanner:{scan:(o:{durationMs:number, flex:boolean})=>Promise<object>}, http:import('./ports').IHttpClient,
   *          config:{get:()=>object}, scanMs?:number,
   *          probeAg?:(o:{host:string, port:number})=>Promise<{version:string|null, antennas:number}>}} deps
   */
  constructor({ scanner, http, config, probeAg = null, scanMs = SCAN_MS }) {
    Object.assign(this, { scanner, http, config, probeAg, scanMs });
    this.running = null;
  }

  /** @returns {Promise<{dc3:object[], ag:object[], flex:object[], errors:string[], ms:number}>} */
  async scan({ flex = false, dc3 = true } = {}) {
    if (this.running) throw new RefusedError('a scan is running already', { code: 'busy' });
    this.running = this.#scan(Boolean(flex), Boolean(dc3));
    try {
      return await this.running;
    } finally {
      this.running = null;
    }
  }

  /** `withDc3` false: only radios, which announce themselves every second (shorter scan). */
  async #scan(flex, withDc3) {
    const raw = await this.scanner.scan({ durationMs: withDc3 ? this.scanMs : Math.min(this.scanMs, RADIO_SCAN_MS), flex, dc3: withDc3 });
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
    const ag = (raw.ag || []).flatMap((a) => Array.from({ length: a.ports }, (_, i) => ({ // every port is a device of its own
      name: `${a.name || 'Antenna Genius'} ${i ? 'B' : 'A'}`, host: a.address, port: a.port, agPort: i + 1, version: a.version, serial: a.serial,
      configured: this.#configured(cfg.devices.filter((d) => d.agPort === i + 1), a.address, a.port),
    })));
    const flexList = (raw.flex || []).map((f) => ({
      name: f.nickname || f.model || 'FlexRadio', model: f.model || null, serial: f.serial || null,
      host: f.ip || f.address, port: Number(f.port) || 4992, callsign: f.callsign || null, status: f.status || null,
    })).map((f) => ({ ...f, configured: this.#configured(cfg.flexRadios, f.host, f.port) }));
    return { dc3, ag, flex: flexList, errors: raw.errors || [], ms: this.scanMs };
  }

  /**
   * "Test connection" of the device wizard (phase 12): asks one address for a DC3 status (GET /Get/, 2 s).
   * kind 'ag': asks for an Antenna Genius (answer with antennas and version).
   * @returns {Promise<{reachable:boolean, verified:boolean, banks:number|null, error:string|null}>}
   */
  async probe({ host, port, kind }) {
    const h = String(host || '').trim();
    if (!HOST.test(h)) throw badInput('host must be an IP address or host name');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw badInput('port must be 1-65535');
    if (kind === 'ag' && this.probeAg) {
      const none = { reachable: false, verified: false, banks: null, error: null };
      return this.probeAg({ host: h, port }).then((a) => ({ ...none, ...a, reachable: true, verified: true, banks: 1 }), (e) => ({ ...none, error: e.message }));
    }
    let res;
    try {
      res = await this.http.request({ method: 'GET', url: `http://${h.includes(':') ? `[${h}]` : h}:${port}/Get/`, timeoutMs: PROBE_TIMEOUT_MS });
    } catch (e) {
      return { reachable: false, verified: false, banks: null, error: e.message };
    }
    let status = null;
    try {
      if (res.status === 200) status = parseStatus(JSON.parse(res.text));
    } catch { /* answers, but not with a DC3 status */ }
    return {
      reachable: true, verified: Boolean(status), banks: status ? status.values.length || null : null,
      error: status ? null : `answers (HTTP ${res.status}), but not like a DC3 device`,
    };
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
