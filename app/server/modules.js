/**
 * modules.js — additional accounting modules that round out the software:
 * Fixed Assets + depreciation, Payroll + payslips, Loans + EMI schedules,
 * Cheque/PDC register, party statements and voucher CSV import.
 */

module.exports = function registerModules(app, ctx) {
  const { db, authMiddleware, requireCompany, money } = ctx;

  // Find a voucher type by (case-insensitive) name, or fall back to Journal.
  function voucherType(companyId, name) {
    return db.prepare('SELECT * FROM voucher_types WHERE company_id = ? AND lower(name) = lower(?)')
      .get([companyId, name]) || db.prepare('SELECT * FROM voucher_types WHERE company_id = ? AND lower(name) = lower(?)')
      .get([companyId, 'journal']);
  }

  // Post a balanced voucher atomically. Returns { id, voucher_number }.
  function postVoucher(companyId, typeName, date, narration, reference, entries) {
    const vt = voucherType(companyId, typeName);
    if (!vt) throw new Error('No suitable voucher type (Journal) found');
    const locked = db.prepare('SELECT id FROM period_locks WHERE company_id = ? AND date(?) BETWEEN date(from_date) AND date(to_date)')
      .get([companyId, date]);
    if (locked) throw new Error('This period is locked — no vouchers can be posted');
    let dr = 0, cr = 0;
    const clean = entries.filter(e => e && e.ledger_id).map(e => {
      const d = money(e.debit) || 0, c = money(e.credit) || 0;
      dr += d; cr += c;
      return { ledger_id: e.ledger_id, particulars: e.particulars || null, debit: d, credit: c, cost_center_id: e.cost_center_id || null };
    });
    if (clean.length < 2) throw new Error('At least two ledger entries are required');
    if (Math.abs(dr - cr) > 0.01) throw new Error(`Voucher not balanced: ${dr} vs ${cr}`);
    const number = `${vt.prefix}${String(vt.next_number).padStart(3, '0')}`;
    const id = db.transaction(() => {
      // Accounting + operational callers share this helper; enforce the same
      // company boundary here, not only at individual call sites.
      for (const e of clean) {
        const ownedLedger = db.prepare('SELECT id FROM ledgers WHERE id = ? AND company_id = ?').get([e.ledger_id, companyId]);
        if (!ownedLedger) throw new Error('Ledger not found in this company');
      }
      const info = db.prepare(`INSERT INTO vouchers
        (company_id, voucher_type_id, voucher_number, date, reference, narration, is_cancelled, created_at)
        VALUES (?,?,?,?,?,?,0,datetime('now'))`).run([companyId, vt.id, number, date, reference || null, narration || null]);
      const vid = info.lastInsertRowid;
      for (const e of clean) db.prepare(`INSERT INTO voucher_entries
        (voucher_id, ledger_id, particulars, debit_amount, credit_amount, cost_center_id) VALUES (?,?,?,?,?,?)`)
        .run([vid, e.ledger_id, e.particulars, e.debit, e.credit, e.cost_center_id || null]);
      db.prepare('UPDATE voucher_types SET next_number = next_number + 1 WHERE id = ? AND company_id = ?').run([vt.id, companyId]);
      return vid;
    })();
    return { id, voucher_number: number };
  }

  function firstLedger(companyId, pattern) {
    const row = db.prepare(`SELECT l.id FROM ledgers l JOIN account_groups g ON g.id = l.group_id
      WHERE l.company_id = ? AND (l.name LIKE ? OR g.name LIKE ?) LIMIT 1`)
      .get([companyId, '%' + pattern + '%', '%' + pattern + '%']);
    return row ? row.id : null;
  }

  // ==================== WHOLESALE ORDER WORKFLOW ====================
  // The order ledger is operational; the existing voucher and stock-journal
  // tables remain the accounting and inventory source of truth.
  const orderLineSelect = `SELECT ol.*, si.name AS stock_item_name, si.sku, si.barcode,
      si.material, si.color, si.design
    FROM wholesale_order_lines ol JOIN stock_items si ON si.id = ol.stock_item_id`;
  function orderById(id, companyId) {
    return db.prepare('SELECT * FROM wholesale_orders WHERE id = ? AND company_id = ?').get([id, companyId]);
  }
  function validOrderDate(value) {
    const s = String(value || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    const d = new Date(`${s}T00:00:00.000Z`);
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }
  function orderEvent(order, action, nextStatus, details, actor) {
    db.prepare(`INSERT INTO wholesale_order_events
      (company_id, order_id, action, from_status, to_status, details, actor)
      VALUES (?,?,?,?,?,?,?)`).run([order.company_id, order.id, action, order.status, nextStatus || order.status,
        details || null, actor || null]);
    db.prepare(`UPDATE wholesale_orders SET status = ?, updated_at = datetime('now') WHERE id = ? AND company_id = ?`)
      .run([nextStatus || order.status, order.id, order.company_id]);
  }
  function orderLines(id) {
    return db.prepare(`${orderLineSelect} WHERE ol.order_id = ? ORDER BY ol.id`).all([id]);
  }
  function ledgerInCompany(companyId, id) {
    return db.prepare(`SELECT l.*, g.name AS group_name, p.name AS parent_group_name
      FROM ledgers l JOIN account_groups g ON g.id = l.group_id
      LEFT JOIN account_groups p ON p.id = g.parent_id
      WHERE l.id = ? AND l.company_id = ?`).get([id, companyId]);
  }
  function isCustomerLedger(ledger) {
    return ledger && /debtor|customer/i.test(`${ledger.group_name || ''} ${ledger.parent_group_name || ''}`);
  }
  function customerBalance(companyId, ledger) {
    const movement = db.prepare(`SELECT COALESCE(SUM(ve.debit_amount - ve.credit_amount),0) AS amount
      FROM voucher_entries ve JOIN vouchers v ON v.id = ve.voucher_id
      WHERE ve.ledger_id = ? AND v.company_id = ? AND v.is_cancelled = 0`).get([ledger.id, companyId]).amount;
    return money((ledger.opening_type === 'Cr' ? -1 : 1) * Number(ledger.opening_balance || 0) + Number(movement || 0));
  }
  function getOrderTotals(companyId, id) {
    const paid = db.prepare('SELECT COALESCE(SUM(amount),0) AS n FROM wholesale_order_payments WHERE company_id = ? AND order_id = ?')
      .get([companyId, id]).n;
    const returned = db.prepare('SELECT COALESCE(SUM(total),0) AS n FROM wholesale_order_returns WHERE company_id = ? AND order_id = ?')
      .get([companyId, id]).n;
    return { paid: money(paid), returned_total: money(returned),
      amount_due: money(Math.max(0, (orderById(id, companyId)?.total || 0) - paid - returned)) };
  }
  function stockOnHand(companyId, stockItemId) {
    const item = db.prepare('SELECT opening_quantity FROM stock_items WHERE id = ? AND company_id = ?').get([stockItemId, companyId]);
    if (!item) return null;
    const movement = db.prepare(`SELECT COALESCE(SUM(CASE WHEN sm.is_inward = 1 THEN sm.qty ELSE -sm.qty END),0) AS qty
      FROM stock_movements sm JOIN stock_journal sj ON sj.id = sm.stock_journal_id
      WHERE sj.company_id = ? AND sj.is_cancelled = 0 AND sm.stock_item_id = ?`).get([companyId, stockItemId]).qty;
    return Number(item.opening_quantity || 0) + Number(movement || 0);
  }
  function activeReserved(companyId, stockItemId, omitOrderId) {
    return db.prepare(`SELECT COALESCE(SUM(sr.qty - sr.consumed_qty - sr.released_qty),0) AS qty
      FROM stock_reservations sr JOIN wholesale_orders o ON o.id = sr.order_id
      WHERE sr.company_id = ? AND sr.stock_item_id = ? AND sr.status = 'active'
        AND o.status NOT IN ('cancelled','returned') AND (? IS NULL OR sr.order_id <> ?)`)
      .get([companyId, stockItemId, omitOrderId || null, omitOrderId || null]).qty || 0;
  }
  function normalizeOrderLines(companyId, lines) {
    if (!Array.isArray(lines) || !lines.length) throw new Error('Add at least one stock item');
    return lines.map((line, index) => {
      const stockId = Number(line.stock_item_id), qty = Number(line.qty), rate = Number(line.unit_rate);
      if (!Number.isInteger(stockId) || !Number.isFinite(qty) || qty <= 0 || qty > 1e9 || !Number.isFinite(rate) || rate < 0 || rate > 1e9)
        throw new Error(`Line ${index + 1}: choose an item and enter a positive quantity and non-negative rate`);
      const item = db.prepare('SELECT id, name, gst_rate FROM stock_items WHERE id = ? AND company_id = ?').get([stockId, companyId]);
      if (!item) throw new Error(`Line ${index + 1}: stock item is not in the selected company`);
      const gst = Number(line.gst_rate == null ? item.gst_rate : line.gst_rate) || 0;
      if (gst < 0 || gst > 100) throw new Error(`Line ${index + 1}: tax rate must be from 0 to 100`);
      const subtotal = money(qty * rate), tax = money(subtotal * gst / 100);
      return { stock_item_id: stockId, description: String(line.description || item.name).slice(0, 500), qty,
        unit_rate: money(rate), gst_rate: gst, line_subtotal: subtotal, line_tax: tax };
    });
  }
  function replaceOrderLines(orderId, lines) {
    db.prepare('DELETE FROM wholesale_order_lines WHERE order_id = ?').run([orderId]);
    const ins = db.prepare(`INSERT INTO wholesale_order_lines
      (order_id, stock_item_id, description, qty, unit_rate, gst_rate, line_subtotal, line_tax)
      VALUES (?,?,?,?,?,?,?,?)`);
    let subtotal = 0, tax = 0;
    for (const line of lines) {
      ins.run([orderId, line.stock_item_id, line.description, line.qty, line.unit_rate, line.gst_rate, line.line_subtotal, line.line_tax]);
      subtotal += line.line_subtotal; tax += line.line_tax;
    }
    subtotal = money(subtotal); tax = money(tax);
    db.prepare(`UPDATE wholesale_orders SET subtotal = ?, tax_total = ?, total = ?, updated_at = datetime('now') WHERE id = ?`)
      .run([subtotal, tax, money(subtotal + tax), orderId]);
  }
  function orderResult(order) {
    const customer = db.prepare('SELECT name FROM ledgers WHERE id = ? AND company_id = ?').get([order.customer_ledger_id, order.company_id]);
    return { ...order, customer_name: customer?.name || '', lines: orderLines(order.id), ...getOrderTotals(order.company_id, order.id),
      events: db.prepare('SELECT * FROM wholesale_order_events WHERE order_id = ? ORDER BY id').all([order.id]),
      payments: db.prepare(`SELECT p.*, v.voucher_number FROM wholesale_order_payments p JOIN vouchers v ON v.id = p.voucher_id
        WHERE p.order_id = ? ORDER BY p.id`).all([order.id]),
      returns: db.prepare(`SELECT r.*, v.voucher_number FROM wholesale_order_returns r JOIN vouchers v ON v.id = r.voucher_id
        WHERE r.order_id = ? ORDER BY r.id`).all([order.id]) };
  }

  app.get('/api/orders', authMiddleware, requireCompany, (req, res) => {
    const params = [req.companyId];
    let sql = `SELECT o.*, l.name AS customer_name FROM wholesale_orders o
      JOIN ledgers l ON l.id = o.customer_ledger_id WHERE o.company_id = ?`;
    if (req.query.status) { sql += ' AND o.status = ?'; params.push(String(req.query.status)); }
    if (req.query.q) { sql += ' AND (o.order_number LIKE ? OR l.name LIKE ? OR o.reference LIKE ?)'; const q = '%' + String(req.query.q).slice(0, 100) + '%'; params.push(q, q, q); }
    sql += ' ORDER BY o.order_date DESC, o.id DESC LIMIT 500';
    res.json(db.prepare(sql).all(params).map(o => ({ ...o, ...getOrderTotals(o.company_id, o.id) })));
  });

  app.get('/api/orders/:id', authMiddleware, requireCompany, (req, res) => {
    const order = orderById(req.params.id, req.companyId);
    if (!order) return res.status(404).json({ error: 'Order not found' });
    res.json(orderResult(order));
  });

  app.post('/api/orders', authMiddleware, requireCompany, (req, res) => {
    const b = req.body || {};
    const customerId = Number(b.customer_ledger_id);
    const customer = ledgerInCompany(req.companyId, customerId);
    if (!isCustomerLedger(customer)) return res.status(400).json({ error: 'Choose a customer ledger in the Sundry Debtors group' });
    const lines = normalizeOrderLines(req.companyId, b.lines);
    const date = String(b.order_date || new Date().toISOString().slice(0, 10));
    if (!validOrderDate(date) || (b.expected_date && !validOrderDate(b.expected_date))) return res.status(400).json({ error: 'Order and expected dates must be valid YYYY-MM-DD dates' });
    const id = db.transaction(() => {
      const info = db.prepare(`INSERT INTO wholesale_orders
        (company_id, customer_ledger_id, order_number, order_date, expected_date, status, reference, notes, created_by)
        VALUES (?,?,?, ?,?,'draft',?,?,?)`).run([req.companyId, customerId, 'pending', date,
          b.expected_date || null, b.reference || null, b.notes || null, req.user || null]);
      const orderId = info.lastInsertRowid;
      const number = `SO-${String(req.companyId).padStart(3, '0')}-${String(orderId).padStart(6, '0')}`;
      db.prepare('UPDATE wholesale_orders SET order_number = ? WHERE id = ?').run([number, orderId]);
      replaceOrderLines(orderId, lines);
      const order = orderById(orderId, req.companyId);
      orderEvent(order, 'created', 'draft', 'Draft order created', req.user);
      return orderId;
    })();
    res.status(201).json(orderResult(orderById(id, req.companyId)));
  });

  app.put('/api/orders/:id', authMiddleware, requireCompany, (req, res) => {
    const order = orderById(req.params.id, req.companyId);
    if (!order) return res.status(404).json({ error: 'Order not found' });
    if (order.status !== 'draft') return res.status(409).json({ error: 'Only draft orders can be edited' });
    const b = req.body || {};
    const customerId = Number(b.customer_ledger_id || order.customer_ledger_id);
    if (!isCustomerLedger(ledgerInCompany(req.companyId, customerId))) return res.status(400).json({ error: 'Choose a customer ledger in the Sundry Debtors group' });
    if ((b.order_date && !validOrderDate(b.order_date)) || (b.expected_date && !validOrderDate(b.expected_date)))
      return res.status(400).json({ error: 'Order and expected dates must be valid YYYY-MM-DD dates' });
    const lines = normalizeOrderLines(req.companyId, b.lines);
    db.transaction(() => {
      db.prepare(`UPDATE wholesale_orders SET customer_ledger_id = ?, order_date = COALESCE(?,order_date),
        expected_date = ?, reference = ?, notes = ?, updated_at = datetime('now') WHERE id = ? AND company_id = ?`)
        .run([customerId, b.order_date || null, b.expected_date || null, b.reference || null, b.notes || null, order.id, req.companyId]);
      replaceOrderLines(order.id, lines);
      orderEvent(order, 'edited', 'draft', 'Draft order updated', req.user);
    })();
    res.json(orderResult(orderById(order.id, req.companyId)));
  });

  app.post('/api/orders/:id/quote', authMiddleware, requireCompany, (req, res) => {
    const order = orderById(req.params.id, req.companyId);
    if (!order) return res.status(404).json({ error: 'Order not found' });
    if (order.status !== 'draft') return res.status(409).json({ error: 'Only a draft can be marked as quoted' });
    orderEvent(order, 'quoted', 'quoted', req.body?.note || 'Quotation issued', req.user);
    res.json(orderResult(orderById(order.id, req.companyId)));
  });

  app.post('/api/orders/:id/confirm', authMiddleware, requireCompany, (req, res) => {
    const order = orderById(req.params.id, req.companyId);
    if (!order) return res.status(404).json({ error: 'Order not found' });
    if (order.status !== 'quoted') return res.status(409).json({ error: 'Only a quoted order can be confirmed' });
    const customer = ledgerInCompany(req.companyId, order.customer_ledger_id);
    const limit = Number(customer?.credit_limit || 0);
    let details = req.body?.note || 'Customer order confirmed';
    if (limit > 0) {
      const committed = db.prepare(`SELECT COALESCE(SUM(o.total),0) AS amount FROM wholesale_orders o
        WHERE o.company_id = ? AND o.customer_ledger_id = ? AND o.id <> ? AND o.invoice_voucher_id IS NULL
          AND o.status IN ('confirmed','reserved','picked','packed','partially_fulfilled','dispatched')`)
        .get([req.companyId, order.customer_ledger_id, order.id]).amount;
      const currentBalance = Math.max(0, customerBalance(req.companyId, customer));
      const projected = money(currentBalance + Number(committed || 0) + order.total);
      if (projected - limit > 0.005 && !(req.userRole === 'admin' && req.body?.override_credit_limit === true))
        return res.status(409).json({ error: `Credit limit exceeded: current exposure ${money(currentBalance + Number(committed || 0)).toFixed(2)}, order ${order.total.toFixed(2)}, limit ${limit.toFixed(2)}`,
          credit_limit: limit, current_exposure: money(currentBalance + Number(committed || 0)), projected_exposure: projected });
      if (projected - limit > 0.005) details += `; administrator credit-limit exception approved (${projected.toFixed(2)} > ${limit.toFixed(2)})`;
    }
    orderEvent(order, 'confirmed', 'confirmed', details, req.user);
    res.json(orderResult(orderById(order.id, req.companyId)));
  });

  app.post('/api/orders/:id/reserve', authMiddleware, requireCompany, (req, res) => {
    const order = orderById(req.params.id, req.companyId);
    if (!order) return res.status(404).json({ error: 'Order not found' });
    if (!['confirmed','partially_fulfilled'].includes(order.status)) return res.status(409).json({ error: 'Confirm the order before reserving stock' });
    const lines = orderLines(order.id);
    const reserve = db.transaction(() => {
      for (const line of lines) {
        const needed = money(line.qty - line.qty_dispatched - line.qty_reserved);
        if (needed <= 0) continue;
        const onHand = stockOnHand(req.companyId, line.stock_item_id);
        const held = activeReserved(req.companyId, line.stock_item_id, order.id);
        const available = money(onHand - held);
        if (available + 0.000001 < needed) throw new Error(`Insufficient available stock for ${line.stock_item_name}: need ${needed}, available ${Math.max(0, available)}`);
        db.prepare(`INSERT INTO stock_reservations (company_id, order_id, order_line_id, stock_item_id, qty)
          VALUES (?,?,?,?,?)`).run([req.companyId, order.id, line.id, line.stock_item_id, needed]);
        db.prepare('UPDATE wholesale_order_lines SET qty_reserved = qty_reserved + ? WHERE id = ?').run([needed, line.id]);
      }
      orderEvent(order, 'stock_reserved', 'reserved', 'Stock reserved against current company-wide on-hand quantity', req.user);
    });
    try { reserve(); } catch (e) { return res.status(409).json({ error: e.message }); }
    res.json(orderResult(orderById(order.id, req.companyId)));
  });

  app.post('/api/orders/:id/pick', authMiddleware, requireCompany, (req, res) => {
    const order = orderById(req.params.id, req.companyId);
    if (!order) return res.status(404).json({ error: 'Order not found' });
    if (order.status !== 'reserved') return res.status(409).json({ error: 'Reserve stock before picking' });
    orderEvent(order, 'picked', 'picked', req.body?.note || 'Reserved stock picked', req.user);
    res.json(orderResult(orderById(order.id, req.companyId)));
  });

  app.post('/api/orders/:id/pack', authMiddleware, requireCompany, (req, res) => {
    const order = orderById(req.params.id, req.companyId);
    if (!order) return res.status(404).json({ error: 'Order not found' });
    if (order.status !== 'picked') return res.status(409).json({ error: 'Pick the order before packing' });
    orderEvent(order, 'packed', 'packed', req.body?.note || 'Picked stock packed', req.user);
    res.json(orderResult(orderById(order.id, req.companyId)));
  });

  app.post('/api/orders/:id/dispatch', authMiddleware, requireCompany, (req, res) => {
    const order = orderById(req.params.id, req.companyId);
    if (!order) return res.status(404).json({ error: 'Order not found' });
    if (order.status !== 'packed') return res.status(409).json({ error: 'Pack the order before dispatch' });
    const date = String(req.body?.date || new Date().toISOString().slice(0, 10));
    if (!validOrderDate(date)) return res.status(400).json({ error: 'Dispatch date must be a valid YYYY-MM-DD date' });
    if (db.prepare('SELECT id FROM period_locks WHERE company_id = ? AND date(?) BETWEEN date(from_date) AND date(to_date)').get([req.companyId, date]))
      return res.status(409).json({ error: 'This period is locked' });
    const godownId = req.body?.godown_id === undefined || req.body?.godown_id === null || req.body?.godown_id === ''
      ? null : Number(req.body.godown_id);
    let godown = null;
    if (godownId !== null) {
      godown = Number.isInteger(godownId)
        ? db.prepare('SELECT id, name FROM godowns WHERE id = ? AND company_id = ?').get([godownId, req.companyId]) : null;
      if (!godown) return res.status(400).json({ error: 'Godown not found in this company' });
    }
    const lines = orderLines(order.id);
    const requestedLines = Array.isArray(req.body?.lines) ? req.body.lines : [];
    const requested = new Map(requestedLines.map(x => [Number(x.order_line_id), Number(x.qty)]));
    if (requested.size !== requestedLines.length || Array.from(requested.keys()).some(id => !lines.some(line => line.id === id)))
      return res.status(400).json({ error: 'Dispatch lines must contain unique order line IDs from this order' });
    const dispatch = db.transaction(() => {
      const journalNo = `DSP-${String(order.id).padStart(6, '0')}-${Date.now().toString(36).toUpperCase()}`;
      const j = db.prepare(`INSERT INTO stock_journal (company_id, journal_number, date, reference, narration, is_cancelled)
        VALUES (?,?,?,?,?,0)`).run([req.companyId, journalNo, date, order.order_number, `Dispatch ${order.order_number}`]);
      let sent = 0;
      for (const line of lines) {
        const held = money(line.qty_reserved);
        const qty = requested.has(line.id) ? requested.get(line.id) : held;
        if (!Number.isFinite(qty) || qty < 0 || qty > held + 0.000001) throw new Error(`Dispatch quantity exceeds reserved quantity for ${line.stock_item_name}`);
        if (!qty) continue;
        const availableAtDispatch = money(stockOnHand(req.companyId, line.stock_item_id) - activeReserved(req.companyId, line.stock_item_id, order.id));
        if (qty - availableAtDispatch > 0.000001)
          throw new Error(`Stock changed after reservation for ${line.stock_item_name}; available to dispatch is ${Math.max(0, availableAtDispatch)}`);
        let remaining = qty;
        const reservations = db.prepare(`SELECT * FROM stock_reservations WHERE order_line_id = ? AND status = 'active' ORDER BY id`).all([line.id]);
        for (const reservation of reservations) {
          const available = reservation.qty - reservation.consumed_qty - reservation.released_qty;
          const take = Math.min(remaining, available);
          if (take <= 0) continue;
          const consumed = money(reservation.consumed_qty + take);
          const closed = consumed + reservation.released_qty >= reservation.qty - 0.000001;
          db.prepare(`UPDATE stock_reservations SET consumed_qty = ?, status = ?, closed_at = CASE WHEN ? THEN datetime('now') ELSE closed_at END WHERE id = ?`)
            .run([consumed, closed ? 'closed' : 'active', closed ? 1 : 0, reservation.id]);
          remaining = money(remaining - take);
          if (remaining <= 0.000001) break;
        }
        if (remaining > 0.000001) throw new Error(`Reservation is incomplete for ${line.stock_item_name}`);
        db.prepare(`INSERT INTO stock_movements
          (stock_journal_id, stock_item_id, godown_id, is_inward, qty, rate, amount) VALUES (?,?,?,?,?,?,?)`)
          .run([j.lastInsertRowid, line.stock_item_id, godownId, 0, qty, line.unit_rate, money(qty * line.unit_rate)]);
        db.prepare('UPDATE wholesale_order_lines SET qty_reserved = qty_reserved - ?, qty_dispatched = qty_dispatched + ? WHERE id = ?')
          .run([qty, qty, line.id]);
        sent += qty;
      }
      if (sent <= 0) throw new Error('Enter at least one positive dispatch quantity');
      const refreshed = orderLines(order.id);
      const complete = refreshed.every(x => x.qty_dispatched + 0.000001 >= x.qty);
      const status = complete ? 'dispatched' : 'partially_fulfilled';
      orderEvent(order, 'dispatched', status, `Stock journal ${journalNo}; dispatched ${money(sent)} total units${godown ? ` from ${godown.name}` : ''}`, req.user);
      return { journal_number: journalNo, status, dispatched_qty: money(sent), godown_id: godownId, godown_name: godown ? godown.name : null };
    });
    try { res.status(201).json({ ...dispatch(), order: orderResult(orderById(order.id, req.companyId)) }); }
    catch (e) { res.status(409).json({ error: e.message }); }
  });

  app.post('/api/orders/:id/invoice', authMiddleware, requireCompany, (req, res) => {
    const order = orderById(req.params.id, req.companyId);
    if (!order) return res.status(404).json({ error: 'Order not found' });
    if (order.status !== 'dispatched') return res.status(409).json({ error: 'Invoice only after the order is fully dispatched' });
    if (order.invoice_voucher_id) return res.status(409).json({ error: 'Order already has an invoice' });
    const invoiceDate = String(req.body?.date || order.order_date);
    if (!validOrderDate(invoiceDate)) return res.status(400).json({ error: 'Invoice date must be a valid YYYY-MM-DD date' });
    const customer = ledgerInCompany(req.companyId, order.customer_ledger_id);
    const salesId = firstLedger(req.companyId, 'Sales');
    if (!customer || !salesId) return res.status(409).json({ error: 'Customer and Sales ledgers must exist in this company' });
    if (!db.prepare(`SELECT id FROM voucher_types WHERE company_id = ? AND lower(name) = 'sales' AND is_active = 1`).get([req.companyId]))
      return res.status(409).json({ error: 'An active Sales voucher type must exist before invoicing' });
    const lines = orderLines(order.id);
    const taxable = lines.some(x => Number(x.gst_rate) > 0);
    const company = db.prepare('SELECT tax_name FROM companies WHERE id = ?').get([req.companyId]);
    const taxId = taxable ? firstLedger(req.companyId, `${company?.tax_name || 'GST'} Output`) : null;
    if (taxable && !taxId) return res.status(409).json({ error: 'A tax output ledger must be configured before invoicing taxable lines' });
    const entries = [{ ledger_id: customer.id, debit: order.total, credit: 0, particulars: order.order_number },
      { ledger_id: salesId, debit: 0, credit: order.subtotal, particulars: order.order_number }];
    if (taxable) entries.push({ ledger_id: taxId, debit: 0, credit: order.tax_total, particulars: order.order_number });
    const due = new Date(`${invoiceDate}T00:00:00.000Z`);
    due.setUTCDate(due.getUTCDate() + (Number(customer.credit_period_days) || 0));
    const dueDate = due.toISOString().slice(0, 10);
    let invoice;
    try {
      invoice = postVoucher(req.companyId, 'Sales', invoiceDate, `Invoice for ${order.order_number}`,
        order.order_number, entries);
      db.transaction(() => {
        db.prepare('UPDATE wholesale_orders SET invoice_voucher_id = ?, due_date = ? WHERE id = ? AND company_id = ? AND invoice_voucher_id IS NULL')
          .run([invoice.id, dueDate, order.id, req.companyId]);
        orderEvent(order, 'invoiced', 'invoiced', `Sales voucher ${invoice.voucher_number}`, req.user);
      })();
    } catch (e) { return res.status(409).json({ error: e.message }); }
    res.status(201).json({ ...invoice, order: orderResult(orderById(order.id, req.companyId)) });
  });

  app.post('/api/orders/:id/payments', authMiddleware, requireCompany, (req, res) => {
    const order = orderById(req.params.id, req.companyId);
    if (!order) return res.status(404).json({ error: 'Order not found' });
    if (!order.invoice_voucher_id) return res.status(409).json({ error: 'Invoice the order before recording payment' });
    const key = String(req.headers['idempotency-key'] || req.body?.idempotency_key || '').trim();
    if (!key || key.length > 160) return res.status(400).json({ error: 'An idempotency key of 1–160 characters is required' });
    const prior = db.prepare(`SELECT p.*, v.voucher_number FROM wholesale_order_payments p JOIN vouchers v ON v.id = p.voucher_id
      WHERE p.company_id = ? AND p.idempotency_key = ?`).get([req.companyId, key]);
    if (prior) {
      if (prior.order_id !== order.id) return res.status(409).json({ error: 'Idempotency key has already been used for a different order' });
      return res.json({ payment: prior, idempotent_replay: true, order: orderResult(order) });
    }
    const amount = money(req.body?.amount);
    const paymentDate = String(req.body?.date || new Date().toISOString().slice(0, 10));
    if (!validOrderDate(paymentDate)) return res.status(400).json({ error: 'Payment date must be a valid YYYY-MM-DD date' });
    const totals = getOrderTotals(req.companyId, order.id);
    if (amount <= 0 || amount - totals.amount_due > 0.005) return res.status(400).json({ error: 'Payment must be positive and no greater than the outstanding balance' });
    const cashLedger = ledgerInCompany(req.companyId, Number(req.body?.payment_ledger_id));
    if (!cashLedger || !/cash|bank/i.test(`${cashLedger.name} ${cashLedger.group_name} ${cashLedger.parent_group_name || ''}`))
      return res.status(400).json({ error: 'Choose a Cash-in-Hand or Bank Accounts ledger in this company' });
    if (!db.prepare(`SELECT id FROM voucher_types WHERE company_id = ? AND lower(name) = 'receipt' AND is_active = 1`).get([req.companyId]))
      return res.status(409).json({ error: 'An active Receipt voucher type must exist before recording payment' });
    const customer = ledgerInCompany(req.companyId, order.customer_ledger_id);
    let receipt;
    try {
      receipt = postVoucher(req.companyId, 'Receipt', paymentDate,
        `Payment for ${order.order_number}`, order.order_number,
        [{ ledger_id: cashLedger.id, debit: amount, credit: 0, particulars: order.order_number },
          { ledger_id: customer.id, debit: 0, credit: amount, particulars: order.order_number }]);
      db.transaction(() => {
        db.prepare(`INSERT INTO wholesale_order_payments (company_id, order_id, voucher_id, amount, idempotency_key)
          VALUES (?,?,?,?,?)`).run([req.companyId, order.id, receipt.id, amount, key]);
        const due = money(totals.amount_due - amount);
        const status = due <= 0.005 ? 'paid' : 'partially_paid';
        orderEvent(order, 'payment_recorded', status, `Receipt voucher ${receipt.voucher_number}; amount ${amount.toFixed(2)}`, req.user);
      })();
    } catch (e) { return res.status(409).json({ error: e.message }); }
    res.status(201).json({ ...receipt, amount, order: orderResult(orderById(order.id, req.companyId)) });
  });

  app.post('/api/orders/:id/returns', authMiddleware, requireCompany, (req, res) => {
    const order = orderById(req.params.id, req.companyId);
    if (!order) return res.status(404).json({ error: 'Order not found' });
    if (!order.invoice_voucher_id) return res.status(409).json({ error: 'Returns require an invoiced order' });
    const lineId = Number(req.body?.order_line_id), qty = Number(req.body?.qty);
    const key = String(req.headers['idempotency-key'] || req.body?.idempotency_key || '').trim();
    if (!key || key.length > 160) return res.status(400).json({ error: 'An idempotency key of 1–160 characters is required' });
    const prior = db.prepare(`SELECT r.*, v.voucher_number FROM wholesale_order_returns r JOIN vouchers v ON v.id = r.voucher_id
      WHERE r.company_id = ? AND r.idempotency_key = ?`).get([req.companyId, key]);
    if (prior) {
      if (prior.order_id !== order.id) return res.status(409).json({ error: 'Idempotency key has already been used for a different order' });
      if (prior.order_line_id !== lineId || Math.abs(prior.qty - qty) > 0.000001)
        return res.status(409).json({ error: 'Idempotency key was reused with different return details' });
      return res.json({ return: prior, idempotent_replay: true, order: orderResult(order) });
    }
    const line = db.prepare(`${orderLineSelect} WHERE ol.id = ? AND ol.order_id = ?`).get([lineId, order.id]);
    if (!line || !Number.isFinite(qty) || qty <= 0 || qty - (line.qty_dispatched - line.qty_returned) > 0.000001)
      return res.status(400).json({ error: 'Return quantity must be positive and no greater than the dispatched quantity not already returned' });
    if (!db.prepare(`SELECT id FROM voucher_types WHERE company_id = ? AND lower(name) = 'credit note' AND is_active = 1`).get([req.companyId]))
      return res.status(409).json({ error: 'An active Credit Note voucher type must exist before recording a return' });
    const customer = ledgerInCompany(req.companyId, order.customer_ledger_id);
    const salesId = firstLedger(req.companyId, 'Sales');
    const company = db.prepare('SELECT tax_name FROM companies WHERE id = ?').get([req.companyId]);
    const taxId = line.gst_rate > 0 ? firstLedger(req.companyId, `${company?.tax_name || 'GST'} Output`) : null;
    if (!customer || !salesId || (line.gst_rate > 0 && !taxId)) return res.status(409).json({ error: 'Customer, Sales, and required tax ledgers must exist in this company' });
    const date = String(req.body?.date || new Date().toISOString().slice(0, 10));
    if (!validOrderDate(date)) return res.status(400).json({ error: 'Return date must be a valid YYYY-MM-DD date' });
    if (db.prepare('SELECT id FROM period_locks WHERE company_id = ? AND date(?) BETWEEN date(from_date) AND date(to_date)').get([req.companyId, date]))
      return res.status(409).json({ error: 'This period is locked' });
    const subtotal = money(qty * line.unit_rate), tax = money(subtotal * line.gst_rate / 100), total = money(subtotal + tax);
    const journalNumber = `RTN-${String(order.id).padStart(6, '0')}-${Date.now().toString(36).toUpperCase()}`;
    let creditNote;
    try {
      const entries = [{ ledger_id: salesId, debit: subtotal, credit: 0, particulars: `${order.order_number} return` },
        { ledger_id: customer.id, debit: 0, credit: total, particulars: `${order.order_number} return` }];
      if (tax > 0) entries.push({ ledger_id: taxId, debit: tax, credit: 0, particulars: `${order.order_number} return tax` });
      creditNote = postVoucher(req.companyId, 'Credit Note', date, `Return for ${order.order_number}`, journalNumber, entries);
      db.transaction(() => {
        const journal = db.prepare(`INSERT INTO stock_journal (company_id, journal_number, date, reference, narration, is_cancelled)
          VALUES (?,?,?,?,?,0)`).run([req.companyId, journalNumber, date, creditNote.voucher_number, `Customer return ${order.order_number}`]);
        db.prepare(`INSERT INTO stock_movements
          (stock_journal_id, stock_item_id, is_inward, qty, rate, amount) VALUES (?,?,1,?,?,?)`)
          .run([journal.lastInsertRowid, line.stock_item_id, qty, line.unit_rate, subtotal]);
        db.prepare(`INSERT INTO wholesale_order_returns
          (company_id, order_id, order_line_id, voucher_id, stock_journal_id, qty, subtotal, tax, total, idempotency_key)
          VALUES (?,?,?,?,?,?,?,?,?,?)`).run([req.companyId, order.id, line.id, creditNote.id, journal.lastInsertRowid,
            qty, subtotal, tax, total, key]);
        db.prepare('UPDATE wholesale_order_lines SET qty_returned = qty_returned + ? WHERE id = ?').run([qty, line.id]);
        const refreshed = orderLines(order.id);
        const fullyReturned = refreshed.every(x => x.qty_returned + 0.000001 >= x.qty_dispatched);
        const next = fullyReturned ? 'returned' : 'partially_returned';
        orderEvent(order, 'return_recorded', next,
          `Credit note ${creditNote.voucher_number}; stock journal ${journalNumber}; quantity ${qty}; value ${total.toFixed(2)}`, req.user);
      })();
    } catch (e) { return res.status(409).json({ error: e.message }); }
    res.status(201).json({ ...creditNote, journal_number: journalNumber, qty, subtotal, tax, total,
      order: orderResult(orderById(order.id, req.companyId)) });
  });

  app.post('/api/orders/:id/cancel', authMiddleware, requireCompany, (req, res) => {
    const order = orderById(req.params.id, req.companyId);
    if (!order) return res.status(404).json({ error: 'Order not found' });
    if (!['draft','quoted','confirmed','reserved'].includes(order.status)) return res.status(409).json({ error: 'This order can no longer be cancelled without an accounting reversal' });
    db.transaction(() => {
      db.prepare(`UPDATE stock_reservations SET released_qty = qty - consumed_qty, status = 'closed', closed_at = datetime('now')
        WHERE order_id = ? AND status = 'active'`).run([order.id]);
      db.prepare('UPDATE wholesale_order_lines SET qty_reserved = 0 WHERE order_id = ?').run([order.id]);
      orderEvent(order, 'cancelled', 'cancelled', req.body?.note || 'Order cancelled; outstanding reservations released', req.user);
    })();
    res.json(orderResult(orderById(order.id, req.companyId)));
  });

  // ==================== FIXED ASSET REGISTER ====================
  function depreciationFor(a) {
    const value = Number(a.purchase_value) || 0, salvage = Number(a.salvage_value) || 0;
    if (a.method === 'WDV') {
      const rate = Number(a.rate) || 0;
      const wdv = Math.max(salvage, value * Math.pow(1 - rate / 100, 1));
      return Math.max(0, money(value - wdv));
    }
    const life = Number(a.useful_life_years) || 0;
    return life > 0 ? Math.max(0, money((value - salvage) / life)) : 0;
  }

  app.get('/api/assets', authMiddleware, requireCompany, (req, res) => {
    const rows = db.prepare(`SELECT a.*, g.name AS group_name, l.name AS ledger_name
      FROM fixed_assets a LEFT JOIN account_groups g ON g.id = a.group_id AND g.company_id = a.company_id
      LEFT JOIN ledgers l ON l.id = a.ledger_id AND l.company_id = a.company_id
      WHERE a.company_id = ? ORDER BY a.asset_name`).all([req.companyId]);
    res.json(rows.map(a => ({ ...a, annual_depreciation: depreciationFor(a),
      net_value: money(Math.max(0, (Number(a.purchase_value) || 0) - (Number(a.accumulated_depreciation) || 0))) })));
  });

  app.post('/api/assets', authMiddleware, requireCompany, (req, res) => {
    const b = req.body || {};
    if (!b.asset_name || !b.purchase_date) return res.status(400).json({ error: 'Asset name and purchase date required' });
    if (b.group_id) {
      const groupOwned = db.prepare('SELECT id FROM account_groups WHERE id = ? AND company_id = ?').get([b.group_id, req.companyId]);
      if (!groupOwned) return res.status(400).json({ error: 'Asset group not found in this company' });
    }
    if (b.ledger_id && !ledgerInCompany(req.companyId, b.ledger_id)) return res.status(400).json({ error: 'Asset ledger not found in this company' });
    const info = db.prepare(`INSERT INTO fixed_assets
      (company_id, asset_name, asset_code, group_id, ledger_id, purchase_date, purchase_value,
       salvage_value, useful_life_years, method, rate)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run([req.companyId, b.asset_name, b.asset_code || null, b.group_id || null,
      b.ledger_id || null, b.purchase_date, money(b.purchase_value) || 0, money(b.salvage_value) || 0,
      Number(b.useful_life_years) || 0, b.method || 'SLM', Number(b.rate) || 0]);
    res.status(201).json({ id: info.lastInsertRowid, annual_depreciation: depreciationFor({ ...b, method: b.method || 'SLM' }) });
  });

  app.put('/api/assets/:id', authMiddleware, requireCompany, (req, res) => {
    const b = req.body || {};
    const ownedAsset = db.prepare('SELECT id FROM fixed_assets WHERE id = ? AND company_id = ?').get([req.params.id, req.companyId]);
    if (!ownedAsset) return res.status(404).json({ error: 'Asset not found' });
    if (b.group_id) {
      const groupOwned = db.prepare('SELECT id FROM account_groups WHERE id = ? AND company_id = ?').get([b.group_id, req.companyId]);
      if (!groupOwned) return res.status(400).json({ error: 'Asset group not found in this company' });
    }
    if (b.ledger_id && !ledgerInCompany(req.companyId, b.ledger_id)) return res.status(400).json({ error: 'Asset ledger not found in this company' });
    const result = db.prepare(`UPDATE fixed_assets SET asset_name = COALESCE(?, asset_name),
      asset_code = COALESCE(?, asset_code), group_id = COALESCE(?, group_id), ledger_id = COALESCE(?, ledger_id),
      purchase_date = COALESCE(?, purchase_date), purchase_value = COALESCE(?, purchase_value),
      salvage_value = COALESCE(?, salvage_value), useful_life_years = COALESCE(?, useful_life_years),
      method = COALESCE(?, method), rate = COALESCE(?, rate), disposed_on = COALESCE(?, disposed_on),
      disposal_value = COALESCE(?, disposal_value) WHERE id = ? AND company_id = ?`)
      .run([b.asset_name || null, b.asset_code || null, b.group_id || null, b.ledger_id || null,
        b.purchase_date || null, b.purchase_value == null ? null : money(b.purchase_value),
        b.salvage_value == null ? null : money(b.salvage_value), b.useful_life_years == null ? null : Number(b.useful_life_years),
        b.method || null, b.rate == null ? null : Number(b.rate), b.disposed_on || null,
        b.disposal_value == null ? null : money(b.disposal_value), req.params.id, req.companyId]);
    if (!result.changes) return res.status(404).json({ error: 'Asset not found' });
    res.json({ ok: true });
  });

  app.delete('/api/assets/:id', authMiddleware, requireCompany, (req, res) => {
    db.prepare('DELETE FROM depreciation_log WHERE asset_id = ? AND company_id = ?').run([req.params.id, req.companyId]);
    db.prepare('DELETE FROM fixed_assets WHERE id = ? AND company_id = ?').run([req.params.id, req.companyId]);
    res.json({ ok: true });
  });

  app.post('/api/assets/:id/depreciate', authMiddleware, requireCompany, (req, res) => {
    const a = db.prepare('SELECT * FROM fixed_assets WHERE id = ? AND company_id = ?').get([req.params.id, req.companyId]);
    if (!a) return res.status(404).json({ error: 'Asset not found' });
    if (a.disposed_on) return res.status(400).json({ error: 'Asset is disposed' });
    const period = String(req.body?.period || new Date().toISOString().slice(0, 7));
    const date = String(req.body?.date || (period + '-01'));
    if (db.prepare('SELECT id FROM depreciation_log WHERE asset_id = ? AND period = ? AND company_id = ?').get([a.id, period, req.companyId])) {
      return res.status(409).json({ error: 'Depreciation for this period is already posted' });
    }
    const amount = depreciationFor(a);
    if (amount <= 0) return res.status(400).json({ error: 'Depreciation cannot be computed — check life/rate' });
    let voucher = null;
    try {
      const expLedger = a.ledger_id || firstLedger(req.companyId, 'Depreciation');
      if (a.ledger_id && !ledgerInCompany(req.companyId, a.ledger_id)) throw new Error('Asset depreciation ledger is not in this company');
      if (!expLedger) throw new Error('Choose a depreciation expense ledger before posting depreciation');
      const assetLedger = firstLedger(req.companyId, a.asset_name) || firstLedger(req.companyId, 'Fixed Assets');
      if (!assetLedger) throw new Error('Choose or create a Fixed Assets ledger before posting depreciation');
      voucher = postVoucher(req.companyId, 'Journal', date,
        `Depreciation on ${a.asset_name} for ${period}`, `DEP-${a.id}-${period}`,
        [{ ledger_id: expLedger, debit: amount, particulars: 'Depreciation expense' },
         { ledger_id: assetLedger, credit: amount, particulars: 'Provision for depreciation' }]);
    } catch (e) { return res.status(400).json({ error: e.message }); }
    db.transaction(() => {
      db.prepare('INSERT INTO depreciation_log (company_id, asset_id, period, amount, posted_voucher_id) VALUES (?,?,?,?,?)')
        .run([req.companyId, a.id, period, amount, voucher ? voucher.id : null]);
      db.prepare('UPDATE fixed_assets SET accumulated_depreciation = accumulated_depreciation + ? WHERE id = ? AND company_id = ?').run([amount, a.id, req.companyId]);
    })();
    res.json({ ok: true, amount, voucher });
  });

  app.get('/api/reports/assets', authMiddleware, requireCompany, (req, res) => {
    const rows = db.prepare('SELECT * FROM fixed_assets WHERE company_id = ? ORDER BY asset_name').all([req.companyId]);
    const totalCost = rows.reduce((s, a) => s + (Number(a.purchase_value) || 0), 0);
    const totalDep = rows.reduce((s, a) => s + (Number(a.accumulated_depreciation) || 0), 0);
    res.json({ assets: rows, total_cost: money(totalCost), total_depreciation: money(totalDep), net_block: money(totalCost - totalDep) });
  });

  // ==================== EMPLOYEES / PAYROLL ====================
  app.get('/api/employees', authMiddleware, requireCompany, (req, res) => {
    res.json(db.prepare('SELECT * FROM employees WHERE company_id = ? ORDER BY name').all([req.companyId]));
  });
  app.post('/api/employees', authMiddleware, requireCompany, (req, res) => {
    const b = req.body || {};
    if (!b.name) return res.status(400).json({ error: 'Employee name required' });
    const info = db.prepare(`INSERT INTO employees (company_id, name, code, department, designation,
      monthly_salary, bank_account, tax_id, uan, pf_number, esi_number, pt_number,
      pf_rate, esi_rate, pt_state) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run([req.companyId, b.name, b.code || null, b.department || null, b.designation || null,
        money(b.monthly_salary) || 0, b.bank_account || null, b.tax_id || null,
        b.uan || null, b.pf_number || null, b.esi_number || null, b.pt_number || null,
        b.pf_rate ?? 12, b.esi_rate ?? 1.75, b.pt_state || null]);
    res.status(201).json({ id: info.lastInsertRowid });
  });
  app.put('/api/employees/:id', authMiddleware, requireCompany, (req, res) => {
    const b = req.body || {};
    const result = db.prepare(`UPDATE employees SET name = COALESCE(?, name), code = COALESCE(?, code),
      department = COALESCE(?, department), designation = COALESCE(?, designation),
      monthly_salary = COALESCE(?, monthly_salary), bank_account = COALESCE(?, bank_account),
      tax_id = COALESCE(?, tax_id), uan = COALESCE(?, uan), pf_number = COALESCE(?, pf_number),
      esi_number = COALESCE(?, esi_number), pt_number = COALESCE(?, pt_number),
      pf_rate = COALESCE(?, pf_rate), esi_rate = COALESCE(?, esi_rate), pt_state = COALESCE(?, pt_state),
      is_active = COALESCE(?, is_active) WHERE id = ? AND company_id = ?`)
      .run([b.name || null, b.code || null, b.department || null, b.designation || null,
        b.monthly_salary == null ? null : money(b.monthly_salary), b.bank_account || null,
        b.tax_id || null, b.uan || null, b.pf_number || null, b.esi_number || null,
        b.pt_number || null, b.pf_rate, b.esi_rate, b.pt_state || null,
        b.is_active == null ? null : b.is_active ? 1 : 0, req.params.id, req.companyId]);
    if (!result.changes) return res.status(404).json({ error: 'Employee not found' });
    res.json({ ok: true });
  });
  app.delete('/api/employees/:id', authMiddleware, requireCompany, (req, res) => {
    db.prepare('DELETE FROM employees WHERE id = ? AND company_id = ?').run([req.params.id, req.companyId]);
    res.json({ ok: true });
  });

  app.post('/api/payroll/run', authMiddleware, requireCompany, (req, res) => {
    const b = req.body || {};
    const period = String(b.period || new Date().toISOString().slice(0, 7));
    const pfRate = Number(b.pf_rate ?? 12), esiRate = Number(b.esi_rate ?? 1.75), taxRate = Number(b.tax_rate ?? 0);
    const allowRate = Number(b.allowance_rate ?? 0);
    const employees = db.prepare('SELECT * FROM employees WHERE company_id = ? AND is_active = 1').all([req.companyId]);
    if (!employees.length) return res.status(400).json({ error: 'No active employees' });
    const existing = db.prepare('SELECT COUNT(*) AS c FROM payroll_runs WHERE company_id = ? AND period = ?').get([req.companyId, period]).c;
    if (existing) return res.status(409).json({ error: 'Payroll for this period already exists' });
    let created = 0;
    db.transaction(() => {
      for (const e of employees) {
        const gross = money((Number(e.monthly_salary) || 0) * (1 + allowRate / 100));
        const basic = money(gross - (Number(e.monthly_salary) || 0) * allowRate / 100);
        const allowances = money(gross - basic);
        const pf = money(gross * pfRate / 100), esi = money(gross * esiRate / 100), tax = money(gross * taxRate / 100);
        const deductions = money(pf + esi + tax), net = money(gross - deductions);
        db.prepare(`INSERT INTO payroll_runs (company_id, period, employee_id, basic, allowances, gross,
          pf, esi, tax, deductions, net) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
          .run([req.companyId, period, e.id, basic, allowances, gross, pf, esi, tax, deductions, net]);
        created++;
      }
    })();
    res.status(201).json({ created, period });
  });

  app.get('/api/payroll', authMiddleware, requireCompany, (req, res) => {
    const period = req.query.period;
    const sql = `SELECT p.*, e.name AS employee_name, e.code AS employee_code FROM payroll_runs p
      LEFT JOIN employees e ON e.id = p.employee_id WHERE p.company_id = ? ${period ? 'AND p.period = ?' : ''}
      ORDER BY p.period DESC, e.name`;
    res.json(db.prepare(sql).all(period ? [req.companyId, period] : [req.companyId]));
  });

  app.post('/api/payroll/:id/post', authMiddleware, requireCompany, (req, res) => {
    const p = db.prepare('SELECT * FROM payroll_runs WHERE id = ? AND company_id = ?').get([req.params.id, req.companyId]);
    if (!p) return res.status(404).json({ error: 'Payroll record not found' });
    if (p.posted_voucher_id) return res.status(409).json({ error: 'Already posted' });
    const salaryLedger = firstLedger(req.companyId, 'Salaries') || firstLedger(req.companyId, 'Payroll');
    const bankLedger = firstLedger(req.companyId, 'Bank') || firstLedger(req.companyId, 'Cash');
    if (!salaryLedger || !bankLedger) return res.status(400).json({ error: 'Set up Salary expense and Bank/Cash ledgers first' });
    const entries = [{ ledger_id: salaryLedger, debit: p.gross, particulars: 'Salary expense' },
      { ledger_id: bankLedger, credit: p.net, particulars: 'Net pay' }];
    const payableTotal = money((p.pf || 0) + (p.esi || 0) + (p.tax || 0));
    if (payableTotal > 0) {
      const statutory = firstLedger(req.companyId, 'Duties & Taxes') || firstLedger(req.companyId, 'Provisions');
      if (statutory) entries.push({ ledger_id: statutory, credit: payableTotal, particulars: 'Statutory dues' });
    }
    let voucher;
    try { voucher = postVoucher(req.companyId, 'Payment', p.period + '-01', 'Salary posting ' + p.period, 'PAYROLL-' + p.id, entries); }
    catch (e) { return res.status(400).json({ error: e.message }); }
    db.prepare('UPDATE payroll_runs SET posted_voucher_id = ? WHERE id = ?').run([voucher.id, p.id]);
    res.json({ ok: true, voucher });
  });

  app.get('/api/payroll/:id/slip', authMiddleware, requireCompany, (req, res) => {
    const p = db.prepare(`SELECT p.*, e.name AS employee_name, e.code AS employee_code, c.name AS company_name
      FROM payroll_runs p LEFT JOIN employees e ON e.id = p.employee_id
      LEFT JOIN companies c ON c.id = p.company_id WHERE p.id = ? AND p.company_id = ?`)
      .get([req.params.id, req.companyId]);
    if (!p) return res.status(404).json({ error: 'Payslip not found' });
    res.json(p);
  });

  // ---------- Payroll Compliance: PF/ESI/PT Summary ----------
  app.get('/api/payroll/compliance/:period', authMiddleware, requireCompany, (req, res) => {
    const period = req.params.period;
    const cid = req.companyId;
    
    const runs = db.prepare(`SELECT p.*, e.name, e.code, e.uan, e.pf_number, e.esi_number, e.pt_number, e.pf_rate, e.esi_rate, e.pt_state
      FROM payroll_runs p JOIN employees e ON e.id = p.employee_id
      WHERE p.company_id = ? AND p.period = ?`).all([cid, period]);
    
    if (!runs.length) return res.status(404).json({ error: 'No payroll for this period' });
    
    const totalGross = money(runs.reduce((s, r) => s + r.gross, 0));
    const totalPF = money(runs.reduce((s, r) => s + r.pf, 0));
    const totalESI = money(runs.reduce((s, r) => s + r.esi, 0));
    const totalTax = money(runs.reduce((s, r) => s + r.tax, 0));
    const totalPT = money(runs.reduce((s, r) => s + (r.pt || 0), 0));
    const totalNet = money(runs.reduce((s, r) => s + r.net, 0));
    
    // PF: Employee 12% + Employer 12% (if basic > 15000, capped)
    const pfEmployee = totalPF;
    const pfEmployer = money(runs.reduce((s, r) => {
      const basic = r.basic || 0;
      const pfCap = 15000;
      return s + Math.min(basic, pfCap) * (r.pf_rate || 12) / 100;
    }, 0));
    
    // ESI: Employee 0.75% + Employer 3.25% (if gross <= 21000)
    const esiEmployee = totalESI;
    const esiEmployer = money(runs.reduce((s, r) => {
      if ((r.gross || 0) <= 21000) return s + r.gross * 3.25 / 100;
      return s;
    }, 0));
    
    // PT varies by state
    const ptByState = {};
    for (const r of runs) {
      const state = r.pt_state || 'DEFAULT';
      if (!ptByState[state]) ptByState[state] = { count: 0, total: 0 };
      ptByState[state].count++;
      ptByState[state].total += r.pt || 0;
    }
    
    res.json({
      period,
      employee_count: runs.length,
      total_gross: totalGross,
      total_pf: totalPF,
      total_esi: totalESI,
      total_tax: totalTax,
      total_pt: totalPT,
      total_net: totalNet,
      pf: { employee: pfEmployee, employer: pfEmployer, total: money(pfEmployee + pfEmployer) },
      esi: { employee: esiEmployee, employer: esiEmployer, total: money(esiEmployee + esiEmployer) },
      pt: { by_state: Object.entries(ptByState).map(([state, v]) => ({ state, ...v, total: money(v.total) })) },
      employees: runs.map(r => ({
        name: r.name, code: r.code, uan: r.uan, pf_number: r.pf_number, esi_number: r.esi_number, pt_number: r.pt_number,
        gross: r.gross, basic: r.basic, pf: r.pf, esi: r.esi, tax: r.tax, pt: r.pt || 0, net: r.net
      }))
    });
  });
  
  // Generate PF/ESI/PT challan data for filing
  app.get('/api/payroll/challan/:period', authMiddleware, requireCompany, (req, res) => {
    const period = req.params.period;
    const cid = req.companyId;
    const company = db.prepare('SELECT name, address, gst_no, pan FROM companies WHERE id = ?').get([cid]);
    
    const compliance = db.prepare(`SELECT * FROM payroll_runs WHERE company_id = ? AND period = ?`).all([cid, period]);
    if (!compliance.length) return res.status(404).json({ error: 'No payroll for this period' });
    
    const totalGross = money(compliance.reduce((s, r) => s + r.gross, 0));
    const totalPF = money(compliance.reduce((s, r) => s + r.pf, 0));
    const totalESI = money(compliance.reduce((s, r) => s + r.esi, 0));
    const totalPT = money(compliance.reduce((s, r) => s + (r.pt || 0), 0));
    
    // PF challan (ECR format)
    const pfEmployee = totalPF;
    const pfEmployer = money(compliance.reduce((s, r) => {
      const basic = r.basic || 0;
      return s + Math.min(basic, 15000) * (r.pf_rate || 12) / 100;
    }, 0));
    
    // ESI challan
    const esiEmployee = totalESI;
    const esiEmployer = money(compliance.reduce((s, r) => {
      if (r.gross <= 21000) return s + r.gross * 3.25 / 100;
      return s;
    }, 0));
    
    res.json({
      period,
      company: company ? company.name : '',
      company_gst: company ? company.gst_no : '',
      company_pan: company ? company.pan : '',
      pf: {
        employee_contribution: pfEmployee,
        employer_contribution: pfEmployer,
        total: money(pfEmployee + pfEmployer),
        admin_charges: money(pfEmployer * 0.005), // 0.5% admin
        inspection_charges: money(pfEmployer * 0.0001), // 0.01% inspection
      },
      esi: {
        employee_contribution: esiEmployee,
        employer_contribution: esiEmployer,
        total: money(esiEmployee + esiEmployer),
      },
      pt: {
        total: totalPT,
        // State-wise breakdown would be shown
      },
      due_dates: {
        pf: '15th of following month',
        esi: '15th of following month',
        pt: 'Varies by state (typically 15th/20th/last day of following month)'
      }
    });
  });

  // ==================== LOANS / EMI ====================
  app.get('/api/loans', authMiddleware, requireCompany, (req, res) => {
    res.json(db.prepare('SELECT * FROM loans WHERE company_id = ? ORDER BY start_date DESC').all([req.companyId]));
  });
  app.post('/api/loans', authMiddleware, requireCompany, (req, res) => {
    const b = req.body || {};
    const principal = money(b.principal) || 0, rate = Number(b.rate) || 0, months = Math.max(1, Number(b.months) || 0);
    const start = String(b.start_date || new Date().toISOString().slice(0, 10));
    if (principal <= 0) return res.status(400).json({ error: 'Principal required' });
    const r = rate / 12 / 100;
    const emi = money(r === 0 ? principal / months : principal * r * Math.pow(1 + r, months) / (Math.pow(1 + r, months) - 1));
    const id = db.transaction(() => {
      const info = db.prepare(`INSERT INTO loans (company_id, loan_name, lender, principal, rate, months, start_date, emi)
        VALUES (?,?,?,?,?,?,?,?)`).run([req.companyId, b.loan_name || 'Loan', b.lender || null, principal, rate, months, start, emi]);
      const loanId = info.lastInsertRowid;
      let opening = principal;
      for (let i = 1; i <= months; i++) {
        const interest = money(opening * r);
        const principalPart = money(emi - interest);
        const closing = money(Math.max(0, opening - principalPart));
        const due = new Date(start + 'T00:00:00'); due.setMonth(due.getMonth() + i - 1);
        const dueDate = `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, '0')}-${String(due.getDate()).padStart(2, '0')}`;
        db.prepare(`INSERT INTO loan_schedule (loan_id, installment, due_date, opening,
          principal_component, interest_component, emi, closing) VALUES (?,?,?,?,?,?,?,?)`)
          .run([loanId, i, dueDate, opening, principalPart, interest, emi, closing]);
        opening = closing;
      }
      return loanId;
    })();
    res.status(201).json({ id, emi });
  });
  app.get('/api/loans/:id/schedule', authMiddleware, requireCompany, (req, res) => {
    const loan = db.prepare('SELECT * FROM loans WHERE id = ? AND company_id = ?').get([req.params.id, req.companyId]);
    if (!loan) return res.status(404).json({ error: 'Loan not found' });
    res.json({ loan, schedule: db.prepare('SELECT * FROM loan_schedule WHERE loan_id = ? ORDER BY installment').all([loan.id]) });
  });
  app.post('/api/loans/:id/pay', authMiddleware, requireCompany, (req, res) => {
    const loan = db.prepare('SELECT * FROM loans WHERE id = ? AND company_id = ?').get([req.params.id, req.companyId]);
    if (!loan) return res.status(404).json({ error: 'Loan not found' });
    const row = db.prepare('SELECT * FROM loan_schedule WHERE loan_id = ? AND paid = 0 ORDER BY installment LIMIT 1').get([loan.id]);
    if (!row) return res.status(400).json({ error: 'Loan already fully paid' });
    const interestLedger = firstLedger(req.companyId, 'Interest') || firstLedger(req.companyId, 'Indirect Expenses');
    const loanLedger = firstLedger(req.companyId, 'Loan') || firstLedger(req.companyId, 'Secured Loans');
    const bankLedger = firstLedger(req.companyId, 'Bank') || firstLedger(req.companyId, 'Cash');
    let voucher = null;
    if (interestLedger && loanLedger && bankLedger) {
      try {
        voucher = postVoucher(req.companyId, 'Payment', row.due_date, `EMI ${loan.loan_name} #${row.installment}`,
          `EMI-${loan.id}-${row.installment}`, [
            { ledger_id: interestLedger, debit: row.interest_component, particulars: 'Interest' },
            { ledger_id: loanLedger, debit: row.principal_component, particulars: 'Principal repayment' },
            { ledger_id: bankLedger, credit: row.emi, particulars: 'EMI paid' },
          ]);
      } catch (e) { return res.status(400).json({ error: e.message }); }
    }
    db.prepare('UPDATE loan_schedule SET paid = 1 WHERE id = ?').run([row.id]);
    res.json({ ok: true, voucher, installment: row.installment });
  });
  app.delete('/api/loans/:id', authMiddleware, requireCompany, (req, res) => {
    const id = req.params.id;
    const companyId = req.companyId;
    // Only touch rows after verifying the loan belongs to THIS company.
    const own = db.prepare('SELECT id FROM loans WHERE id = ? AND company_id = ?').get([id, companyId]);
    if (!own) return res.status(404).json({ error: 'Loan not found' });
    db.transaction(() => {
      db.prepare(`DELETE FROM loan_schedule WHERE loan_id = ?
        AND EXISTS (SELECT 1 FROM loans WHERE loans.id = loan_schedule.loan_id AND loans.company_id = ?)`).run([id, companyId]);
      db.prepare('DELETE FROM loans WHERE id = ? AND company_id = ?').run([id, companyId]);
    })();
    res.json({ ok: true });
  });

  // ==================== CHEQUE / PDC REGISTER ====================
  app.get('/api/cheques', authMiddleware, requireCompany, (req, res) => {
    res.json(db.prepare('SELECT * FROM cheques WHERE company_id = ? ORDER BY cheque_date DESC').all([req.companyId]));
  });
  app.post('/api/cheques', authMiddleware, requireCompany, (req, res) => {
    const b = req.body || {};
    if (!b.cheque_no || !b.cheque_date) return res.status(400).json({ error: 'Cheque number and date required' });
    const info = db.prepare(`INSERT INTO cheques (company_id, cheque_no, party, amount, cheque_date,
      deposit_date, direction, status, note) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run([req.companyId, b.cheque_no, b.party || null, money(b.amount) || 0, b.cheque_date,
        b.deposit_date || null, b.direction || 'issued', b.status || 'pending', b.note || null]);
    res.status(201).json({ id: info.lastInsertRowid });
  });
  app.put('/api/cheques/:id', authMiddleware, requireCompany, (req, res) => {
    const b = req.body || {};
    const result = db.prepare(`UPDATE cheques SET status = COALESCE(?, status), deposit_date = COALESCE(?, deposit_date),
      party = COALESCE(?, party), note = COALESCE(?, note) WHERE id = ? AND company_id = ?`)
      .run([b.status || null, b.deposit_date || null, b.party || null, b.note || null, req.params.id, req.companyId]);
    if (!result.changes) return res.status(404).json({ error: 'Cheque not found' });
    res.json({ ok: true });
  });
  app.delete('/api/cheques/:id', authMiddleware, requireCompany, (req, res) => {
    db.prepare('DELETE FROM cheques WHERE id = ? AND company_id = ?').run([req.params.id, req.companyId]);
    res.json({ ok: true });
  });

  // ==================== PARTY STATEMENT ====================
  app.get('/api/reports/party-statement', authMiddleware, requireCompany, (req, res) => {
    const { ledger_id, from, to } = req.query;
    if (!ledger_id || !from || !to) return res.status(400).json({ error: 'ledger_id, from and to required' });
    const ledger = db.prepare('SELECT l.*, g.name AS group_name FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE l.id = ? AND l.company_id = ?')
      .get([ledger_id, req.companyId]);
    if (!ledger) return res.status(404).json({ error: 'Ledger not found' });
    const openingRow = db.prepare(`SELECT COALESCE(SUM(ve.debit_amount - ve.credit_amount),0) AS net
      FROM voucher_entries ve JOIN vouchers v ON v.id = ve.voucher_id AND v.date < ? AND v.is_cancelled = 0
      WHERE ve.ledger_id = ?`).get([from, ledger_id]);
    const opening = money(((ledger.opening_type || 'Dr') === 'Cr' ? -1 : 1) * (ledger.opening_balance || 0) + (openingRow.net || 0));
    const txns = db.prepare(`SELECT v.date, v.voucher_number, vt.name AS voucher_type, ve.particulars,
      ve.debit_amount, ve.credit_amount FROM voucher_entries ve
      JOIN vouchers v ON v.id = ve.voucher_id AND v.date BETWEEN ? AND ? AND v.is_cancelled = 0
      JOIN voucher_types vt ON vt.id = v.voucher_type_id WHERE ve.ledger_id = ? ORDER BY v.date, v.id`)
      .all([from, to, ledger_id]);
    let running = opening;
    const rows = txns.map(t => { running = money(running + t.debit_amount - t.credit_amount); return { ...t, balance: running }; });
    res.json({ ledger, from, to, opening: money(opening), closing: money(running), rows });
  });

  // ==================== VOUCHER CSV IMPORT ====================
  // ==================== FISCAL YEAR CARRY FORWARD ====================
  app.get('/api/fiscal/preview', authMiddleware, requireCompany, (req, res) => {
    const c = db.prepare('SELECT * FROM companies WHERE id = ?').get([req.companyId]);
    if (!c) return res.status(404).json({ error: 'Company not found' });
    const start = c.financial_year_from || c.books_beginning_from;
    const d = start ? new Date(start + 'T00:00:00') : new Date();
    const nextStart = new Date(d.getFullYear() + 1, d.getMonth(), d.getDate());
    const nextEnd = new Date(d.getFullYear() + 2, d.getMonth(), d.getDate() - 1);
    const fmt = x => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
    const rows = db.prepare(`SELECT l.id, l.name, l.opening_balance, l.opening_type,
      COALESCE((SELECT SUM(ve.debit_amount - ve.credit_amount) FROM voucher_entries ve
        JOIN vouchers v ON v.id = ve.voucher_id AND v.is_cancelled = 0 WHERE ve.ledger_id = l.id),0) AS movement
      FROM ledgers l WHERE l.company_id = ? ORDER BY l.name`).all([req.companyId]);
    res.json({ company: c, next_start: fmt(nextStart), next_end: fmt(nextEnd),
      suggested_name: `${c.name} ${nextStart.getFullYear()}-${String(nextStart.getFullYear() + 1).slice(-2)}`,
      ledgers: rows.map(r => ({ ...r, closing: money(((r.opening_type === 'Cr' ? -1 : 1) * (r.opening_balance || 0)) + r.movement) })) });
  });

  app.post('/api/fiscal/carry-forward', authMiddleware, requireCompany, (req, res) => {
    const c = db.prepare('SELECT * FROM companies WHERE id = ?').get([req.companyId]);
    if (!c) return res.status(404).json({ error: 'Company not found' });
    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ error: 'New company name required' });
    if (db.prepare('SELECT id FROM companies WHERE lower(name) = lower(?)').get([name])) {
      return res.status(409).json({ error: 'A company with that name already exists' });
    }
    const start = c.financial_year_from || c.books_beginning_from;
    const d = start ? new Date(start + 'T00:00:00') : new Date();
    const fmt = x => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
    const nextStart = fmt(new Date(d.getFullYear() + 1, d.getMonth(), d.getDate()));
    const nextEnd = fmt(new Date(d.getFullYear() + 2, d.getMonth(), d.getDate() - 1));

    const newId = db.transaction(() => {
      const info = db.prepare(`INSERT INTO companies (name, books_beginning_from, financial_year_from,
        currency_symbol, currency_name, country_code, tax_name, tax_rate, tax_field1, tax_field2,
        accounting_standard, notation, gst_no, pan, address, phone, email)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run([name, nextStart, nextStart, c.currency_symbol,
        c.currency_name, c.country_code, c.tax_name, c.tax_rate, c.tax_field1, c.tax_field2,
        c.accounting_standard, c.notation, c.gst_no, c.pan, c.address, c.phone, c.email]);
      const cid = info.lastInsertRowid;

      // Copy structural masters, keeping id maps for parent/group references.
      const groupMap = {}, unitMap = {}, stockGroupMap = {}, godownMap = {};
      for (const g of db.prepare('SELECT * FROM account_groups WHERE company_id = ? ORDER BY parent_id NULLS FIRST').all([req.companyId])) {
        const i = db.prepare('INSERT INTO account_groups (company_id, parent_id, name, nature, is_primary, is_addable) VALUES (?,?,?,?,?,?)')
          .run([cid, g.parent_id ? (groupMap[g.parent_id] || null) : null, g.name, g.nature, g.is_primary, g.is_addable]);
        groupMap[g.id] = i.lastInsertRowid;
      }
      for (const u of db.prepare('SELECT * FROM units WHERE company_id = ?').all([req.companyId])) {
        const i = db.prepare('INSERT INTO units (company_id, name, symbol, decimal_places) VALUES (?,?,?,?)')
          .run([cid, u.name, u.symbol, u.decimal_places]); unitMap[u.id] = i.lastInsertRowid;
      }
      for (const sg of db.prepare('SELECT * FROM stock_groups WHERE company_id = ?').all([req.companyId])) {
        const i = db.prepare('INSERT INTO stock_groups (company_id, parent_id, name) VALUES (?,?,?)')
          .run([cid, sg.parent_id ? (stockGroupMap[sg.parent_id] || null) : null, sg.name]);
        stockGroupMap[sg.id] = i.lastInsertRowid;
      }
      for (const gd of db.prepare('SELECT * FROM godowns WHERE company_id = ?').all([req.companyId])) {
        const i = db.prepare('INSERT INTO godowns (company_id, name, address) VALUES (?,?,?)').run([cid, gd.name, gd.address]);
        godownMap[gd.id] = i.lastInsertRowid;
      }
      // Copy cost-center hierarchy with ID remapping. Parents are inserted first;
      // source-company IDs must never leak into the new company.
      const costCenterMap = {};
      const pendingCostCenters = db.prepare('SELECT * FROM cost_centers WHERE company_id = ?').all([req.companyId]);
      while (pendingCostCenters.length) {
        let progressed = false;
        for (let i = 0; i < pendingCostCenters.length; i++) {
          const cc = pendingCostCenters[i];
          const sourceParentId = cc.parent_id || null;
          if (sourceParentId && !costCenterMap[sourceParentId]) continue;
          const inserted = db.prepare('INSERT INTO cost_centers (company_id, name, parent_id) VALUES (?,?,?)')
            .run([cid, cc.name, sourceParentId ? costCenterMap[sourceParentId] : null]);
          costCenterMap[cc.id] = inserted.lastInsertRowid;
          pendingCostCenters.splice(i, 1); i--; progressed = true;
        }
        if (!progressed) throw new Error('Invalid cost-center hierarchy in source company');
      }
      for (const cat of db.prepare('SELECT * FROM cost_categories WHERE company_id = ?').all([req.companyId])) {
        db.prepare('INSERT INTO cost_categories (company_id, name) VALUES (?,?)').run([cid, cat.name]);
      }
      for (const vt of db.prepare('SELECT * FROM voucher_types WHERE company_id = ?').all([req.companyId])) {
        db.prepare(`INSERT INTO voucher_types (company_id, name, alias, prefix, next_number, affects_stock, is_invoice, is_active)
          VALUES (?,?,?,?,?,?,?,?)`).run([cid, vt.name, vt.alias, vt.prefix, 1, vt.affects_stock, vt.is_invoice, vt.is_active]);
      }

      // Carry forward ledger closing balances as next year's openings.
      const ledgers = db.prepare(`SELECT l.*, COALESCE((SELECT SUM(ve.debit_amount - ve.credit_amount)
        FROM voucher_entries ve JOIN vouchers v ON v.id = ve.voucher_id AND v.is_cancelled = 0
        WHERE ve.ledger_id = l.id),0) AS movement FROM ledgers l WHERE l.company_id = ?`).all([req.companyId]);
      for (const l of ledgers) {
        const closing = money(((l.opening_type === 'Cr' ? -1 : 1) * (l.opening_balance || 0)) + l.movement);
        db.prepare(`INSERT INTO ledgers (company_id, group_id, name, opening_balance, opening_type,
          address, gstin, pan, mobile, email, opened_on) VALUES (?,?,?,?,?,?,?,?,?,?,date('now'))`)
          .run([cid, groupMap[l.group_id] || null, l.name, Math.abs(closing), closing < 0 ? 'Cr' : 'Dr',
            l.address, l.gstin, l.pan, l.mobile, l.email]);
      }

      // Carry stock opening quantities at current valuation.
      for (const si of db.prepare('SELECT * FROM stock_items WHERE company_id = ?').all([req.companyId])) {
        const mv = db.prepare(`SELECT COALESCE(SUM(CASE WHEN sm.is_inward = 1 THEN sm.qty ELSE -sm.qty END),0) AS qty
          FROM stock_movements sm JOIN stock_journal sj ON sj.id = sm.stock_journal_id
          WHERE sm.stock_item_id = ? AND sj.is_cancelled = 0`).get([si.id]).qty || 0;
        db.prepare(`INSERT INTO stock_items (company_id, stock_group_id, unit_id, name, opening_quantity,
          opening_rate, opening_value, is_batch_wise, reorder_level) VALUES (?,?,?,?,?,?,?,?,?)`)
          .run([cid, stockGroupMap[si.stock_group_id] || null, unitMap[si.unit_id] || null, si.name,
            money((si.opening_quantity || 0) + mv), si.opening_rate, si.opening_value, si.is_batch_wise, si.reorder_level]);
      }
      return cid;
    })();
    res.status(201).json({ id: newId, name, books_beginning_from: nextStart, financial_year_from: nextStart, financial_year_to: nextEnd });
  });

  // ==================== INTER-GODOWN STOCK TRANSFER ====================
  app.get('/api/stock/transfers', authMiddleware, requireCompany, (req, res) => {
    const rows = db.prepare('SELECT * FROM stock_journal WHERE company_id = ? ORDER BY date DESC').all([req.companyId]);
    res.json(rows.map(j => ({ ...j, lines: db.prepare('SELECT * FROM stock_movements WHERE stock_journal_id = ?').all([j.id]) })));
  });

  app.post('/api/stock/transfers', authMiddleware, requireCompany, (req, res) => {
    const b = req.body || {};
    const from = b.from_godown, to = b.to_godown, date = String(b.date || new Date().toISOString().slice(0, 10));
    if (!validOrderDate(date)) return res.status(400).json({ error: 'Transfer date must be a valid YYYY-MM-DD date' });
    const items = Array.isArray(b.items) ? b.items.filter(x => x && x.stock_item_id && Number(x.qty) > 0) : [];
    if (!from || !to || Number(from) === Number(to)) return res.status(400).json({ error: 'Choose two different godowns' });
    if (!items.length) return res.status(400).json({ error: 'At least one item with quantity required' });
    const locked = db.prepare('SELECT id FROM period_locks WHERE company_id = ? AND date(?) BETWEEN date(from_date) AND date(to_date)').get([req.companyId, date]);
    if (locked) return res.status(400).json({ error: 'This period is locked' });

    // Godowns and stock items are globally keyed IDs; explicitly prove they
    // belong to the active company before creating either stock leg.
    const godownOwned = (id) => db.prepare('SELECT id FROM godowns WHERE id = ? AND company_id = ?').get([id, req.companyId]);
    if (!godownOwned(from) || !godownOwned(to)) return res.status(400).json({ error: 'Godown not found in this company' });
    for (const item of items) {
      const itemOwned = db.prepare('SELECT id FROM stock_items WHERE id = ? AND company_id = ?').get([item.stock_item_id, req.companyId]);
      if (!itemOwned) return res.status(400).json({ error: 'Stock item not found in this company' });
    }

    const number = 'TRF-' + Date.now().toString(36).toUpperCase();
    const id = db.transaction(() => {
      const j = db.prepare(`INSERT INTO stock_journal (company_id, journal_number, date, reference, narration, is_cancelled)
        VALUES (?,?,?,?,?,0)`).run([req.companyId, number, date, b.reference || null, b.narration || null]);
      const jid = j.lastInsertRowid;
      for (const item of items) {
        const rate = money(item.rate) || 0, qty = money(item.qty), amount = money(qty * rate);
        db.prepare(`INSERT INTO stock_movements (stock_journal_id, stock_item_id, godown_id, is_inward, qty, rate, amount)
          VALUES (?,?,?,?,?,?,?)`).run([jid, item.stock_item_id, from, 0, qty, rate, amount]);
        db.prepare(`INSERT INTO stock_movements (stock_journal_id, stock_item_id, godown_id, is_inward, qty, rate, amount)
          VALUES (?,?,?,?,?,?,?)`).run([jid, item.stock_item_id, to, 1, qty, rate, amount]);
      }
      return jid;
    })();
    res.status(201).json({ id, journal_number: number, lines: items.length * 2 });
  });

  app.post('/api/vouchers/import', authMiddleware, requireCompany, (req, res) => {
    const csv = String(req.body?.csv || '');
    if (!csv.trim()) return res.status(400).json({ error: 'CSV required' });
    const lines = csv.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const groups = new Map(); const errors = [];
    lines.forEach((line, i) => {
      const p = line.split(',').map(x => x.trim().replace(/^"|"$/g, ''));
      if (/^(date|voucher)/i.test(p[0])) return;
      const [date, type, ledgerName, debit, credit, narration] = p;
      if (!date || !ledgerName) { errors.push(`Line ${i + 1}: date and ledger required`); return; }
      const key = `${date}|${type || 'Journal'}|${narration || ''}`;
      if (!groups.has(key)) groups.set(key, { date, type: type || 'Journal', narration: narration || '', entries: [] });
      groups.get(key).entries.push({ ledgerName, debit: money(debit) || 0, credit: money(credit) || 0 });
    });
    let imported = 0;
    for (const g of groups.values()) {
      const entries = [];
      for (const e of g.entries) {
        const ledger = db.prepare('SELECT id FROM ledgers WHERE company_id = ? AND lower(name) = lower(?) LIMIT 1')
          .get([req.companyId, e.ledgerName]);
        if (!ledger) { errors.push(`Ledger not found: ${e.ledgerName}`); continue; }
        entries.push({ ledger_id: ledger.id, debit: e.debit, credit: e.credit, particulars: g.narration || null });
      }
      if (entries.length < 2) { errors.push(`Voucher ${g.date} has fewer than 2 valid entries`); continue; }
      try { postVoucher(req.companyId, g.type, g.date, g.narration, 'CSV-IMPORT', entries); imported++; }
      catch (e) { errors.push(e.message); }
    }
    res.json({ imported, errors });
  });

  // ==================== MANUFACTURING / JOB WORK ====================
  // Bill of Materials (BOM)
  app.get('/api/companies/:companyId/bom', authMiddleware, (req, res) => {
    const rows = db.prepare(`
      SELECT b.*, si.name AS product_name, si.sku AS product_sku
      FROM bom b JOIN stock_items si ON si.id = b.product_id
      WHERE b.company_id = ? AND b.is_active = 1
      ORDER BY si.name, b.id DESC`).all([req.companyId]);
    res.json(rows);
  });
  app.post('/api/bom', authMiddleware, requireCompany, (req, res) => {
    const { product_id, product_qty, name, items } = req.body || {};
    if (!product_id || !items?.length) return res.status(400).json({ error: 'Product and at least one component required' });
    const info = db.prepare(`INSERT INTO bom (company_id, product_id, product_qty, name) VALUES (?,?,?,?)`)
      .run([req.companyId, product_id, product_qty || 1, name || null]);
    const bomId = info.lastInsertRowid;
    const ins = db.prepare(`INSERT INTO bom_items (bom_id, stock_item_id, quantity, unit_id, scrap_pct, sequence) VALUES (?,?,?,?,?,?)`);
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      ins.run([bomId, it.stock_item_id, it.quantity, it.unit_id || null, it.scrap_pct || 0, it.sequence || i]);
    }
    res.status(201).json({ id: bomId });
  });
  app.get('/api/bom/:id', authMiddleware, (req, res) => {
    const bom = db.prepare('SELECT * FROM bom WHERE id = ? AND company_id = ?').get([req.params.id, req.companyId]);
    if (!bom) return res.status(404).json({ error: 'BOM not found' });
    const items = db.prepare(`
      SELECT bi.*, si.name AS item_name, si.sku, u.name AS unit_name
      FROM bom_items bi JOIN stock_items si ON si.id = bi.stock_item_id
      LEFT JOIN units u ON u.id = bi.unit_id
      WHERE bi.bom_id = ? ORDER BY bi.sequence, bi.id`).all([req.params.id]);
    res.json({ ...bom, items });
  });
  app.put('/api/bom/:id', authMiddleware, requireCompany, (req, res) => {
    const { product_id, product_qty, name, items, is_active } = req.body || {};
    const bom = db.prepare('SELECT id FROM bom WHERE id = ? AND company_id = ?').get([req.params.id, req.companyId]);
    if (!bom) return res.status(404).json({ error: 'BOM not found' });
    db.transaction(() => {
      db.prepare('UPDATE bom SET product_id=?, product_qty=?, name=?, is_active=? WHERE id=? AND company_id=?')
        .run([product_id, product_qty, name, is_active ? 1 : 0, req.params.id, req.companyId]);
      if (items) {
        db.prepare('DELETE FROM bom_items WHERE bom_id = ?').run([req.params.id]);
        const ins = db.prepare(`INSERT INTO bom_items (bom_id, stock_item_id, quantity, unit_id, scrap_pct, sequence) VALUES (?,?,?,?,?,?)`);
        for (let i = 0; i < items.length; i++) {
          const it = items[i];
          ins.run([req.params.id, it.stock_item_id, it.quantity, it.unit_id || null, it.scrap_pct || 0, it.sequence || i]);
        }
      }
    })();
    res.json({ ok: true });
  });
  app.delete('/api/bom/:id', authMiddleware, requireCompany, (req, res) => {
    db.prepare('DELETE FROM bom WHERE id = ? AND company_id = ?').run([req.params.id, req.companyId]);
    res.json({ ok: true });
  });

  // Production Orders
  app.get('/api/companies/:companyId/production-orders', authMiddleware, (req, res) => {
    const { status, from, to } = req.query;
    let sql = `SELECT po.*, si.name AS product_name, si.sku, si.unit_id, u.name AS unit_name
      FROM production_orders po JOIN stock_items si ON si.id = po.product_id
      LEFT JOIN units u ON u.id = si.unit_id
      WHERE po.company_id = ?`;
    const params = [req.companyId];
    if (status) { sql += ' AND po.status = ?'; params.push(status); }
    if (from) { sql += ' AND po.date >= ?'; params.push(from); }
    if (to) { sql += ' AND po.date <= ?'; params.push(to); }
    sql += ' ORDER BY po.date DESC, po.id DESC';
    res.json(db.prepare(sql).all(params));
  });
  app.post('/api/production-orders', authMiddleware, requireCompany, (req, res) => {
    const { product_id, bom_id, planned_qty, date, start_date, target_date, priority, notes, reference } = req.body || {};
    if (!product_id || !planned_qty || !date) return res.status(400).json({ error: 'Product, quantity and date required' });
    const number = `PO-${String(req.companyId).padStart(3,'0')}-${String(Date.now()).slice(-6)}`;
    const info = db.prepare(`INSERT INTO production_orders
      (company_id, order_number, date, product_id, bom_id, planned_qty, start_date, target_date, priority, status, notes, reference, created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run([req.companyId, number, date, product_id, bom_id || null, planned_qty, start_date || null, target_date || null, priority || 0, 'planned', notes || null, reference || null, req.user || null]);
    res.status(201).json({ id: info.lastInsertRowid, order_number: number });
  });
  app.get('/api/production-orders/:id', authMiddleware, requireCompany, (req, res) => {
    const po = db.prepare('SELECT * FROM production_orders WHERE id = ? AND company_id = ?').get([req.params.id, req.companyId]);
    if (!po) return res.status(404).json({ error: 'Production order not found' });
    const workOrders = db.prepare('SELECT * FROM work_orders WHERE production_order_id = ? ORDER BY date').all([po.id]);
    const movements = db.prepare('SELECT * FROM production_movements WHERE production_order_id = ? ORDER BY date, id').all([po.id]);
    const bom = po.bom_id ? db.prepare('SELECT * FROM bom WHERE id = ?').get([po.bom_id]) : null;
    let bomItems = [];
    if (bom) {
      bomItems = db.prepare(`
        SELECT bi.*, si.name AS item_name, si.sku, u.name AS unit_name
        FROM bom_items bi JOIN stock_items si ON si.id = bi.stock_item_id
        LEFT JOIN units u ON u.id = bi.unit_id
        WHERE bi.bom_id = ? ORDER BY bi.sequence`).all([bom.id]);
      // Calculate required quantities based on planned_qty
      const factor = po.planned_qty / (bom.product_qty || 1);
      bomItems = bomItems.map(b => ({ ...b, required_qty: money(b.quantity * factor) }));
    }
    res.json({ ...po, work_orders: workOrders, movements, bom, bom_items: bomItems });
  });
  app.put('/api/production-orders/:id', authMiddleware, requireCompany, (req, res) => {
    const { status, planned_qty, start_date, target_date, priority, notes, reference } = req.body || {};
    const po = db.prepare('SELECT * FROM production_orders WHERE id = ? AND company_id = ?').get([req.params.id, req.companyId]);
    if (!po) return res.status(404).json({ error: 'Production order not found' });
    const updates = [], params = [];
    if (status) { updates.push('status = ?'); params.push(status); }
    if (planned_qty !== undefined) { updates.push('planned_qty = ?'); params.push(planned_qty); }
    if (start_date !== undefined) { updates.push('start_date = ?'); params.push(start_date); }
    if (target_date !== undefined) { updates.push('target_date = ?'); params.push(target_date); }
    if (priority !== undefined) { updates.push('priority = ?'); params.push(priority); }
    if (notes !== undefined) { updates.push('notes = ?'); params.push(notes); }
    if (reference !== undefined) { updates.push('reference = ?'); params.push(reference); }
    if (updates.length) {
      params.push(req.params.id, req.companyId);
      db.prepare(`UPDATE production_orders SET ${updates.join(', ')} WHERE id = ? AND company_id = ?`).run(params);
    }
    res.json({ ok: true });
  });
  app.post('/api/production-orders/:id/start', authMiddleware, requireCompany, (req, res) => {
    const po = db.prepare('SELECT * FROM production_orders WHERE id = ? AND company_id = ?').get([req.params.id, req.companyId]);
    if (!po) return res.status(404).json({ error: 'Production order not found' });
    if (po.status !== 'planned') return res.status(400).json({ error: 'Only planned orders can be started' });
    db.prepare('UPDATE production_orders SET status = ? WHERE id = ? AND company_id = ?').run(['in_progress', req.params.id, req.companyId]);
    // Auto-create work orders from BOM if available
    if (po.bom_id) {
      const bom = db.prepare('SELECT * FROM bom WHERE id = ?').get([po.bom_id]);
      if (bom) {
        const items = db.prepare('SELECT * FROM bom_items WHERE bom_id = ? ORDER BY sequence').all([po.bom_id]);
        for (let i = 0; i < items.length; i++) {
          const it = items[i];
          const woNum = `WO-${po.order_number}-${String(i+1).padStart(3,'0')}`;
          db.prepare(`INSERT INTO work_orders (company_id, wo_number, production_order_id, date, operation, work_center, assigned_to, planned_qty, status, notes)
            VALUES (?,?,?,?,?,?,?,?,?,?)`)
            .run([req.companyId, woNum, po.id, po.date, `Operation ${i+1}`, `WC-${i+1}`, null, it.quantity * (po.planned_qty / (bom.product_qty || 1)), 'pending', `From BOM: ${it.item_name}`]);
        }
      }
    }
    res.json({ ok: true, message: 'Production started. Work orders created from BOM.' });
  });

  // Work Orders
  app.get('/api/companies/:companyId/work-orders', authMiddleware, (req, res) => {
    const { status, production_order_id } = req.query;
    let sql = `SELECT wo.*, po.order_number AS po_number, si.name AS product_name
      FROM work_orders wo LEFT JOIN production_orders po ON po.id = wo.production_order_id
      LEFT JOIN stock_items si ON si.id = po.product_id
      WHERE wo.company_id = ?`;
    const params = [req.companyId];
    if (status) { sql += ' AND wo.status = ?'; params.push(status); }
    if (production_order_id) { sql += ' AND wo.production_order_id = ?'; params.push(production_order_id); }
    sql += ' ORDER BY wo.date DESC, wo.id DESC';
    res.json(db.prepare(sql).all(params));
  });
  app.post('/api/work-orders', authMiddleware, requireCompany, (req, res) => {
    const { production_order_id, operation, work_center, assigned_to, planned_qty, date, notes } = req.body || {};
    if (!date) return res.status(400).json({ error: 'Date required' });
    const number = `WO-${String(req.companyId).padStart(3,'0')}-${String(Date.now()).slice(-6)}`;
    const info = db.prepare(`INSERT INTO work_orders
      (company_id, wo_number, production_order_id, date, operation, work_center, assigned_to, planned_qty, status, notes)
      VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run([req.companyId, number, production_order_id || null, date, operation || null, work_center || null, assigned_to || null, planned_qty || 0, 'pending', notes || null]);
    res.status(201).json({ id: info.lastInsertRowid, wo_number: number });
  });
  app.put('/api/work-orders/:id', authMiddleware, requireCompany, (req, res) => {
    const { status, completed_qty, rejected_qty, start_time, end_time, assigned_to, notes } = req.body || {};
    const updates = [], params = [];
    if (status) { updates.push('status = ?'); params.push(status); }
    if (completed_qty !== undefined) { updates.push('completed_qty = ?'); params.push(completed_qty); }
    if (rejected_qty !== undefined) { updates.push('rejected_qty = ?'); params.push(rejected_qty); }
    if (start_time !== undefined) { updates.push('start_time = ?'); params.push(start_time); }
    if (end_time !== undefined) { updates.push('end_time = ?'); params.push(end_time); }
    if (assigned_to !== undefined) { updates.push('assigned_to = ?'); params.push(assigned_to); }
    if (notes !== undefined) { updates.push('notes = ?'); params.push(notes); }
    if (updates.length) {
      params.push(req.params.id, req.companyId);
      db.prepare(`UPDATE work_orders SET ${updates.join(', ')} WHERE id = ? AND company_id = ?`).run(params);
    }
    res.json({ ok: true });
  });

  // Production Movements (Material Issue/Receipt/Scrap)
  app.get('/api/companies/:companyId/production-movements', authMiddleware, (req, res) => {
    const { production_order_id, movement_type, from, to } = req.query;
    let sql = `SELECT pm.*, si.name AS item_name, si.sku, po.order_number AS po_number
      FROM production_movements pm JOIN stock_items si ON si.id = pm.stock_item_id
      LEFT JOIN production_orders po ON po.id = pm.production_order_id
      WHERE pm.company_id = ?`;
    const params = [req.companyId];
    if (production_order_id) { sql += ' AND pm.production_order_id = ?'; params.push(production_order_id); }
    if (movement_type) { sql += ' AND pm.movement_type = ?'; params.push(movement_type); }
    if (from) { sql += ' AND pm.date >= ?'; params.push(from); }
    if (to) { sql += ' AND pm.date <= ?'; params.push(to); }
    sql += ' ORDER BY pm.date DESC, pm.id DESC';
    res.json(db.prepare(sql).all(params));
  });
  app.post('/api/production-movements', authMiddleware, requireCompany, (req, res) => {
    const { production_order_id, movement_type, stock_item_id, godown_id, qty, rate, date, reference, notes } = req.body || {};
    if (!production_order_id || !movement_type || !stock_item_id || !qty || !date) return res.status(400).json({ error: 'All fields required' });
    if (!['issue', 'receipt', 'scrap', 'byproduct'].includes(movement_type)) return res.status(400).json({ error: 'Invalid movement type' });
    const info = db.prepare(`INSERT INTO production_movements
      (company_id, production_order_id, movement_type, stock_item_id, godown_id, qty, rate, date, reference, notes)
      VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run([req.companyId, production_order_id, movement_type, stock_item_id, godown_id || null, qty, rate || 0, date, reference || null, notes || null]);
    // Auto-create stock journal entry
    const po = db.prepare('SELECT * FROM production_orders WHERE id = ?').get([production_order_id]);
    const item = db.prepare('SELECT * FROM stock_items WHERE id = ?').get([stock_item_id]);
    if (po && item) {
      const isInward = ['receipt', 'byproduct'].includes(movement_type);
      const jNum = `STK-PROD-${Date.now().toString(36).toUpperCase()}`;
      const ji = db.prepare(`INSERT INTO stock_journal (company_id, journal_number, date, reference, narration, is_cancelled)
        VALUES (?,?,?,?,?,0)`).run([req.companyId, jNum, date, reference || `Production ${movement_type}`, `${movement_type.toUpperCase()} for ${po.order_number}`]);
      db.prepare(`INSERT INTO stock_movements (stock_journal_id, stock_item_id, godown_id, is_inward, qty, rate, amount)
        VALUES (?,?,?,?,?,?,?)`)
        .run([ji.lastInsertRowid, stock_item_id, godown_id || null, isInward ? 1 : 0, qty, rate || item.opening_rate || 0, money(qty * (rate || item.opening_rate || 0))]);
    }
    res.status(201).json({ id: info.lastInsertRowid });
  });

  // Job Work Orders
  app.get('/api/companies/:companyId/job-work', authMiddleware, (req, res) => {
    const { status, from, to } = req.query;
    let sql = `SELECT jwo.*, l.name AS party_name, l.gstin AS party_gstin, si.name AS item_name, si.sku
      FROM job_work_orders jwo JOIN ledgers l ON l.id = jwo.party_ledger_id
      JOIN stock_items si ON si.id = jwo.stock_item_id
      WHERE jwo.company_id = ?`;
    const params = [req.companyId];
    if (status) { sql += ' AND jwo.status = ?'; params.push(status); }
    if (from) { sql += ' AND jwo.date >= ?'; params.push(from); }
    if (to) { sql += ' AND jwo.date <= ?'; params.push(to); }
    sql += ' ORDER BY jwo.date DESC, jwo.id DESC';
    res.json(db.prepare(sql).all(params));
  });
  app.post('/api/job-work', authMiddleware, requireCompany, (req, res) => {
    const { party_ledger_id, stock_item_id, process_name, qty_sent, rate, date, expected_date, reference } = req.body || {};
    if (!party_ledger_id || !stock_item_id || !qty_sent || !date) return res.status(400).json({ error: 'Party, item, quantity and date required' });
    const party = db.prepare('SELECT * FROM ledgers WHERE id = ? AND company_id = ? AND party_type = ?').get([party_ledger_id, req.companyId, 'supplier']);
    if (!party) return res.status(400).json({ error: 'Party must be a supplier ledger' });
    const amount = money(qty_sent * (rate || 0));
    const number = `JWO-${String(req.companyId).padStart(3,'0')}-${String(Date.now()).slice(-6)}`;
    const info = db.prepare(`INSERT INTO job_work_orders
      (company_id, jwo_number, date, party_ledger_id, stock_item_id, process_name, qty_sent, rate, amount, expected_date, reference, status)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run([req.companyId, number, date, party_ledger_id, stock_item_id, process_name || null, qty_sent, rate || 0, amount, expected_date || null, reference || null, 'pending']);
    res.status(201).json({ id: info.lastInsertRowid, jwo_number: number });
  });
  app.put('/api/job-work/:id', authMiddleware, requireCompany, (req, res) => {
    const { status, qty_received, date, reference, notes } = req.body || {};
    const jwo = db.prepare('SELECT * FROM job_work_orders WHERE id = ? AND company_id = ?').get([req.params.id, req.companyId]);
    if (!jwo) return res.status(404).json({ error: 'Job work order not found' });
    const updates = [], params = [];
    if (status) { updates.push('status = ?'); params.push(status); }
    if (qty_received !== undefined) { updates.push('qty_received = ?'); params.push(qty_received); }
    if (date !== undefined) { updates.push('date = ?'); params.push(date); }
    if (reference !== undefined) { updates.push('reference = ?'); params.push(reference); }
    if (updates.length) {
      params.push(req.params.id, req.companyId);
      db.prepare(`UPDATE job_work_orders SET ${updates.join(', ')} WHERE id = ? AND company_id = ?`).run(params);
    }
    // If received, create stock receipt
    if (status === 'received' && jwo.qty_received < jwo.qty_sent) {
      const item = db.prepare('SELECT * FROM stock_items WHERE id = ?').get([jwo.stock_item_id]);
      if (item) {
        const jNum = `STK-JWR-${Date.now().toString(36).toUpperCase()}`;
        const ji = db.prepare(`INSERT INTO stock_journal (company_id, journal_number, date, reference, narration, is_cancelled)
          VALUES (?,?,?,?,?,0)`).run([req.companyId, jNum, date || new Date().toISOString().slice(0,10), reference || `Job Work Receipt ${jwo.jwo_number}`, `Received from ${jwo.party_name}`]);
        db.prepare(`INSERT INTO stock_movements (stock_journal_id, stock_item_id, godown_id, is_inward, qty, rate, amount)
          VALUES (?,?,?,?,?,?,?)`)
          .run([ji.lastInsertRowid, jwo.stock_item_id, null, 1, qty_received || (jwo.qty_sent - jwo.qty_received), jwo.rate || item.opening_rate || 0, money((qty_received || (jwo.qty_sent - jwo.qty_received)) * (jwo.rate || item.opening_rate || 0))]);
      }
    }
    res.json({ ok: true });
  });

  // Production Cost Analysis
  app.get('/api/reports/production-cost', authMiddleware, (req, res) => {
    const { company_id, from, to } = req.query;
    const cid = company_id || req.companyId;
    if (!cid || !from || !to) throw new Error('company_id, from and to required');
    
    const orders = db.prepare(`SELECT * FROM production_orders WHERE company_id = ? AND date BETWEEN ? AND ?`).all([cid, from, to]);
    const movements = db.prepare(`SELECT pm.*, si.name AS item_name FROM production_movements pm JOIN stock_items si ON si.id = pm.stock_item_id WHERE pm.company_id = ? AND pm.date BETWEEN ? AND ?`).all([cid, from, to]);
    
    let totalMaterial = 0, totalLabour = 0, totalOverhead = 0;
    const byOrder = {};
    
    for (const m of movements) {
      const cost = m.qty * (m.rate || 0);
      if (m.movement_type === 'issue') {
        totalMaterial += cost;
        if (!byOrder[m.production_order_id]) byOrder[m.production_order_id] = { material: 0, labour: 0, overhead: 0, produced: 0 };
        byOrder[m.production_order_id].material += cost;
      } else if (m.movement_type === 'receipt') {
        if (!byOrder[m.production_order_id]) byOrder[m.production_order_id] = { material: 0, labour: 0, overhead: 0, produced: 0 };
        byOrder[m.production_order_id].produced += m.qty;
      } else if (['scrap', 'byproduct'].includes(m.movement_type)) {
        totalOverhead += cost;
        if (!byOrder[m.production_order_id]) byOrder[m.production_order_id] = { material: 0, labour: 0, overhead: 0, produced: 0 };
        byOrder[m.production_order_id].overhead += cost;
      }
    }
    
    const details = orders.map(o => {
      const b = byOrder[o.id] || { material: 0, labour: 0, overhead: 0, produced: 0 };
      const totalCost = b.material + b.labour + b.overhead;
      const unitCost = b.produced > 0 ? totalCost / b.produced : 0;
      return {
        order_number: o.order_number, product: o.product_name || '',
        planned_qty: o.planned_qty, produced_qty: b.produced,
        material_cost: money(b.material), labour_cost: money(b.labour), overhead_cost: money(b.overhead),
        total_cost: money(totalCost), unit_cost: money(unitCost)
      };
    });
    
    res.json({ from, to, total_material: money(totalMaterial), total_labour: money(totalLabour), total_overhead: money(totalOverhead), details });
  });
};
