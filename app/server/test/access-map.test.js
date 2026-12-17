const test = require('node:test');
const assert = require('node:assert/strict');
const { SERVICE_APPS, getServiceApp, moduleForPath } = require('../access-map');

test('batch APIs belong to the inventory data-access module', () => {
  // The UI already gates the Batches page behind the inventory module, so the
  // server must enforce the same restriction on both batch route shapes.
  assert.equal(moduleForPath('/api/batches'), 'inventory');
  assert.equal(moduleForPath('/api/batches/12'), 'inventory');
  assert.equal(moduleForPath('/api/companies/3/batches'), 'inventory');
  assert.equal(moduleForPath('/api/companies/3/stock-items'), 'inventory');
  assert.equal(moduleForPath('/api/stock/transfers'), 'inventory');
});

test('module mapping keeps the existing module boundaries', () => {
  assert.equal(moduleForPath('/api/vouchers'), 'vouchers');
  assert.equal(moduleForPath('/api/orders/5/dispatch'), 'vouchers');
  assert.equal(moduleForPath('/api/reports/ageing'), 'reports');
  assert.equal(moduleForPath('/api/operations/overview'), 'reports');
  assert.equal(moduleForPath('/api/auth/users'), 'admin');
  assert.equal(moduleForPath('/api/security/alerts'), 'admin');
  assert.equal(moduleForPath('/api/ledgers'), 'masters');
  assert.equal(moduleForPath('/api/companies/2/groups'), 'masters');
  assert.equal(moduleForPath('/api/cost-centers'), 'costing');
  assert.equal(moduleForPath('/api/backups'), 'tools');
  assert.equal(moduleForPath('/api/health'), 'tools');
  assert.equal(moduleForPath('/api/unknown'), null);
  assert.equal(moduleForPath('/'), null);
});

test('service lookup is an own-property lookup', () => {
  assert.equal(getServiceApp('accounts').appId, '1:930521293017:web:3a9484a1f6b7392f9c5ec8');
  assert.equal(getServiceApp('nexhub').appId, '1:558198861790:web:bb604aba9f626ba6c1b74f');
  assert.equal(getServiceApp('constructor'), null);
  assert.equal(getServiceApp('toString'), null);
  assert.equal(getServiceApp('__proto__'), null);
  assert.equal(getServiceApp('hasOwnProperty'), null);
  assert.equal(getServiceApp(''), null);
  assert.equal(getServiceApp(undefined), null);
  assert.ok(Object.isFrozen(SERVICE_APPS));
});
