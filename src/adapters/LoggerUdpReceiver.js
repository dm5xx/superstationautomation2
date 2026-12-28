'use strict';
const dgram = require('node:dgram');
const { EventEmitter } = require('node:events');

/**
 * ILoggerReceiver: listens on one UDP port of all interfaces for the broadcasts of contest loggers. The socket is opened
 * with reuseAddr, so other programs on this PC can use the port too (N1MM docs: SO_REUSEADDR). A port that cannot be
 * opened, or a socket that fails, is tried again every `retryMs`.
 * Events: 'datagram' (Buffer, sender address), 'state' ({listening, error}).
 */
class LoggerUdpReceiver extends EventEmitter {
  constructor({ retryMs = 5000, log = () => {} } = {}) {
    super();
    Object.assign(this, { retryMs, log });
    this.wanted = null; // port, null = off
    this.socket = null;
    this.retry = null;
    this.lastError = null;
  }

  configure({ enabled, port }) {
    const wanted = enabled ? port : null;
    if (wanted === this.wanted) return;
    this.wanted = wanted;
    this.lastError = null;
    this.#drop();
    if (wanted === null) this.emit('state', { listening: false, error: null });
    else this.#open();
  }

  close() {
    this.wanted = null;
    const s = this.#drop();
    return s ? new Promise((resolve) => { s.once('close', resolve); }) : Promise.resolve();
  }

  #open() {
    const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.socket = s;
    s.on('message', (buf, from) => { if (this.socket === s) this.emit('datagram', buf, from.address); });
    s.on('listening', () => {
      if (this.socket !== s) return;
      this.lastError = null;
      this.emit('state', { listening: true, error: null });
    });
    s.on('error', (e) => {
      if (this.socket !== s) return;
      this.#drop();
      const error = e.code || e.message;
      if (error !== this.lastError) this.log(`contest loggers: UDP port ${this.wanted}: ${error}`);
      this.lastError = error;
      this.emit('state', { listening: false, error });
      this.retry = setTimeout(() => this.#open(), this.retryMs);
      this.retry.unref();
    });
    s.bind(this.wanted);
  }

  /** @returns the socket that is closing now, or null */
  #drop() {
    clearTimeout(this.retry);
    const s = this.socket;
    this.socket = null;
    if (!s) return null;
    try {
      s.close();
      return s;
    } catch { // closed by the error already
      return null;
    }
  }
}

module.exports = { LoggerUdpReceiver };
