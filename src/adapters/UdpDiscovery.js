'use strict';
const dgram = require('node:dgram');
const multicastDns = require('multicast-dns');

// FlexRadio discovery: VITA-49 packet, stream id 0x800, class id 0x534CFFFF, 28-byte header, then the ASCII payload
// "key=value key=value ..." padded with zeros (SmartSDR wiki Discovery-protocol.md, dm5xx/flex_discovery;
// ~/knowledge proto/flexradio-smartsdr-api.md). Broadcast to UDP 4992 about once a second.
const FLEX_STREAM_ID = 0x800;
const FLEX_CLASS_ID = 0x534CFFFF;

function parseFlexPacket(buf) {
  if (buf.length < 28 || buf.readUInt32BE(4) !== FLEX_STREAM_ID || buf.readUInt32BE(12) !== FLEX_CLASS_ID) return null;
  const text = buf.subarray(28).toString('ascii').replace(/\0+$/, '').trim();
  const out = {};
  for (const kv of text.split(/\s+/)) {
    const i = kv.indexOf('=');
    if (i > 0) out[kv.slice(0, i)] = kv.slice(i + 1);
  }
  return out.ip || out.serial ? out : null;
}

// DC3 status beacon (DeviceClass3 core/StatusBeacon.h): {"src":"<hostname><last octet>","B0":n,...}
function parseBeacon(buf) {
  try {
    const obj = JSON.parse(buf.toString('utf8'));
    return obj && typeof obj.src === 'string' && Number.isInteger(obj.B0) ? obj : null;
  } catch {
    return null;
  }
}

/** Antenna Genius announcement, every second: "AG ip=192.168.1.39 port=9007 v=4.0.22 serial=9A-3A-DC name=Shack ports=2 antennas=8 ..." */
function parseAgPacket(buf) {
  const words = buf.toString('latin1').replace(/\0+$/, '').trim().split(/\s+/);
  if (words.shift() !== 'AG') return null;
  const f = Object.fromEntries(words.filter((w) => w.indexOf('=') > 0).map((w) => [w.slice(0, w.indexOf('=')), w.slice(w.indexOf('=') + 1)]));
  const port = Number(f.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { port, version: f.v || null, serial: f.serial || null, name: (f.name || '').replace(/_/g, ' ').trim(), ports: Number(f.ports) === 1 ? 1 : 2 };
}

const SERVICE = '_http._tcp.local';

/**
 * IDiscovery: one scan of `durationMs`. DC3 beacons on UDP `beaconPort` (3334), Antenna Genius on UDP `agPort` (9007), mDNS PTR query for _http._tcp
 * (DeviceClass3 MdnsAnnouncer: MDNS.addService("http","tcp",port)), Flex discovery on UDP `flexPort` (4992) only when
 * asked. Sockets use reuseAddr so a running SmartSDR / other listener keeps its port; they are closed after the scan.
 * A port that cannot be opened is reported in `errors`, the other parts go on.
 */
class UdpDiscovery {
  constructor({ beaconPort = 3334, flexPort = 4992, agPort = 9007, mdns = () => multicastDns({ reuseAddr: true }), mdnsEnabled = true } = {}) {
    Object.assign(this, { beaconPort, flexPort, agPort, mdnsFactory: mdns, mdnsEnabled });
  }

  async scan({ durationMs, flex, dc3 = true }) {
    const beacons = new Map();
    const agHits = new Map();
    const flexHits = new Map();
    const errors = [];
    const closers = [];

    const listen = (port, onMessage, what) => new Promise((resolve) => {
      const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      s.on('message', onMessage);
      s.once('error', (e) => {
        errors.push(`${what} (UDP ${port}): ${e.code || e.message}`);
        try { s.close(); } catch { /* already closed */ }
        resolve();
      });
      s.bind(port, () => {
        closers.push(() => s.close());
        resolve();
      });
    });

    if (dc3) {
      await listen(this.beaconPort, (buf, rinfo) => {
        const b = parseBeacon(buf);
        if (b) beacons.set(`${rinfo.address}|${b.src}`, { address: rinfo.address, src: b.src, status: b });
      }, 'DC3 beacon');
      await listen(this.agPort, (buf, rinfo) => {
        const a = parseAgPacket(buf);
        if (a) agHits.set(rinfo.address, { ...a, address: rinfo.address });
      }, 'Antenna Genius');
    }
    if (flex) {
      await listen(this.flexPort, (buf, rinfo) => {
        const f = parseFlexPacket(buf);
        if (f) flexHits.set(f.serial || f.ip, { ...f, address: rinfo.address });
      }, 'FlexRadio discovery');
    }
    const mdns = dc3 && this.mdnsEnabled ? this.#mdns(errors, closers) : null;

    await new Promise((r) => setTimeout(r, durationMs));
    for (const close of closers) {
      try { close(); } catch { /* ignore */ }
    }
    return { beacons: [...beacons.values()], ag: [...agHits.values()], flex: [...flexHits.values()], mdns: mdns ? mdns.results() : [], errors };
  }

  // PTR -> instance, SRV -> port + target host, A -> address. Missing records are asked for once.
  #mdns(errors, closers) {
    let m;
    try {
      m = this.mdnsFactory();
    } catch (e) {
      errors.push(`mDNS: ${e.message}`);
      return null;
    }
    const ptr = new Set();
    const srv = new Map();
    const a = new Map();
    const asked = new Set();
    const ask = (name, type) => {
      const key = `${type} ${name}`;
      if (asked.has(key)) return;
      asked.add(key);
      m.query([{ name, type }]);
    };
    m.on('error', (e) => errors.push(`mDNS: ${e.code || e.message}`));
    m.on('response', (packet) => {
      const records = [...(packet.answers || []), ...(packet.additionals || [])];
      for (const r of records) {
        if (r.type === 'PTR' && r.name === SERVICE) ptr.add(r.data);
        else if (r.type === 'SRV') srv.set(r.name, { port: r.data.port, target: r.data.target });
        else if (r.type === 'A') a.set(r.name, r.data);
      }
      for (const inst of ptr) {
        const s = srv.get(inst);
        if (!s) ask(inst, 'SRV');
        else if (!a.has(s.target)) ask(s.target, 'A');
      }
    });
    m.query([{ name: SERVICE, type: 'PTR' }]);
    const again = setTimeout(() => m.query([{ name: SERVICE, type: 'PTR' }]), 1000);
    closers.push(() => { clearTimeout(again); m.destroy(); });
    return {
      results: () => [...ptr].map((inst) => {
        const s = srv.get(inst);
        const address = s && a.get(s.target);
        return s && address ? { name: inst.replace(`.${SERVICE}`, ''), address, port: s.port, host: s.target } : null;
      }).filter(Boolean),
    };
  }
}

module.exports = { UdpDiscovery, parseFlexPacket, parseBeacon, parseAgPacket };
