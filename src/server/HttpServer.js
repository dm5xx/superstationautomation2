'use strict';
const crypto = require('node:crypto');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { HttpError } = require('./Router');
const { can } = require('../core/auth/Roles');
const { TUNNEL_HEADERS } = require('../core/relay/RelayService');

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8', '.webm': 'video/webm', '.jpg': 'image/jpeg',
};
/**
 * One byte range of a "Range" header (RFC 9110: "bytes=0-99", "bytes=100-", "bytes=-50"), for jumping inside the films
 * of the manual: {start, end} (end included), false when it lies outside the file (416), null when there is none or it
 * is of another form (the whole file is sent, which is allowed).
 */
function byteRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header || '');
  if (!m || (!m[1] && !m[2])) return null;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (m[1] && m[2] && Number(m[2]) < start) return null;
  return start < size ? { start, end } : false;
}
const MAX_BODY = 1024 * 1024;
const COOKIE = 'ssa_sid';
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'",
};

/**
 * HTTP front: the REST API under /api (routes from ApiRoutes) and the static UI from public/ plus the few core
 * files shared with the browser (`sharedFiles`, URL -> file) and whole folders (`sharedDirs`, URL prefix ending in
 * "/" -> folder, e.g. the manual under /manual/); nothing else is served. GET /execute goes through the router as
 * well. Requests with the `tunnelKey` of this process came over the Caesar Portal: ctx.ip is the browser there and
 * ctx.portalUser the login at the portal (else null). Routes may set `maxBody` (default 1 MiB) and `cors` (Access-Control-Allow-Origin: *). Resolves the session
 * cookie to a user before a route runs and enforces its permission.
 */
class HttpServer {
  /**
   * @param {{router: import('./Router').Router, publicDir: string, sessions: object, users: object,
   *          sharedFiles?: Object<string,string>, sharedDirs?: Object<string,string>, tunnelKey?: string|null, log?: (msg:string) => void}} deps
   */
  constructor({ router, publicDir, sessions, users, sharedFiles = {}, sharedDirs = {}, tunnelKey = null, log = (m) => console.error(m) }) {
    this.tunnelKey = tunnelKey;
    this.router = router;
    this.publicDir = path.resolve(publicDir);
    this.sharedFiles = sharedFiles;
    this.sharedDirs = Object.entries(sharedDirs).map(([prefix, dir]) => [prefix, path.resolve(dir)]);
    this.sessions = sessions;
    this.users = users;
    this.log = log;
    this.server = http.createServer((req, res) => {
      this.#handle(req, res).catch((e) => {
        this.log(`request failed: ${e.stack || e}`);
        if (!res.headersSent) this.#json(res, 500, { error: 'internal error' });
        else res.end();
      });
    });
  }

  async #handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/') || url.pathname === '/execute') return this.#api(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return this.#json(res, 405, { error: 'method not allowed' });
    return this.#static(req, res, url.pathname);
  }

  async #api(req, res, url) {
    const found = this.router.match(req.method, url.pathname);
    if (!found.route) return this.#json(res, found.status, { error: found.status === 404 ? 'not found' : 'method not allowed' });
    const { route, params } = found;
    // read-only public data (GET /api/status) may be fetched by dashboards on other hosts
    if (route.opts.cors) res.setHeader('Access-Control-Allow-Origin', '*');
    // Only what somebody does keeps a session alive: a changing request, or one the page marks after a key or a
    // click. What a page fetches by itself (and a route marked `background`) only looks at the session.
    const active = req.headers['x-ssa-active'] === '1' || (req.method !== 'GET' && req.method !== 'HEAD' && !route.opts.background);
    const { sid, user } = this.userOf(req, active);
    if (!route.opts.public) {
      if (!user) return this.#json(res, 401, { error: 'login required' });
      if (route.opts.perm && !can(user.role, route.opts.perm)) return this.#json(res, 403, { error: 'not allowed for your role' });
    }
    // A used session gets its cookie again once a day. Only when the answer is written, and not over a cookie the
    // handler set: a slow request must not bring back an id that ended meanwhile (password change, new login).
    const renew = () => {
      if (user && active && !res.hasHeader('Set-Cookie') && this.sessions.cookieDue(sid)) this.#setCookie(res, sid, this.sessions.idleMs);
    };
    try {
      const ctx = {
        req, res, params, query: url.searchParams, user, sid: user ? sid : null,
        ...this.callerOf(req),
        can: (perm) => Boolean(user) && can(user.role, perm),
        body: null,
        auth: null,
        setSession: (id, maxAgeMs) => this.#setCookie(res, id, maxAgeMs),
        status: null, // a handler may set e.g. 202
      };
      // public routes with their own credentials (clone: admin login) check them BEFORE the body is read
      if (route.opts.auth) ctx.auth = await route.opts.auth(ctx);
      ctx.body = await this.#body(req, route.opts.maxBody || MAX_BODY);
      const result = await route.handler(ctx);
      if (!res.headersSent) {
        renew();
        this.#json(res, result === undefined ? 204 : ctx.status || 200, result);
      }
    } catch (e) {
      const status = e.status || this.#statusOf(e);
      if (status === 500) this.log(`${req.method} ${url.pathname}: ${e.stack || e}`);
      const body = { error: status === 500 ? 'internal error' : e.message };
      if (e.issues) body.issues = e.issues;
      if (e.extra) Object.assign(body, e.extra);
      if (e.headers) for (const [k, v] of Object.entries(e.headers)) res.setHeader(k, v);
      if (!req.readableEnded) req.resume(); // body refused (login) or too large: discard the rest unread, no memory
      renew();
      this.#json(res, status, body);
    }
  }

  /**
   * Session of a request (also used by the /live and /deck WebSockets): {sid, user:{name, role}} or nulls.
   * `active` = somebody did something: only then the idle time of the session starts again.
   */
  userOf(req, active = false) {
    const sid = this.#cookie(req, COOKIE);
    const name = sid ? this.sessions.touch(sid, active) : null;
    const record = name ? this.users.find(name) : null;
    return record ? { sid, user: { name: record.name, role: record.role, dashboardId: record.dashboardId } } : { sid: null, user: null };
  }

  /** Where a request comes from: {ip, portalUser}. */
  callerOf(req) {
    const h = req.headers;
    if (this.tunnelKey && h[TUNNEL_HEADERS.key] === this.tunnelKey) {
      return { ip: h[TUNNEL_HEADERS.ip] || '', portalUser: h[TUNNEL_HEADERS.user] || '' };
    }
    return { ip: req.socket.remoteAddress || '', portalUser: null };
  }

  #statusOf(e) {
    if (e.name === 'ValidationError') return 400;
    if (e.name === 'NotFoundError') return 404;
    if (e.name === 'ConflictError' || e.name === 'RefusedError') return 409;
    return 500;
  }

  #body(req, limit) {
    if (req.method === 'GET' || req.method === 'HEAD') return Promise.resolve(null);
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (c) => {
        size += c.length;
        if (size <= limit) return chunks.push(c);
        chunks.length = 0; // beyond the limit: free what was kept, answer 413 at once, the rest is discarded
        req.removeAllListeners('data');
        reject(new HttpError(413, 'request too large'));
      });
      req.on('error', reject);
      req.on('end', () => {
        if (size > limit) return reject(new HttpError(413, 'request too large'));
        if (size === 0) return resolve(null);
        // JSON only: a cross-site HTML form cannot send this content type (CSRF defence besides SameSite)
        if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) {
          return reject(new HttpError(415, 'body must be application/json'));
        }
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          reject(new HttpError(400, 'body is not valid JSON'));
        }
      });
    });
  }

  #cookie(req, name) {
    for (const part of (req.headers.cookie || '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
    }
    return null;
  }

  #setCookie(res, id, maxAgeMs) {
    const value = id ? `${COOKIE}=${id}; Max-Age=${Math.floor(maxAgeMs / 1000)}` : `${COOKIE}=; Max-Age=0`;
    res.setHeader('Set-Cookie', `${value}; Path=/; HttpOnly; SameSite=Strict`);
  }

  #json(res, status, data) {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...SECURITY_HEADERS });
    res.end(status === 204 ? undefined : JSON.stringify(data));
  }

  #static(req, res, pathname) {
    let rel;
    try {
      rel = decodeURIComponent(pathname);
    } catch {
      return this.#json(res, 400, { error: 'bad path' });
    }
    if (rel.includes('\0')) return this.#json(res, 400, { error: 'bad path' }); // fs would throw (500 + stack in the log)
    const dir = this.sharedDirs.find(([prefix]) => rel.startsWith(prefix));
    let file;
    if (dir) {
      file = path.resolve(dir[1], `.${rel.slice(dir[0].length - 1)}`);
      if (!file.startsWith(dir[1] + path.sep)) return this.#json(res, 404, { error: 'not found' });
    } else {
      if (rel.endsWith('/')) rel += 'index.html';
      const shared = Object.prototype.hasOwnProperty.call(this.sharedFiles, rel) ? this.sharedFiles[rel] : null;
      file = shared || path.resolve(this.publicDir, `.${rel}`);
      if (!shared && !file.startsWith(this.publicDir + path.sep)) return this.#json(res, 404, { error: 'not found' });
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain', ...SECURITY_HEADERS }).end('not found');
        return;
      }
      const etag = `"${crypto.createHash('sha1').update(data).digest('base64url')}"`;
      const cache = { ETag: etag, 'Cache-Control': 'no-cache' };
      if ((req.headers['if-none-match'] || '').split(',').some((t) => t.trim().replace(/^W\//, '') === etag)) {
        res.writeHead(304, { ...cache, ...SECURITY_HEADERS }).end();
        return;
      }
      const sameFile = !req.headers['if-range'] || req.headers['if-range'] === etag; // else the browser holds parts of an older file
      const range = req.method === 'GET' && sameFile ? byteRange(req.headers.range, data.length) : null;
      if (range === false) {
        res.writeHead(416, { 'Content-Range': `bytes */${data.length}`, ...SECURITY_HEADERS }).end();
        return;
      }
      const body = range ? data.subarray(range.start, range.end + 1) : data;
      res.writeHead(range ? 206 : 200, {
        'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
        'Content-Length': body.length,
        'Accept-Ranges': 'bytes',
        ...(range ? { 'Content-Range': `bytes ${range.start}-${range.end}/${data.length}` } : {}),
        ...cache,
        ...SECURITY_HEADERS,
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    });
    return undefined;
  }

  listen(port, host = '127.0.0.1') {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, host, () => resolve(this.server.address().port));
    });
  }

  close() {
    this.server.closeAllConnections();
    return new Promise((resolve) => this.server.close(resolve));
  }
}

module.exports = { HttpServer, COOKIE, byteRange };
