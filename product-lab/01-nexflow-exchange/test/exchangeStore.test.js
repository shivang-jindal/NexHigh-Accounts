const test = require('node:test');
const assert = require('node:assert/strict');
const { ExchangeStore } = require('../src/exchangeStore');

const clock = (() => { let n = 0; return () => `2026-12-06T00:00:0${n++}Z`; })();
const seller = { id: 'seller-1', tenantId: 'seller-co', role: 'seller' };
const buyer = { id: 'buyer-1', tenantId: 'buyer-co', role: 'buyer' };

test('NexFlow Exchange keeps handoff evidence, idempotent writes, and tenant boundaries', () => {
  const store = new ExchangeStore({ clock });
  const created = store.createOrder(seller, { sourceOrderRef: 'SO-100', buyerTenantId: 'buyer-co', lines: [{ sku: 'FAB-01', description: 'Blue cotton', quantity: 10 }] }, 'create-1');
  assert.equal(store.createOrder(seller, { sourceOrderRef: 'ignored', buyerTenantId: 'buyer-co', lines: [{ sku: 'X', quantity: 1 }] }, 'create-1').id, created.id);
  assert.throws(() => store.auditPack({ id: 'other', tenantId: 'other-co', role: 'buyer' }, created.id), /access denied/);
  store.publish(seller, created.id, 'publish-1');
  const confirmed = store.confirm(buyer, created.id, {}, 'confirm-1');
  assert.equal(confirmed.state, 'confirmed');
  const discrepancy = store.recordDiscrepancy(buyer, created.id, { lineId: created.lines[0].lineId, reason: 'short_ship', expectedQuantity: 10, reportedQuantity: 8 }, 'disc-1');
  assert.equal(store.recordDiscrepancy(buyer, created.id, { lineId: created.lines[0].lineId, reason: 'short_ship', expectedQuantity: 10, reportedQuantity: 8 }, 'disc-1').id, discrepancy.id);
  assert.equal(store.resolveDiscrepancy(seller, discrepancy.id, { note: 'Two units moved to the next dispatch.' }, 'resolve-1').status, 'resolved');
  const handoff = store.recordHandoff(seller, created.id, { carrier: 'NexRoute', receiver: 'A. Kumar', location: 'Dock 2' }, 'handoff-1');
  assert.equal(handoff.receiver, 'A. Kumar');
  assert.equal(store.closeOrder(seller, created.id, 'close-1').state, 'closed');
  const pack = store.auditPack(buyer, created.id);
  assert.match(pack.manifestHash, /^[a-f0-9]{64}$/);
  assert.equal(pack.events.length, 7);
  assert.equal(pack.discrepancies[0].status, 'resolved');
});
