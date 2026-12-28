'use strict';

const FILE = 'flex-programs.json';
const VERSION = 1;
const MAX_PER_RADIO = 16;

/**
 * Remembers the operating programs (GUI clients: SmartSDR, Maestro, AetherSDR ...) seen on each radio, so that one can
 * be chosen while it is not connected (user decision 2026-12-28). Key = the program's client_id, which it keeps over
 * restarts; name = its station name. Kept apart from config.json: a program that connects is no config change.
 */
class ProgramMemory {
  /** @param {{store:import('../ports').IDocumentStore, radios:import('./FlexRegistry').FlexRegistry, onError?:(m:string)=>void}} deps */
  constructor({ store, radios, onError = () => {} }) {
    Object.assign(this, { store, onError });
    this.seen = new Map(); // radioId -> [{clientId, name}] newest first
    this.queue = Promise.resolve();
    radios.on('radio', (info) => this.#see(info.id, info.programs));
    radios.on('removed', (id) => { if (this.seen.delete(id)) this.#save(); });
  }

  /** A missing or broken file only means that nothing is known yet. */
  async load() {
    const doc = await this.store.read(FILE).catch((e) => { this.onError(`${FILE}: ${e.message}`); return null; });
    if (!doc || doc.schemaVersion !== VERSION || !doc.radios || typeof doc.radios !== 'object') return;
    for (const [id, list] of Object.entries(doc.radios)) {
      if (!Array.isArray(list)) continue;
      this.seen.set(id, list.filter((p) => p && typeof p.clientId === 'string' && typeof p.name === 'string').slice(0, MAX_PER_RADIO));
    }
  }

  /** @returns {{clientId:string, name:string}[]} */
  of(radioId) {
    return (this.seen.get(radioId) || []).map((p) => ({ ...p }));
  }

  #see(id, programs) {
    let list = this.seen.get(id) || [];
    let changed = false;
    for (const { clientId, name } of programs) {
      const old = list.find((p) => p.clientId === clientId);
      if (old && old.name === name) continue;
      list = [{ clientId, name }, ...list.filter((p) => p !== old)].slice(0, MAX_PER_RADIO);
      changed = true;
    }
    if (!changed) return;
    this.seen.set(id, list);
    this.#save();
  }

  #save() {
    this.queue = this.queue.then(() => this.store.write(FILE, { schemaVersion: VERSION, radios: Object.fromEntries(this.seen) }))
      .catch((e) => this.onError(`${FILE}: ${e.message}`));
  }
}

module.exports = { ProgramMemory, MAX_PER_RADIO };
