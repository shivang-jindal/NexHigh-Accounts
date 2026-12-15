const crypto = require('node:crypto');

function id(prefix) {
  return `${prefix}_${crypto.randomUUID()}`;
}

function requireTenant(actor, tenantId) {
  if (!actor || !actor.tenantId) throw new Error('Authenticated tenant is required');
  if (String(actor.tenantId) !== String(tenantId)) throw new Error('Tenant boundary violation');
}

function requireRole(actor, roles) {
  if (!roles.includes(actor?.role)) throw new Error(`Role required: ${roles.join(' or ')}`);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

module.exports = { id, requireTenant, requireRole, clone };
