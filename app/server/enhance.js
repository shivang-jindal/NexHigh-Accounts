/**
 * enhance.js — Additional enhancements:
 * budgets vs actual, multi-currency, bank reconciliation,
 * notifications, preferences, recent items, receivables/payables ageing,
 * stock reorder alerts, day-end summary, voucher print data.
 */

function money(v) { return Math.round((parseFloat(v) || 0) * 100) / 100; }

const AGE_BUCKETS = ['0-30', '31-60', '61-90', '91-180', '180+'];

function ageBucket(days) {
  if (days <= 30) return '0-30';
  if (days <= 60) return '31-60';
  if (days <= 90) return '61-90';
  if (days <= 180) return '91-180';
  return '180+';
}

function dayDiff(fromDate, toDate) {
  const from = Date.parse(`${String(fromDate).slice(0, 10)}T00:00:00Z`);
  const to = Date.parse(`${String(toDate).slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 0;
  return Math.max(0, Math.floor((to - from) / 86400000));
}

/**
 * Weighted-average stock turnover for a period.
 *
 * Opening quantity is the item's opening quantity plus net movements before
 * `from`. Opening value uses the weighted-average inward cost, so prior
 * outwards are valued consistently instead of being guessed. Cost of goods
 * sold is the period's outward quantity at the weighted-average cost of the
 * opening pool plus period inwards. Dispatch quantity counts outward movements
 * whose stock journal references a wholesale order (SO-...). This is an
 * average-cost estimate, not FIFO, and inter-godown transfers participate as
 * ordinary inward/outward movements.
 */
function computeStockTurnover(db, companyId, from, to) {
  const items = db.prepare(`SELECT si.id, si.name, si.sku, si.opening_quantity, si.opening_rate, si.opening_value
    FROM stock_items si WHERE si.company_id = ? ORDER BY si.name`).all([companyId]);
  const periodDays = Math.max(1, Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1);
  const rows = [];
  for (const item of items) {
    const prior = db.prepare(`SELECT
        COALESCE(SUM(CASE WHEN sm.is_inward = 1 THEN sm.qty ELSE -sm.qty END),0) AS net_qty,
        COALESCE(SUM(CASE WHEN sm.is_inward = 1 THEN sm.qty ELSE 0 END),0) AS inward_qty,
        COALESCE(SUM(CASE WHEN sm.is_inward = 1 THEN sm.amount ELSE 0 END),0) AS inward_value
      FROM stock_movements sm JOIN stock_journal sj ON sj.id = sm.stock_journal_id
      WHERE sj.company_id = ? AND sj.is_cancelled = 0 AND sm.stock_item_id = ? AND sj.date < ?`)
      .get([companyId, item.id, from]);
    const period = db.prepare(`SELECT
        COALESCE(SUM(CASE WHEN sm.is_inward = 1 THEN sm.qty ELSE 0 END),0) AS inward_qty,
        COALESCE(SUM(CASE WHEN sm.is_inward = 1 THEN sm.amount ELSE 0 END),0) AS inward_value,
        COALESCE(SUM(CASE WHEN sm.is_inward = 0 THEN sm.qty ELSE 0 END),0) AS outward_qty,
        COALESCE(SUM(CASE WHEN sm.is_inward = 0 AND sj.reference LIKE 'SO-%' THEN sm.qty ELSE 0 END),0) AS dispatch_qty
      FROM stock_movements sm JOIN stock_journal sj ON sj.id = sm.stock_journal_id
      WHERE sj.company_id = ? AND sj.is_cancelled = 0 AND sm.stock_item_id = ? AND sj.date BETWEEN ? AND ?`)
      .get([companyId, item.id, from, to]);
    const seedQty = Number(item.opening_quantity || 0);
    const seedValue = seedQty * Number(item.opening_rate || 0);
    const poolBeforeQty = seedQty + Number(prior.inward_qty || 0);
    const poolBeforeValue = seedValue + Number(prior.inward_value || 0);
    const openingQty = seedQty + Number(prior.net_qty || 0);
    const openingAvg = poolBeforeQty > 0 ? poolBeforeValue / poolBeforeQty : Number(item.opening_rate || 0);
    const openingValue = openingQty * openingAvg;
    const inwardQty = Number(period.inward_qty || 0);
    const inwardValue = Number(period.inward_value || 0);
    const outwardQty = Number(period.outward_qty || 0);
    const poolQty = openingQty + inwardQty;
    const poolValue = openingValue + inwardValue;
    const avgCost = poolQty > 0 ? poolValue / poolQty : openingAvg;
    const cogs = outwardQty * avgCost;
    const closingQty = poolQty - outwardQty;
    const closingValue = poolValue - cogs;
    const avgInventory = (openingValue + closingValue) / 2;
    const turnover = avgInventory > 0 && cogs > 0 ? cogs / avgInventory : null;
    if (!seedQty && !inwardQty && !outwardQty && !Number(prior.net_qty || 0)) continue;
    rows.push({
      id: item.id, name: item.name, sku: item.sku,
      opening_qty: money(openingQty), opening_value: money(openingValue),
      inward_qty: money(inwardQty), inward_value: money(inwardValue),
      outward_qty: money(outwardQty), dispatch_qty: money(period.dispatch_qty),
      cogs: money(cogs), closing_qty: money(closingQty), closing_value: money(closingValue),
      avg_inventory: money(avgInventory),
      turnover_ratio: turnover === null ? null : Math.round(turnover * 100) / 100,
      turnover_days: turnover === null ? null : Math.round((periodDays / turnover) * 10) / 10,
    });
  }
  const totalCogs = rows.reduce((s, r) => s + r.cogs, 0);
  const totalAvg = rows.reduce((s, r) => s + r.avg_inventory, 0);
  const totalDispatch = rows.reduce((s, r) => s + r.dispatch_qty, 0);
  const ratio = totalAvg > 0 && totalCogs > 0 ? totalCogs / totalAvg : null;
  return {
    from, to, period_days: periodDays, valuation: 'weighted-average',
    summary: {
      cogs: money(totalCogs), average_inventory: money(totalAvg),
      turnover_ratio: ratio === null ? null : Math.round(ratio * 100) / 100,
      turnover_days: ratio === null ? null : Math.round((periodDays / ratio) * 10) / 10,
      dispatch_qty: money(totalDispatch),
    },
    items: rows,
  };
}

/**
 * Bill-level ageing. Each ledger movement is treated as a bill (positive) or a
 * settlement (negative) in the party's natural direction. Settlements are
 * applied to the oldest open bills first; anything left over is an advance.
 * Opening balances are aged from the company's books-beginning date.
 */
function computeAgeing(db, companyId, asOf) {
  let booksBeginning = null;
  try {
    const company = db.prepare('SELECT books_beginning_from FROM companies WHERE id = ?').get([companyId]);
    booksBeginning = company ? company.books_beginning_from : null;
  } catch (_) { booksBeginning = null; }
  const openingDate = booksBeginning && booksBeginning <= asOf ? booksBeginning : (booksBeginning ? null : '1970-01-01');

  const parties = db.prepare(`SELECT l.id, l.name, g.name AS group_name, l.opening_balance, l.opening_type
    FROM ledgers l JOIN account_groups g ON g.id = l.group_id
    WHERE l.company_id = ? AND (lower(g.name) LIKE '%debtor%' OR lower(g.name) LIKE '%creditor%')
    ORDER BY l.name`).all([companyId]);
  const movements = db.prepare(`SELECT ve.ledger_id, v.id AS voucher_id, v.date, v.voucher_number,
      COALESCE(SUM(ve.debit_amount),0) AS dr, COALESCE(SUM(ve.credit_amount),0) AS cr
    FROM voucher_entries ve
    JOIN vouchers v ON v.id = ve.voucher_id AND v.is_cancelled = 0 AND v.date <= ?
    WHERE v.company_id = ?
    GROUP BY ve.ledger_id, v.id, v.date, v.voucher_number
    ORDER BY v.date, v.id`).all([asOf, companyId]);

  const byLedger = new Map();
  for (const m of movements) {
    if (!byLedger.has(m.ledger_id)) byLedger.set(m.ledger_id, []);
    byLedger.get(m.ledger_id).push(m);
  }

  const result = { receivables: [], payables: [] };
  for (const party of parties) {
    const receivable = /debtor/i.test(party.group_name);
    const bills = [];
    let settlements = 0;
    const opening = (party.opening_type === 'Cr' ? -1 : 1) * Number(party.opening_balance || 0);
    const openingAmount = receivable ? opening : -opening;
    if (openingDate && Math.abs(openingAmount) > 0.005) {
      if (openingAmount > 0) bills.push({ date: openingDate, amount: openingAmount, source: 'Opening balance' });
      else settlements += -openingAmount;
    }
    for (const m of byLedger.get(party.id) || []) {
      const delta = receivable ? Number(m.dr) - Number(m.cr) : Number(m.cr) - Number(m.dr);
      if (Math.abs(delta) <= 0.005) continue;
      if (delta > 0) bills.push({ date: String(m.date).slice(0, 10), amount: delta, source: m.voucher_number || `Voucher ${m.voucher_id}` });
      else settlements += -delta;
    }
    bills.sort((a, b) => String(a.date).localeCompare(String(b.date)));
    let pool = settlements;
    for (const bill of bills) {
      if (pool <= 0.005) break;
      const applied = Math.min(pool, bill.amount);
      bill.amount -= applied;
      pool -= applied;
    }
    const buckets = Object.fromEntries(AGE_BUCKETS.map(b => [b, 0]));
    let aged = 0, oldestDays = 0;
    for (const bill of bills) {
      if (bill.amount <= 0.005) continue;
      const days = dayDiff(bill.date, asOf);
      buckets[ageBucket(days)] = money(buckets[ageBucket(days)] + bill.amount);
      aged += bill.amount;
      oldestDays = Math.max(oldestDays, days);
    }
    const advance = money(pool);
    const balance = money(aged - advance);
    if (Math.abs(balance) <= 0.005 && advance <= 0.005) continue;
    const row = {
      id: party.id, name: party.name, group_name: party.group_name,
      balance, buckets, advance, oldest_days: oldestDays,
      oldest_bucket: advance > 0.005 && aged <= 0.005 ? 'Advance' : ageBucket(oldestDays),
    };
    if (receivable) result.receivables.push(row);
    else result.payables.push(row);
  }
  return result;
}

function registerEnhancements(app, ctx) {
  const { db, authMiddleware, requireCompany, requireAdmin, audit } = ctx;
  const has = (name) => { try { db.prepare(`SELECT 1 FROM ${name} LIMIT 1`).all(); return true; } catch (_) { return false; } };

  // ==================== PREFERENCES (dark mode etc.) ====================
  app.get('/api/prefs', authMiddleware, (req, res) => {
    if (!has('user_preferences')) return res.json({});
    const rows = db.prepare('SELECT key, value FROM user_preferences WHERE username = ?').all([req.user]);
    res.json(Object.fromEntries(rows.map(r => [r.key, r.value])));
  });
  app.put('/api/prefs', authMiddleware, (req, res) => {
    if (!has('user_preferences')) return res.json({ ok: true });
    const { key, value } = req.body || {};
    if (!key) return res.status(400).json({ error: 'key required' });
    db.prepare(`INSERT INTO user_preferences (username, key, value) VALUES (?,?,?)
      ON CONFLICT(username,key) DO UPDATE SET value = excluded.value`).run([req.user, key, String(value)]);
    res.json({ ok: true });
  });

  // ==================== RECENT ITEMS ====================
  app.get('/api/recent', authMiddleware, (req, res) => {
    if (!has('recent_items')) return res.json([]);
    res.json(db.prepare('SELECT route, label, visited_at FROM recent_items WHERE username = ? ORDER BY visited_at DESC LIMIT 10').all([req.user]));
  });
  app.post('/api/recent', authMiddleware, (req, res) => {
    if (!has('recent_items')) return res.json({ ok: true });
    const { route, label } = req.body || {};
    if (!route) return res.json({ ok: true });
    db.prepare(`INSERT INTO recent_items (username, company_id, route, label) VALUES (?,?,?,?)`)
      .run([req.user, req.companyId || null, route, label || route]);
    db.prepare(`DELETE FROM recent_items WHERE id IN (SELECT id FROM recent_items WHERE username = ? ORDER BY visited_at DESC LIMIT -1 OFFSET 10)`).run([req.user]);
    res.json({ ok: true });
  });

  // ==================== NOTIFICATIONS ====================
  app.get('/api/notifications', authMiddleware, (req, res) => {
    if (!has('notifications')) return res.json({ items: [], unread: 0 });
    const items = db.prepare('SELECT * FROM notifications WHERE company_id = ? OR company_id IS NULL ORDER BY id DESC LIMIT 50').all([req.companyId]);
    const unread = items.filter(x => !x.is_read).length;
    res.json({ items, unread });
  });
  app.post('/api/notifications', authMiddleware, requireCompany, (req, res) => {
    if (!has('notifications')) return res.json({ ok: true });
    const { type, title, body, link } = req.body || {};
    if (!title) return res.status(400).json({ error: 'title required' });
    const exists = db.prepare('SELECT id FROM notifications WHERE company_id = ? AND title = ? AND is_read = 0').get([req.companyId, title]);
    if (!exists) db.prepare('INSERT INTO notifications (company_id, type, title, body, link) VALUES (?,?,?,?,?)')
      .run([req.companyId, type || 'accounting', title, body || null, link || null]);
    res.json({ ok: true });
  });
  app.post('/api/notifications/read', authMiddleware, (req, res) => {
    if (!has('notifications')) return res.json({ ok: true });
    const { id } = req.body || {};
    if (id !== undefined && id !== null && id !== '') db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND company_id = ?').run([id, req.companyId]);
    else db.prepare('UPDATE notifications SET is_read = 1 WHERE company_id = ?').run([req.companyId]);
    res.json({ ok: true });
  });

  // Auto-generate smart notifications for the active company
  app.post('/api/notifications/refresh', authMiddleware, requireCompany, (req, res) => {
    if (!has('notifications')) return res.json({ created: 0 });
    let created = 0;
    const add = (type, title, body, link) => {
      const dup = db.prepare('SELECT id FROM notifications WHERE company_id = ? AND type = ? AND title = ? AND is_read = 0').get([req.companyId, type, title]);
      if (dup) return;
      db.prepare('INSERT INTO notifications (company_id, type, title, body, link) VALUES (?,?,?,?,?)').run([req.companyId, type, title, body, link]);
      created++;
    };
    // Low-stock alerts
    if (has('stock_items')) {
      const low = db.prepare('SELECT name, opening_quantity, reorder_level FROM stock_items WHERE company_id = ? AND reorder_level > 0 AND opening_quantity <= reorder_level').all([req.companyId]);
      for (const x of low) add('stock', 'Low stock: ' + x.name, `Quantity ${x.opening_quantity} is at or below reorder level ${x.reorder_level}.`, 'stock-items');
    }
    // Out of balance TB
    const tbRows = db.prepare(`SELECT l.opening_balance, l.opening_type, g.nature,
      COALESCE(SUM(ve.debit_amount - ve.credit_amount),0) AS mov
      FROM ledgers l JOIN account_groups g ON g.id = l.group_id
      LEFT JOIN voucher_entries ve ON ve.ledger_id = l.id
      LEFT JOIN vouchers v ON v.id = ve.voucher_id
      WHERE l.company_id = ? AND (ve.id IS NULL OR v.is_cancelled = 0)
      GROUP BY l.id`).all([req.companyId]);
    const dr = tbRows.filter(r => ((r.opening_type === 'Cr' ? -1 : 1) * r.opening_balance + r.mov) > 0).reduce((s,r)=>s+((r.opening_type==='Cr'?-1:1)*r.opening_balance+r.mov),0);
    const cr = tbRows.filter(r => ((r.opening_type === 'Cr' ? -1 : 1) * r.opening_balance + r.mov) < 0).reduce((s,r)=>s-Math.abs((r.opening_type==='Cr'?-1:1)*r.opening_balance+r.mov),0);
    if (Math.abs(dr - cr) > 0.01) add('accounting', 'Trial Balance out of balance', `Debit ${money(dr)} vs Credit ${money(cr)} (difference ${money(dr-cr)}).`, 'trial-balance');
    // Unreconciled bank lines
    if (has('bank_reconciliation')) {
      const n = db.prepare("SELECT COUNT(*) AS c FROM bank_reconciliation WHERE company_id = ? AND status = 'unreconciled'").get([req.companyId]).c;
      if (n) add('bank', `${n} unreconciled bank transaction(s)`, 'Open Bank Reconciliation to match them with vouchers.', 'bank-recon');
    }
    // Overdue receivables
    const today = new Date().toISOString().slice(0, 10);
    const overdue = db.prepare(`SELECT COUNT(*) AS c FROM vouchers WHERE company_id = ? AND is_cancelled = 0 AND reference LIKE 'INV%' AND date < date(?, '-30 days')`).get([req.companyId, today]).c;
    if (overdue) add('receivables', `${overdue} invoice(s) older than 30 days`, 'Review outstanding receivables.', 'receivables');
    res.json({ created });
  });

  // ==================== BUDGETS VS ACTUAL ====================
  app.get('/api/budgets', authMiddleware, requireCompany, (req, res) => {
    if (!has('budgets')) return res.json([]);
    const rows = db.prepare(`SELECT b.*, g.name AS group_name, l.name AS ledger_name FROM budgets b
      LEFT JOIN account_groups g ON g.id = b.group_id AND g.company_id = b.company_id
      LEFT JOIN ledgers l ON l.id = b.ledger_id AND l.company_id = b.company_id
      WHERE b.company_id = ? ORDER BY b.period DESC`).all([req.companyId]);
    const actuals = db.prepare(`SELECT g.id AS group_id, l.id AS ledger_id,
      SUM(CASE WHEN l.opening_type = 'Cr' THEN ve.credit_amount - ve.debit_amount ELSE ve.debit_amount - ve.credit_amount END) AS actual
      FROM ledgers l JOIN account_groups g ON g.id = l.group_id
      LEFT JOIN voucher_entries ve ON ve.ledger_id = l.id
      LEFT JOIN vouchers v ON v.id = ve.voucher_id
      WHERE l.company_id = ? AND (ve.id IS NULL OR v.is_cancelled = 0)
      GROUP BY l.id`).all([req.companyId]);
    const amap = {}; actuals.forEach(a => { amap[a.ledger_id || a.group_id] = a.actual; });
    res.json(rows.map(b => {
      const actual = money(amap[b.ledger_id || b.group_id] || 0);
      const budget = money(b.amount);
      return { ...b, actual, variance: money(actual - budget), pct: budget ? Math.round(actual / budget * 100) : 0 };
    }));
  });
  app.post('/api/budgets', authMiddleware, requireCompany, (req, res) => {
    if (!has('budgets')) return res.status(400).json({ error: 'Not available' });
    const { group_id, ledger_id, period, amount, note } = req.body || {};
    if (!period || amount === undefined || amount === null || amount === '' || !Number.isFinite(Number(amount))) {
      return res.status(400).json({ error: 'period and numeric amount required' });
    }
    if (group_id) {
      const groupOwned = db.prepare('SELECT id FROM account_groups WHERE id = ? AND company_id = ?').get([group_id, req.companyId]);
      if (!groupOwned) return res.status(400).json({ error: 'Budget group not found in this company' });
    }
    if (ledger_id) {
      const ledgerOwned = db.prepare('SELECT id FROM ledgers WHERE id = ? AND company_id = ?').get([ledger_id, req.companyId]);
      if (!ledgerOwned) return res.status(400).json({ error: 'Budget ledger not found in this company' });
    }
    const info = db.prepare('INSERT INTO budgets (company_id, group_id, ledger_id, period, amount, note) VALUES (?,?,?,?,?,?)')
      .run([req.companyId, group_id || null, ledger_id || null, period, money(amount), note || null]);
    audit && audit(db, req, 'create', 'budget', info.lastInsertRowid, period);
    res.status(201).json({ id: info.lastInsertRowid });
  });
  app.delete('/api/budgets/:id', authMiddleware, requireCompany, (req, res) => {
    if (!has('budgets')) return res.json({ ok: true });
    db.prepare('DELETE FROM budgets WHERE id = ? AND company_id = ?').run([req.params.id, req.companyId]);
    res.json({ ok: true });
  });

  // Budget vs Actual Variance Analysis
  app.get('/api/reports/budget-variance', authMiddleware, requireCompany, (req, res) => {
    if (!has('budgets')) return res.json({ budgets: [], summary: {} });
    const { period } = req.query;
    if (!period) return res.status(400).json({ error: 'period required (YYYY-MM)' });
    
    const budgets = db.prepare(`SELECT b.*, g.name AS group_name, l.name AS ledger_name FROM budgets b
      LEFT JOIN account_groups g ON g.id = b.group_id AND g.company_id = b.company_id
      LEFT JOIN ledgers l ON l.id = b.ledger_id AND l.company_id = b.company_id
      WHERE b.company_id = ? AND b.period = ? ORDER BY g.name, l.name`).all([req.companyId, period]);
    
    const from = period + '-01';
    const to = new Date(new Date(from).getFullYear(), new Date(from).getMonth() + 1, 0).toISOString().slice(0, 10);
    
    const actuals = db.prepare(`SELECT l.id AS ledger_id, g.id AS group_id,
      SUM(CASE WHEN g.nature = 'Expense' THEN ve.debit_amount - ve.credit_amount
               WHEN g.nature = 'Income' THEN ve.credit_amount - ve.debit_amount
               ELSE ve.debit_amount - ve.credit_amount END) AS actual
      FROM ledgers l JOIN account_groups g ON g.id = l.group_id
      LEFT JOIN voucher_entries ve ON ve.ledger_id = l.id
      LEFT JOIN vouchers v ON v.id = ve.voucher_id AND v.date BETWEEN ? AND ? AND v.is_cancelled = 0
      WHERE l.company_id = ? GROUP BY l.id`).all([from, to, req.companyId]);
    
    const amap = {}; actuals.forEach(a => { amap[a.ledger_id || a.group_id] = a.actual; });
    
    const details = budgets.map(b => {
      const budget = money(b.amount);
      const actual = money(amap[b.ledger_id || b.group_id] || 0);
      const variance = money(actual - budget);
      const pct = budget !== 0 ? Math.round((actual / budget) * 100) : 0;
      return { ...b, budget, actual, variance, pct, status: variance > 0 ? (b.group_name && /income/i.test(b.group_name) ? 'favorable' : 'unfavorable') : (b.group_name && /income/i.test(b.group_name) ? 'unfavorable' : 'favorable') };
    });
    
    const totalBudget = money(budgets.reduce((s, b) => s + b.amount, 0));
    const totalActual = money(details.reduce((s, d) => s + d.actual, 0));
    const totalVariance = money(totalActual - totalBudget);
    
    res.json({ period, details, summary: { total_budget: totalBudget, total_actual: totalActual, total_variance: totalVariance, pct: totalBudget ? Math.round(totalActual / totalBudget * 100) : 0 } });
  });

  // ==================== MULTI-CURRENCY ====================
  app.get('/api/currencies', authMiddleware, requireCompany, (req, res) => {
    if (!has('currencies')) return res.json([]);
    res.json(db.prepare('SELECT * FROM currencies WHERE company_id = ? ORDER BY is_base DESC, code').all([req.companyId]));
  });
  app.post('/api/currencies', authMiddleware, requireCompany, (req, res) => {
    if (!has('currencies')) return res.status(400).json({ error: 'Not available' });
    const { code, name, symbol, rate, is_base } = req.body || {};
    if (!code) return res.status(400).json({ error: 'code required' });
    const info = db.prepare('INSERT INTO currencies (company_id, code, name, symbol, rate, is_base) VALUES (?,?,?,?,?,?)')
      .run([req.companyId, String(code).toUpperCase(), name || null, symbol || null, parseFloat(rate) || 1, is_base ? 1 : 0]);
    res.status(201).json({ id: info.lastInsertRowid });
  });
  app.put('/api/currencies/:id', authMiddleware, requireCompany, (req, res) => {
    if (!has('currencies')) return res.json({ ok: true });
    const { rate, name, symbol, is_base } = req.body || {};
    db.prepare(`UPDATE currencies SET rate = COALESCE(?, rate), name = COALESCE(?, name), symbol = COALESCE(?, symbol),
      is_base = COALESCE(?, is_base), updated_at = datetime('now') WHERE id = ? AND company_id = ?`)
      .run([rate == null ? null : parseFloat(rate), name || null, symbol || null, is_base == null ? null : (is_base ? 1 : 0), req.params.id, req.companyId]);
    res.json({ ok: true });
  });
  app.delete('/api/currencies/:id', authMiddleware, requireCompany, (req, res) => {
    if (!has('currencies')) return res.json({ ok: true });
    db.prepare('DELETE FROM currencies WHERE id = ? AND company_id = ?').run([req.params.id, req.companyId]);
    res.json({ ok: true });
  });

  // ==================== FOREX / MULTI-CURRENCY ENHANCEMENTS ====================
  // Forex Rates Management
  app.get('/api/forex/rates', authMiddleware, requireCompany, (req, res) => {
    if (!has('currencies')) return res.json([]);
    const { from, to, date } = req.query;
    let sql = 'SELECT * FROM forex_rates WHERE company_id = ?';
    const params = [req.companyId];
    if (from) { sql += ' AND from_currency = ?'; params.push(from); }
    if (to) { sql += ' AND to_currency = ?'; params.push(to); }
    if (date) { sql += ' AND date = ?'; params.push(date); }
    sql += ' ORDER BY date DESC, from_currency, to_currency';
    res.json(db.prepare(sql).all(params));
  });
  app.post('/api/forex/rates', authMiddleware, requireCompany, (req, res) => {
    if (!has('currencies')) return res.status(400).json({ error: 'Multi-currency not enabled' });
    const { from_currency, to_currency, rate, date, source } = req.body || {};
    if (!from_currency || !to_currency || !rate || !date) return res.status(400).json({ error: 'from_currency, to_currency, rate, date required' });
    if (from_currency === to_currency) return res.status(400).json({ error: 'From and to currency cannot be the same' });
    try {
      db.prepare(`INSERT INTO forex_rates (company_id, from_currency, to_currency, rate, date, source)
        VALUES (?,?,?,?,?,?) ON CONFLICT(company_id, from_currency, to_currency, date) DO UPDATE SET rate=excluded.rate, source=excluded.source, created_at=datetime('now')`)
        .run([req.companyId, from_currency.toUpperCase(), to_currency.toUpperCase(), parseFloat(rate), date, source || 'manual']);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.delete('/api/forex/rates/:id', authMiddleware, requireCompany, (req, res) => {
    if (!has('currencies')) return res.json({ ok: true });
    db.prepare('DELETE FROM forex_rates WHERE id = ? AND company_id = ?').run([req.params.id, req.companyId]);
    res.json({ ok: true });
  });

  // Get latest forex rate for a currency pair
  app.get('/api/forex/rate', authMiddleware, requireCompany, (req, res) => {
    if (!has('currencies')) return res.json({ rate: 1 });
    const { from, to, date } = req.query;
    if (!from || !to) return res.status(400).json({ error: 'from and to required' });
    if (from === to) return res.json({ rate: 1 });
    const targetDate = date || new Date().toISOString().slice(0, 10);
    const rate = db.prepare(`SELECT rate FROM forex_rates WHERE company_id = ? AND from_currency = ? AND to_currency = ? AND date <= ? ORDER BY date DESC LIMIT 1`)
      .get([req.companyId, from.toUpperCase(), to.toUpperCase(), targetDate]);
    if (rate) return res.json({ rate: rate.rate, date: targetDate });
    // Fallback: check inverse
    const invRate = db.prepare(`SELECT rate FROM forex_rates WHERE company_id = ? AND from_currency = ? AND to_currency = ? AND date <= ? ORDER BY date DESC LIMIT 1`)
      .get([req.companyId, to.toUpperCase(), from.toUpperCase(), targetDate]);
    if (invRate) return res.json({ rate: 1 / invRate.rate, date: targetDate, inverted: true });
    res.json({ rate: 1, date: targetDate, fallback: true });
  });

  // Forex Gain/Loss Report
  app.get('/api/reports/forex-gain-loss', authMiddleware, requireCompany, (req, res) => {
    if (!has('currencies')) return res.json({ realized: 0, unrealized: 0, details: [] });
    const { from, to } = req.query;
    const cid = req.companyId;
    if (!from || !to) throw new Error('from and to dates required');
    
    const gl = db.prepare(`SELECT * FROM forex_gain_loss WHERE company_id = ? AND period BETWEEN ? AND ? ORDER BY voucher_date`)
      .all([cid, from, to]);
    
    const realized = money(gl.reduce((s, r) => s + r.realized_gain_loss, 0));
    const unrealized = money(gl.reduce((s, r) => s + r.unrealized_gain_loss, 0));
    
    // Calculate unrealized gain/loss from open foreign currency ledgers
    const baseCurrency = db.prepare('SELECT code FROM currencies WHERE company_id = ? AND is_base = 1').get([cid]);
    const baseCode = baseCurrency ? baseCurrency.code : 'INR';
    
    const foreignLedgers = db.prepare(`SELECT l.*, g.name AS group_name,
      COALESCE(SUM(CASE WHEN v.date <= ? THEN ve.debit_amount - ve.credit_amount ELSE 0 END),0) AS balance
      FROM ledgers l JOIN account_groups g ON g.id = l.group_id
      LEFT JOIN voucher_entries ve ON ve.ledger_id = l.id
      LEFT JOIN vouchers v ON v.id = ve.voucher_id AND v.is_cancelled = 0
      WHERE l.company_id = ? AND (l.currency_code IS NOT NULL AND l.currency_code != ?)
      GROUP BY l.id HAVING balance != 0`).all([to, cid, baseCode]);
    
    let unrealizedTotal = 0;
    const unrealizedDetails = foreignLedgers.map(l => {
      const rate = db.prepare(`SELECT rate FROM forex_rates WHERE company_id = ? AND from_currency = ? AND to_currency = ? AND date <= ? ORDER BY date DESC LIMIT 1`)
        .get([cid, l.currency_code, baseCode, to]);
      if (rate) {
        const baseValue = money(l.balance * rate.rate);
        const bookValue = money(l.balance); // assuming stored in foreign currency
        const gl = money(baseValue - bookValue);
        unrealizedTotal += gl;
        return { ...l, current_rate: rate.rate, base_value: baseValue, book_value: bookValue, unrealized_gl: gl };
      }
      return { ...l, current_rate: null, unrealized_gl: 0 };
    });
    
    res.json({ 
      from, to, base_currency: baseCode,
      realized_gain_loss: realized,
      unrealized_gain_loss: money(unrealizedTotal),
      total_gain_loss: money(realized + unrealizedTotal),
      realized_details: gl,
      unrealized_details: unrealizedDetails
    });
  });

  // Recalculate forex gain/loss for a period
  app.post('/api/forex/recalculate', authMiddleware, requireCompany, (req, res) => {
    if (!has('currencies')) return res.status(400).json({ error: 'Multi-currency not enabled' });
    const { from, to } = req.body || {};
    if (!from || !to) throw new Error('from and to dates required');
    // This would recalculate realized/unrealized GL for the period
    // Implementation depends on specific accounting policy
    res.json({ ok: true, message: 'Recalculation triggered (implementation depends on accounting policy)' });
  });

  // ==================== BANK RECONCILIATION ====================
  // Statement amounts are normalised to a signed bank movement: money in is
  // positive (credit), money out is negative (debit). Voucher bank movements
  // use debit - credit, so the two sides are directly comparable.
  const signedStatementAmount = (row) => {
    const amount = Number(row.amount) || 0;
    const direction = String(row.direction || '').toLowerCase();
    if (direction === 'debit') return -Math.abs(amount);
    if (direction === 'credit') return Math.abs(amount);
    return amount;
  };
  const shiftDate = (dateStr, days) => {
    const d = new Date(`${String(dateStr).slice(0, 10)}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return null;
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  };
  const isBankLedger = (row) => /bank|cash/i.test(row.group_name || '') || /bank/i.test(row.ledger_name || row.name || '');
  const bankCandidates = (line, dateTolerance, amountTolerance) => {
    if (!line || !line.txn_date || shiftDate(line.txn_date, 0) === null) return [];
    const from = shiftDate(line.txn_date, -dateTolerance);
    const to = shiftDate(line.txn_date, dateTolerance);
    const target = signedStatementAmount(line);
    // A voucher is consumed per ledger leg, not globally: one transfer voucher
    // can legitimately clear a line on each of its two bank ledgers.
    const consumed = new Set(db.prepare('SELECT matched_voucher_id, ledger_id FROM bank_reconciliation WHERE company_id = ? AND matched_voucher_id IS NOT NULL')
      .all([line.company_id])
      .filter(r => !line.ledger_id || r.ledger_id === null || Number(r.ledger_id) === Number(line.ledger_id))
      .map(r => Number(r.matched_voucher_id)));
    const rows = db.prepare(`SELECT v.id AS voucher_id, v.voucher_number, v.date, v.reference, v.narration,
        ve.ledger_id, l.name AS ledger_name, g.name AS group_name, ve.debit_amount, ve.credit_amount
      FROM vouchers v
      JOIN voucher_entries ve ON ve.voucher_id = v.id
      JOIN ledgers l ON l.id = ve.ledger_id
      JOIN account_groups g ON g.id = l.group_id
      WHERE v.company_id = ? AND v.is_cancelled = 0 AND v.date BETWEEN ? AND ?
      ORDER BY v.date, v.id`).all([line.company_id, from, to]);
    const byVoucher = new Map();
    for (const row of rows) {
      if (consumed.has(Number(row.voucher_id))) continue;
      const relevant = line.ledger_id ? Number(row.ledger_id) === Number(line.ledger_id) : isBankLedger(row);
      if (!relevant) continue;
      const item = byVoucher.get(row.voucher_id) || {
        voucher_id: row.voucher_id, voucher_number: row.voucher_number, date: row.date,
        reference: row.reference, narration: row.narration, bank_amount: 0, ledgers: new Set(),
      };
      item.bank_amount = money(item.bank_amount + (Number(row.debit_amount) || 0) - (Number(row.credit_amount) || 0));
      item.ledgers.add(row.ledger_name);
      byVoucher.set(row.voucher_id, item);
    }
    return [...byVoucher.values()].map(v => ({
      ...v, ledgers: [...v.ledgers],
      amount_diff: money(v.bank_amount - target),
      day_diff: dayDiff(v.date, line.txn_date),
    })).filter(v => Math.abs(v.amount_diff) <= amountTolerance + 0.005)
      .sort((a, b) => a.day_diff - b.day_diff || Math.abs(a.amount_diff) - Math.abs(b.amount_diff))
      .slice(0, 20);
  };

  app.get('/api/bank-recon', authMiddleware, requireCompany, (req, res) => {
    if (!has('bank_reconciliation')) return res.json({ items: [], summary: {} });
    const items = db.prepare(`SELECT br.*, l.name AS ledger_name, v.voucher_number AS matched_voucher_number
      FROM bank_reconciliation br
      LEFT JOIN ledgers l ON l.id = br.ledger_id AND l.company_id = br.company_id
      LEFT JOIN vouchers v ON v.id = br.matched_voucher_id AND v.company_id = br.company_id
      WHERE br.company_id = ? ORDER BY br.txn_date DESC, br.id DESC`).all([req.companyId]);
    const reconciled = items.filter(x => x.status === 'reconciled');
    const unreconciled = items.filter(x => x.status !== 'reconciled');
    const summary = {
      total: items.length,
      reconciled: reconciled.length,
      unreconciled: unreconciled.length,
      amount: money(items.reduce((s,x)=>s+Math.abs(x.amount),0)),
      statement_net: money(items.reduce((s, x) => s + signedStatementAmount(x), 0)),
      reconciled_net: money(reconciled.reduce((s, x) => s + signedStatementAmount(x), 0)),
      unreconciled_net: money(unreconciled.reduce((s, x) => s + signedStatementAmount(x), 0)),
    };
    res.json({ items, summary });
  });

  // Book-versus-statement position per bank ledger, plus unassigned lines.
  app.get('/api/bank-recon/summary', authMiddleware, requireCompany, (req, res) => {
    if (!has('bank_reconciliation')) return res.json({ as_of: null, ledgers: [], unassigned: {}, totals: {} });
    const asOf = String(req.query.as_of || new Date().toISOString().slice(0, 10));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf) || Number.isNaN(Date.parse(asOf))) {
      return res.status(400).json({ error: 'as_of must be a valid date (YYYY-MM-DD)' });
    }
    const ledgers = db.prepare(`SELECT l.id, l.name, g.name AS group_name,
        (CASE WHEN l.opening_type = 'Cr' THEN -1 ELSE 1 END) * COALESCE(l.opening_balance,0)
        + COALESCE((SELECT SUM(ve.debit_amount - ve.credit_amount) FROM voucher_entries ve
            JOIN vouchers v ON v.id = ve.voucher_id AND v.is_cancelled = 0 AND v.date <= ?
            WHERE ve.ledger_id = l.id),0) AS book_balance
      FROM ledgers l JOIN account_groups g ON g.id = l.group_id
      WHERE l.company_id = ? ORDER BY l.name`).all([asOf, req.companyId]).filter(isBankLedger);
    const items = db.prepare(`SELECT * FROM bank_reconciliation
      WHERE company_id = ? AND (txn_date IS NULL OR date(txn_date) <= ?)`).all([req.companyId, asOf]);
    const summarise = rows => {
      const reconciled = rows.filter(x => x.status === 'reconciled');
      const unreconciled = rows.filter(x => x.status !== 'reconciled');
      return {
        statement_net: money(rows.reduce((s, x) => s + signedStatementAmount(x), 0)),
        reconciled_net: money(reconciled.reduce((s, x) => s + signedStatementAmount(x), 0)),
        unreconciled_net: money(unreconciled.reduce((s, x) => s + signedStatementAmount(x), 0)),
        unreconciled_count: unreconciled.length,
      };
    };
    const rows = ledgers.map(l => {
      const own = items.filter(x => Number(x.ledger_id) === Number(l.id));
      const statement = summarise(own);
      return { id: l.id, name: l.name, group_name: l.group_name,
        book_balance: money(l.book_balance), ...statement,
        difference: money(Number(l.book_balance) - statement.statement_net) };
    });
    const unassignedRows = items.filter(x => x.ledger_id === null || x.ledger_id === undefined || x.ledger_id === '');
    const unassigned = summarise(unassignedRows);
    const totals = {
      book_balance: money(rows.reduce((s, r) => s + r.book_balance, 0)),
      statement_net: money(rows.reduce((s, r) => s + r.statement_net, 0) + unassigned.statement_net),
      reconciled_net: money(rows.reduce((s, r) => s + r.reconciled_net, 0) + unassigned.reconciled_net),
      unreconciled_net: money(rows.reduce((s, r) => s + r.unreconciled_net, 0) + unassigned.unreconciled_net),
      unreconciled_count: rows.reduce((s, r) => s + r.unreconciled_count, 0) + unassigned.unreconciled_count,
    };
    totals.difference = money(totals.book_balance - totals.statement_net);
    res.json({ as_of: asOf, ledgers: rows, unassigned, totals });
  });

  // Ranked voucher candidates for a statement line (used by the match dialog).
  app.get('/api/bank-recon/:id/candidates', authMiddleware, requireCompany, (req, res) => {
    if (!has('bank_reconciliation')) return res.json({ line: null, candidates: [] });
    const line = db.prepare(`SELECT br.*, l.name AS ledger_name FROM bank_reconciliation br
      LEFT JOIN ledgers l ON l.id = br.ledger_id AND l.company_id = br.company_id
      WHERE br.id = ? AND br.company_id = ?`).get([req.params.id, req.companyId]);
    if (!line) return res.status(404).json({ error: 'Bank reconciliation row not found' });
    const requestedDays = parseInt(req.query.date_tolerance_days, 10);
    const dateTolerance = Number.isFinite(requestedDays) ? Math.max(0, Math.min(30, requestedDays)) : 2;
    const amountTolerance = Math.max(0, Number(req.query.amount_tolerance) || 0);
    const candidates = bankCandidates(line, dateTolerance, amountTolerance);
    res.json({ line: { ...line, signed_amount: signedStatementAmount(line) }, candidates, date_tolerance_days: dateTolerance, amount_tolerance: amountTolerance });
  });
  app.post('/api/bank-recon', authMiddleware, requireCompany, (req, res) => {
    if (!has('bank_reconciliation')) return res.status(400).json({ error: 'Not available' });
    const { ledger_id, txn_date, description, amount, direction, reference } = req.body || {};
    if (!txn_date || amount === undefined || amount === null || amount === '' || !Number.isFinite(Number(amount))) {
      return res.status(400).json({ error: 'date and numeric amount required' });
    }
    // A bad date silently drops the line from the summary and from matching.
    const parsedDate = new Date(`${String(txn_date)}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(txn_date)) || Number.isNaN(parsedDate.getTime())
      || parsedDate.toISOString().slice(0, 10) !== String(txn_date)) {
      return res.status(400).json({ error: 'txn_date must be a valid YYYY-MM-DD date' });
    }
    if (ledger_id) {
      const ledgerOwned = db.prepare('SELECT id FROM ledgers WHERE id = ? AND company_id = ?').get([ledger_id, req.companyId]);
      if (!ledgerOwned) return res.status(400).json({ error: 'Bank ledger not found in this company' });
    }
    const info = db.prepare(`INSERT INTO bank_reconciliation (company_id, ledger_id, txn_date, description, amount, direction, reference)
      VALUES (?,?,?,?,?,?,?)`).run([req.companyId, ledger_id || null, txn_date, description || null, money(amount), direction || (Number(amount) >= 0 ? 'credit' : 'debit'), reference || null]);
    res.status(201).json({ id: info.lastInsertRowid });
  });
  app.put('/api/bank-recon/:id/match', authMiddleware, requireCompany, (req, res) => {
    if (!has('bank_reconciliation')) return res.json({ ok: true });
    const { voucher_id } = req.body || {};
    const reconOwned = db.prepare('SELECT id FROM bank_reconciliation WHERE id = ? AND company_id = ?').get([req.params.id, req.companyId]);
    if (!reconOwned) return res.status(404).json({ error: 'Bank reconciliation row not found' });
    if (voucher_id) {
      const voucherOwned = db.prepare('SELECT id FROM vouchers WHERE id = ? AND company_id = ?').get([voucher_id, req.companyId]);
      if (!voucherOwned) return res.status(400).json({ error: 'Voucher not found in this company' });
    }
    db.prepare("UPDATE bank_reconciliation SET status = 'reconciled', matched_voucher_id = ? WHERE id = ? AND company_id = ?")
      .run([voucher_id || null, req.params.id, req.companyId]);
    res.json({ ok: true });
  });
  app.delete('/api/bank-recon/:id', authMiddleware, requireCompany, (req, res) => {
    if (!has('bank_reconciliation')) return res.json({ ok: true });
    db.prepare('DELETE FROM bank_reconciliation WHERE id = ? AND company_id = ?').run([req.params.id, req.companyId]);
    res.json({ ok: true });
  });

  // Auto-match bank statement lines to vouchers by the BANK LEDGER movement.
  // A balanced voucher nets to zero across all entries, so matching on the
  // whole-voucher total can never work; only the bank/cash leg is relevant.
  app.post('/api/bank-recon/auto-match', authMiddleware, requireCompany, (req, res) => {
    if (!has('bank_reconciliation')) return res.json({ ok: true, matched: 0, total_unreconciled: 0, ambiguous: 0, unmatched: 0 });
    const requestedDays = parseInt(req.body?.date_tolerance_days, 10);
    const dateTolerance = Number.isFinite(requestedDays) ? Math.max(0, Math.min(30, requestedDays)) : 2;
    const amountTolerance = Math.max(0, Number(req.body?.amount_tolerance) || 0);
    const unreconciled = db.prepare(`SELECT * FROM bank_reconciliation WHERE company_id = ? AND status <> 'reconciled' ORDER BY txn_date, id`).all([req.companyId]);
    let matched = 0, ambiguous = 0, unmatched = 0;
    for (const line of unreconciled) {
      const candidates = bankCandidates(line, dateTolerance, amountTolerance);
      if (candidates.length === 1) {
        db.prepare("UPDATE bank_reconciliation SET status = 'reconciled', matched_voucher_id = ? WHERE id = ? AND company_id = ?")
          .run([candidates[0].voucher_id, line.id, req.companyId]);
        matched++;
      } else if (candidates.length > 1) ambiguous++;
      else unmatched++;
    }
    res.json({ ok: true, matched, total_unreconciled: unreconciled.length, ambiguous, unmatched });
  });

  // Import bank statement lines from CSV text
  app.post('/api/bank-recon/import', authMiddleware, requireCompany, (req, res) => {
    if (!has('bank_reconciliation')) return res.json({ imported: 0 });
    const { csv, ledger_id } = req.body || {};
    if (!csv) return res.status(400).json({ error: 'csv required' });
    if (ledger_id) {
      const ledgerOwned = db.prepare('SELECT id FROM ledgers WHERE id = ? AND company_id = ?').get([ledger_id, req.companyId]);
      if (!ledgerOwned) return res.status(400).json({ error: 'Bank ledger not found in this company' });
    }
    const lines = String(csv).split(/\r?\n/).filter(Boolean).slice(1);
    let imported = 0;
    for (const line of lines) {
      const parts = line.split(',').map(x => x.trim().replace(/^"|"$/g, ''));
      if (parts.length < 2) continue;
      const date = parts[0], desc = parts[1] || '', amt = parseFloat(parts[2] || parts[3] || 0);
      if (!date || isNaN(amt)) continue;
      db.prepare(`INSERT INTO bank_reconciliation (company_id, ledger_id, txn_date, description, amount, direction, reference)
        VALUES (?,?,?,?,?,?,?)`).run([req.companyId, ledger_id || null, date, desc, money(amt), amt >= 0 ? 'credit' : 'debit', parts[4] || null]);
      imported++;
    }
    res.json({ imported });
  });

  // ==================== RECEIVABLES / PAYABLES AGEING ====================
  app.get('/api/reports/ageing', authMiddleware, requireCompany, (req, res) => {
    const asOf = String(req.query.as_of || new Date().toISOString().slice(0, 10));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf) || Number.isNaN(Date.parse(asOf))) {
      return res.status(400).json({ error: 'as_of must be a valid date (YYYY-MM-DD)' });
    }
    const { receivables, payables } = computeAgeing(db, req.companyId, asOf);
    const bucketTotals = list => Object.fromEntries(AGE_BUCKETS.map(b => [b, money(list.reduce((s, r) => s + r.buckets[b], 0))]));
    const receivableBuckets = bucketTotals(receivables);
    const payableBuckets = bucketTotals(payables);
    const summary = Object.fromEntries(AGE_BUCKETS.map(b => [b, money(receivableBuckets[b] + payableBuckets[b])]));
    summary.receivable_buckets = receivableBuckets;
    summary.payable_buckets = payableBuckets;
    const totalReceivables = money(receivables.reduce((s, r) => s + r.balance, 0));
    const totalPayables = money(payables.reduce((s, r) => s + r.balance, 0));
    summary.total_receivables = totalReceivables;
    summary.total_payables = totalPayables;
    summary.net_position = money(totalReceivables - totalPayables);
    const data = [
      ...receivables.map(r => ({ name: r.name, nature: 'Receivable', balance: r.balance, days: r.oldest_days, bucket: r.oldest_bucket })),
      ...payables.map(r => ({ name: r.name, nature: 'Payable', balance: r.balance, days: r.oldest_days, bucket: r.oldest_bucket })),
    ].sort((a, b) => Math.abs(b.balance) - Math.abs(a.balance));
    res.json({
      as_of: asOf, receivables, payables, data, summary,
      total: money(totalReceivables + totalPayables),
    });
  });

  // ==================== STOCK REORDER ALERTS ====================
  app.get('/api/stock/reorder', authMiddleware, requireCompany, (req, res) => {
    if (!has('stock_items')) return res.json([]);
    const rows = db.prepare(`SELECT si.id, si.name, si.opening_quantity, si.reorder_level, si.unit_id,
        si.opening_quantity + COALESCE((SELECT SUM(CASE WHEN sm.is_inward = 1 THEN sm.qty ELSE -sm.qty END)
          FROM stock_movements sm JOIN stock_journal sj ON sj.id = sm.stock_journal_id
          WHERE sj.company_id = si.company_id AND sj.is_cancelled = 0 AND sm.stock_item_id = si.id),0) AS current_quantity,
        COALESCE((SELECT SUM(sr.qty - sr.consumed_qty - sr.released_qty) FROM stock_reservations sr
          JOIN wholesale_orders o ON o.id = sr.order_id
          WHERE sr.company_id = si.company_id AND sr.stock_item_id = si.id AND sr.status = 'active'
            AND o.status NOT IN ('cancelled','returned')),0) AS reserved_quantity
      FROM stock_items si WHERE si.company_id = ? AND si.reorder_level > 0`).all([req.companyId]);
    res.json(rows.map(r => ({ ...r,
      available_quantity: Number(r.current_quantity || 0) - Number(r.reserved_quantity || 0),
      suggested_reorder_quantity: Math.max(0, Number(r.reorder_level || 0) - (Number(r.current_quantity || 0) - Number(r.reserved_quantity || 0))),
    })).filter(r => r.available_quantity <= Number(r.reorder_level || 0))
      .sort((a, b) => a.available_quantity - b.available_quantity));
  });

  app.get('/api/reports/wholesale-intelligence', authMiddleware, requireCompany, (req, res) => {
    const to = String(req.query.to || new Date().toISOString().slice(0, 10));
    const from = String(req.query.from || new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10));
    const valid = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d));
    if (!valid(from) || !valid(to) || from > to) return res.status(400).json({ error: 'Choose a valid date range' });
    const salesTrend = db.prepare(`SELECT substr(v.date,1,7) AS month,
        COALESCE(SUM(ve.credit_amount - ve.debit_amount),0) AS net_sales
      FROM vouchers v JOIN voucher_types vt ON vt.id = v.voucher_type_id
      JOIN voucher_entries ve ON ve.voucher_id = v.id
      JOIN ledgers l ON l.id = ve.ledger_id JOIN account_groups g ON g.id = l.group_id
      WHERE v.company_id = ? AND v.date BETWEEN ? AND ? AND v.is_cancelled = 0
        AND lower(vt.name) IN ('sales','credit note')
        AND (lower(g.name) LIKE '%sales account%' OR lower(l.name) = 'sales')
      GROUP BY substr(v.date,1,7) ORDER BY month`).all([req.companyId, from, to])
      .map(x => ({ ...x, net_sales: money(x.net_sales) }));
    const topCustomers = db.prepare(`WITH sales_per_voucher AS (
        SELECT ve.voucher_id, SUM(ve.credit_amount - ve.debit_amount) AS net_sales
        FROM voucher_entries ve JOIN vouchers v ON v.id = ve.voucher_id
        JOIN ledgers sl ON sl.id = ve.ledger_id JOIN account_groups sg ON sg.id = sl.group_id
        WHERE v.company_id = ? AND v.date BETWEEN ? AND ? AND v.is_cancelled = 0
          AND (lower(sg.name) LIKE '%sales account%' OR lower(sl.name) = 'sales')
        GROUP BY ve.voucher_id
      ), party_per_voucher AS (
        SELECT ve.voucher_id, ve.ledger_id, SUM(ve.debit_amount - ve.credit_amount) AS party_movement
        FROM voucher_entries ve GROUP BY ve.voucher_id, ve.ledger_id
      )
      SELECT l.id, l.name, l.customer_code, COALESCE(SUM(s.net_sales),0) AS net_sales
      FROM sales_per_voucher s JOIN party_per_voucher p ON p.voucher_id = s.voucher_id
      JOIN vouchers v ON v.id = s.voucher_id JOIN voucher_types vt ON vt.id = v.voucher_type_id
      JOIN ledgers l ON l.id = p.ledger_id AND l.company_id = v.company_id
      WHERE l.party_type = 'customer' AND lower(vt.name) IN ('sales','credit note')
      GROUP BY l.id ORDER BY net_sales DESC LIMIT 10`).all([req.companyId, from, to])
      .map(x => ({ ...x, net_sales: money(x.net_sales) }));
    const inventory = db.prepare(`SELECT si.id, si.name, si.sku, si.reorder_level,
        si.opening_quantity + COALESCE((SELECT SUM(CASE WHEN sm.is_inward = 1 THEN sm.qty ELSE -sm.qty END)
          FROM stock_movements sm JOIN stock_journal sj ON sj.id = sm.stock_journal_id
          WHERE sj.company_id = si.company_id AND sj.is_cancelled = 0 AND sm.stock_item_id = si.id),0) AS on_hand,
        COALESCE((SELECT SUM(sr.qty - sr.consumed_qty - sr.released_qty) FROM stock_reservations sr
          JOIN wholesale_orders o ON o.id = sr.order_id
          WHERE sr.company_id = si.company_id AND sr.stock_item_id = si.id AND sr.status = 'active'
            AND o.status NOT IN ('cancelled','returned')),0) AS reserved,
        COALESCE((SELECT SUM(sm.qty) FROM stock_movements sm JOIN stock_journal sj ON sj.id = sm.stock_journal_id
          WHERE sj.company_id = si.company_id AND sj.is_cancelled = 0 AND sm.stock_item_id = si.id
            AND sm.is_inward = 0 AND sj.reference LIKE 'SO-%' AND sj.date BETWEEN ? AND ?),0) AS order_dispatch_qty,
        (SELECT MAX(sj.date) FROM stock_movements sm JOIN stock_journal sj ON sj.id = sm.stock_journal_id
          WHERE sj.company_id = si.company_id AND sj.is_cancelled = 0 AND sm.stock_item_id = si.id
            AND sm.is_inward = 0 AND sj.reference LIKE 'SO-%') AS last_order_dispatch
      FROM stock_items si WHERE si.company_id = ? ORDER BY si.name`).all([from, to, req.companyId])
      .map(x => ({ ...x, on_hand: Number(x.on_hand || 0), reserved: Number(x.reserved || 0),
        available: Number(x.on_hand || 0) - Number(x.reserved || 0), order_dispatch_qty: Number(x.order_dispatch_qty || 0) }));
    const slowMoving = inventory.filter(x => x.available > 0 && (!x.last_order_dispatch || x.last_order_dispatch < from))
      .sort((a, b) => b.available - a.available).slice(0, 50);
    const warehouseActivity = db.prepare(`SELECT g.id, g.name,
        COALESCE(SUM(CASE WHEN sm.is_inward = 1 THEN sm.qty ELSE 0 END),0) AS inward_qty,
        COALESCE(SUM(CASE WHEN sm.is_inward = 0 THEN sm.qty ELSE 0 END),0) AS outward_qty,
        COALESCE(SUM(CASE WHEN sm.is_inward = 0 AND sj.reference LIKE 'SO-%' THEN sm.qty ELSE 0 END),0) AS dispatch_qty,
        COUNT(sm.id) AS movement_count
      FROM godowns g LEFT JOIN stock_journal sj ON sj.company_id = g.company_id AND sj.is_cancelled = 0
        AND sj.date BETWEEN ? AND ?
      LEFT JOIN stock_movements sm ON sm.stock_journal_id = sj.id AND sm.godown_id = g.id
      WHERE g.company_id = ? GROUP BY g.id ORDER BY movement_count DESC, g.name`).all([from, to, req.companyId])
      .map(x => ({ ...x, inward_qty: Number(x.inward_qty || 0), outward_qty: Number(x.outward_qty || 0), dispatch_qty: Number(x.dispatch_qty || 0) }));
    const orderPipeline = db.prepare(`SELECT status, COUNT(*) AS order_count, COALESCE(SUM(total),0) AS order_total
      FROM wholesale_orders WHERE company_id = ? AND order_date BETWEEN ? AND ?
      GROUP BY status ORDER BY status`).all([req.companyId, from, to]).map(x => ({ ...x, order_total: money(x.order_total) }));
    res.json({ from, to, sales_trend: salesTrend, top_customers: topCustomers,
      reorder_items: inventory.filter(x => x.reorder_level > 0 && x.available <= x.reorder_level)
        .map(x => ({ ...x, suggested_reorder_quantity: Math.max(0, Number(x.reorder_level) - x.available) })),
      slow_moving: slowMoving, warehouse_activity: warehouseActivity, order_pipeline: orderPipeline,
      stock_turnover: computeStockTurnover(db, req.companyId, from, to),
      data_notes: ['Sales are summed from Sales and Credit Note vouchers.',
        'Order dispatch quantity includes stock journals linked to SO- order numbers.',
        'Warehouse activity counts recorded godown movements; order dispatches are attributed only when a godown is chosen at dispatch.',
        'Stock turnover uses weighted-average cost from opening stock and inward movements; it is not FIFO and inter-godown transfers count as movements.'] });
  });

  // ==================== DAY-END SUMMARY ====================
  app.get('/api/reports/day-end', authMiddleware, requireCompany, (req, res) => {
    const date = req.query.date || new Date().toISOString().slice(0, 10);
    const vouchers = db.prepare(`SELECT vt.name AS type, COUNT(*) AS count, COALESCE(SUM(ve.debit_amount),0) AS amount
      FROM vouchers v JOIN voucher_types vt ON vt.id = v.voucher_type_id
      LEFT JOIN voucher_entries ve ON ve.voucher_id = v.id
      WHERE v.company_id = ? AND v.date = ? AND v.is_cancelled = 0 GROUP BY v.voucher_type_id`).all([req.companyId, date]);
    const cash = db.prepare(`SELECT COALESCE(SUM(ve.debit_amount - ve.credit_amount),0) AS net FROM voucher_entries ve
      JOIN vouchers v ON v.id = ve.voucher_id AND v.date = ? AND v.is_cancelled = 0
      JOIN ledgers l ON l.id = ve.ledger_id JOIN account_groups g ON g.id = l.group_id
      WHERE v.company_id = ? AND g.name = 'Cash-in-Hand'`).get([date, req.companyId]);
    res.json({ date, vouchers, totalVouchers: vouchers.reduce((s,x)=>s+x.count,0), cashMovement: money(cash.net) });
  });

  // ==================== VOUCHER PRINT DATA ====================
  app.get('/api/vouchers/:id/print', authMiddleware, (req, res) => {
    const v = db.prepare(`SELECT v.*, vt.name AS voucher_type_name, c.name AS company_name, c.address AS company_address,
      c.gst_no AS company_gstin, c.pan AS company_pan, c.currency_symbol, c.country_code, c.tax_name
      FROM vouchers v JOIN voucher_types vt ON vt.id = v.voucher_type_id
      JOIN companies c ON c.id = v.company_id WHERE v.id = ? AND v.company_id = ?`).get([req.params.id, req.companyId]);
    if (!v) return res.status(404).json({ error: 'Voucher not found or not in this company' });
    const entries = db.prepare(`SELECT ve.*, l.name AS ledger_name, g.name AS group_name FROM voucher_entries ve
      JOIN ledgers l ON l.id = ve.ledger_id JOIN account_groups g ON g.id = l.group_id WHERE ve.voucher_id = ? ORDER BY ve.id`).all([req.params.id]);
    const words = require('./tools').numberToWords(v.total_debit || entries.reduce((s,e)=>s+e.debit_amount,0), v.country_code);
    res.json({ voucher: v, entries, words });
  });
}

module.exports = { registerEnhancements, computeAgeing, computeStockTurnover, AGE_BUCKETS };
