const test = require('node:test');
const assert = require('node:assert/strict');
const { PermitStore } = require('../src/permitStore');

const clock = () => '2026-12-06T00:00:00.000Z';
const owner = { id: 'owner-1', tenantId: 'store-co', role: 'owner' };

test('NexPermit turns renewal obligations into evidence-backed work', () => {
  const store = new PermitStore({ clock });
  const obligation = store.create(owner, { title: 'Fire inspection renewal', authority: 'Local authority', reference: 'FIRE-22', dueDate: '2026-12-20', renewalWindowDays: 30 }, 'create-1');
  assert.equal(store.status(owner, obligation.id, '2026-12-06').renewalWindow, true);
  assert.throws(() => store.complete(owner, obligation.id, 'Renewed'), /Evidence is required/);
  const evidence = store.attachEvidence(owner, obligation.id, { name: 'Renewal receipt', content: 'receipt-contents', sourceRef: 'FILE-22' }, 'evidence-1');
  assert.match(evidence.contentHash, /^[a-f0-9]{64}$/);
  assert.equal(store.complete(owner, obligation.id, 'Receipt reviewed and renewal date recorded.', 'complete-1').state, 'complete');
  const dashboard = store.dashboard(owner, '2026-12-06');
  assert.equal(dashboard.complete.length, 1);
  assert.equal(dashboard.overdue.length, 0);
  const other = { id: 'other', tenantId: 'other-co', role: 'owner' };
  assert.equal(store.dashboard(other).total, 0);
});
