'use strict';
const { EventEmitter } = require('node:events');
const { parsePackage } = require('./update/UpdatePackage');

const DAY_MS = 24 * 3600 * 1000;
const TIMEOUT_MS = 10000;

/** "v1.2.3" / "1.2.3-beta" -> [1,2,3]; null when it is not a version. */
function parseVersion(text) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(text || '').trim());
  return m ? m.slice(1).map(Number) : null;
}

/** >0 when a is newer than b. */
function compareVersions(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/**
 * Update notice (user decisions 2026-12-15, 2026-12-28): reads latest.json of the project's web folder (Docker: the
 * GitHub API, same fields tag_name + html_url) at start and then once a day, while config.settings.updateCheck is on. No release (404) = nothing to report. Without `url` (tests, a
 * build without update source) it never checks. Emits 'state' when a check ends or the switch changes.
 * `package`: the signed Linux package of that version (latest.json "linux"), for the UpdateInstaller.
 * GitHub wants a User-Agent; unauthenticated calls are limited to 60 per hour and IP (one a day is far below).
 */
class UpdateChecker extends EventEmitter {
  /**
   * @param {{http:import('./ports').IHttpClient, clock:import('./ports').IClock, timer:import('./ports').ITimer,
   *          config:{get:()=>object, onChange:(fn)=>void}, current:string, url:string|null, onError?:(m:string)=>void}} deps
   */
  /** `install`: how this SSA² was installed ('docker' | 'app' | 'server'); the UI shows the matching update way. */
  constructor({ http, clock, timer, config, current, url, install = 'server', onError = () => {} }) {
    super();
    Object.assign(this, { http, clock, timer, config, current, url, install, onError });
    this.package = null;
    this.canInstall = false; // set by the composition root: SSA² can install the update itself
    this.lastInstall = null;
    this.result = { latest: null, url: null, checkedAt: null, error: null };
    this.loop = null;
    this.checking = null;
  }

  get enabled() {
    const s = this.config.get().settings;
    return Boolean(this.url && s && s.updateCheck);
  }

  /** {enabled, available, current, latest, url, checkedAt, error, newer} */
  state() {
    const cur = parseVersion(this.current);
    const lat = parseVersion(this.result.latest);
    return {
      enabled: this.enabled, available: Boolean(this.url), current: this.current, install: this.install, ...this.result,
      canInstall: Boolean(this.canInstall && this.package), lastInstall: this.lastInstall,
      newer: Boolean(this.enabled && cur && lat && compareVersions(lat, cur) > 0),
    };
  }

  start() {
    this.#apply();
    this.config.onChange(() => this.#apply());
  }

  stop() {
    if (this.loop) this.loop.abort();
    this.loop = null;
  }

  /** One check now (also the "Check now" button). Never throws; errors end up in state().error. */
  check() {
    if (!this.url) return Promise.resolve(this.state());
    if (!this.checking) {
      this.checking = this.#fetch().finally(() => { this.checking = null; });
    }
    return this.checking;
  }

  #apply() {
    if (this.enabled && !this.loop) {
      this.loop = new AbortController();
      this.#run(this.loop.signal);
    } else if (!this.enabled && this.loop) {
      this.stop();
      this.emit('state', this.state());
    }
  }

  async #run(signal) {
    while (!signal.aborted) {
      await this.check();
      try {
        await this.timer.sleep(DAY_MS, signal);
      } catch {
        return;
      }
    }
  }

  async #fetch() {
    let next;
    let pkg = this.package;
    try {
      const res = await this.http.request({
        method: 'GET', url: this.url, timeoutMs: TIMEOUT_MS,
        headers: { 'User-Agent': 'superstationautomation2', Accept: 'application/vnd.github+json' },
      });
      if (res.status === 404) {
        next = { latest: null, url: null, error: null };
        pkg = null;
      }
      else if (res.status !== 200) next = { ...this.result, error: `update check: HTTP ${res.status}` };
      else {
        const rel = JSON.parse(res.text);
        if (!parseVersion(rel.tag_name)) throw new Error(`"${rel.tag_name}" is not a version`);
        pkg = parsePackage(rel.linux);
        next = { latest: String(rel.tag_name).replace(/^v/, ''), url: typeof rel.html_url === 'string' ? rel.html_url : null, error: null };
      }
    } catch (e) {
      next = { ...this.result, error: `update check: ${e.message}` };
    }
    if (next.error) this.onError(next.error);
    this.package = pkg;
    this.result = { ...next, checkedAt: new Date(this.clock.now()).toISOString() };
    const st = this.state();
    this.emit('state', st);
    return st;
  }
}

/** Update source of the Windows app and of Linux servers (user decision 2026-12-28), written by tools/publish-web.js. */
const WEB_LATEST = 'https://dm5xx.hamradioland.de/ssa2/latest.json';

module.exports = { UpdateChecker, parseVersion, compareVersions, WEB_LATEST, GITHUB_LATEST: 'https://api.github.com/repos/dm5xx/superstationautomation2/releases/latest' };
