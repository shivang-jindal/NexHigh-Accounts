const test = require('node:test');
const assert = require('node:assert/strict');
const { ShareStore } = require('../src/shareStore');

const clock = (() => { let n = 0; return () => `2026-12-06T00:00:0${n++}Z`; })();
const operator = { id: 'manager', tenantId: 'studio-co', role: 'operator' };
const member = { id: 'member-1', tenantId: 'studio-co', role: 'member' };

test('NexShare prevents double booking and turns damaged returns into maintenance work', () => {
  const store = new ShareStore({ clock });
  const asset = store.registerAsset(operator, { label: 'Cinema camera 01', category: 'camera', serial: 'CAM-01' }, 'asset-1');
  const reservation = store.reserve(member, { assetId: asset.id, borrowerId: member.id, purpose: 'Weekend shoot', start: '2026-12-10T09:00:00Z', end: '2026-12-10T18:00:00Z' }, 'reserve-1');
  assert.throws(() => store.reserve(member, { assetId: asset.id, start: '2026-12-10T12:00:00Z', end: '2026-12-10T14:00:00Z' }), /already reserved/);
  assert.equal(store.checkout(member, reservation.id, 'checkout-1').state, 'checked_out');
  assert.equal(store.returnAsset(member, reservation.id, { condition: 'damaged', note: 'Lens mount is loose.' }, 'return-1').state, 'returned');
  assert.equal(store.assets.get(asset.id).state, 'maintenance');
  assert.throws(() => store.reserve(member, { assetId: asset.id, start: '2026-12-11T09:00:00Z', end: '2026-12-11T10:00:00Z' }), /maintenance/);
  store.releaseMaintenance(operator, asset.id, 'release-1');
  assert.equal(store.reserve(member, { assetId: asset.id, start: '2026-12-11T09:00:00Z', end: '2026-12-11T10:00:00Z' }, 'reserve-2').state, 'reserved');
});
