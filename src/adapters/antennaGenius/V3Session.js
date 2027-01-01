'use strict';
const REPLY_MS = 1500;
const POLL_MS = 400; // the old firmware pushes nothing
const MAX_BUFFER = 8192;
const CMD = { info: 24, status: 401, antenna: 412, select: 415 };
const ANTENNAS_PER_BOX = 8;
const MAX_ANTENNAS = 15;
const ERRORS = { 1: 'command error', 2: 'protocol error' };

/** Frame "!<length, 4 hex>!<header, 6 hex>!<payload>"; length = header + "!" + payload; command = bits 7-18 of the header. */
function encode(command, payload = '') {
  const header = (command << 7).toString(16).padStart(6, '0');
  return `!${(header.length + 1 + payload.length).toString(16).padStart(4, '0')}!${header}!${payload}`;
}

/** Takes the complete frames off the front of `text`. @returns {{frames:{command:number, error:number, payload:string}[], rest:string}} */
function decode(text) {
  const frames = [];
  let rest = text;
  for (;;) {
    const start = rest.search(/![0-9a-f]{4}![0-9a-f]{6}!/i);
    if (start < 0) return { frames, rest: rest.slice(-12) }; // at most the beginning of a frame
    const end = start + 6 + parseInt(rest.slice(start + 1, start + 5), 16);
    if (rest.length < end) return { frames, rest: rest.slice(start) };
    const header = parseInt(rest.slice(start + 6, start + 12), 16);
    frames.push({ command: (header & 0x07ff80) >> 7, error: header & 3, payload: rest.slice(start + 13, end) });
    rest = rest.slice(end);
  }
}

/**
 * Protocol of the old Antenna Genius firmware 3.x. There is no official description: it follows GeniusUtils.js of
 * node-red-contrib-antenna-genius (MIT), see ~/knowledge/proto/antenna-genius.md; never tried on a real device.
 * Same interface as V4Session.
 */
class V3Session {
  constructor({ write, on }) {
    Object.assign(this, { write, on });
    this.firmware = '3.x';
    this.buffer = '';
    this.open = null;
    this.queue = Promise.resolve();
    this.ended = false;
    this.running = false;
    this.timer = null;
  }

  async start() {
    const boxes = await this.#status();
    const list = [];
    for (let i = 1; i <= Math.min(MAX_ANTENNAS, ANTENNAS_PER_BOX * Math.max(1, boxes)); i++) {
      const [index, name, , bands] = (await this.#ask(CMD.antenna, String(i))).split(';');
      if (Number(index) === i) list.push({ index: i, name: (name || '').trim(), rxOnly: false, used: parseInt(bands, 16) !== 0 });
    }
    this.on.antennas(list);
    this.running = true;
    this.#again();
  }

  /** Status of both ports: mode, band, inhibit, antenna, profile, tx for A, the same for B, number of boxes. */
  async #status() {
    const v = (await this.#ask(CMD.status)).split(';').map(Number);
    if (v.length < 12 || v.slice(0, 12).some((x) => !Number.isInteger(x))) throw new Error('unknown status');
    for (const n of [1, 2]) {
      const [, , , antenna, , tx] = v.slice(6 * (n - 1));
      this.on.port(n, { rx: antenna, tx: antenna, sending: tx === 1 ? true : tx === 0 ? false : null });
    }
    return Number.isInteger(v[12]) ? v[12] : 1;
  }

  #again() {
    if (this.ended) return;
    this.timer = setTimeout(() => {
      this.#status().then(() => this.#again(), (e) => { if (!this.ended) this.on.lost(e.message); });
    }, POLL_MS);
  }

  /** The answer to this command is not known: only the status tells whether it worked. */
  async select(port, antenna, mayWrite) {
    await this.#status();
    await this.#ask(CMD.select, `${port};${antenna}`, { answer: false, before: mayWrite });
    await this.#status();
  }

  #ask(command, payload = '', { answer = true, before = () => {} } = {}) {
    const run = this.queue.then(() => new Promise((resolve, reject) => {
      if (this.ended) {
        reject(new Error('connection closed'));
        return;
      }
      before();
      if (answer) {
        const open = { command };
        const end = (fn) => (v) => { clearTimeout(open.timer); if (this.open === open) this.open = null; fn(v); };
        Object.assign(open, { resolve: end(resolve), reject: end(reject) });
        open.timer = setTimeout(() => {
          open.reject(new Error(`no answer to command ${command}`));
          if (this.running) this.on.lost('does not answer'); // answers have no number: a late one would pass for the next
        }, REPLY_MS);
        this.open = open;
      }
      this.write(encode(command, payload));
      if (!answer) resolve('');
    }));
    this.queue = run.catch(() => {});
    return run;
  }

  data(chunk) {
    const { frames, rest } = decode(this.buffer + chunk.toString('latin1'));
    this.buffer = rest.length > MAX_BUFFER ? '' : rest;
    for (const f of frames) {
      if (!this.open || this.open.command !== f.command) continue;
      if (f.error) this.open.reject(new Error(ERRORS[f.error] || 'error'));
      else this.open.resolve(f.payload);
    }
  }

  close() {
    this.ended = true;
    clearTimeout(this.timer);
    if (this.open) this.open.reject(new Error('connection closed'));
  }
}

module.exports = { V3Session, encode, decode };
