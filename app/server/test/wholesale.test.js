const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const initSqlJs = require('sql.js');
const registerModules = require('../modules');
const { registerEnhancements } = require('../enhance');

function createDb(sqlDb) {
  return {
    prepare(sql) {
      return {
        get(params = []) {
          const stmt = sqlDb.prepare(sql);
          try { if (params.length) stmt.bind(params); return stmt.step() ? stmt.getAsObject() : null; }
          finally { stmt.free(); }
        },
        all(params = []) {
          const stmt = sqlDb.prepare(sql), rows = [];
          try { if (params.length) stmt.bind(params); while (stmt.step()) rows.push(stmt.getAsObject()); return rows; }
          finally { stmt.free(); }
        },
        run(params = []) {
          sqlDb.run(sql, params);
          const changes = sqlDb.getRowsModified();
          const row = sqlDb.exec('SELECT last_insert_rowid() AS id')[0]?.values[0]?.[0];
          return { lastInsertRowid: row, changes };
        },
      };
    },
    transaction(fn) {
      return (...args) => {
        sqlDb.exec('BEGIN');
        try { const result = fn(...args); sqlDb.exec('COMMIT'); return result; }
        catch (error) { sqlDb.exec('ROLLBACK'); throw error; }
      };
    },
  };
}

test('wholesale order reserves stock and posts linked dispatch, invoice, payment, and return records', async t => {
  const SQL = await initSqlJs();
  const sqlDb = new SQL.Database();
  sqlDb.exec(`PRAGMA foreign_keys = ON;
    CREATE TABLE companies (id INTEGER PRIMARY KEY, tax_name TEXT);
    CREATE TABLE account_groups (id INTEGER PRIMARY KEY, company_id INTEGER, name TEXT, parent_id INTEGER);
    CREATE TABLE ledgers (id INTEGER PRIMARY KEY, company_id INTEGER, group_id INTEGER, name TEXT,
      opening_balance REAL DEFAULT 0, opening_type TEXT DEFAULT 'Dr', party_type TEXT, customer_code TEXT, supplier_code TEXT,
      credit_limit REAL DEFAULT 0, credit_period_days INTEGER DEFAULT 0);
    CREATE TABLE voucher_types (id INTEGER PRIMARY KEY, company_id INTEGER, name TEXT, prefix TEXT, next_number INTEGER, is_active INTEGER DEFAULT 1);
    CREATE TABLE vouchers (id INTEGER PRIMARY KEY AUTOINCREMENT, company_id INTEGER, voucher_type_id INTEGER, voucher_number TEXT, date TEXT, reference TEXT, narration TEXT, is_cancelled INTEGER DEFAULT 0, created_at TEXT);
    CREATE TABLE voucher_entries (id INTEGER PRIMARY KEY AUTOINCREMENT, voucher_id INTEGER, ledger_id INTEGER, particulars TEXT, debit_amount REAL, credit_amount REAL, cost_center_id INTEGER);
    CREATE TABLE stock_items (id INTEGER PRIMARY KEY, company_id INTEGER, name TEXT, opening_quantity REAL, opening_rate REAL, opening_value REAL, gst_rate REAL, reorder_level REAL DEFAULT 0,
      sku TEXT, barcode TEXT, material TEXT, color TEXT, design TEXT);
    CREATE TABLE godowns (id INTEGER PRIMARY KEY, company_id INTEGER, name TEXT);
    CREATE TABLE stock_journal (id INTEGER PRIMARY KEY AUTOINCREMENT, company_id INTEGER, journal_number TEXT, date TEXT, reference TEXT, narration TEXT, is_cancelled INTEGER DEFAULT 0);
    CREATE TABLE stock_movements (id INTEGER PRIMARY KEY AUTOINCREMENT, stock_journal_id INTEGER, stock_item_id INTEGER, is_inward INTEGER, qty REAL, rate REAL, amount REAL, godown_id INTEGER);
    CREATE TABLE period_locks (id INTEGER PRIMARY KEY, company_id INTEGER, from_date TEXT, to_date TEXT);
    CREATE TABLE wholesale_orders (id INTEGER PRIMARY KEY AUTOINCREMENT, company_id INTEGER, customer_ledger_id INTEGER, order_number TEXT, order_date TEXT, expected_date TEXT, due_date TEXT, status TEXT, reference TEXT, notes TEXT, subtotal REAL DEFAULT 0, tax_total REAL DEFAULT 0, total REAL DEFAULT 0, invoice_voucher_id INTEGER, created_by TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE wholesale_order_lines (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER, stock_item_id INTEGER, description TEXT, qty REAL, unit_rate REAL, gst_rate REAL, line_subtotal REAL, line_tax REAL, qty_reserved REAL DEFAULT 0, qty_dispatched REAL DEFAULT 0, qty_returned REAL DEFAULT 0);
    CREATE TABLE stock_reservations (id INTEGER PRIMARY KEY AUTOINCREMENT, company_id INTEGER, order_id INTEGER, order_line_id INTEGER, stock_item_id INTEGER, qty REAL, consumed_qty REAL DEFAULT 0, released_qty REAL DEFAULT 0, status TEXT DEFAULT 'active', created_at TEXT DEFAULT CURRENT_TIMESTAMP, closed_at TEXT);
    CREATE TABLE wholesale_order_events (id INTEGER PRIMARY KEY AUTOINCREMENT, company_id INTEGER, order_id INTEGER, action TEXT, from_status TEXT, to_status TEXT, details TEXT, actor TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE wholesale_order_payments (id INTEGER PRIMARY KEY AUTOINCREMENT, company_id INTEGER, order_id INTEGER, voucher_id INTEGER, amount REAL, idempotency_key TEXT UNIQUE, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE wholesale_order_returns (id INTEGER PRIMARY KEY AUTOINCREMENT, company_id INTEGER, order_id INTEGER, order_line_id INTEGER, voucher_id INTEGER, stock_journal_id INTEGER, qty REAL, subtotal REAL, tax REAL, total REAL, idempotency_key TEXT UNIQUE, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    INSERT INTO companies VALUES (1, 'GST');
    INSERT INTO account_groups VALUES (1,1,'Sundry Debtors',NULL),(2,1,'Cash-in-Hand',NULL),(3,1,'Sales Accounts',NULL),(4,1,'Duties & Taxes',NULL);
    INSERT INTO ledgers (id,company_id,group_id,name,party_type,credit_limit) VALUES (1,1,1,'Retail Customer','customer',0);
    INSERT INTO ledgers (id,company_id,group_id,name) VALUES (2,1,2,'Cash'),(3,1,3,'Sales'),(4,1,4,'GST Output'),(5,1,1,'Low Limit Customer');
    UPDATE ledgers SET credit_limit=50 WHERE id=5;
    UPDATE ledgers SET credit_period_days=30 WHERE id=1;
    INSERT INTO voucher_types (id,company_id,name,prefix,next_number) VALUES (1,1,'Sales','SAL',1),(2,1,'Receipt','RCPT',1),(3,1,'Credit Note','CN',1);
    INSERT INTO stock_items (id,company_id,name,opening_quantity,opening_rate,opening_value,gst_rate) VALUES (1,1,'Cotton fabric',10,10,100,18);
    INSERT INTO godowns VALUES (1,1,'Main Warehouse');`);

  const app = express();
  app.use(express.json());
  const auth = (req, res, next) => { req.companyId = 1; req.user = 'test-user'; req.userRole = req.headers['x-test-role'] || 'user'; next(); };
  const db = createDb(sqlDb);
  registerModules(app, { db, authMiddleware: auth, requireCompany: auth, money: v => Math.round((Number(v) || 0) * 100) / 100 });
  registerEnhancements(app, { db, authMiddleware: auth, requireCompany: auth, requireAdmin: auth, audit: () => {} });
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => { server.close(); sqlDb.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function call(method, path, body, extraHeaders = {}) {
    const response = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...extraHeaders }, body: body ? JSON.stringify(body) : undefined });
    const data = await response.json();
    return { status: response.status, data };
  }
  async function createOrder(qty) {
    const r = await call('POST', '/api/orders', { customer_ledger_id: 1, order_date: '2026-12-05', lines: [{ stock_item_id: 1, qty, unit_rate: 10 }] });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    return r.data;
  }

  const first = await createOrder(8);
  assert.equal(first.total, 94.4);
  sqlDb.run(`INSERT INTO companies VALUES (2,'GST');
    INSERT INTO wholesale_orders (id,company_id,customer_ledger_id,order_number,order_date,status,total)
      VALUES (900,2,1,'SO-OTHER-000900','2026-12-05','draft',1)`);
  assert.equal((await call('GET', '/api/orders/900')).status, 404, 'another company\'s order must not be readable');

  const limited = await call('POST', '/api/orders', { customer_ledger_id: 5, order_date: '2026-12-05', lines: [{ stock_item_id: 1, qty: 1, unit_rate: 100 }] });
  await call('POST', `/api/orders/${limited.data.id}/quote`, {});
  const limitBlock = await call('POST', `/api/orders/${limited.data.id}/confirm`, {});
  assert.equal(limitBlock.status, 409);
  assert.match(limitBlock.data.error, /Credit limit exceeded/);
  const override = await call('POST', `/api/orders/${limited.data.id}/confirm`, { override_credit_limit: true }, { 'x-test-role': 'admin' });
  assert.equal(override.status, 200);
  assert.match(override.data.events.at(-1).details, /administrator credit-limit exception/);
  await call('POST', `/api/orders/${limited.data.id}/cancel`, {});
  await call('POST', `/api/orders/${first.id}/quote`, {});
  await call('POST', `/api/orders/${first.id}/confirm`, {});
  assert.equal((await call('POST', `/api/orders/${first.id}/reserve`, {})).status, 200);

  const second = await createOrder(5);
  await call('POST', `/api/orders/${second.id}/quote`, {});
  await call('POST', `/api/orders/${second.id}/confirm`, {});
  const oversell = await call('POST', `/api/orders/${second.id}/reserve`, {});
  assert.equal(oversell.status, 409);
  assert.match(oversell.data.error, /Insufficient available stock/);
  await call('POST', `/api/orders/${second.id}/cancel`, {});

  await call('POST', `/api/orders/${first.id}/pick`, {});
  await call('POST', `/api/orders/${first.id}/pack`, {});
  const badGodown = await call('POST', `/api/orders/${first.id}/dispatch`, { lines: [{ order_line_id: first.lines[0].id, qty: 4 }], godown_id: 999 });
  assert.equal(badGodown.status, 400, 'a godown from another company cannot be attributed');
  let dispatched = await call('POST', `/api/orders/${first.id}/dispatch`, { date: '2026-12-05', lines: [{ order_line_id: first.lines[0].id, qty: 4 }], godown_id: 1 });
  assert.equal(dispatched.status, 201, JSON.stringify(dispatched.data));
  assert.equal(dispatched.data.order.status, 'partially_fulfilled');
  assert.equal(dispatched.data.godown_name, 'Main Warehouse');
  await call('POST', `/api/orders/${first.id}/reserve`, {});
  await call('POST', `/api/orders/${first.id}/pick`, {});
  await call('POST', `/api/orders/${first.id}/pack`, {});
  dispatched = await call('POST', `/api/orders/${first.id}/dispatch`, { date: '2026-12-05', godown_id: 1 });
  assert.equal(dispatched.data.order.status, 'dispatched');
  const attributed = sqlDb.exec(`SELECT COUNT(*) FROM stock_movements sm
    JOIN stock_journal sj ON sj.id = sm.stock_journal_id
    WHERE sm.is_inward = 0 AND sm.godown_id = 1 AND sj.reference LIKE 'SO-%'`)[0].values[0][0];
  assert.equal(attributed, 2, 'both dispatch movements carry the chosen godown');

  const invoice = await call('POST', `/api/orders/${first.id}/invoice`, {});
  assert.equal(invoice.status, 201, JSON.stringify(invoice.data));
  assert.equal(invoice.data.order.invoice_voucher_id, invoice.data.id);
  assert.equal(invoice.data.order.due_date, '2027-01-04');
  const paymentBody = { amount: 20, payment_ledger_id: 2, idempotency_key: 'pay-once' };
  const payment = await call('POST', `/api/orders/${first.id}/payments`, paymentBody);
  assert.equal(payment.status, 201, JSON.stringify(payment.data));
  const replay = await call('POST', `/api/orders/${first.id}/payments`, paymentBody);
  assert.equal(replay.status, 200);
  assert.equal(replay.data.idempotent_replay, true);
  assert.equal(sqlDb.exec('SELECT COUNT(*) FROM vouchers')[0].values[0][0], 2);

  const returned = await call('POST', `/api/orders/${first.id}/returns`, { order_line_id: first.lines[0].id, qty: 2, date: '2026-12-05', idempotency_key: 'return-once' });
  assert.equal(returned.status, 201, JSON.stringify(returned.data));
  assert.equal(returned.data.order.status, 'partially_returned');
  assert.equal(returned.data.order.returned_total, 23.6);
  assert.equal(returned.data.order.amount_due, 50.8);
  assert.equal(returned.data.order.returns.length, 1);
  const replayReturn = await call('POST', `/api/orders/${first.id}/returns`, { order_line_id: first.lines[0].id, qty: 2, idempotency_key: 'return-once' });
  assert.equal(replayReturn.status, 200);
  assert.equal(replayReturn.data.idempotent_replay, true);
  const mismatchedReplay = await call('POST', `/api/orders/${first.id}/returns`, { order_line_id: first.lines[0].id, qty: 3, idempotency_key: 'return-once' });
  assert.equal(mismatchedReplay.status, 409);
  const balances = sqlDb.exec(`SELECT SUM(debit_amount) AS dr, SUM(credit_amount) AS cr FROM voucher_entries`)[0].values[0];
  assert.equal(Number(balances[0].toFixed(2)), Number(balances[1].toFixed(2)));
  const intelligence = await call('GET', '/api/reports/wholesale-intelligence?from=2026-12-05&to=2026-12-05');
  assert.equal(intelligence.status, 200, JSON.stringify(intelligence.data));
  assert.equal(intelligence.data.sales_trend[0].net_sales, 60);
  assert.equal(intelligence.data.top_customers[0].net_sales, 60, 'customer sales exclude tax and credit note returns');
  assert.equal(intelligence.data.warehouse_activity.length, 1);
  assert.equal(intelligence.data.warehouse_activity[0].dispatch_qty, 8, 'order dispatch is attributed to the chosen godown');
  assert.equal(intelligence.data.stock_turnover.valuation, 'weighted-average');
  assert.deepEqual(intelligence.data.stock_turnover.summary,
    { cogs: 80, average_inventory: 70, turnover_ratio: 1.14, turnover_days: 0.9, dispatch_qty: 8 });
  assert.equal(intelligence.data.stock_turnover.items[0].closing_qty, 4);
  assert.equal(intelligence.data.stock_turnover.items[0].closing_value, 40);
  const onHand = 10 + sqlDb.exec(`SELECT SUM(CASE WHEN sm.is_inward = 1 THEN sm.qty ELSE -sm.qty END)
    FROM stock_movements sm JOIN stock_journal sj ON sj.id=sm.stock_journal_id WHERE sj.company_id=1 AND sj.is_cancelled=0`)[0].values[0][0];
  assert.equal(onHand, 4);

  // Inter-godown transfers must validate their date before writing a journal:
  // a garbage date is stored as-is and later disappears from date-range reports.
  sqlDb.run("INSERT INTO godowns VALUES (2,1,'Overflow')");
  const badTransfer = await call('POST', '/api/stock/transfers', {
    from_godown: 1, to_godown: 2, date: 'not-a-date', items: [{ stock_item_id: 1, qty: 1, rate: 10 }],
  });
  assert.equal(badTransfer.status, 400, 'transfer dates are validated');
  const transfer = await call('POST', '/api/stock/transfers', {
    from_godown: 1, to_godown: 2, date: '2026-12-06', items: [{ stock_item_id: 1, qty: 2, rate: 10 }],
  });
  assert.equal(transfer.status, 201, JSON.stringify(transfer.data));
  assert.equal(transfer.data.lines, 2);
  const legs = sqlDb.exec(`SELECT godown_id, is_inward, qty FROM stock_movements
    WHERE stock_journal_id = ${Number(transfer.data.id)} ORDER BY id`)[0].values;
  assert.deepEqual(legs, [[1, 0, 2], [2, 1, 2]], 'one outward and one inward leg carry their godown');
  sqlDb.run("INSERT INTO period_locks (company_id, from_date, to_date) VALUES (1, '2026-12-01', '2026-12-31')");
  assert.equal((await call('POST', '/api/stock/transfers', {
    from_godown: 1, to_godown: 2, date: '2026-12-15', items: [{ stock_item_id: 1, qty: 1 }],
  })).status, 400, 'a locked period rejects transfers');
  sqlDb.run('DELETE FROM period_locks');
});
