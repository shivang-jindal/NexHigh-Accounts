const { id, requireTenant, requireRole, clone } = require('../../shared/tenant');

class RelayQueue {
  constructor({ clock = () => new Date().toISOString(), persistence = null } = {}) {
    this.clock = clock;
    this.persistence = persistence;
    this.devices = new Map();
    this.events = new Map();
    this.items = new Map();
    const saved = this.persistence?.load(null);
    if (saved) {
      this.devices = new Map(saved.devices || []);
      this.events = new Map(saved.events || []);
      this.items = new Map(saved.items || []);
    }
  }

  save() {
    this.persistence?.save({ devices: [...this.devices], events: [...this.events], items: [...this.items] });
  }

  registerItem(actor, item) {
    requireRole(actor, ['supervisor', 'admin']);
    if (!item?.itemId || !Number.isFinite(Number(item.quantity))) throw new Error('itemId and quantity are required');
    const record = { itemId: String(item.itemId), tenantId: actor.tenantId, quantity: Number(item.quantity), version: Number(item.version || 1), adjustmentThreshold: Math.max(0, Number(item.adjustmentThreshold ?? 2)) };
    this.items.set(`${actor.tenantId}:${record.itemId}`, record);
    this.save();
    return clone(record);
  }

  registerDevice(actor, deviceId, scope) {
    requireRole(actor, ['operator', 'supervisor', 'admin']);
    if (!deviceId || !Array.isArray(scope) || !scope.length) throw new Error('deviceId and a non-empty scope are required');
    const key = `${actor.tenantId}:${deviceId}`;
    const device = { deviceId, tenantId: actor.tenantId, actorId: actor.id, scope: scope.map(String), registeredAt: this.clock(), pendingCount: 0 };
    this.devices.set(key, device);
    this.save();
    return clone(device);
  }

  deviceFor(actor, deviceId) {
    const device = this.devices.get(`${actor.tenantId}:${deviceId}`);
    if (!device) throw new Error('Device not registered for this tenant');
    if (device.actorId !== actor.id && !['supervisor', 'admin'].includes(actor.role)) throw new Error('Device access denied');
    return device;
  }

  enqueue(actor, deviceId, input) {
    requireRole(actor, ['operator', 'supervisor', 'admin']);
    const device = this.deviceFor(actor, deviceId);
    const itemId = String(input?.itemId || '');
    if (!device.scope.includes(itemId)) throw new Error('Item is outside the device scope');
    const source = this.items.get(`${actor.tenantId}:${itemId}`);
    if (!source) throw new Error('Item not found');
    const eventId = String(input?.eventId || id('local'));
    const existing = this.events.get(eventId);
    if (existing) return clone(existing);
    const quantity = Number(input?.quantity);
    if (!Number.isFinite(quantity) || quantity < 0) throw new Error('quantity must be a non-negative number');
    const event = { eventId, deviceId, tenantId: actor.tenantId, actorId: actor.id, itemId, operation: 'count', quantity, sourceVersion: Number(input.sourceVersion || source.version), status: 'pending', createdAt: this.clock(), syncedAt: null, conflict: null };
    this.events.set(eventId, event); device.pendingCount += 1; this.save(); return clone(event);
  }

  applyCount(event, source) {
    const delta = Math.round((event.quantity - source.quantity) * 100) / 100;
    if (Math.abs(delta) > source.adjustmentThreshold) { event.status = 'approval_required'; event.conflict = { type: 'material_adjustment', delta, sourceQuantity: source.quantity, sourceVersion: source.version }; return; }
    source.quantity = event.quantity; source.version += 1; event.status = 'acknowledged'; event.conflict = null;
  }

  sync(actor, deviceId) {
    const device = this.deviceFor(actor, deviceId);
    const results = [];
    for (const event of this.events.values()) {
      if (event.deviceId !== deviceId || event.tenantId !== actor.tenantId || event.status === 'acknowledged' || event.status === 'approval_required') continue;
      const source = this.items.get(`${actor.tenantId}:${event.itemId}`);
      if (!source) { event.status = 'rejected'; event.conflict = { type: 'item_missing' }; results.push(clone(event)); continue; }
      if (event.sourceVersion !== source.version) { event.status = 'conflict'; event.conflict = { type: 'stale_source', sourceQuantity: source.quantity, sourceVersion: source.version }; results.push(clone(event)); continue; }
      this.applyCount(event, source); event.syncedAt = this.clock(); device.pendingCount = Math.max(0, device.pendingCount - 1); results.push(clone(event));
    }
    this.save();
    return { deviceId, syncedAt: this.clock(), results, pendingCount: device.pendingCount };
  }

  approve(actor, eventId, note) {
    requireRole(actor, ['supervisor', 'admin']);
    const event = this.events.get(eventId);
    if (!event) throw new Error('Relay event not found');
    requireTenant(actor, event.tenantId);
    if (event.status !== 'approval_required' && event.status !== 'conflict') throw new Error('Event does not require approval');
    const source = this.items.get(`${actor.tenantId}:${event.itemId}`);
    if (!source || event.sourceVersion !== source.version) { event.status = 'conflict'; event.conflict = { type: 'stale_source', sourceQuantity: source?.quantity, sourceVersion: source?.version }; throw new Error('Source changed; recount required'); }
    if (!String(note || '').trim()) throw new Error('Approval note is required');
    source.quantity = event.quantity; source.version += 1; event.status = 'acknowledged'; event.conflict = null; event.approvedBy = actor.id; event.approvalNote = String(note).trim(); event.syncedAt = this.clock();
    this.save();
    return clone(event);
  }

  retry(actor, eventId, quantity) {
    requireRole(actor, ['operator', 'supervisor', 'admin']);
    const previous = this.events.get(eventId);
    if (!previous) throw new Error('Relay event not found');
    requireTenant(actor, previous.tenantId);
    if (!['conflict', 'rejected', 'approval_required'].includes(previous.status)) throw new Error('Only a conflicted or rejected event can be retried');
    const source = this.items.get(`${actor.tenantId}:${previous.itemId}`);
    if (!source) throw new Error('Item not found');
    const nextQuantity = Number(quantity);
    if (!Number.isFinite(nextQuantity) || nextQuantity < 0) throw new Error('Retry quantity must be non-negative');
    const device = this.devices.get(`${actor.tenantId}:${previous.deviceId}`);
    const retry = { eventId: id('retry'), deviceId: previous.deviceId, tenantId: actor.tenantId, actorId: actor.id, itemId: previous.itemId, operation: 'count', quantity: nextQuantity, sourceVersion: source.version, status: 'pending', createdAt: this.clock(), syncedAt: null, conflict: null, supersedes: previous.eventId };
    this.events.set(retry.eventId, retry); if (device) device.pendingCount += 1; this.save(); return clone(retry);
  }

  status(actor, deviceId) {
    const device = this.deviceFor(actor, deviceId);
    const events = [...this.events.values()].filter(event => event.deviceId === deviceId && event.tenantId === actor.tenantId).map(clone);
    return { device: clone(device), events, source: device.scope.map(itemId => clone(this.items.get(`${actor.tenantId}:${itemId}`))).filter(Boolean) };
  }
}

module.exports = { RelayQueue };
