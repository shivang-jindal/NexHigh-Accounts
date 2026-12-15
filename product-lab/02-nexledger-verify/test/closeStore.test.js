const test = require('node:test');
const assert = require('node:assert/strict');
const { CloseStore } = require('../src/closeStore');

const clock = (() => { let n = 0; return () => `2026-12-06T00:00:0${n++}Z`; })();
const owner = { id: 'owner-1', tenantId: 'books-a', role: 'owner' };
const reviewer = { id: 'reviewer-1', tenantId: 'books-a', role: 'reviewer' };
const admin = { id: 'admin-1', tenantId: 'books-a', role: 'admin' };

test('NexLedger Verify enforces explain-review-approve-lock and deterministic evidence', () => {
  const store = new CloseStore({ clock });
  const period = store.createPeriod(owner, { period: '2026-11', reviewerId: reviewer.id }, 'period-1');
  store.start(owner, period.id, 'start-1');
  const task = store.addTask(owner, period.id, { controlType: 'bank', title: 'Main bank reconciliation', threshold: 1 }, 'task-1');
  store.recordObservation(owner, task.id, { observed: 103, expected: 100 }, 'obs-1');
  assert.throws(() => store.submitForReview(owner, period.id), /complete and explained/);
  store.recordObservation(owner, task.id, { observed: 103, expected: 100, explanation: 'Timing difference documented in bank statement.', sourceRef: 'BANK-11' }, 'obs-2');
  assert.throws(() => store.submitForReview(owner, period.id), /material variance must have evidence/);
  store.addEvidence(owner, task.id, { name: 'Bank statement November', content: 'statement-content', sourceRef: 'BANK-11' }, 'evidence-1');
  store.submitForReview(owner, period.id, 'submit-1');
  assert.throws(() => store.approve({ id: 'wrong-reviewer', tenantId: 'books-a', role: 'reviewer' }, period.id), /assigned reviewer/);
  store.approve(reviewer, period.id, 'approve-1');
  store.lock(admin, period.id, 'lock-1');
  const pack = store.closePack(owner, period.id);
  assert.equal(pack.period.state, 'locked');
  assert.match(pack.manifestHash, /^[a-f0-9]{64}$/);
  assert.equal(store.closePack(owner, period.id).manifestHash, pack.manifestHash);
  assert.throws(() => store.closePack({ id: 'other', tenantId: 'books-b', role: 'owner' }, period.id), /Tenant boundary/);
  store.reopen(admin, period.id, 'Correcting a source statement reference.', 'reopen-1');
  assert.equal(store.periods.get(period.id).state, 'in_progress');
});
