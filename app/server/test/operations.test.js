const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const initSqlJs = require('sql.js');
const { registerOperations } = require('../operations');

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
      };
    },
  };
}

test('operations control tower is company-scoped and produces useful workflow views', async t => {
  const SQL = await initSqlJs();
  const sqlDb = new SQL.Database();
  sqlDb.exec(`
    CREATE TABLE wholesale_orders (
      id INTEGER PRIMARY KEY, company_id INTEGER, customer_ledger_id INTEGER,
      order_number TEXT, order_date TEXT, expected_date TEXT, status TEXT,
      reference TEXT, total REAL
    );
    CREATE TABLE wholesale_order_lines (
      id INTEGER PRIMARY KEY, order_id INTEGER, qty REAL,
      qty_dispatched REAL DEFAULT 0, qty_returned REAL DEFAULT 0
    );
    CREATE TABLE ledgers (
      id INTEGER PRIMARY KEY, company_id INTEGER, group_id INTEGER, name TEXT,
      opening_type TEXT DEFAULT 'Dr', opening_balance REAL DEFAULT 0, party_type TEXT
    );
    CREATE TABLE account_groups (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE vouchers (
      id INTEGER PRIMARY KEY, company_id INTEGER, date TEXT,
      is_cancelled INTEGER DEFAULT 0
    );
    CREATE TABLE voucher_entries (
      id INTEGER PRIMARY KEY, voucher_id INTEGER, ledger_id INTEGER,
      debit_amount REAL, credit_amount REAL
    );
    CREATE TABLE stock_items (
      id INTEGER PRIMARY KEY, company_id INTEGER, opening_quantity REAL,
      reorder_level REAL
    );
    CREATE TABLE stock_journal (
      id INTEGER PRIMARY KEY, company_id INTEGER, is_cancelled INTEGER DEFAULT 0
    );
    CREATE TABLE stock_movements (
      id INTEGER PRIMARY KEY, stock_journal_id INTEGER, stock_item_id INTEGER,
      is_inward INTEGER, qty REAL, godown_id INTEGER
    );
    CREATE TABLE stock_reservations (
      id INTEGER PRIMARY KEY, company_id INTEGER, order_id INTEGER,
      stock_item_id INTEGER, qty REAL, consumed_qty REAL DEFAULT 0,
      released_qty REAL DEFAULT 0, status TEXT
    );
    INSERT INTO account_groups VALUES (1, 'Sundry Debtors');
    INSERT INTO ledgers VALUES (1, 1, 1, 'Retail, South', 'Dr', 0, 'customer');
    INSERT INTO ledgers VALUES (2, 2, 1, 'Other Company', 'Dr', 0, 'customer');
    INSERT INTO wholesale_orders VALUES
      (1, 1, 1, 'SO-0001', '2026-12-01', '2026-12-03', 'confirmed', 'A,1', 100),
      (2, 1, 1, 'SO-0002', '2026-12-05', '2026-12-10', 'packed', 'B', 50),
      (3, 2, 2, 'SO-OTHER', '2026-12-01', '2026-12-02', 'confirmed', 'C', 999);
    INSERT INTO wholesale_order_lines VALUES (1, 1, 2, 1, 0), (2, 2, 4, 2, 0), (3, 3, 100, 0, 0);
    INSERT INTO vouchers VALUES (1, 1, '2026-12-05', 0);
    INSERT INTO voucher_entries VALUES (1, 1, 1, 75, 0);
    INSERT INTO stock_items VALUES (1, 1, 3, 5);
  `);

  const app = express();
  app.use(express.json());
  const auth = (req, res, next) => { req.companyId = 1; req.user = 'test-user'; next(); };
  registerOperations(app, { db: createDb(sqlDb), authMiddleware: auth, requireCompany: auth });
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => { server.close(); sqlDb.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;

  const overview = await (await fetch(`${base}/api/operations/overview?as_of=2026-12-05`)).json();
  assert.equal(overview.kpis.open_orders, 2);
  assert.equal(overview.kpis.overdue_orders, 1);
  assert.equal(overview.kpis.stock_risk_items, 1);
  assert.equal(overview.kpis.receivables, 75);
  assert.deepEqual(overview.pipeline.map(x => x.status), ['confirmed', 'packed']);

  const board = await (await fetch(`${base}/api/operations/fulfillment-board?q=retail&as_of=2026-12-05`)).json();
  assert.equal(board.total, 2);
  assert.equal(board.board.confirmed[0].customer_name, 'Retail, South');
  assert.equal(board.board.confirmed[0].overdue, true);
  assert.equal(board.board.confirmed[0].days_open, 4);

  const csvResponse = await fetch(`${base}/api/operations/orders.csv`);
  const csv = await csvResponse.text();
  assert.match(csv, /"SO-0001","Retail, South"/);
  assert.doesNotMatch(csv, /SO-OTHER/);
});
