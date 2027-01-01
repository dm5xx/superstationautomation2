'use strict';
const { WebSocketServer } = require('ws');

/**
 * The WebSocket addresses of the web server. Each path has its owner (LiveHub: /live, DeckHub: /deck); others are dropped.
 * For every path: a browser page of another origin is refused (no cross-site WebSocket).
 */
class WebSockets {
  /** @param {import('node:http').Server} server */
  constructor(server) {
    this.paths = new Map();
    server.on('upgrade', (req, socket, head) => this.#upgrade(req, socket, head));
  }

  /**
   * @param {string} path
   * @param {{maxPayload:number, admit:(req:object) => any, open:(ws:object, admitted:any) => void}} owner
   *   admit throws an error with `status` (401, 403, 503) to refuse; what it returns goes to open
   */
  add(path, { maxPayload, admit, open }) {
    this.paths.set(path, { wss: new WebSocketServer({ noServer: true, maxPayload }), admit, open });
  }

  #upgrade(req, socket, head) {
    const owner = this.paths.get(WebSockets.#pathOf(req.url));
    if (!owner) {
      socket.destroy();
      return;
    }
    socket.on('error', () => {});
    const { origin, host } = req.headers;
    if (origin && !WebSockets.#sameHost(origin, host)) {
      WebSockets.#refuse(socket, 403);
      return;
    }
    let admitted;
    try {
      admitted = owner.admit(req);
    } catch (e) {
      WebSockets.#refuse(socket, e.status || 500);
      return;
    }
    owner.wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on('error', () => {});
      owner.open(ws, admitted);
    });
  }

  /** Path of a request; null for garbage such as "//": an error here would end the whole program. */
  static #pathOf(url) {
    try {
      return new URL(url, 'http://localhost').pathname;
    } catch {
      return null;
    }
  }

  static #sameHost(origin, host) {
    try {
      return new URL(origin).host === host;
    } catch {
      return false; // "null" or garbage
    }
  }

  static #refuse(socket, code) {
    const text = { 401: 'Unauthorized', 403: 'Forbidden', 503: 'Service Unavailable' }[code] || 'Internal Server Error';
    socket.end(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  }

  close() {
    for (const { wss } of this.paths.values()) wss.close();
  }
}

module.exports = { WebSockets };
