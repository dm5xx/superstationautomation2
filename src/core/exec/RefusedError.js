'use strict';

/**
 * A switching request that is refused on purpose (TX, busy device, missing override confirmation, conflicting
 * state). The server answers 409 with `code` (and `state`) so the UI can react, e.g. open the override dialog
 * for code "override".
 */
class RefusedError extends Error {
  /** @param {string} message @param {{code:string, state?:string}} extra */
  constructor(message, extra) {
    super(message);
    this.name = 'RefusedError';
    this.extra = extra;
  }
}

module.exports = { RefusedError };
