'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json' };

/** Serves public/ and the REST API (GET /api/health). */
class HttpServer {
  constructor(health, publicDir) {
    this.health = health;
    this.publicDir = publicDir;
    this.server = http.createServer((req, res) => this.#handle(req, res));
  }

  #handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(this.health.snapshot()));
      return;
    }
    const rel = url.pathname === '/' ? 'index.html' : path.normalize(url.pathname).replace(/^([/\\]|\.\.)+/, '');
    const file = path.join(this.publicDir, rel);
    if (!file.startsWith(this.publicDir)) { res.writeHead(403).end(); return; }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404).end('not found'); return; }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
      res.end(data);
    });
  }

  listen(port, host = '127.0.0.1') {
    return new Promise((resolve) => this.server.listen(port, host, () => resolve(this.server.address().port)));
  }

  close() {
    return new Promise((resolve) => this.server.close(resolve));
  }
}

module.exports = { HttpServer };
