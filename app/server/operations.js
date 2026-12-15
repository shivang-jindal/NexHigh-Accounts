/**
 * NexHigh Accounts — Operations control tower.
 *
 * This module is deliberately read-only. It composes existing accounting,
 * inventory, and wholesale-order records into an operational view without
 * creating a second source of truth. Every query is company-scoped through
 * requireCompany and every derived metric is labelled as such in the response.
 */

function money(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function dateOnly(value) {
  return String(value || new Date().toISOString()).slice(0, 10);
}

function registerOperations(app, ctx) {
  const { db, authMiddleware, requireCompany } = ctx;

  app.get('/api/operations/overview', authMiddleware, requireCompany, (req, res) => {
    const today = dateOnly(req.query.as_of);
    const companyId = req.companyId;

    const pipeline = db.prepare(`
      SELECT status, COUNT(*) AS order_count, COALESCE(SUM(total), 0) AS order_total
      FROM wholesale_orders
      WHERE company_id = ? AND status NOT IN ('cancelled', 'returned')
      GROUP BY status ORDER BY status`).all([companyId])
      .map(row => ({ ...row, order_count: Number(row.order_count || 0), order_total: money(row.order_total) }));

    const openOrders = pipeline.reduce((sum, row) => sum + row.order_count, 0);
    const openValue = money(pipeline.reduce((sum, row) => sum + row.order_total, 0));
    const overdue = db.prepare(`
      SELECT COUNT(*) AS order_count, COALESCE(SUM(total), 0) AS order_total
      FROM wholesale_orders
      WHERE company_id = ? AND expected_date IS NOT NULL AND expected_date < ?
        AND status NOT IN ('cancelled', 'returned', 'paid')`).get([companyId, today]) || {};

    const stockRisk = db.prepare(`
      SELECT COUNT(*) AS item_count, COALESCE(SUM(
        CASE WHEN available_quantity < 0 THEN 1 ELSE 0 END), 0) AS negative_count
      FROM (
        SELECT si.id, si.reorder_level,
          si.opening_quantity + COALESCE((SELECT SUM(CASE WHEN sm.is_inward = 1 THEN sm.qty ELSE -sm.qty END)
            FROM stock_movements sm JOIN stock_journal sj ON sj.id = sm.stock_journal_id
            WHERE sj.company_id = si.company_id AND sj.is_cancelled = 0 AND sm.stock_item_id = si.id), 0)
          - COALESCE((SELECT SUM(sr.qty - sr.consumed_qty - sr.released_qty)
            FROM stock_reservations sr JOIN wholesale_orders o ON o.id = sr.order_id
            WHERE sr.company_id = si.company_id AND sr.stock_item_id = si.id
              AND sr.status = 'active' AND o.status NOT IN ('cancelled', 'returned')), 0)
            AS available_quantity
        FROM stock_items si
        WHERE si.company_id = ? AND si.reorder_level > 0
      ) risk
      WHERE available_quantity <= reorder_level`).get([companyId]) || {};

    const receivables = db.prepare(`
      SELECT COALESCE(SUM(
        (CASE WHEN l.opening_type = 'Cr' THEN -1 ELSE 1 END) * COALESCE(l.opening_balance, 0)
        + COALESCE((SELECT SUM(ve.debit_amount - ve.credit_amount)
          FROM voucher_entries ve JOIN vouchers v ON v.id = ve.voucher_id
          WHERE ve.ledger_id = l.id AND v.company_id = l.company_id AND v.is_cancelled = 0), 0)
      ), 0) AS amount
      FROM ledgers l JOIN account_groups g ON g.id = l.group_id
      WHERE l.company_id = ? AND (l.party_type = 'customer' OR lower(g.name) = 'sundry debtors')`).get([companyId]) || {};

    const dayEnd = db.prepare(`
      SELECT COUNT(*) AS voucher_count, COALESCE(SUM(ve.debit_amount), 0) AS debit_total
      FROM vouchers v LEFT JOIN voucher_entries ve ON ve.voucher_id = v.id
      WHERE v.company_id = ? AND v.date = ? AND v.is_cancelled = 0`).get([companyId, today]) || {};

    res.json({
      as_of: today,
      kpis: {
        open_orders: openOrders,
        open_order_value: openValue,
        overdue_orders: Number(overdue.order_count || 0),
        overdue_order_value: money(overdue.order_total),
        stock_risk_items: Number(stockRisk.item_count || 0),
        negative_stock_items: Number(stockRisk.negative_count || 0),
        receivables: money(receivables.amount),
        vouchers_today: Number(dayEnd.voucher_count || 0),
        posted_today: money(dayEnd.debit_total),
      },
      pipeline,
      data_notes: [
        'Open-order value is derived from wholesale_orders excluding cancelled and returned orders.',
        'Stock risk uses available quantity after active reservations and configured reorder levels.',
        'Receivables are derived from customer ledgers and posted voucher entries; this is not a cash forecast.',
      ],
    });
  });

  app.get('/api/operations/fulfillment-board', authMiddleware, requireCompany, (req, res) => {
    const companyId = req.companyId;
    const today = dateOnly(req.query.as_of);
    const status = String(req.query.status || '').trim();
    const q = String(req.query.q || '').trim().toLowerCase();
    const params = [companyId];
    let where = `o.company_id = ? AND o.status NOT IN ('cancelled', 'returned')`;
    if (status) { where += ' AND o.status = ?'; params.push(status); }
    if (q) {
      where += ` AND (lower(o.order_number) LIKE ? OR lower(COALESCE(o.reference, '')) LIKE ?
        OR lower(COALESCE(l.name, '')) LIKE ?)`;
      const like = `%${q}%`;
      params.push(like, like, like);
    }
    const rows = db.prepare(`
      SELECT o.id, o.order_number, o.order_date, o.expected_date, o.status, o.total,
        o.customer_ledger_id, COALESCE(l.name, 'Unassigned customer') AS customer_name,
        COUNT(ol.id) AS line_count,
        COALESCE(SUM(ol.qty), 0) AS ordered_qty,
        COALESCE(SUM(ol.qty_dispatched), 0) AS dispatched_qty,
        COALESCE(SUM(ol.qty_returned), 0) AS returned_qty
      FROM wholesale_orders o
      LEFT JOIN ledgers l ON l.id = o.customer_ledger_id AND l.company_id = o.company_id
      LEFT JOIN wholesale_order_lines ol ON ol.order_id = o.id
      WHERE ${where}
      GROUP BY o.id ORDER BY
        CASE WHEN o.expected_date IS NOT NULL AND o.expected_date < ? THEN 0 ELSE 1 END,
        COALESCE(o.expected_date, '9999-12-31'), o.id DESC`).all([...params, today]);

    const board = {};
    for (const row of rows) {
      const item = {
        ...row,
        total: money(row.total),
        line_count: Number(row.line_count || 0),
        ordered_qty: Number(row.ordered_qty || 0),
        dispatched_qty: Number(row.dispatched_qty || 0),
        returned_qty: Number(row.returned_qty || 0),
        days_open: Math.max(0, Math.floor((Date.parse(`${today}T00:00:00`) - Date.parse(`${dateOnly(row.order_date)}T00:00:00`)) / 86400000)),
        overdue: !!row.expected_date && row.expected_date < today,
      };
      if (!board[row.status]) board[row.status] = [];
      board[row.status].push(item);
    }
    res.json({ as_of: today, statuses: Object.keys(board), board, total: rows.length });
  });

  app.get('/api/operations/orders.csv', authMiddleware, requireCompany, (req, res) => {
    const rows = db.prepare(`
      SELECT o.order_number, COALESCE(l.name, '') AS customer, o.order_date,
        o.expected_date, o.status, o.total
      FROM wholesale_orders o
      LEFT JOIN ledgers l ON l.id = o.customer_ledger_id AND l.company_id = o.company_id
      WHERE o.company_id = ? ORDER BY o.order_date DESC, o.id DESC`).all([req.companyId]);
    const cell = value => `"${String(value ?? '').replace(/"/g, '""')}"`;
    const csv = [
      ['Order', 'Customer', 'Order date', 'Expected date', 'Status', 'Total'],
      ...rows.map(row => [row.order_number, row.customer, row.order_date, row.expected_date, row.status, money(row.total)]),
    ].map(row => row.map(cell).join(',')).join('\r\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="nexhigh-orders.csv"');
    res.send(csv);
  });
}

module.exports = { registerOperations };
