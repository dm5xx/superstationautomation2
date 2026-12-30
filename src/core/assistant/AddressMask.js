'use strict';
const { ValidationError } = require('../model/Issues');

const KEPT = 'kept:';
const NO_ADDRESS = ['dc3', 'flex']; // check sources without an address

/**
 * Hides the network addresses of chains (URLs, POST bodies and headers, ping hosts: they may hold keys) in the text for an
 * AI chat and puts them back into its answer. An address becomes "kept:<fingerprint>"; it is found again by comparing the
 * fingerprints of the buttons of this station, so nothing has to be stored between question and answer. The fingerprints
 * change with every start of SSA² (see cryptoDigest).
 */
class AddressMask {
  /** @param {(text:string) => string} digest short fingerprint of a text */
  constructor(digest) {
    this.digest = digest;
  }

  /** The masked form of an http step or a check source; sources without an address are returned as they are. */
  #mask(x) {
    const key = () => `${KEPT}${this.digest(JSON.stringify([x.kind === 'post' ? 'post' : '', x.url || x.host, x.body || '', x.headers || {}]))}`;
    if (x.type === 'http' || x.kind === 'get') return { ...x, url: key() };
    if (x.kind === 'post') return { ...x, url: key(), body: '', headers: {} };
    if (x.kind === 'ping') return { ...x, host: key() };
    if (!NO_ADDRESS.includes(x.kind)) throw new Error(`AddressMask does not know the check source "${x.kind}"`); // never send it unmasked
    return x;
  }

  /** Copy of the button with `fn` applied to every http step and check source. */
  #map(button, fn) {
    const step = (s, path) => {
      if (s && s.type === 'http') return fn(s, path);
      if (!s || s.type !== 'sub' || !Array.isArray(s.checks)) return s;
      return { ...s, checks: s.checks.map((c, i) => (c && c.source ? { ...c, source: fn(c.source, `${path}.checks[${i}].source`) } : c)) };
    };
    const list = (key) => (Array.isArray(button[key]) ? { [key]: button[key].map((s, i) => step(s, `${key}[${i}]`)) } : {});
    return { ...button, ...list('steps'), ...list('errorSteps') };
  }

  hide(buttons) {
    return buttons.map((b) => this.#map(b, (x) => this.#mask(x)));
  }

  /** Puts the addresses of `known` (buttons of this station) back; a fingerprint nobody has throws a ValidationError. */
  restore(buttons, known) {
    const originals = new Map();
    const id = (x) => (typeof x.url === 'string' && x.url.startsWith(KEPT) ? x.url : typeof x.host === 'string' && x.host.startsWith(KEPT) ? x.host : null);
    for (const b of known) this.#map(b, (x) => { const k = id(this.#mask(x)); if (k) originals.set(k, x); return x; });
    const issues = [];
    const out = buttons.map((b, i) => this.#map(b, (x, path) => {
      const key = id(x);
      if (!key) return x;
      const o = originals.get(key);
      if (!o) {
        issues.push({ path: `buttons[${i}].${path}`, message: `"${key}" is not an address from the text; copy the "kept:" values unchanged (if SSA2 was restarted since, make the text again)` });
        return x;
      }
      if (x.type === 'http') return { ...x, url: o.url };
      if (o.type === 'http') return { ...x, url: o.url }; // a check may use the address of a step
      return { ...o };
    }));
    if (issues.length) throw new ValidationError(issues);
    return out;
  }
}

module.exports = { AddressMask };
