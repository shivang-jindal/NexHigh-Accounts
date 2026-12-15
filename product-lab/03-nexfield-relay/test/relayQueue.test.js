const test = require('node:test');
const assert = require('node:assert/strict');
const { RelayQueue } = require('../src/relayQueue');

const clock = (() => { let n = 0; return () => `2026-12-06T00:00:0${n++}Z`; })();
const supervisor = { id: 'sup-1', tenantId: 'warehouse-a', role: 'supervisor' };
const operator = { id: 'op-1', tenantId: 'warehouse-a', role: 'operator' };

test('NexField Relay preserves offline events, detects stale data, and requires approval for material changes', () => {
  const relay = new RelayQueue({ clock });
  relay.registerItem(supervisor, { itemId: 'FAB-01', quantity: 10, version: 3, adjustmentThreshold: 1 });
  relay.registerDevice(operator, 'scanner-01', ['FAB-01']);
  const exact = relay.enqueue(operator, 'scanner-01', { eventId: 'evt-exact', itemId: 'FAB-01', quantity: 9, sourceVersion: 3 });
  assert.equal(relay.enqueue(operator, 'scanner-01', { eventId: 'evt-exact', itemId: 'FAB-01', quantity: 9, sourceVersion: 3 }).eventId, exact.eventId);
  const synced = relay.sync(operator, 'scanner-01');
  assert.equal(synced.results[0].status, 'acknowledged');
  const material = relay.enqueue(operator, 'scanner-01', { eventId: 'evt-material', itemId: 'FAB-01', quantity: 4, sourceVersion: 4 });
  assert.equal(relay.sync(operator, 'scanner-01').results.find(x => x.eventId === material.eventId).status, 'approval_required');
  assert.equal(relay.approve(supervisor, material.eventId, 'Supervisor verified the physical count.').status, 'acknowledged');
  assert.equal(relay.status(supervisor, 'scanner-01').source[0].quantity, 4);
  const stale = relay.enqueue(operator, 'scanner-01', { eventId: 'evt-stale', itemId: 'FAB-01', quantity: 6, sourceVersion: 4 });
  assert.equal(relay.sync(operator, 'scanner-01').results.find(x => x.eventId === stale.eventId).status, 'conflict');
  const retry = relay.retry(operator, stale.eventId, 5);
  assert.equal(relay.sync(operator, 'scanner-01').results.find(x => x.eventId === retry.eventId).status, 'acknowledged');
  assert.throws(() => relay.status({ id: 'other', tenantId: 'warehouse-b', role: 'operator' }, 'scanner-01'), /Device not registered/);
});
