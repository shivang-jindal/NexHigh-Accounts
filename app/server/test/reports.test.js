const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const initSqlJs = require('sql.js');
const { registerEnhancements, computeStockTurnover } = require('../enhance');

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

async function startApp(t, sqlDb) {
  const app = express();
  app.use(express.json());
  const auth = (req, res, next) => { req.companyId = 1; req.user = 'test-user'; req.userRole = 'admin'; next(); };
  registerEnhancements(app, { db: createDb(sqlDb), authMiddleware: auth, requireCompany: auth, requireAdmin: auth, audit: () => {} });
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => { server.close(); sqlDb.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}

const AGEING_SCHEMA = `
  CREATE TABLE companies (id INTEGER PRIMARY KEY, books_beginning_from TEXT);
  CREATE TABLE account_groups (id INTEGER PRIMARY KEY, company_id INTEGER, name TEXT);
  CREATE TABLE ledgers (id INTEGER PRIMARY KEY, company_id INTEGER, group_id INTEGER, name TEXT,
    opening_balance REAL DEFAULT 0, opening_type TEXT);
  CREATE TABLE vouchers (id INTEGER PRIMARY KEY, company_id INTEGER, voucher_number TEXT, date TEXT,
    reference TEXT, narration TEXT, is_cancelled INTEGER DEFAULT 0);
  CREATE TABLE voucher_entries (id INTEGER PRIMARY KEY, voucher_id INTEGER, ledger_id INTEGER, debit_amount REAL, credit_amount REAL);
`;

test('ageing ages open bills, applies payments oldest-first, and includes creditor balances', async t => {
  const SQL = await initSqlJs();
  const sqlDb = new SQL.Database();
  sqlDb.exec(`${AGEING_SCHEMA}
    INSERT INTO companies VALUES (1, '2026-04-01');
    INSERT INTO account_groups VALUES (1,1,'Sundry Debtors'),(2,1,'Sundry Creditors'),(3,1,'Bank Accounts'),(4,1,'Sales Accounts');
    INSERT INTO ledgers VALUES
      (1,1,1,'Alpha','500','Dr'),
      (2,1,2,'Beta','200','Cr'),
      (3,1,2,'Gamma','50','Dr'),
      (10,1,3,'Bank',0,'Dr'),
      (20,1,4,'Sales',0,'Cr');
    INSERT INTO vouchers (id, company_id, voucher_number, date, is_cancelled) VALUES
      (100,1,'SAL-001','2026-10-01',0),
      (101,1,'RCPT-001','2026-11-01',0),
      (102,1,'SAL-002','2026-12-01',0),
      (103,1,'RCPT-002','2026-12-10',0),
      (104,1,'SAL-CANCELLED','2026-11-20',1),
      (105,1,'SAL-FUTURE','2027-01-01',0),
      (200,1,'PUR-001','2026-11-15',0),
      (201,1,'PAY-001','2026-11-30',0);
    INSERT INTO voucher_entries (voucher_id, ledger_id, debit_amount, credit_amount) VALUES
      (100,1,1000,0),(100,20,0,1000),
      (101,10,400,0),(101,1,0,400),
      (102,1,300,0),(102,20,0,300),
      (103,10,900,0),(103,1,0,900),
      (104,1,999,0),(104,20,0,999),
      (105,1,777,0),(105,20,0,777),
      (200,2,0,700),(200,20,700,0),
      (201,2,300,0),(201,10,0,300);
  `);
  const base = await startApp(t, sqlDb);

  const response = await fetch(`${base}/api/reports/ageing?company_id=1&as_of=2026-12-15`);
  const data = await response.json();
  assert.equal(response.status, 200, JSON.stringify(data));
  assert.equal(data.as_of, '2026-12-15');

  const alpha = data.receivables.find(r => r.name === 'Alpha');
  assert.ok(alpha, 'debtor with an outstanding balance is listed');
  assert.equal(alpha.buckets['0-30'], 300, 'December invoice stays in 0-30');
  assert.equal(alpha.buckets['61-90'], 200, 'October invoice keeps only its unapplied remainder');
  assert.equal(alpha.buckets['180+'], 0, 'opening balance was settled first');
  assert.equal(alpha.advance, 0);
  assert.equal(alpha.balance, 500, 'cancelled and future vouchers do not affect the balance');

  const beta = data.payables.find(r => r.name === 'Beta');
  assert.ok(beta, 'supplier with a credit balance is listed as a payable');
  assert.equal(beta.buckets['0-30'], 600);
  assert.equal(beta.balance, 600);

  const gamma = data.payables.find(r => r.name === 'Gamma');
  assert.ok(gamma, 'supplier advance is surfaced');
  assert.equal(gamma.advance, 50);
  assert.equal(gamma.balance, -50);

  assert.equal(data.summary.total_receivables, 500);
  assert.equal(data.summary.total_payables, 550);
  assert.equal(data.summary.net_position, -50);

  const earlier = await (await fetch(`${base}/api/reports/ageing?company_id=1&as_of=2026-10-15`)).json();
  const earlierAlpha = earlier.receivables.find(r => r.name === 'Alpha');
  assert.equal(earlierAlpha.buckets['180+'], 500, 'opening balance is aged from the books-beginning date');
  assert.equal(earlierAlpha.buckets['0-30'], 1000, 'only vouchers on or before as_of are included');

  const invalid = await fetch(`${base}/api/reports/ageing?company_id=1&as_of=not-a-date`);
  assert.equal(invalid.status, 400);
});

test('stock turnover values prior movements at weighted average and separates dispatch', async t => {
  const SQL = await initSqlJs();
  const sqlDb = new SQL.Database();
  sqlDb.exec(`
    CREATE TABLE stock_items (id INTEGER PRIMARY KEY, company_id INTEGER, name TEXT, sku TEXT,
      opening_quantity REAL, opening_rate REAL, opening_value REAL);
    CREATE TABLE stock_journal (id INTEGER PRIMARY KEY, company_id INTEGER, date TEXT, reference TEXT, is_cancelled INTEGER DEFAULT 0);
    CREATE TABLE stock_movements (id INTEGER PRIMARY KEY, stock_journal_id INTEGER, stock_item_id INTEGER,
      is_inward INTEGER, qty REAL, amount REAL);
    INSERT INTO stock_items VALUES (1,1,'Cotton','C-1',10,5,50),(2,2,'Other company item','X',99,9,891);
    INSERT INTO stock_journal VALUES
      (1,1,'2026-11-01','PUR-1',0),
      (2,1,'2026-11-10','SAL-1',0),
      (3,1,'2026-11-20','CANCELLED',1),
      (4,1,'2026-12-03','SO-001',0),
      (5,1,'2026-12-05','TRF-1',0),
      (6,1,'2026-12-07','PUR-2',0);
    INSERT INTO stock_movements VALUES
      (1,1,1,1,10,70),
      (2,2,1,0,5,35),
      (3,3,1,1,100,100),
      (4,4,1,0,6,39),
      (5,5,1,0,4,26),
      (6,6,1,1,5,40);
  `);
  const db = createDb(sqlDb);
  const report = computeStockTurnover(db, 1, '2026-12-01', '2026-12-10');
  assert.equal(report.period_days, 10);
  const row = report.items[0];
  assert.equal(row.opening_qty, 15, 'opening includes net movements before the period');
  assert.equal(row.opening_value, 90, 'prior pool is valued at weighted-average cost (120 / 20 x 15)');
  assert.equal(row.inward_qty, 5);
  assert.equal(row.outward_qty, 10);
  assert.equal(row.dispatch_qty, 6, 'only SO- linked outward movements count as dispatch');
  assert.equal(row.cogs, 65);
  assert.equal(row.closing_qty, 10);
  assert.equal(row.closing_value, 65);
  assert.equal(row.turnover_ratio, 0.84);
  assert.equal(row.turnover_days, 11.9);
  assert.deepEqual(report.summary, { cogs: 65, average_inventory: 77.5, turnover_ratio: 0.84, turnover_days: 11.9, dispatch_qty: 6 });
  assert.equal(report.items.length, 1, 'other companies are excluded');
});

test('bank reconciliation matches the bank ledger leg, not the balanced voucher total', async t => {
  const SQL = await initSqlJs();
  const sqlDb = new SQL.Database();
  sqlDb.exec(`${AGEING_SCHEMA}
    CREATE TABLE bank_reconciliation (
      id INTEGER PRIMARY KEY AUTOINCREMENT, company_id INTEGER, ledger_id INTEGER, txn_date TEXT,
      description TEXT, amount REAL DEFAULT 0, direction TEXT, status TEXT DEFAULT 'unreconciled',
      reference TEXT, matched_voucher_id INTEGER, created_at TEXT);
    INSERT INTO companies VALUES (1, NULL);
    INSERT INTO account_groups VALUES (1,1,'Bank Accounts'),(2,1,'Sundry Debtors');
    INSERT INTO ledgers VALUES (10,1,1,'HDFC Bank',0,'Dr'),(11,1,2,'Customer',0,'Dr'),(12,1,1,'ICICI Bank',0,'Dr');
    INSERT INTO vouchers (id, company_id, voucher_number, date, is_cancelled) VALUES
      (100,1,'RCPT-001','2026-12-05',0),
      (101,1,'RCPT-002','2026-12-06',0),
      (102,1,'PAY-001','2026-12-06',0),
      (103,1,'TRF-001','2026-12-06',0);
    INSERT INTO voucher_entries (voucher_id, ledger_id, debit_amount, credit_amount) VALUES
      (100,10,1000,0),(100,11,0,1000),
      (101,10,1000,0),(101,11,0,1000),
      (102,10,0,250),(102,11,250,0),
      (103,10,200,0),(103,12,0,200);
    INSERT INTO bank_reconciliation (id, company_id, ledger_id, txn_date, description, amount, direction) VALUES
      (1,1,10,'2026-12-05','Deposit one',1000,'credit'),
      (2,1,10,'2026-12-06','Electricity paid',250,'debit'),
      (3,1,10,'2026-12-06','Deposit two',1000,'credit'),
      (4,1,10,'2026-12-06','Unimported deposit',1000,'credit'),
      (5,1,10,'2026-12-06','Transfer into HDFC',200,'credit'),
      (6,1,12,'2026-12-06','Transfer out of ICICI',200,'debit');
  `);
  const base = await startApp(t, sqlDb);

  const candidates = await (await fetch(`${base}/api/bank-recon/4/candidates?date_tolerance_days=2`)).json();
  assert.equal(candidates.line.signed_amount, 1000);
  assert.equal(candidates.candidates.length, 2, 'two same-day deposits are ambiguous');

  const match = await (await fetch(`${base}/api/bank-recon/auto-match`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ date_tolerance_days: 0, amount_tolerance: 0 }),
  })).json();
  assert.equal(match.matched, 5, JSON.stringify(match));
  assert.equal(match.total_unreconciled, 6);
  assert.equal(match.unmatched, 1);
  const rows = sqlDb.exec("SELECT id, matched_voucher_id FROM bank_reconciliation ORDER BY id")[0].values;
  assert.deepEqual(rows.map(r => r[1]), [100, 102, 101, null, 103, 103],
    'one transfer voucher clears a line on each of its two bank ledgers');

  const summary = await (await fetch(`${base}/api/bank-recon/summary?as_of=2026-12-31`)).json();
  assert.equal(summary.totals.book_balance, 1750);
  assert.equal(summary.totals.statement_net, 2750);
  assert.equal(summary.totals.reconciled_net, 1750);
  assert.equal(summary.totals.unreconciled_net, 1000);
  assert.equal(summary.totals.difference, -1000);
  assert.equal(summary.totals.unreconciled_count, 1);

  // A statement line with an unparseable date silently disappears from the
  // summary and can never be matched, so it is rejected at entry.
  const postLine = (body) => fetch(`${base}/api/bank-recon`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  assert.equal((await postLine({ ledger_id: 10, txn_date: 'not-a-date', amount: 10 })).status, 400);
  assert.equal((await postLine({ ledger_id: 10, txn_date: '2026-02-30', amount: 10 })).status, 400, 'impossible calendar dates are rejected');
  assert.equal((await postLine({ ledger_id: 10, txn_date: '2026-12-31', amount: 10 })).status, 201);
});
