'use strict';
const { ValidationError } = require('../model/Issues');
const { emptyConfig, USERS_VERSION, TOKENS_VERSION } = require('../model/Migrations');
const { RefusedError } = require('../exec/RefusedError');

const SNAP_DIR = 'snapshots';
const AREAS = Object.freeze({
  chains: 'all chains (buttons, groups, Flex rules, offline/online chains)',
  devices: 'devices + network (devices, Flex radios, network setting; also all chains, groups and snapshots)',
  factory: 'factory reset (everything: configuration, users, API tokens, snapshots)',
});

/**
 * Reset per area (plan phase 10, user decisions 2026-12-15). A backup of the current state goes to data/backups
 * first, always (pre-reset / pre-factory-reset). "devices" also empties chains, groups and snapshots (they depend on
 * the devices). "factory" empties everything: no user is left, so the UI shows the first-start setup again.
 * Run log, audit log and the backups folder stay. Refused while a live chain runs.
 */
class ResetService {
  /**
   * @param {{config, users, tokens, store, backup:import('../BackupService').BackupService, engine:{busy:number},
   *          audit?:import('../AuditTrail').AuditTrail}} deps
   */
  constructor({ config, users, tokens, store, backup, engine, audit = null }) {
    Object.assign(this, { config, users, tokens, store, backup, engine, audit });
  }

  /** @returns {Promise<{area:string, backup:string}>} */
  async reset(area, { user = null } = {}) {
    if (!AREAS[area]) throw new ValidationError([{ path: 'area', message: `must be one of ${Object.keys(AREAS).join(', ')}` }]);
    if (this.engine.busy > 0) throw new RefusedError('a chain is running; wait for it to end or stop it, then reset', { code: 'busy' });
    const saved = await this.backup.keep(area === 'factory' ? 'pre-factory-reset' : 'pre-reset', { user });
    let cfg = this.config.get();
    if (area === 'chains') {
      cfg.buttons = [];
      cfg.groups = [];
      for (const d of cfg.devices) Object.assign(d, { offlineButtonId: null, onlineButtonId: null });
      for (const r of cfg.flexRadios) r.rules = [];
    } else if (area === 'devices') {
      Object.assign(cfg, { devices: [], flexRadios: [], buttons: [], groups: [] });
      delete cfg.settings.network;
    } else {
      cfg = emptyConfig();
    }
    if (area !== 'chains') for (const f of await this.store.list(SNAP_DIR)) await this.store.remove(`${SNAP_DIR}/${f}`);
    if (area === 'factory') await this.tokens.replace({ schemaVersion: TOKENS_VERSION, tokens: [] });
    await this.config.replace(cfg, { user, action: 'reset' });
    if (this.audit) await this.audit.record({ user, action: 'reset', text: `Reset: ${AREAS[area]}; previous state in backups/${saved}` });
    if (area === 'factory') await this.users.replace({ schemaVersion: USERS_VERSION, users: [] }); // ends every session
    return { area, backup: saved };
  }
}

module.exports = { ResetService, RESET_AREAS: AREAS };
