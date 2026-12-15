const { id, requireTenant, requireRole, clone } = require('../../shared/tenant');
const { sha256 } = require('../../shared/hash');

const ACTIVE_STATES = new Set(['draft', 'shared', 'confirmed', 'exception', 'closed']);
const REASONS = new Set(['short_ship', 'damage', 'substitution', 'wrong_item', 'late_delivery']);

class ExchangeStore {
  constructor({ clock = () => new Date().toISOString(), persistence = null } = {}) {
    this.clock = clock;
    this.persistence = persistence;
    this.orders = new Map();
    this.events = [];
    this.discrepancies = new Map();
    this.handoffs = new Map();
    this.idempotency = new Map();
    const saved = this.persistence?.load(null);
    if (saved) {
      this.orders = new Map(saved.orders || []);
      this.events = saved.events || [];
      this.discrepancies = new Map(saved.discrepancies || []);
      this.handoffs = new Map(saved.handoffs || []);
      this.idempotency = new Map(saved.idempotency || []);
    }
  }

  save() {
    this.persistence?.save({ orders: [...this.orders], events: this.events, discrepancies: [...this.discrepancies], handoffs: [...this.handoffs], idempotency: [...this.idempotency] });
  }

  once(actor, requestId, action) {
    if (!requestId) { const result = action(); this.save(); return result; }
    const key = `${actor.tenantId}:${requestId}`;
    if (this.idempotency.has(key)) return clone(this.idempotency.get(key));
    const result = action();
    this.idempotency.set(key, clone(result));
    this.save();
    return result;
  }

  event(actor, entityId, type, payload) {
    this.events.push({
      id: id('evt'), entityId, type, payload: clone(payload),
      tenantId: actor.tenantId, actorId: actor.id, occurredAt: this.clock(),
    });
  }

  createOrder(actor, input, requestId) {
    requireRole(actor, ['seller', 'operator']);
    return this.once(actor, requestId, () => {
      const sourceOrderRef = String(input?.sourceOrderRef || '').trim();
      const buyerTenantId = String(input?.buyerTenantId || '').trim();
      if (!sourceOrderRef || !buyerTenantId) throw new Error('sourceOrderRef and buyerTenantId are required');
      if (!Array.isArray(input.lines) || input.lines.length === 0) throw new Error('At least one order line is required');
      const lines = input.lines.map((line, index) => {
        const quantity = Number(line.quantity);
        if (!line.sku || !Number.isFinite(quantity) || quantity <= 0) throw new Error(`Invalid line ${index + 1}`);
        return { lineId: id('line'), sku: String(line.sku), description: String(line.description || ''), quantity };
      });
      const order = {
        id: id('xord'), sellerTenantId: actor.tenantId, buyerTenantId,
        sourceOrderRef, version: 1, state: 'draft',
        confirmationDueAt: input.confirmationDueAt || null, lines,
        createdAt: this.clock(), updatedAt: this.clock(),
      };
      this.orders.set(order.id, order);
      this.event(actor, order.id, 'order.created', { sourceOrderRef, version: 1 });
      return clone(order);
    });
  }

  findOrder(actor, orderId) {
    const order = this.orders.get(orderId);
    if (!order) throw new Error('Order not found');
    if (![order.sellerTenantId, order.buyerTenantId].includes(String(actor.tenantId))) throw new Error('Order access denied');
    return order;
  }

  publish(actor, orderId, requestId) {
    requireRole(actor, ['seller', 'operator']);
    return this.once(actor, requestId, () => {
      const order = this.findOrder(actor, orderId);
      requireTenant(actor, order.sellerTenantId);
      if (order.state !== 'draft') throw new Error(`Cannot publish an order in ${order.state}`);
      order.state = 'shared'; order.version += 1; order.updatedAt = this.clock();
      this.event(actor, order.id, 'order.shared', { version: order.version });
      return clone(order);
    });
  }

  confirm(actor, orderId, input = {}, requestId) {
    requireRole(actor, ['buyer', 'operator']);
    return this.once(actor, requestId, () => {
      const order = this.findOrder(actor, orderId);
      requireTenant(actor, order.buyerTenantId);
      if (order.state !== 'shared') throw new Error(`Cannot confirm an order in ${order.state}`);
      const accepted = new Map((input.lines || order.lines).map(line => [line.lineId, Number(line.quantity)]));
      for (const line of order.lines) {
        if (accepted.has(line.lineId) && (!Number.isFinite(accepted.get(line.lineId)) || accepted.get(line.lineId) <= 0)) {
          throw new Error(`Invalid accepted quantity for ${line.sku}`);
        }
      }
      order.confirmation = order.lines.map(line => ({ ...line, acceptedQuantity: accepted.get(line.lineId) ?? line.quantity }));
      order.state = 'confirmed'; order.version += 1; order.updatedAt = this.clock();
      this.event(actor, order.id, 'order.confirmed', { version: order.version, lineCount: order.lines.length });
      return clone(order);
    });
  }

  recordDiscrepancy(actor, orderId, input, requestId) {
    return this.once(actor, requestId, () => {
      const order = this.findOrder(actor, orderId);
      const reason = String(input?.reason || '');
      if (!REASONS.has(reason)) throw new Error('Unsupported discrepancy reason');
      if (!order.lines.some(line => line.lineId === input.lineId)) throw new Error('Order line not found');
      const discrepancy = {
        id: id('disc'), orderId, lineId: input.lineId, reason,
        reportedQuantity: Number(input.reportedQuantity ?? 0), expectedQuantity: Number(input.expectedQuantity ?? 0),
        note: String(input.note || ''), status: 'open', ownerTenantId: actor.tenantId,
        createdAt: this.clock(), resolvedAt: null, resolution: null,
      };
      if (!Number.isFinite(discrepancy.reportedQuantity) || discrepancy.reportedQuantity < 0) throw new Error('Invalid reported quantity');
      this.discrepancies.set(discrepancy.id, discrepancy);
      if (order.state !== 'closed') { order.state = 'exception'; order.version += 1; order.updatedAt = this.clock(); }
      this.event(actor, order.id, 'discrepancy.opened', { discrepancyId: discrepancy.id, reason });
      return clone(discrepancy);
    });
  }

  resolveDiscrepancy(actor, discrepancyId, resolution, requestId) {
    return this.once(actor, requestId, () => {
      const discrepancy = this.discrepancies.get(discrepancyId);
      if (!discrepancy) throw new Error('Discrepancy not found');
      const order = this.findOrder(actor, discrepancy.orderId);
      if (![order.sellerTenantId, order.buyerTenantId].includes(String(actor.tenantId))) throw new Error('Resolution access denied');
      if (discrepancy.status !== 'open') throw new Error('Discrepancy is already resolved');
      const text = String(resolution?.note || '').trim();
      if (!text) throw new Error('Resolution note is required');
      discrepancy.status = 'resolved'; discrepancy.resolution = text; discrepancy.resolvedAt = this.clock();
      this.event(actor, order.id, 'discrepancy.resolved', { discrepancyId, note: text });
      const open = [...this.discrepancies.values()].some(row => row.orderId === order.id && row.status === 'open');
      if (!open && order.state === 'exception') { order.state = 'confirmed'; order.version += 1; order.updatedAt = this.clock(); }
      return clone(discrepancy);
    });
  }

  recordHandoff(actor, orderId, input, requestId) {
    return this.once(actor, requestId, () => {
      const order = this.findOrder(actor, orderId);
      if (order.state !== 'confirmed' && order.state !== 'exception') throw new Error('Order must be confirmed before handoff');
      const handoff = { id: id('handoff'), orderId, carrier: String(input?.carrier || ''), receiver: String(input?.receiver || ''), location: String(input?.location || ''), acceptedAt: this.clock(), actorId: actor.id };
      if (!handoff.receiver) throw new Error('receiver is required');
      this.handoffs.set(handoff.id, handoff);
      this.event(actor, order.id, 'handoff.recorded', { handoffId: handoff.id, receiver: handoff.receiver });
      return clone(handoff);
    });
  }

  closeOrder(actor, orderId, requestId) {
    requireRole(actor, ['seller', 'buyer', 'operator', 'admin']);
    return this.once(actor, requestId, () => {
      const order = this.findOrder(actor, orderId);
      const openDiscrepancy = [...this.discrepancies.values()].some(row => row.orderId === orderId && row.status === 'open');
      const hasHandoff = [...this.handoffs.values()].some(row => row.orderId === orderId);
      if (openDiscrepancy) throw new Error('All discrepancies must be resolved before closing');
      if (!hasHandoff) throw new Error('A handoff record is required before closing');
      if (order.state === 'closed') return clone(order);
      if (!['confirmed', 'exception'].includes(order.state)) throw new Error(`Cannot close an order in ${order.state}`);
      order.state = 'closed'; order.version += 1; order.updatedAt = this.clock();
      this.event(actor, order.id, 'order.closed', { version: order.version });
      return clone(order);
    });
  }

  auditPack(actor, orderId) {
    const order = this.findOrder(actor, orderId);
    const pack = {
      exportVersion: 1,
      order: clone(order),
      events: clone(this.events.filter(event => event.entityId === orderId)),
      discrepancies: clone([...this.discrepancies.values()].filter(row => row.orderId === orderId)),
      handoffs: clone([...this.handoffs.values()].filter(row => row.orderId === orderId)),
    };
    return { ...pack, manifestHash: sha256(pack) };
  }
}

module.exports = { ExchangeStore, ACTIVE_STATES };
