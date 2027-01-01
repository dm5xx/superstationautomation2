'use strict';

/**
 * Flex interlock while SSA² switches (plan-ssa2.md TX rule 7, user decision 2026-12-15):
 * - Before the first switch on a device of a Flex its own ANT interlock is set not_ready (the radio then sends
 *   no RF; a PTT only reaches PTT_REQUESTED).
 * - A session holds the interlock: a chain run holds one session for the whole run (rollback and error chain
 *   included), a single command (bank view) its own one. When the last session of a radio has ended and the
 *   radio's settleMs have passed, the interlock is set ready again.
 * - Commands per radio are serialized, so a late "ready" can never overtake a new "not_ready".
 * - After a reconnect the radio has a new interlock (ready): while sessions hold it, not_ready is sent again.
 */
class InterlockCoordinator {
  /**
   * @param {{radios:import('./FlexRegistry').FlexRegistry, timer:import('../ports').ITimer,
   *          log?:(m:string)=>void}} deps
   */
  constructor({ radios, timer, log = () => {} }) {
    this.radios = radios;
    this.timer = timer;
    this.log = log;
    this.settle = new Map(); // radioId -> settleMs
    this.state = new Map(); // radioId -> {count, chain:Promise, settleAbort}
    radios.on('interlock', (id) => {
      const e = this.state.get(id);
      if (e && e.count > 0) this.#queue(id, () => this.#setNotReady(id)).catch((err) => this.log(`interlock: ${err.message}`));
    });
  }

  configure(flexRadios) {
    this.settle = new Map(flexRadios.map((r) => [r.id, r.settleMs]));
  }

  /**
   * acquire: resolves when every radio is confirmed not_ready, else it does not hold that radio. hold: holds the radios in
   * any case; one that cannot be reached now gets not_ready when it is back.
   * @returns {{acquire:(ids:string[])=>Promise<void>, hold:(ids:string[])=>void, release:()=>void}}
   */
  session() {
    const held = new Set();
    return {
      acquire: async (ids) => {
        for (const id of ids) {
          if (held.has(id)) {
            // held already: after a reconnect (or a recreated connection) the new interlock starts ready; the
            // switch must not go out before not_ready is confirmed again (no-op while ssaReady is false)
            await this.#queue(id, () => this.#setNotReady(id));
            continue;
          }
          held.add(id);
          try {
            await this.#acquire(id);
          } catch (e) {
            held.delete(id);
            throw e;
          }
        }
      },
      hold: (ids) => {
        for (const id of ids) {
          if (held.has(id)) continue;
          held.add(id);
          this.#count(id);
          this.#queue(id, () => this.#setNotReady(id)).catch((err) => this.log(`interlock: ${err.message}`));
        }
      },
      release: () => {
        for (const id of held) this.#release(id);
        held.clear();
      },
    };
  }

  /** Number of sessions that hold the radio (tests, UI). */
  holders(id) {
    const e = this.state.get(id);
    return e ? e.count : 0;
  }

  #count(id) {
    const e = this.#entry(id);
    e.count += 1;
    if (e.settleAbort) e.settleAbort.abort();
    e.settleAbort = null;
  }

  async #acquire(id) {
    this.#count(id);
    try {
      await this.#queue(id, () => this.#setNotReady(id));
    } catch (err) {
      this.#release(id);
      throw err;
    }
  }

  async #setNotReady(id) {
    const e = this.state.get(id);
    if (!e || e.count === 0) return;
    const info = this.radios.info(id);
    if (info && info.ssaReady === false) return;
    await this.radios.setInterlockReady(id, false);
  }

  #release(id) {
    const e = this.state.get(id);
    if (!e || e.count === 0) return;
    e.count -= 1;
    if (e.count > 0) return;
    const ac = new AbortController();
    e.settleAbort = ac;
    this.timer.sleep(this.settle.get(id) || 0, ac.signal).then(() => {
      if (e.settleAbort === ac) e.settleAbort = null;
      return this.#queue(id, async () => {
        if (e.count > 0) return;
        const info = this.radios.info(id);
        if (!info || !info.usable || info.ssaReady !== false) return; // no connection: the next interlock starts ready
        await this.radios.setInterlockReady(id, true);
      });
    }, () => {}).catch((err) => this.log(`interlock ready: ${err.message}`));
  }

  #entry(id) {
    if (!this.state.has(id)) this.state.set(id, { count: 0, chain: Promise.resolve(), settleAbort: null });
    return this.state.get(id);
  }

  #queue(id, fn) {
    const e = this.#entry(id);
    const job = e.chain.then(fn);
    e.chain = job.catch(() => {});
    return job;
  }
}

module.exports = { InterlockCoordinator };
