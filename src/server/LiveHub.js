'use strict';
const { WebSocketServer } = require('ws');
const { loggerState } = require('./LoggerRoutes');

const PATH = '/live';
const RECHECK_MS = 30000;
const LOGGERS_EVERY_MS = 200; // loggers send many packets while tuning: at most one message in this time
const MAX_QUEUED_BYTES = 1024 * 1024; // unsent data per browser; above it the socket is dropped
const MAX_MESSAGE_BYTES = 1024; // the browser only sends 'ping'

/**
 * WebSocket /live: pushes device state, TX state, runs, warnings and config revisions to logged-in browsers.
 * Login: the session cookie of the upgrade request (same as the REST API); the Origin must match the Host
 * (no cross-site WebSocket). Sessions are re-checked every 30 s; a logged-out session is disconnected.
 * A browser that does not take its data (sleeping laptop, dead WLAN: the TCP connection stays) is dropped once more
 * than 1 MiB waits for it, so it cannot fill the memory; its page reconnects and gets a fresh hello.
 * Messages (JSON): hello {devices, tx, txSources, radios, runs, queued, revision}, device {device}, tx {id, state},
 * txSources {sources}, flex {radio}, run {run, queued}, warning {text}, notice {text}, config {revision}, update {update}
 * (UpdateChecker state; hello carries it as `update`), loggers {loggers} (loggerState; in hello too).
 * buttons {buttons: {blocked, active}} (gray with a reason / lit, see ButtonStates; in hello too).
 * A radio carries `rule` {fired, pending, slices} (rule ids, see FrequencyRuleEngine.current).
 */
class LiveHub {
  /**
   * @param {{httpServer:import('./HttpServer').HttpServer, devices:object, radios:object, rules:object,
   *          guard:object, engine:object, config:object, updates?:object, log?:(m:string)=>void}} deps
   */
  constructor({ httpServer, devices, radios, programs, rules, loggers, loggerRules, guard, engine, config, updates = null, simulator = null, watch = null, buttonStates = null, log = () => {} }) {
    this.updates = updates;
    this.simulator = simulator;
    this.buttonStates = buttonStates;
    this.http = httpServer;
    this.devices = devices;
    this.radios = radios;
    this.programs = programs;
    this.rules = rules;
    this.loggers = loggers;
    this.loggerRules = loggerRules;
    this.guard = guard;
    this.engine = engine;
    this.config = config;
    this.log = log;
    this.clients = new Map(); // ws -> sid
    this.wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
    httpServer.server.on('upgrade', (req, socket, head) => this.#upgrade(req, socket, head));
    devices.on('device', (device) => this.broadcast({ type: 'device', device }));
    guard.on('change', (id, state) => this.broadcast({ type: 'tx', id, state }));
    guard.on('sources', (sources) => this.broadcast({ type: 'txSources', sources }));
    radios.on('radio', (info) => this.broadcast({ type: 'flex', radio: this.#radio(info) }));
    rules.on('rule', (id) => {
      const info = radios.info(id);
      if (info) this.broadcast({ type: 'flex', radio: this.#radio(info) });
    });
    loggers.on('state', () => this.#loggersChanged());
    loggerRules.on('rule', () => this.#loggersChanged());
    engine.on('run', (run) => this.broadcast({ type: 'run', run, queued: engine.queued }));
    engine.on('warning', (text) => this.broadcast({ type: 'warning', text }));
    if (updates) updates.on('state', (update) => this.broadcast({ type: 'update', update }));
    if (watch) {
      watch.on('warning', (text) => this.broadcast({ type: 'warning', text }));
      watch.on('notice', (text) => this.broadcast({ type: 'notice', text }));
    }
    if (buttonStates) buttonStates.on('change', (buttons) => this.broadcast({ type: 'buttons', buttons }));
    if (simulator) simulator.on('state', (state) => this.broadcast({ type: 'simulator', simulator: state }));
    this.unsubscribeConfig = config.onChange((_cfg, revision) => this.broadcast({ type: 'config', revision }));
    this.recheck = setInterval(() => this.#recheck(), RECHECK_MS);
  }

  #upgrade(req, socket, head) {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== PATH) {
      socket.destroy();
      return;
    }
    socket.on('error', () => {});
    const origin = req.headers.origin;
    const { sid, user } = this.http.userOf(req);
    if (origin && !this.#sameHost(origin, req.headers.host)) return this.#refuse(socket, 403, 'Forbidden');
    if (!user) return this.#refuse(socket, 401, 'Unauthorized');
    this.wss.handleUpgrade(req, socket, head, (ws) => this.#accept(ws, sid));
    return undefined;
  }

  #sameHost(origin, host) {
    try {
      return new URL(origin).host === host;
    } catch {
      return false; // "null" or garbage
    }
  }

  #refuse(socket, code, text) {
    socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
  }

  #accept(ws, sid) {
    this.clients.set(ws, sid);
    ws.on('close', () => this.clients.delete(ws));
    ws.on('error', () => {});
    ws.on('message', () => {}); // the browser sends nothing but keepalive pings
    this.#send(ws, {
      type: 'hello', devices: this.devices.list(), tx: this.guard.states(), txSources: this.guard.sources(),
      radios: this.radios.list().map((r) => this.#radio(r)), runs: this.engine.runs(),
      loggers: loggerState(this.loggers, this.loggerRules), queued: this.engine.queued, revision: this.config.revision, update: this.updates ? this.updates.state() : null,
      buttons: this.buttonStates ? this.buttonStates.state() : null,
      simulator: this.simulator ? this.simulator.state() : null,
    });
  }

  #radio(info) {
    return { ...info, rule: this.rules.current(info.id), known: this.programs.of(info.id) };
  }

  #loggersChanged() {
    if (this.loggerTimer || this.closed) return;
    this.loggerTimer = setTimeout(() => {
      this.loggerTimer = null;
      this.broadcast({ type: 'loggers', loggers: loggerState(this.loggers, this.loggerRules) });
    }, LOGGERS_EVERY_MS);
  }

  /** Closes at once the sockets whose session has ended (user removed, password changed, restore). */
  recheckNow() {
    this.#recheck();
  }

  #recheck() {
    for (const [ws, sid] of this.clients) {
      if (!this.http.sessions.touch(sid)) ws.close(4001, 'logged out');
    }
  }

  broadcast(msg) {
    const text = JSON.stringify(msg);
    for (const ws of [...this.clients.keys()]) this.#sendText(ws, text);
  }

  #send(ws, msg) {
    this.#sendText(ws, JSON.stringify(msg));
  }

  #sendText(ws, text) {
    if (ws.readyState !== ws.OPEN) return;
    if (ws.bufferedAmount > MAX_QUEUED_BYTES) {
      this.log(`live: a browser took no data (${ws.bufferedAmount} bytes waiting), connection dropped`);
      this.clients.delete(ws);
      ws.terminate();
      return;
    }
    ws.send(text);
  }

  close() {
    clearInterval(this.recheck);
    this.closed = true;
    clearTimeout(this.loggerTimer);
    this.unsubscribeConfig();
    for (const ws of this.clients.keys()) ws.terminate();
    this.clients.clear();
    this.wss.close();
  }
}

module.exports = { LiveHub };
