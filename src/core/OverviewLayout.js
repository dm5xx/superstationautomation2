'use strict';
const { ValidationError } = require('./model/Issues');

const KEY = /^(device|flex):(.+)$/;
const round = (v) => Math.round(v * 10000) / 10000;

/**
 * Node positions of the Overview topology (phase 11, user decision 2026-12-15: in config.json, so every browser
 * sees the same picture and backups carry it). Stored as `pos` {x, y} (0-1 of the drawing area) or null (automatic
 * place) on each device and Flex radio. Admin and operator may move nodes (permission overview.arrange).
 */
class OverviewLayout {
  /** @param {{config:import('./ConfigService').ConfigService}} deps */
  constructor({ config }) {
    this.config = config;
  }

  /**
   * @param {Object<string, {x:number, y:number}|null>} positions  keys "device:<id>" / "flex:<id>"
   * @returns {Promise<{revision:number}>}
   */
  async arrange(positions, { user }) {
    if (!positions || typeof positions !== 'object' || Array.isArray(positions)) {
      throw new ValidationError([{ path: 'positions', message: 'must be an object' }]);
    }
    const cfg = this.config.get();
    const issues = [];
    let changed = false;
    for (const [key, pos] of Object.entries(positions)) {
      const m = KEY.exec(key);
      const list = m && (m[1] === 'device' ? cfg.devices : cfg.flexRadios);
      const item = list && list.find((x) => x.id === m[2]);
      if (!item) {
        issues.push({ path: `positions.${key}`, message: 'no such device or Flex radio' });
        continue;
      }
      const next = pos && typeof pos === 'object' ? { x: round(pos.x), y: round(pos.y) } : pos;
      if (JSON.stringify(item.pos) !== JSON.stringify(next)) {
        item.pos = next;
        changed = true;
      }
    }
    if (issues.length) throw new ValidationError(issues);
    if (changed) await this.config.save(cfg, this.config.revision, { user, action: 'overview' });
    return { revision: this.config.revision };
  }
}

module.exports = { OverviewLayout };
