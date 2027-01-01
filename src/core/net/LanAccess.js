'use strict';
const net = require('node:net');

const PRIVATE = [
  ['10.0.0.0', 8, 'ipv4'], ['172.16.0.0', 12, 'ipv4'], ['192.168.0.0', 16, 'ipv4'], ['127.0.0.0', 8, 'ipv4'],
  ['169.254.0.0', 16, 'ipv4'], ['100.64.0.0', 10, 'ipv4'], // the last one: VPNs such as Tailscale
  ['::1', 128, 'ipv6'], ['fe80::', 10, 'ipv6'], ['fc00::', 7, 'ipv6'],
];

class AccessError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AccessError';
    this.status = 403;
  }
}

/** "::ffff:192.168.0.5" -> "192.168.0.5", "fe80::1%eth0" -> "fe80::1". */
const plain = (ip) => String(ip || '').trim().replace(/^::ffff:(?=\d+\.)/i, '').replace(/%.*$/, '');

/**
 * Who may call GET /execute or connect a StreamDeck (/deck) without a login (user decision 2026-12-28, replaces the API tokens): programs in the local
 * network, and callers the Caesar Portal has already logged in (they never get here, see SystemRoutes).
 */
class LanAccess {
  /** @param {{interfaces?: () => Object<string, {cidr:string|null, family:string}[]>}} [deps] own network interfaces:
   *    their subnets count as local too (public IPv6 addresses in the LAN) */
  constructor({ interfaces = () => ({}) } = {}) {
    this.interfaces = interfaces;
  }

  isLocal(address) {
    const ip = plain(address);
    const family = net.isIP(ip);
    if (!family) return false;
    const list = new net.BlockList();
    for (const [prefix, bits, type] of PRIVATE) list.addSubnet(prefix, bits, type);
    for (const i of Object.values(this.interfaces()).flat()) {
      const [prefix, bits] = String((i && i.cidr) || '').split('/');
      const type = net.isIP(plain(prefix));
      if (type && Number(bits) > 0) list.addSubnet(plain(prefix), Number(bits), `ipv${type}`);
    }
    return list.check(ip, `ipv${family}`);
  }

  /** Throws AccessError (403) for callers from the internet and for calls a foreign web page makes in a browser; `what` is called. */
  check({ ip, headers, what = '/execute' }) {
    // behind a reverse proxy the socket is the proxy: every address it names must be local as well
    const via = String(headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean);
    if (![ip, ...via].every((x) => this.isLocal(x))) {
      throw new AccessError(`${what} is open in the local network only; from outside use the Caesar Portal (Settings > Remote access)`);
    }
    const site = headers['sec-fetch-site'];
    if (site === 'cross-site' || site === 'same-site') throw new AccessError(`${what} cannot be called by another web page`);
    for (const from of [headers.origin, headers.referer]) {
      if (from !== undefined && !LanAccess.#sameHost(from, headers.host)) throw new AccessError(`${what} cannot be called by another web page`);
    }
  }

  static #sameHost(url, host) {
    try {
      return new URL(url).host === host;
    } catch {
      return false; // "null" or garbage
    }
  }
}

module.exports = { LanAccess, AccessError };
