'use strict';

/**
 * Ports of the core (dependency inversion): the core depends on these shapes only; src/adapters implements them,
 * src/app wires them. JSDoc only, there is no runtime code here.
 *
 * @typedef {object} IStore            JSON documents by relative name, e.g. "config.json", "snapshots/x.json"
 * @property {(name:string) => Promise<object|null>} read     null when the document does not exist
 * @property {(name:string, doc:object) => Promise<void>} write  atomic: readers see the old or the new document
 * @property {(dir:string) => Promise<string[]>} list         document names in a folder ([] when it is missing)
 * @property {(name:string) => Promise<void>} remove          no error when it is already gone
 *
 * @typedef {object} IClock
 * @property {() => number} now                               milliseconds since the epoch
 *
 * @typedef {object} IPasswordHasher
 * @property {(password:string) => Promise<string>} hash      self-describing string (algorithm, params, salt, key)
 * @property {(password:string, stored:string) => Promise<boolean>} verify  constant-time comparison
 *
 * @typedef {object} IRandom
 * @property {(bytes:number) => string} token                 unguessable URL-safe string
 */

const systemClock = Object.freeze({ now: () => Date.now() });

module.exports = { systemClock };
