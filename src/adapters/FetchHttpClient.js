'use strict';

const MAX_TEXT = 1024 * 1024; // checks look at status, JSON and text; larger answers are cut

/** IHttpClient on Node's fetch: timeout per request, readable errors, answer text cut at 1 MiB. */
class FetchHttpClient {
  /** @param {import('../core/ports').IClock} clock */
  constructor(clock = { now: () => Date.now() }) {
    this.clock = clock;
  }

  /** `maxText`: answers longer than this are cut (default 1 MiB; clone transfers raise it). */
  async request({ method, url, body, headers, timeoutMs, signal, maxText = MAX_TEXT }) {
    const t0 = this.clock.now();
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([timeout, signal]) : timeout;
    try {
      const res = await fetch(url, { method, body: method === 'POST' || method === 'PUT' ? body : undefined, headers, signal: combined, redirect: 'follow' });
      let text = method === 'HEAD' ? '' : await res.text();
      if (text.length > maxText) text = text.slice(0, maxText);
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
