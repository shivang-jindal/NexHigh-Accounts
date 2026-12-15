const { id, requireTenant, requireRole, clone } = require('../../shared/tenant');

const ASSET_STATES = ['available', 'maintenance', 'retired'];
const RESERVATION_STATES = ['reserved', 'checked_out', 'returned', 'cancelled'];

function overlaps(aStart, aEnd, bStart, bEnd) { return aStart < bEnd && bStart < aEnd; }

class ShareStore {
  constructor({ clock = () => new Date().toISOString(), persistence = null } = {}) {
    this.clock = clock; this.persistence = persistence; this.assets = new Map(); this.reservations = new Map(); this.events = []; this.idempotency = new Map();
    const saved = this.persistence?.load(null);
    if (saved) {
      this.assets = new Map(saved.assets || []);
      this.reservations = new Map(saved.reservations || []);
      this.events = saved.events || [];
      this.idempotency = new Map(saved.idempotency || []);
    }
  }

  save() {
    this.persistence?.save({ assets: [...this.assets], reservations: [...this.reservations], events: this.events, idempotency: [...this.idempotency] });
  }

  once(actor, requestId, action) { if (!requestId) { const result = action(); this.save(); return result; } const key = `${actor.tenantId}:${requestId}`; if (this.idempotency.has(key)) return clone(this.idempotency.get(key)); const result = action(); this.idempotency.set(key, clone(result)); this.save(); return result; }
  event(actor, entityId, type, payload = {}) { this.events.push({ id: id('evt'), entityId, tenantId: actor.tenantId, actorId: actor.id, type, payload: clone(payload), occurredAt: this.clock() }); }
  assetFor(actor, assetId) { const asset = this.assets.get(assetId); if (!asset) throw new Error('Shared asset not found'); requireTenant(actor, asset.tenantId); return asset; }

  registerAsset(actor, input, requestId) {
    requireRole(actor, ['operator', 'admin']);
    return this.once(actor, requestId, () => {
      const label = String(input?.label || '').trim(); if (!label) throw new Error('Asset label is required');
      const asset = { id: id('asset'), tenantId: actor.tenantId, label, category: String(input.category || 'equipment'), serial: String(input.serial || ''), state: 'available', condition: 'good', createdAt: this.clock(), updatedAt: this.clock() };
      this.assets.set(asset.id, asset); this.event(actor, asset.id, 'asset.registered', { label }); return clone(asset);
    });
  }

  reserve(actor, input, requestId) {
    requireRole(actor, ['member', 'operator', 'admin']);
    return this.once(actor, requestId, () => {
      const asset = this.assetFor(actor, input?.assetId); const start = String(input?.start || ''); const end = String(input?.end || '');
      if (!start || !end || start >= end) throw new Error('Reservation start must be before end');
      if (asset.state !== 'available') throw new Error(`Asset is ${asset.state}`);
      for (const existing of this.reservations.values()) if (existing.assetId === asset.id && ['reserved', 'checked_out'].includes(existing.state) && overlaps(start, end, existing.start, existing.end)) throw new Error('Asset is already reserved for this period');
      const reservation = { id: id('reservation'), tenantId: actor.tenantId, assetId: asset.id, borrowerId: String(input.borrowerId || actor.id), purpose: String(input.purpose || ''), start, end, state: 'reserved', createdAt: this.clock(), updatedAt: this.clock() };
      this.reservations.set(reservation.id, reservation); this.event(actor, reservation.id, 'reservation.created', { assetId: asset.id, start, end }); return clone(reservation);
    });
  }

  checkout(actor, reservationId, requestId) {
    requireRole(actor, ['member', 'operator', 'admin']);
    return this.once(actor, requestId, () => {
      const reservation = this.reservations.get(reservationId); if (!reservation) throw new Error('Reservation not found'); requireTenant(actor, reservation.tenantId);
      if (actor.role === 'member' && actor.id !== reservation.borrowerId) throw new Error('Only the borrower may check out this reservation');
      if (reservation.state !== 'reserved') throw new Error(`Cannot check out a ${reservation.state} reservation`);
      const asset = this.assetFor(actor, reservation.assetId); if (asset.state !== 'available') throw new Error(`Asset is ${asset.state}`);
      reservation.state = 'checked_out'; reservation.checkedOutAt = this.clock(); reservation.updatedAt = reservation.checkedOutAt; this.event(actor, reservation.id, 'asset.checked_out', { assetId: asset.id }); return clone(reservation);
    });
  }

  returnAsset(actor, reservationId, input, requestId) {
    requireRole(actor, ['member', 'operator', 'admin']);
    return this.once(actor, requestId, () => {
      const reservation = this.reservations.get(reservationId); if (!reservation) throw new Error('Reservation not found'); requireTenant(actor, reservation.tenantId);
      if (actor.role === 'member' && actor.id !== reservation.borrowerId) throw new Error('Only the borrower may return this reservation');
      if (reservation.state !== 'checked_out') throw new Error(`Cannot return a ${reservation.state} reservation`);
      const condition = String(input?.condition || ''); if (!['good', 'worn', 'damaged', 'missing'].includes(condition)) throw new Error('A valid return condition is required');
      const asset = this.assetFor(actor, reservation.assetId); reservation.state = 'returned'; reservation.returnedAt = this.clock(); reservation.returnNote = String(input.note || ''); reservation.updatedAt = reservation.returnedAt; asset.condition = condition; if (['damaged', 'missing'].includes(condition)) asset.state = 'maintenance'; asset.updatedAt = reservation.returnedAt; this.event(actor, reservation.id, 'asset.returned', { assetId: asset.id, condition }); return clone(reservation);
    });
  }

  scheduleMaintenance(actor, assetId, note, requestId) {
    requireRole(actor, ['operator', 'admin']);
    return this.once(actor, requestId, () => { const asset = this.assetFor(actor, assetId); if (asset.state === 'retired') throw new Error('Retired asset cannot enter maintenance'); asset.state = 'maintenance'; asset.maintenanceNote = String(note || '').trim(); asset.updatedAt = this.clock(); this.event(actor, asset.id, 'asset.maintenance_scheduled', { note: asset.maintenanceNote }); return clone(asset); });
  }

  releaseMaintenance(actor, assetId, requestId) {
    requireRole(actor, ['operator', 'admin']);
    return this.once(actor, requestId, () => { const asset = this.assetFor(actor, assetId); if (asset.state !== 'maintenance') throw new Error('Asset is not in maintenance'); asset.state = 'available'; asset.condition = 'good'; asset.updatedAt = this.clock(); this.event(actor, asset.id, 'asset.maintenance_released'); return clone(asset); });
  }
}

module.exports = { ShareStore, ASSET_STATES, RESERVATION_STATES };
