'use strict';

/** Permissions checked by the server. Admin: everything. Operator (Bediener): fire buttons, switch banks in the
 * bank view, load and save snapshots, override the unknown TX state after a safety prompt, and read what is needed for that (plan-ssa2.md, Login/Rollen). */
const PERMISSIONS = Object.freeze([
  'config.read', 'config.write', 'users.manage',
  'chain.fire', 'bank.switch', 'snapshot.load', 'snapshot.save', 'tx.override', 'log.read',
]);

const ROLES = Object.freeze({
  admin: Object.freeze([...PERMISSIONS]),
  operator: Object.freeze(['config.read', 'chain.fire', 'bank.switch', 'snapshot.load', 'snapshot.save', 'tx.override',
    'log.read']),
});

function can(role, permission) {
  if (!PERMISSIONS.includes(permission)) throw new Error(`unknown permission "${permission}"`);
  return Boolean(ROLES[role] && ROLES[role].includes(permission));
}

module.exports = { PERMISSIONS, ROLES, ROLE_NAMES: Object.freeze(Object.keys(ROLES)), can };
