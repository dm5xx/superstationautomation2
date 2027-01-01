'use strict';

/** Permissions checked by the server. Admin: everything. Operator (Bediener): fire buttons, switch banks in the
 * bank view, load and save snapshots, override the unknown TX state after a safety prompt,
 * switch the automatic Flex frequency rules on and off, press the emergency stop, switch schedules on and off and start countdowns, arrange the Overview topology, and
 * read what is needed for that (plan-ssa2.md, Login/Rollen).
 * Remote access (Caesar Portal), backup/restore and the config audit log are admin only. */
const PERMISSIONS = Object.freeze([
  'config.read', 'config.write', 'users.manage',
  'chain.fire', 'bank.switch', 'snapshot.load', 'snapshot.save', 'tx.override', 'flex.rules', 'log.read',
  'emergency.stop', 'overview.arrange', 'schedule.use', 'relay.manage', 'backup.manage', 'audit.read',
]);

const ROLES = Object.freeze({
  admin: Object.freeze([...PERMISSIONS]),
  operator: Object.freeze(['config.read', 'chain.fire', 'bank.switch', 'snapshot.load', 'snapshot.save', 'tx.override',
    'flex.rules', 'log.read', 'emergency.stop', 'overview.arrange', 'schedule.use']),
});

function can(role, permission) {
  if (!PERMISSIONS.includes(permission)) throw new Error(`unknown permission "${permission}"`);
  return Boolean(ROLES[role] && ROLES[role].includes(permission));
}

module.exports = { PERMISSIONS, ROLES, ROLE_NAMES: Object.freeze(Object.keys(ROLES)), can };
