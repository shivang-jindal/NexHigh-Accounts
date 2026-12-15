const { id, requireTenant, requireRole, clone } = require('../../shared/tenant');
const { sha256 } = require('../../shared/hash');

const PERIOD_STATES = ['planned', 'in_progress', 'ready_for_review', 'approved', 'locked'];

class CloseStore {
  constructor({ clock = () => new Date().toISOString(), persistence = null } = {}) {
    this.clock = clock;
    this.persistence = persistence;
    this.periods = new Map();
    this.tasks = new Map();
    this.observations = new Map();
    this.evidence = new Map();
    this.events = [];
    this.idempotency = new Map();
    const saved = this.persistence?.load(null);
    if (saved) {
      this.periods = new Map(saved.periods || []);
      this.tasks = new Map(saved.tasks || []);
      this.observations = new Map(saved.observations || []);
      this.evidence = new Map(saved.evidence || []);
      this.events = saved.events || [];
      this.idempotency = new Map(saved.idempotency || []);
    }
  }

  save() {
    this.persistence?.save({ periods: [...this.periods], tasks: [...this.tasks], observations: [...this.observations], evidence: [...this.evidence], events: this.events, idempotency: [...this.idempotency] });
  }

  once(actor, requestId, action) {
    if (!requestId) { const result = action(); this.save(); return result; }
    const key = `${actor.tenantId}:${requestId}`;
    if (this.idempotency.has(key)) return clone(this.idempotency.get(key));
    const result = action(); this.idempotency.set(key, clone(result)); this.save(); return result;
  }

  event(actor, period, type, payload = {}) {
    this.events.push({ id: id('evt'), periodId: period.id, tenantId: actor.tenantId, actorId: actor.id, type, payload: clone(payload), occurredAt: this.clock() });
  }

  periodFor(actor, periodId) {
    const period = this.periods.get(periodId);
    if (!period) throw new Error('Close period not found');
    requireTenant(actor, period.tenantId);
    return period;
  }

  createPeriod(actor, input, requestId) {
    requireRole(actor, ['owner', 'admin']);
    return this.once(actor, requestId, () => {
      if (!/^\d{4}-\d{2}$/.test(String(input?.period || ''))) throw new Error('period must use YYYY-MM');
      const period = { id: id('period'), tenantId: actor.tenantId, period: input.period, ownerId: String(input.ownerId || actor.id), reviewerId: String(input.reviewerId || ''), state: 'planned', createdAt: this.clock(), updatedAt: this.clock() };
      if (!period.reviewerId) throw new Error('reviewerId is required');
      this.periods.set(period.id, period); this.event(actor, period, 'period.created', { period: period.period });
      return clone(period);
    });
  }

  start(actor, periodId, requestId) {
    requireRole(actor, ['owner', 'admin']);
    return this.once(actor, requestId, () => {
      const period = this.periodFor(actor, periodId);
      if (!['planned', 'locked'].includes(period.state)) throw new Error(`Cannot start a ${period.state} period`);
      if (period.state === 'locked') throw new Error('Locked periods must be explicitly reopened');
      period.state = 'in_progress'; period.updatedAt = this.clock(); this.event(actor, period, 'period.started'); return clone(period);
    });
  }

  addTask(actor, periodId, input, requestId) {
    requireRole(actor, ['owner', 'admin']);
    return this.once(actor, requestId, () => {
      const period = this.periodFor(actor, periodId);
      if (!['planned', 'in_progress'].includes(period.state)) throw new Error('Tasks cannot be changed after review starts');
      if (!input?.controlType || !input?.title) throw new Error('controlType and title are required');
      const task = { id: id('task'), periodId, tenantId: actor.tenantId, controlType: String(input.controlType), title: String(input.title), threshold: Math.max(0, Number(input.threshold || 0)), status: 'open', createdAt: this.clock() };
      this.tasks.set(task.id, task); this.event(actor, period, 'task.created', { taskId: task.id, controlType: task.controlType }); return clone(task);
    });
  }

  recordObservation(actor, taskId, input, requestId) {
    requireRole(actor, ['owner', 'admin']);
    return this.once(actor, requestId, () => {
      const task = this.tasks.get(taskId);
      if (!task) throw new Error('Close task not found');
      requireTenant(actor, task.tenantId);
      const period = this.periodFor(actor, task.periodId);
      if (!['planned', 'in_progress'].includes(period.state)) throw new Error('Observations cannot be changed after review starts');
      const observed = Number(input?.observed); const expected = Number(input?.expected);
      if (!Number.isFinite(observed) || !Number.isFinite(expected)) throw new Error('observed and expected must be numbers');
      const variance = Math.round((observed - expected) * 100) / 100;
      const material = Math.abs(variance) > task.threshold;
      const observation = { id: id('obs'), taskId, tenantId: actor.tenantId, observed, expected, variance, material, explanation: String(input.explanation || '').trim(), sourceRef: String(input.sourceRef || ''), recordedAt: this.clock() };
      if (material && !observation.explanation) task.status = 'needs_explanation';
      else task.status = 'complete';
      this.observations.set(task.id, observation); this.event(actor, period, 'task.observed', { taskId, material, variance }); return clone(observation);
    });
  }

  submitForReview(actor, periodId, requestId) {
    requireRole(actor, ['owner', 'admin']);
    return this.once(actor, requestId, () => {
      const period = this.periodFor(actor, periodId);
      if (period.state !== 'in_progress') throw new Error(`Cannot submit a ${period.state} period`);
      const tasks = [...this.tasks.values()].filter(task => task.periodId === periodId);
      if (!tasks.length || tasks.some(task => task.status !== 'complete')) throw new Error('Every close task must be complete and explained');
      const materialWithoutEvidence = tasks.some(task => {
        const observation = this.observations.get(task.id);
        return observation?.material && !(this.evidence.get(task.id) || []).length;
      });
      if (materialWithoutEvidence) throw new Error('Every material variance must have evidence attached');
      period.state = 'ready_for_review'; period.updatedAt = this.clock(); this.event(actor, period, 'period.submitted'); return clone(period);
    });
  }

  addEvidence(actor, taskId, input, requestId) {
    requireRole(actor, ['owner', 'admin']);
    return this.once(actor, requestId, () => {
      const task = this.tasks.get(taskId);
      if (!task) throw new Error('Close task not found');
      requireTenant(actor, task.tenantId);
      const period = this.periodFor(actor, task.periodId);
      if (!['planned', 'in_progress'].includes(period.state)) throw new Error('Evidence cannot be changed after review starts');
      const name = String(input?.name || '').trim();
      const content = input?.content == null ? '' : String(input.content);
      const contentHash = String(input?.contentHash || (content ? sha256(content) : '')).trim();
      if (!name || !/^[a-f0-9]{64}$/i.test(contentHash)) throw new Error('Evidence name and a SHA-256 content hash are required');
      const evidence = { id: id('evidence'), taskId, tenantId: actor.tenantId, name, contentHash: contentHash.toLowerCase(), sourceRef: String(input.sourceRef || ''), attachedAt: this.clock() };
      const rows = this.evidence.get(taskId) || [];
      rows.push(evidence); this.evidence.set(taskId, rows);
      this.event(actor, period, 'evidence.attached', { taskId, evidenceId: evidence.id, contentHash: evidence.contentHash });
      return clone(evidence);
    });
  }

  approve(actor, periodId, requestId) {
    requireRole(actor, ['reviewer', 'admin']);
    return this.once(actor, requestId, () => {
      const period = this.periodFor(actor, periodId);
      if (actor.role !== 'admin' && String(actor.id) !== period.reviewerId) throw new Error('Only the assigned reviewer may approve');
      if (period.state !== 'ready_for_review') throw new Error(`Cannot approve a ${period.state} period`);
      period.state = 'approved'; period.updatedAt = this.clock(); this.event(actor, period, 'period.approved'); return clone(period);
    });
  }

  lock(actor, periodId, requestId) {
    requireRole(actor, ['admin']);
    return this.once(actor, requestId, () => {
      const period = this.periodFor(actor, periodId);
      if (period.state !== 'approved') throw new Error(`Only approved periods can be locked, got ${period.state}`);
      period.state = 'locked'; period.lockedAt = this.clock(); period.updatedAt = period.lockedAt; this.event(actor, period, 'period.locked'); return clone(period);
    });
  }

  reopen(actor, periodId, reason, requestId) {
    requireRole(actor, ['admin']);
    return this.once(actor, requestId, () => {
      const period = this.periodFor(actor, periodId);
      const note = String(reason || '').trim();
      if (period.state !== 'locked' || !note) throw new Error('A locked period and a reopening reason are required');
      period.state = 'in_progress'; period.reopenedAt = this.clock(); period.reopenReason = note; period.updatedAt = period.reopenedAt; this.event(actor, period, 'period.reopened', { reason: note }); return clone(period);
    });
  }

  closePack(actor, periodId) {
    const period = this.periodFor(actor, periodId);
    const pack = { exportVersion: 1, period: clone(period), tasks: clone([...this.tasks.values()].filter(task => task.periodId === periodId)), observations: clone([...this.observations.values()].filter(obs => this.tasks.get(obs.taskId)?.periodId === periodId)), evidence: clone([...this.evidence.entries()].filter(([taskId]) => this.tasks.get(taskId)?.periodId === periodId)), events: clone(this.events.filter(event => event.periodId === periodId)) };
    return { ...pack, manifestHash: sha256(pack) };
  }
}

module.exports = { CloseStore, PERIOD_STATES };
