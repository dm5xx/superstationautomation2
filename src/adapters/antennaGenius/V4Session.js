'use strict';
const REPLY_MS = 3000;
const SUB_MS = 1000; // newer firmware may not answer "sub" (node-red-contrib-antenna-genius)
const POLL_MS = 500; // while no status is pushed
const MAX_LINE = 4096;
const CODES = { 1: 'invalid format', 10: 'unknown command', 20: 'not allowed or invalid value', 30: 'invalid subscription', ff: 'not authorized' };

const NEEDS_CODE = 'asks for a code (remote access): SSA² has to be in the same network';

/** "port 1 auto=1 rxant=3" -> {auto: '1', rxant: '3'}; unknown keys stay, a word without "=" is skipped. */
function fields(text) {
  const out = {};
  for (const w of text.trim().split(/\s+/)) {
    const i = w.indexOf('=');
    if (i > 0) out[w.slice(0, i).toLowerCase()] = w.slice(i + 1);
  }
  return out;
}
const int = (v) => (/^\d+$/.test(v || '') ? Number(v) : null);
const mask = (v) => (/^[0-9a-f]+$/i.test(v || '') ? parseInt(v, 16) : null);

/**
 * Text protocol of the Antenna Genius firmware 4.x (~/knowledge/proto/antenna-genius.md): "C<seq>|<command>" LF,
 * "R<seq>|<hex code>|<text>", status "S0|<text>". One command at a time. "list" answers end with an empty row, "get" has one row.
 * Every port status goes to on.port(number, {rx, tx, sending}) (sending null = not told; null instead of the object = the switch gave
 * no usable answer), names to on.antennas([{index, name, rxOnly, used}]).
 */
class V4Session {
  constructor({ write, on, beatMs }) {
    Object.assign(this, { write, on, beatMs });
    this.buffer = '';
    this.seq = 0;
    this.open = null; // the command that waits for its answer
    this.queue = Promise.resolve();
    this.rxOnly = new Set();
    this.pushed = false;
    this.running = false; // started: from now on a missing answer means that the link is dead
    this.answered = false; // speaks the protocol of firmware 4
    this.ended = false;
    this.timer = null;
  }

  async start() {
    const info = await this.#ask('info get');
    if (info.code === 0xff) throw new Error(NEEDS_CODE);
    const v = fields(info.text);
    this.firmware = v.v || null;
    await this.#names();
    await this.#ask('sub port all', { ms: SUB_MS }).catch(() => {});
    await this.#ask('sub antenna', { ms: SUB_MS }).catch(() => {}); // not known to every firmware
    await this.#ports();
    this.running = true;
    this.#again();
  }

  async #names() {
    const { rows } = await this.#ask('antenna list', { list: true });
    const list = rows.map((r) => {
      const m = /^antenna\s+(\d+)\b(.*)$/.exec(r);
      if (!m) return null;
      const f = fields(m[2]);
      const [tx, rx] = [mask(f.tx), mask(f.rx)];
      return { index: Number(m[1]), name: (f.name || '').replace(/_/g, ' ').trim(), rxOnly: tx === 0 && rx > 0, used: !(tx === 0 && rx === 0) };
    }).filter(Boolean);
    this.rxOnly = new Set(list.filter((a) => a.rxOnly).map((a) => a.index));
    this.on.antennas(list);
  }

  async #ports() {
    for (const n of [1, 2]) {
      const r = await this.#ask(`port get ${n}`);
      if (r.code !== 0 || !this.#status(r.text)) this.on.port(n, null);
    }
  }

  /** Asks for both ports: shows that the device is alive, and replaces pushes that do not come. */
  #again() {
    if (this.ended) return;
    this.timer = setTimeout(() => {
      this.#ports().then(() => this.#again(), () => {}); // no answer: #ask has reported it
    }, this.pushed ? this.beatMs : Math.min(POLL_MS, this.beatMs));
  }

  /**
   * @param {() => void} mayWrite called with a fresh status, at the moment the command leaves; throws = it does not leave
   * @returns {Promise<void>} rejects when the device refuses; the status that follows shows the antenna
   */
  async select(port, antenna, mayWrite) {
    await this.#ports();
    const r = await this.#ask(`port set ${port} rxant=${antenna}${this.rxOnly.has(antenna) ? '' : ` txant=${antenna}`}`, { before: mayWrite });
    if (r.code !== 0) throw new Error(`refused: ${CODES[r.code.toString(16)] || `code ${r.code.toString(16)}`}${r.text ? ` (${r.text})` : ''}`);
    await this.#ports();
  }

  /** Without `ms` the answer is a must. */
  #ask(command, { list = false, ms = 0, before = () => {} } = {}) {
    const run = this.queue.then(() => new Promise((resolve, reject) => {
      if (this.ended) {
        reject(new Error('connection closed'));
        return;
      }
      before();
      this.seq = (this.seq % 255) + 1;
      const open = { seq: this.seq, list, rows: [] };
      const end = (fn) => (v) => { clearTimeout(open.timer); if (this.open === open) this.open = null; fn(v); };
      Object.assign(open, { resolve: end(resolve), reject: end(reject) });
      open.timer = setTimeout(() => {
        open.reject(new Error(`no answer to "${command}"`));
        if (!ms && this.running) this.on.lost('does not answer'); // now, so that nothing that waits behind it is sent
      }, ms || REPLY_MS);
      this.open = open;
      this.write(`C${this.seq}|${command}\n`);
    }));
    this.queue = run.catch(() => {});
    return run;
  }

  data(chunk) {
    this.buffer += chunk.toString('latin1');
    for (let i = this.buffer.indexOf('\n'); i >= 0; i = this.buffer.indexOf('\n')) {
      const line = this.buffer.slice(0, i).replace(/\r/g, '');
      this.buffer = this.buffer.slice(i + 1);
      this.#line(line);
    }
    if (this.buffer.length > MAX_LINE) this.buffer = '';
  }

  #line(line) {
    let m = /^R(\d+)\|([0-9a-f]+)\|(.*)$/i.exec(line);
    if (m) {
      this.answered = true;
      const o = this.open;
      if (!o || Number(m[1]) !== o.seq) return; // answer to a command that was given up
      const code = parseInt(m[2], 16);
      const text = m[3].trim();
      if (o.list && code === 0 && text) o.rows.push(text);
      else o.resolve({ code, text, rows: o.rows });
      return;
    }
    m = /^S[0-9a-f]*\|(.*)$/i.exec(line);
    if (!m) return;
    if (/^port\s/.test(m[1])) {
      if (this.#status(m[1])) this.pushed = true;
    } else if (/^antenna reload/.test(m[1])) this.#names().catch(() => {});
  }

  /** @returns {boolean} whether the text was a status */
  #status(text) {
    const m = /^port\s+(\d+)\b(.*)$/.exec(text);
    if (!m) return false;
    const f = fields(m[2]);
    const rx = int(f.rxant);
    if (rx === null) return false;
    this.on.port(Number(m[1]), { rx, tx: int(f.txant) ?? rx, sending: f.tx === '1' ? true : f.tx === '0' ? false : null });
    return true;
  }

  close() {
    this.ended = true;
    clearTimeout(this.timer);
    if (this.open) this.open.reject(new Error('connection closed'));
  }
}

module.exports = { V4Session, fields, NEEDS_CODE };
