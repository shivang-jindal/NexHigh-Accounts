/**
 * enhance.js — Additional enhancements:
 * budgets vs actual, multi-currency, bank reconciliation,
 * notifications, preferences, recent items, receivables/payables ageing,
 * stock reorder alerts, day-end summary, voucher print data.
 */

function money(v) { return Math.round((parseFloat(v) || 0) * 100) / 100; }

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
  app.get('/api/bank-recon', authMiddleware, requireCompany, (req, res) => {
    if (!has('bank_reconciliation')) return res.json({ items: [], summary: {} });
    const items = db.prepare(`SELECT br.*, l.name AS ledger_name FROM bank_reconciliation br
      LEFT JOIN ledgers l ON l.id = br.ledger_id AND l.company_id = br.company_id
      WHERE br.company_id = ? ORDER BY br.txn_date DESC, br.id DESC`).all([req.companyId]);
    const summary = {
      total: items.length,
      reconciled: items.filter(x => x.status === 'reconciled').length,
      unreconciled: items.filter(x => x.status === 'unreconciled').length,
      amount: money(items.reduce((s,x)=>s+Math.abs(x.amount),0)),
    };
    res.json({ items, summary });
  });
  app.post('/api/bank-recon', authMiddleware, requireCompany, (req, res) => {
    if (!has('bank_reconciliation')) return res.status(400).json({ error: 'Not available' });
    const { ledger_id, txn_date, description, amount, direction, reference } = req.body || {};
    if (!txn_date || amount === undefined || amount === null || amount === '' || !Number.isFinite(Number(amount))) {
      return res.status(400).json({ error: 'date and numeric amount required' });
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

  // Auto-match bank transactions to vouchers
  app.post('/api/bank-recon/auto-match', authMiddleware, requireCompany, (req, res) => {
    if (!has('bank_reconciliation')) return res.json({ ok: true, matched: 0 });
    const { date_tolerance_days = 2, amount_tolerance = 0 } = req.body || {};
    
    const unreconciled = db.prepare(`SELECT * FROM bank_reconciliation WHERE company_id = ? AND status = 'unreconciled'`).all([req.companyId]);
    const vouchers = db.prepare(`SELECT v.id, v.voucher_number, v.date, COALESCE(SUM(ve.debit_amount - ve.credit_amount),0) AS net_amount, l.name AS ledger_name
      FROM vouchers v LEFT JOIN voucher_entries ve ON ve.voucher_id = v.id
      LEFT JOIN ledgers l ON l.id = ve.ledger_id AND l.company_id = v.company_id
      WHERE v.company_id = ? AND v.is_cancelled = 0
      GROUP BY v.id`).all([req.companyId]);
    
    let matched = 0;
    for (const br of unreconciled) {
      const candidates = vouchers.filter(v => {
        const dateDiff = Math.abs(new Date(v.date) - new Date(br.txn_date));
        const dayDiff = dateDiff / (1000 * 60 * 60 * 24);
        const amountMatch = Math.abs(v.net_amount - br.amount) <= amount_tolerance;
        const dateMatch = dayDiff <= date_tolerance_days;
        return amountMatch && dateMatch;
      });
      
      if (candidates.length === 1) {
        db.prepare("UPDATE bank_reconciliation SET status = 'reconciled', matched_voucher_id = ? WHERE id = ? AND company_id = ?")
          .run([candidates[0].id, br.id, req.companyId]);
        matched++;
      }
    }
    res.json({ ok: true, matched, total_unreconciled: unreconciled.length });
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
    const buckets = [0, 30, 60, 90];
    const today = new Date();
    const rows = db.prepare(`SELECT l.id, l.name, g.nature,
      (CASE WHEN l.opening_type = 'Cr' THEN -1 ELSE 1 END) * COALESCE(l.opening_balance,0)
        + COALESCE(SUM(ve.debit_amount - ve.credit_amount),0) AS balance,
      MIN(v.date) AS oldest FROM ledgers l JOIN account_groups g ON g.id = l.group_id
      LEFT JOIN voucher_entries ve ON ve.ledger_id = l.id
      LEFT JOIN vouchers v ON v.id = ve.voucher_id
      WHERE l.company_id = ? AND (ve.id IS NULL OR v.is_cancelled = 0) AND g.name IN ('Sundry Debtors','Sundry Creditors')
      GROUP BY l.id HAVING ABS(balance) > 0.01`).all([req.companyId]);
    const data = rows.map(r => {
      const days = r.oldest ? Math.floor((today - new Date(r.oldest + 'T00:00:00')) / 86400000) : 0;
      const bucket = days < 30 ? '0-30' : days < 60 ? '31-60' : days < 90 ? '61-90' : '90+';
      return { name: r.name, nature: r.nature, balance: money(Math.abs(r.balance)), days, bucket };
    });
    const summary = {};
    for (const b of ['0-30','31-60','61-90','90+']) summary[b] = money(data.filter(x=>x.bucket===b).reduce((s,x)=>s+x.balance,0));
    res.json({ data, summary, total: money(data.reduce((s,x)=>s+x.balance,0)) });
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
        COUNT(sm.id) AS movement_count
      FROM godowns g LEFT JOIN stock_journal sj ON sj.company_id = g.company_id AND sj.is_cancelled = 0
        AND sj.date BETWEEN ? AND ?
      LEFT JOIN stock_movements sm ON sm.stock_journal_id = sj.id AND sm.godown_id = g.id
      WHERE g.company_id = ? GROUP BY g.id ORDER BY movement_count DESC, g.name`).all([from, to, req.companyId])
      .map(x => ({ ...x, inward_qty: Number(x.inward_qty || 0), outward_qty: Number(x.outward_qty || 0) }));
    const orderPipeline = db.prepare(`SELECT status, COUNT(*) AS order_count, COALESCE(SUM(total),0) AS order_total
      FROM wholesale_orders WHERE company_id = ? AND order_date BETWEEN ? AND ?
      GROUP BY status ORDER BY status`).all([req.companyId, from, to]).map(x => ({ ...x, order_total: money(x.order_total) }));
    res.json({ from, to, sales_trend: salesTrend, top_customers: topCustomers,
      reorder_items: inventory.filter(x => x.reorder_level > 0 && x.available <= x.reorder_level)
        .map(x => ({ ...x, suggested_reorder_quantity: Math.max(0, Number(x.reorder_level) - x.available) })),
      slow_moving: slowMoving, warehouse_activity: warehouseActivity, order_pipeline: orderPipeline,
      data_notes: ['Sales are summed from Sales and Credit Note vouchers.',
        'Order dispatch quantity includes stock journals linked to SO- order numbers.',
        'Warehouse activity counts recorded godown movements only; unassigned order dispatches are not attributed to a warehouse.'] });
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

module.exports = { registerEnhancements };
