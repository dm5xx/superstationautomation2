'use strict';

/** Permissions checked by the server. Admin: everything. Operator (Bediener): fire buttons, switch banks in the
 * bank view, load and save snapshots, override the unknown TX state after a safety prompt,
 * switch the automatic Flex frequency rules on and off, and read what is needed for that (plan-ssa2.md, Login/Rollen).
 * API tokens (/execute) and backup/restore are admin only. */
const PERMISSIONS = Object.freeze([
  'config.read', 'config.write', 'users.manage',
  'chain.fire', 'bank.switch', 'snapshot.load', 'snapshot.save', 'tx.override', 'flex.rules', 'log.read',
  'tokens.manage', 'backup.manage',
]);

const ROLES = Object.freeze({
  admin: Object.freeze([...PERMISSIONS]),
  operator: Object.freeze(['config.read', 'chain.fire', 'bank.switch', 'snapshot.load', 'snapshot.save', 'tx.override',
    'flex.rules', 'log.read']),
});

function can(role, permission) {
  if (!PERMISSIONS.includes(permission)) throw new Error(`unknown permission "${permission}"`);
  return Boolean(ROLES[role] && ROLES[role].includes(permission));
}

module.exports = { PERMISSIONS, ROLES, ROLE_NAMES: Object.freeze(Object.keys(ROLES)), can };
