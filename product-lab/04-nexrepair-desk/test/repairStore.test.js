const test = require('node:test');
const assert = require('node:assert/strict');
const { RepairStore } = require('../src/repairStore');

const clock = (() => { let n = 0; return () => `2026-12-06T00:00:0${n++}Z`; })();
const operator = { id: 'advisor-1', tenantId: 'repair-co', role: 'operator' };
const tech = { id: 'tech-1', tenantId: 'repair-co', role: 'technician' };
const customer = { id: 'customer-1', tenantId: 'repair-co', role: 'customer' };

test('NexRepair Desk controls estimate approval, warranty review, and customer handoff', () => {
  const store = new RepairStore({ clock });
  const job = store.createJob(operator, { customerId: customer.id, assetSerial: 'MOTOR-001', assetType: 'compressor', issue: 'Intermittent shutdown', warrantyUntil: '2027-01-15' }, 'create-1');
  assert.equal(store.warrantyStatus(customer, job.id, '2026-12-06').eligible, true);
  const diagnosed = store.diagnose(tech, job.id, { findings: 'Thermal cut-out trips under load.', laborAmount: 1200, parts: [{ partNo: 'THERM-01', description: 'Thermal switch', quantity: 1, unitCost: 450 }] }, 'diagnose-1');
  assert.equal(diagnosed.state, 'awaiting_approval');
  assert.throws(() => store.startRepair(tech, job.id), /Cannot start/);
  assert.equal(store.approveEstimate(customer, job.id, 'approve-1').state, 'approved');
  store.startRepair(tech, job.id, 'start-1');
  store.complete(tech, job.id, 'Replaced switch and completed load test.', 'complete-1');
  assert.equal(store.collect(customer, job.id, 'collect-1').state, 'collected');
  assert.throws(() => store.collect({ id: 'other', tenantId: 'repair-co', role: 'customer' }, job.id), /access denied/);
});
