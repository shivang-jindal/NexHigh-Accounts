const { id, requireTenant, requireRole, clone } = require('../../shared/tenant');

const STATES = ['intake', 'diagnosing', 'awaiting_approval', 'approved', 'in_repair', 'ready', 'collected', 'cancelled'];

class RepairStore {
  constructor({ clock = () => new Date().toISOString(), persistence = null } = {}) {
    this.clock = clock; this.persistence = persistence; this.jobs = new Map(); this.events = []; this.idempotency = new Map();
    const saved = this.persistence?.load(null);
    if (saved) {
      this.jobs = new Map(saved.jobs || []);
      this.events = saved.events || [];
      this.idempotency = new Map(saved.idempotency || []);
    }
  }

  save() {
    this.persistence?.save({ jobs: [...this.jobs], events: this.events, idempotency: [...this.idempotency] });
  }

  once(actor, requestId, action) {
    if (!requestId) { const result = action(); this.save(); return result; }
    const key = `${actor.tenantId}:${requestId}`;
    if (this.idempotency.has(key)) return clone(this.idempotency.get(key));
    const result = action(); this.idempotency.set(key, clone(result)); this.save(); return result;
  }

  event(actor, job, type, payload = {}) { this.events.push({ id: id('evt'), jobId: job.id, tenantId: actor.tenantId, actorId: actor.id, type, payload: clone(payload), occurredAt: this.clock() }); }

  jobFor(actor, jobId) {
    const job = this.jobs.get(jobId);
    if (!job) throw new Error('Repair job not found');
    requireTenant(actor, job.tenantId);
    if (actor.role === 'customer' && actor.id !== job.customerId) throw new Error('Repair job access denied');
    return job;
  }

  createJob(actor, input, requestId) {
    requireRole(actor, ['operator', 'admin']);
    return this.once(actor, requestId, () => {
      const customerId = String(input?.customerId || '').trim();
      const serial = String(input?.assetSerial || '').trim();
      const issue = String(input?.issue || '').trim();
      if (!customerId || !serial || !issue) throw new Error('customerId, assetSerial, and issue are required');
      const job = { id: id('rjob'), tenantId: actor.tenantId, customerId, assetSerial: serial, assetType: String(input.assetType || 'equipment'), issue, warrantyUntil: input.warrantyUntil || null, state: 'intake', diagnosis: null, estimate: null, parts: [], createdAt: this.clock(), updatedAt: this.clock() };
      this.jobs.set(job.id, job); this.event(actor, job, 'job.created', { assetSerial: serial }); return clone(job);
    });
  }

  diagnose(actor, jobId, input, requestId) {
    requireRole(actor, ['technician', 'operator', 'admin']);
    return this.once(actor, requestId, () => {
      const job = this.jobFor(actor, jobId);
      if (!['intake', 'diagnosing'].includes(job.state)) throw new Error(`Cannot diagnose a ${job.state} job`);
      const findings = String(input?.findings || '').trim();
      if (!findings) throw new Error('Diagnostic findings are required');
      const labor = Number(input.laborAmount || 0);
      const parts = Array.isArray(input.parts) ? input.parts.map(part => ({ partNo: String(part.partNo || '').trim(), description: String(part.description || ''), quantity: Number(part.quantity), unitCost: Number(part.unitCost || 0) })) : [];
      if (!Number.isFinite(labor) || labor < 0 || parts.some(part => !part.partNo || !Number.isFinite(part.quantity) || part.quantity <= 0 || !Number.isFinite(part.unitCost) || part.unitCost < 0)) throw new Error('Invalid estimate values');
      const partsTotal = parts.reduce((sum, part) => sum + part.quantity * part.unitCost, 0);
      job.diagnosis = { findings, diagnosedBy: actor.id, diagnosedAt: this.clock() };
      job.estimate = { laborAmount: labor, parts, total: Math.round((labor + partsTotal) * 100) / 100, currency: String(input.currency || 'INR') };
      job.state = 'awaiting_approval'; job.updatedAt = this.clock(); this.event(actor, job, 'estimate.issued', { total: job.estimate.total }); return clone(job);
    });
  }

  approveEstimate(actor, jobId, requestId) {
    requireRole(actor, ['customer', 'operator', 'admin']);
    return this.once(actor, requestId, () => {
      const job = this.jobFor(actor, jobId);
      if (actor.role === 'customer' && actor.id !== job.customerId) throw new Error('Only the customer may approve this estimate');
      if (job.state !== 'awaiting_approval') throw new Error(`Cannot approve a ${job.state} job`);
      job.state = 'approved'; job.approvedBy = actor.id; job.approvedAt = this.clock(); job.updatedAt = job.approvedAt; this.event(actor, job, 'estimate.approved', { total: job.estimate.total }); return clone(job);
    });
  }

  startRepair(actor, jobId, requestId) {
    requireRole(actor, ['technician', 'operator', 'admin']);
    return this.once(actor, requestId, () => {
      const job = this.jobFor(actor, jobId);
      if (job.state !== 'approved') throw new Error(`Cannot start a ${job.state} job`);
      job.state = 'in_repair'; job.updatedAt = this.clock(); this.event(actor, job, 'repair.started'); return clone(job);
    });
  }

  complete(actor, jobId, note, requestId) {
    requireRole(actor, ['technician', 'operator', 'admin']);
    return this.once(actor, requestId, () => {
      const job = this.jobFor(actor, jobId);
      if (job.state !== 'in_repair') throw new Error(`Cannot complete a ${job.state} job`);
      const completionNote = String(note || '').trim(); if (!completionNote) throw new Error('Completion note is required');
      job.state = 'ready'; job.completionNote = completionNote; job.updatedAt = this.clock(); this.event(actor, job, 'repair.completed', { note: completionNote }); return clone(job);
    });
  }

  collect(actor, jobId, requestId) {
    requireRole(actor, ['customer', 'operator', 'admin']);
    return this.once(actor, requestId, () => {
      const job = this.jobFor(actor, jobId);
      if (actor.role === 'customer' && actor.id !== job.customerId) throw new Error('Only the customer may collect this job');
      if (job.state !== 'ready') throw new Error(`Cannot collect a ${job.state} job`);
      job.state = 'collected'; job.collectedAt = this.clock(); job.updatedAt = job.collectedAt; this.event(actor, job, 'job.collected'); return clone(job);
    });
  }

  warrantyStatus(actor, jobId, asOf = this.clock().slice(0, 10)) {
    const job = this.jobFor(actor, jobId);
    return { jobId, assetSerial: job.assetSerial, warrantyUntil: job.warrantyUntil, asOf, eligible: !!job.warrantyUntil && String(asOf) <= String(job.warrantyUntil), decisionRequired: true };
  }
}

module.exports = { RepairStore, STATES };
