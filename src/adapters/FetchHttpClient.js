'use strict';

const MAX_TEXT = 1024 * 1024; // checks look at status, JSON and text; larger answers are cut

/** IHttpClient on Node's fetch: timeout per request, readable errors, answer text cut at 1 MiB. */
class FetchHttpClient {
  /** @param {import('../core/ports').IClock} clock */
  constructor(clock = { now: () => Date.now() }) {
    this.clock = clock;
  }

  async request({ method, url, body, headers, timeoutMs, signal }) {
    const t0 = this.clock.now();
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([timeout, signal]) : timeout;
    try {
      const res = await fetch(url, { method, body: method === 'POST' ? body : undefined, headers, signal: combined, redirect: 'follow' });
      let text = method === 'HEAD' ? '' : await res.text();
      if (text.length > MAX_TEXT) text = text.slice(0, MAX_TEXT);
      return { status: res.status, text, ms: this.clock.now() - t0 };
    } catch (e) {
      if (signal && signal.aborted) throw signal.reason;
      if (timeout.aborted) throw new Error(`${url}: no answer within ${timeoutMs} ms`);
      const cause = e.cause && (e.cause.code || e.cause.message);
      throw new Error(`${url} not reachable${cause ? ` (${cause})` : ''}`);
    }
  }
}

module.exports = { FetchHttpClient };
