'use strict';

const DEFAULT_PORT = 3000;
const LOCAL = '127.0.0.1';
const LAN = '0.0.0.0';

/**
 * Where the server listens (phase 6, user decision 2026-12-15): config.settings.network {lan, port} (admin checkbox
 * in Settings, applied at the next start). The environment wins when set: SSA_HOST / PORT (Docker sets
 * SSA_HOST=0.0.0.0). Missing settings = local only, port 3000.
 * @returns {{host:string, port:number, fixed:{host:boolean, port:boolean}}}
 */
function resolveListen(settings, env = {}) {
  const net = (settings && settings.network) || {};
  const envPort = Number(env.PORT);
  const fixed = { host: Boolean(env.SSA_HOST), port: Number.isInteger(envPort) && envPort > 0 };
  return {
    host: fixed.host ? env.SSA_HOST : net.lan ? LAN : LOCAL,
    port: fixed.port ? envPort : Number.isInteger(net.port) ? net.port : DEFAULT_PORT,
    fixed,
  };
}

/** Settings view for the UI: stored values, the address in use, and whether a restart is needed to apply them. */
function networkState(settings, active) {
  const net = (settings && settings.network) || {};
  const wanted = resolveListen(settings, active.env);
  return {
    lan: Boolean(net.lan),
    port: Number.isInteger(net.port) ? net.port : DEFAULT_PORT,
    active: { host: active.host, port: active.port },
    fixed: wanted.fixed,
    restartNeeded: wanted.host !== active.host || wanted.port !== active.requestedPort,
  };
}

module.exports = { resolveListen, networkState, DEFAULT_PORT };
