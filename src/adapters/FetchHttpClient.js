'use strict';

const MAX_TEXT = 1024 * 1024; // checks look at status, JSON and text; larger answers are cut

/** IHttpClient on Node's fetch: timeout per request, readable errors, answer text cut at 1 MiB. */
/** Reads at most `max` bytes of the body as UTF-8 and cancels the rest (a huge or endless answer costs no memory). */
async function readCapped(res, max) {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const room = max - size;
    chunks.push(value.length > room ? value.subarray(0, room) : value);
    size += Math.min(value.length, room);
    if (size >= max) {
      await reader.cancel().catch(() => {});
      break;
    }
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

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
      const text = method === 'HEAD' ? '' : await readCapped(res, maxText);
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
