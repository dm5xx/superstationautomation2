'use strict';
// Simulated 4O3A Antenna Genius (8 antennas, ports A and B) for tests and for trying SSA² without the real one:
//   node tools/ag-sim.js [port] [--v3]
// Behaviour: ~/knowledge/proto/antenna-genius.md. What a real device does in the undocumented cases is a guess; then it refuses.
const net = require('node:net');
const { decode, encode } = require('../src/adapters/antennaGenius/V3Session');

const NAMES = ['Yagi_20m', 'Dipole_40m', 'Vertical_80m', 'Beverage', 'Hexbeam', 'Loop', 'Antenna_7', 'Antenna_8'];

class AgSim {
  /** @param {{v3?:boolean, auth?:boolean, silentSub?:boolean, noPush?:boolean, greet?:boolean}} [o] variants of the firmware */
  constructor(o = {}) {
    this.o = { greet: true, ...o };
    this.ports = { 1: { rx: 0, tx: 0, sending: 0 }, 2: { rx: 0, tx: 0, sending: 0 } };
    this.antennas = NAMES.map((name, i) => ({ name, tx: i === 3 ? 0 : i > 5 ? 0 : 0xffff, rx: i > 5 ? 0 : 0xffff }));
    this.sockets = new Map(); // socket -> subscribed
    this.commands = [];
    this.raw = ''; // all that came in
    this.server = net.createServer((s) => this.#client(s));
  }

  listen(port = 0, host = '127.0.0.1') {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, host, () => resolve(this.server.address().port));
    });
  }

  async close() {
    for (const s of this.sockets.keys()) s.destroy();
    await new Promise((r) => { this.server.close(r); });
  }

  /** From outside (the knob, another program, the band): also pushed to the clients. */
  set(port, change) {
    Object.assign(this.ports[port], change);
    if (this.o.v3 || this.o.noPush) return;
    for (const [s, sub] of this.sockets) if (sub) s.write(`S0|${this.#port(port)}\r\n`);
  }

  #port(n) {
    const p = this.ports[n];
    return `port ${n} auto=1 source=AUTO band=0 rxant=${p.rx} txant=${p.tx} inband=0 tx=${p.sending} inhibit=0`;
  }

  #client(s) {
    this.sockets.set(s, false);
    s.on('close', () => this.sockets.delete(s));
    s.on('error', () => {});
    let buf = '';
    const greet = () => { if (!s.destroyed) s.write(`V4.1.16 AG${this.o.auth ? ' AUTH' : ''}\r\n`); };
    if (!this.o.v3 && this.o.greet) { if (this.o.greetAfterMs) setTimeout(greet, this.o.greetAfterMs).unref(); else greet(); }
    s.on('data', (d) => {
      buf += d.toString('latin1');
      this.raw += d.toString('latin1');
      if (this.o.v3) {
        const { frames, rest } = decode(buf);
        buf = rest;
        for (const f of frames) this.#old(s, f);
        return;
      }
      for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
        const line = buf.slice(0, i).replace(/\r/g, '');
        buf = buf.slice(i + 1);
        this.#command(s, line);
      }
    });
  }

  /** `tap(command, text, send)`: a test holds, changes or drops an answer. */
  #out(s, cmd, text) {
    const send = (t) => { if (!s.destroyed) s.write(t); };
    if (this.tap) this.tap(cmd, text, send); else send(text);
  }

  #command(s, line) {
    const m = /^C(\d+)\|(.*)$/.exec(line);
    if (!m) return;
    const [, seq, cmd] = m;
    this.commands.push(cmd);
    const say = (code, text = '') => this.#out(s, cmd, `R${seq}|${code}|${text}\r\n`);
    if (this.o.auth) say('FF');
    else if (cmd === 'info get') say(0, 'info v=4.1.16 date=2024-09-30 btl=1.6 hw=4.0 serial=00-00-00 name=Simulator ports=2 antennas=8 mode=master uptime=1');
    else if (cmd === 'antenna list') {
      this.antennas.forEach((a, i) => say(0, `antenna ${i + 1} name=${a.name} tx=${hex(a.tx)} rx=${hex(a.rx)} inband=0000`));
      say(0);
    } else if (/^port get [12]$/.test(cmd)) say(0, this.#port(cmd.slice(-1)));
    else if (cmd === 'sub port all') {
      this.sockets.set(s, true);
      if (!this.o.silentSub) say(0);
      if (!this.o.noPush) for (const n of [1, 2]) s.write(`S0|${this.#port(n)}\r\n`);
    } else if (cmd === 'ping') say(0);
    else if (cmd.startsWith('port set ')) this.#select(cmd, say);
    else say(10);
  }

  #select(cmd, say) {
    const m = /^port set ([12]) rxant=(\d+)(?: txant=(\d+))?$/.exec(cmd);
    if (!m) return say(20);
    const [port, rx, tx] = [Number(m[1]), Number(m[2]), m[3] === undefined ? null : Number(m[3])];
    const bad = (n, dir) => n !== 0 && (!this.antennas[n - 1] || !this.antennas[n - 1][dir]);
    if (bad(rx, 'rx') || (tx !== null && bad(tx, 'tx')) || (rx && !this.o.permissive && this.ports[3 - port].rx === rx)) return say(20);
    say(0);
    this.set(port, { rx, tx: tx === null ? this.ports[port].tx : tx });
    return undefined;
  }

  #old(s, { command, payload }) {
    const p = (n) => [3, 0, 0, this.ports[n].rx, 0, this.ports[n].sending];
    this.commands.push(`${command} ${payload}`.trim());
    if (command === 401) this.#out(s, '401', encode(401, [...p(1), ...p(2), 1].join(';')));
    else if (command === 412) s.write(encode(412, `${payload};${this.antennas[payload - 1].name.replace(/_/g, ' ')};3;${hex(this.antennas[payload - 1].rx)}`));
    else if (command === 415) {
      const [port, antenna] = payload.split(';').map(Number);
      this.set(port, { rx: antenna, tx: antenna });
    }
  }
}
const hex = (v) => v.toString(16).padStart(4, '0');

module.exports = { AgSim };

if (require.main === module) {
  const port = Number(process.argv.slice(2).find((a) => /^\d+$/.test(a))) || 9007;
  new AgSim({ v3: process.argv.includes('--v3') }).listen(port).then((p) => console.log(`simulated Antenna Genius on 127.0.0.1:${p}`));
}
