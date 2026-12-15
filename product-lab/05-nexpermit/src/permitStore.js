const { id, requireTenant, requireRole, clone } = require('../../shared/tenant');
const { sha256 } = require('../../shared/hash');

const STATES = ['open', 'in_review', 'complete', 'expired', 'archived'];

function daysBetween(a, b) { return Math.floor((Date.parse(`${b}T00:00:00`) - Date.parse(`${a}T00:00:00`)) / 86400000); }

class PermitStore {
  constructor({ clock = () => new Date().toISOString(), persistence = null } = {}) {
    this.clock = clock; this.persistence = persistence; this.obligations = new Map(); this.evidence = new Map(); this.events = []; this.idempotency = new Map();
    const saved = this.persistence?.load(null);
    if (saved) {
      this.obligations = new Map(saved.obligations || []);
      this.evidence = new Map(saved.evidence || []);
      this.events = saved.events || [];
      this.idempotency = new Map(saved.idempotency || []);
    }
  }

  save() {
    this.persistence?.save({ obligations: [...this.obligations], evidence: [...this.evidence], events: this.events, idempotency: [...this.idempotency] });
  }

  once(actor, requestId, action) {
    if (!requestId) { const result = action(); this.save(); return result; }
    const key = `${actor.tenantId}:${requestId}`;
    if (this.idempotency.has(key)) return clone(this.idempotency.get(key));
    const result = action(); this.idempotency.set(key, clone(result)); this.save(); return result;
  }

  event(actor, obligation, type, payload = {}) { this.events.push({ id: id('evt'), obligationId: obligation.id, tenantId: actor.tenantId, actorId: actor.id, type, payload: clone(payload), occurredAt: this.clock() }); }
  get(actor, obligationId) { const obligation = this.obligations.get(obligationId); if (!obligation) throw new Error('Obligation not found'); requireTenant(actor, obligation.tenantId); return obligation; }

  create(actor, input, requestId) {
    requireRole(actor, ['owner', 'operator', 'admin']);
    return this.once(actor, requestId, () => {
      const title = String(input?.title || '').trim(); const dueDate = String(input?.dueDate || '').trim();
      if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate) || Number.isNaN(Date.parse(dueDate))) throw new Error('title and a valid dueDate are required');
      const renewalWindowDays = Math.max(0, Number(input.renewalWindowDays || 30));
      if (!Number.isFinite(renewalWindowDays)) throw new Error('renewalWindowDays must be numeric');
      const obligation = { id: id('permit'), tenantId: actor.tenantId, title, authority: String(input.authority || ''), reference: String(input.reference || ''), dueDate, renewalWindowDays, ownerId: String(input.ownerId || actor.id), evidenceRequired: input.evidenceRequired !== false, state: 'open', createdAt: this.clock(), updatedAt: this.clock() };
      this.obligations.set(obligation.id, obligation); this.event(actor, obligation, 'obligation.created', { dueDate }); return clone(obligation);
    });
  }

  attachEvidence(actor, obligationId, input, requestId) {
    requireRole(actor, ['owner', 'operator', 'admin']);
    return this.once(actor, requestId, () => {
      const obligation = this.get(actor, obligationId);
      if (obligation.state === 'archived') throw new Error('Archived obligation cannot change');
      const name = String(input?.name || '').trim(); const content = input?.content == null ? '' : String(input.content);
      const contentHash = String(input?.contentHash || (content ? sha256(content) : '')).toLowerCase();
      if (!name || !/^[a-f0-9]{64}$/.test(contentHash)) throw new Error('Evidence name and SHA-256 contentHash are required');
      const row = { id: id('evidence'), obligationId, tenantId: actor.tenantId, name, contentHash, sourceRef: String(input.sourceRef || ''), attachedAt: this.clock() };
      const rows = this.evidence.get(obligationId) || []; rows.push(row); this.evidence.set(obligationId, rows); obligation.updatedAt = this.clock(); this.event(actor, obligation, 'evidence.attached', { evidenceId: row.id }); return clone(row);
    });
  }

  complete(actor, obligationId, note, requestId) {
    requireRole(actor, ['owner', 'operator', 'admin']);
    return this.once(actor, requestId, () => {
      const obligation = this.get(actor, obligationId); const text = String(note || '').trim();
      if (obligation.state !== 'open' && obligation.state !== 'in_review') throw new Error(`Cannot complete a ${obligation.state} obligation`);
      if (!text) throw new Error('Completion note is required');
      if (obligation.evidenceRequired && !(this.evidence.get(obligationId) || []).length) throw new Error('Evidence is required before completion');
      obligation.state = 'complete'; obligation.completedAt = this.clock(); obligation.completionNote = text; obligation.updatedAt = obligation.completedAt; this.event(actor, obligation, 'obligation.completed', { note: text }); return clone(obligation);
    });
  }

  status(actor, obligationId, asOf = this.clock().slice(0, 10)) {
    const obligation = this.get(actor, obligationId); const days = daysBetween(asOf, obligation.dueDate);
    return { ...clone(obligation), asOf, daysUntilDue: days, overdue: days < 0 && obligation.state !== 'complete', renewalWindow: days >= 0 && days <= obligation.renewalWindowDays && obligation.state !== 'complete' };
  }

  dashboard(actor, asOf = this.clock().slice(0, 10)) {
    const rows = [...this.obligations.values()].filter(row => row.tenantId === actor.tenantId).map(row => this.status(actor, row.id, asOf));
    return { asOf, total: rows.length, overdue: rows.filter(row => row.overdue), renewalWindow: rows.filter(row => row.renewalWindow), complete: rows.filter(row => row.state === 'complete'), rows };
  }
}

module.exports = { PermitStore, STATES };
