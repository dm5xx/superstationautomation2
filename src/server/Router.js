'use strict';

class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.extra = extra;
  }
}

/**
 * Small method + path router. Patterns use ":name" segments ("/api/users/:name"). Each route declares who may
 * call it: `{ public: true }`, or `{ perm: '<permission>' }` (checked by the guard the server passes in), or
 * neither (any logged-in user).
 */
class Router {
  constructor() {
    this.routes = [];
  }

  add(method, pattern, opts, handler) {
    const names = [];
    const re = new RegExp(`^${pattern.replace(/\/:([A-Za-z]+)/g, (_, n) => { names.push(n); return '/([^/]+)'; })}$`);
    this.routes.push({ method, re, names, opts, handler, pattern });
    return this;
  }

  get(p, o, h) { return this.add('GET', p, o, h); }
  post(p, o, h) { return this.add('POST', p, o, h); }
  put(p, o, h) { return this.add('PUT', p, o, h); }
  delete(p, o, h) { return this.add('DELETE', p, o, h); }

  /** @returns {{route:object, params:object}|{status:number}} 404 for an unknown path, 405 for a wrong method */
  match(method, pathname) {
    let pathKnown = false;
    for (const route of this.routes) {
      const m = route.re.exec(pathname);
      if (!m) continue;
      pathKnown = true;
      if (route.method !== method) continue;
      const params = {};
      route.names.forEach((n, i) => {
        try {
          params[n] = decodeURIComponent(m[i + 1]);
        } catch {
          params[n] = m[i + 1];
        }
      });
      return { route, params };
    }
    return { status: pathKnown ? 405 : 404 };
  }
}

module.exports = { Router, HttpError };
