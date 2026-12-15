'use strict';

/** Reports process status; core logic stays free of HTTP so it is unit-testable. */
class Health {
  constructor(name, version, clock = Date.now) {
    this.name = name;
    this.version = version;
    this.clock = clock;
    this.startedAt = clock();
  }

  snapshot() {
    return { name: this.name, version: this.version, uptimeMs: this.clock() - this.startedAt };
  }
}

module.exports = { Health };
