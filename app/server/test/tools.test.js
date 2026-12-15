const test = require('node:test');
const assert = require('node:assert/strict');
const initSqlJs = require('sql.js');
const { validateData, duplicateLedgers } = require('../tools');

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

const SCHEMA = `
  CREATE TABLE account_groups (id INTEGER PRIMARY KEY, company_id INTEGER, name TEXT);
  CREATE TABLE ledgers (id INTEGER PRIMARY KEY, company_id INTEGER, group_id INTEGER, name TEXT,
    opening_balance REAL DEFAULT 0, opening_type TEXT, customer_code TEXT, supplier_code TEXT);
  CREATE TABLE vouchers (id INTEGER PRIMARY KEY, company_id INTEGER, voucher_number TEXT, date TEXT, is_cancelled INTEGER DEFAULT 0);
  CREATE TABLE voucher_entries (id INTEGER PRIMARY KEY, voucher_id INTEGER, ledger_id INTEGER, debit_amount REAL, credit_amount REAL);
  CREATE TABLE stock_items (id INTEGER PRIMARY KEY, company_id INTEGER, name TEXT, opening_quantity REAL DEFAULT 0);
  CREATE TABLE stock_journal (id INTEGER PRIMARY KEY, company_id INTEGER, is_cancelled INTEGER DEFAULT 0);
  CREATE TABLE stock_movements (id INTEGER PRIMARY KEY, stock_journal_id INTEGER, stock_item_id INTEGER, is_inward INTEGER, qty REAL);
`;

test('duplicate ledger detection keeps names containing commas intact', async () => {
  const SQL = await initSqlJs();
  const sqlDb = new SQL.Database();
  sqlDb.exec(`CREATE TABLE ledgers (id INTEGER PRIMARY KEY, company_id INTEGER, name TEXT);
    INSERT INTO ledgers VALUES (1,1,'Retail, South'),(2,1,'Retail, South'),(3,1,'Unique'),(4,2,'Retail, South');`);
  const result = duplicateLedgers(createDb(sqlDb), 1);
  sqlDb.close();
  assert.equal(result.length, 1);
  assert.deepEqual(result[0].names, ['Retail, South', 'Retail, South']);
  assert.equal(result[0].count, 2);
});

test('validation scanner reports a clean company as clean', async () => {
  const SQL = await initSqlJs();
  const sqlDb = new SQL.Database();
  sqlDb.exec(`${SCHEMA}
    INSERT INTO account_groups VALUES (1,1,'Current Assets'),(2,1,'Current Liabilities');
    INSERT INTO ledgers VALUES (1,1,1,'Cash',100,'Dr',NULL,NULL),(2,1,2,'Creditor',100,'Cr',NULL,NULL);
    INSERT INTO vouchers VALUES (10,1,'JRN-1','2026-12-01',0);
    INSERT INTO voucher_entries VALUES (1,10,1,50,0),(2,10,2,0,50);
  `);
  const db = createDb(sqlDb);
  const result = validateData(db, 1);
  sqlDb.close();
  assert.deepEqual(result.issues, []);
  assert.equal(result.issueCount, 0);
  assert.equal(result.trialBalance.balanced, true);
  assert.equal(result.trialBalance.difference, 0);
});

test('validation scanner finds voucher, ledger, party and stock integrity problems', async () => {
  const SQL = await initSqlJs();
  const sqlDb = new SQL.Database();
  sqlDb.exec(`${SCHEMA}
    INSERT INTO account_groups VALUES (1,1,'Current Assets'),(2,1,'Current Liabilities'),(3,2,'Current Assets');
    INSERT INTO ledgers VALUES
      (1,1,1,'Cash',100,'Dr',NULL,NULL),
      (2,1,2,'Creditor',100,'Cr',NULL,NULL),
      (3,2,3,'Other company ledger',0,'Dr',NULL,NULL),
      (4,1,999,'Orphan group ledger',0,'Dr',NULL,NULL),
      (5,1,1,'Opening mismatch',33,'Dr',NULL,NULL),
      (6,1,1,'Customer A',0,'Dr','CUST-1',NULL),
      (7,1,1,'Customer B',0,'Dr','CUST-1',NULL);
    INSERT INTO vouchers VALUES
      (10,1,'JRN-1','2026-12-01',0),
      (11,1,'JRN-2','2026-12-02',0),
      (12,1,'JRN-3','2026-12-03',0),
      (13,1,'JRN-4','2026-12-04',0),
      (14,1,'DUP-1','2026-12-05',0),
      (15,1,'DUP-1','2026-12-06',0),
      (16,1,'JRN-5','2026-12-07',0),
      (17,1,'JRN-6','not-a-date',0);
    INSERT INTO voucher_entries VALUES
      (1,10,1,50,0),(2,10,2,0,50),
      (3,11,1,70,0),(4,11,2,0,60),
      (5,12,1,10,0),
      (6,13,3,5,0),(7,13,1,0,5),
      (8,14,1,1,0),(9,14,2,0,1),
      (10,15,1,1,0),(11,15,2,0,1),
      (12,16,1,-10,0),(13,16,2,0,10),
      (14,17,1,2,0),(15,17,2,0,2);
    INSERT INTO stock_items VALUES (1,1,'Fabric',0),(2,2,'Other company item',10);
    INSERT INTO stock_journal VALUES (1,1,0);
    INSERT INTO stock_movements VALUES (1,1,1,0,5),(2,1,2,1,2);
  `);
  const db = createDb(sqlDb);
  const result = validateData(db, 1);
  sqlDb.close();
  const types = new Set(result.issues.map(i => i.type));
  for (const expected of [
    'unbalanced_vouchers', 'vouchers_with_single_entry', 'ledgers_without_group',
    'entries_outside_company', 'invalid_entry_amounts', 'duplicate_voucher_numbers',
    'invalid_voucher_dates', 'opening_balance_mismatch', 'trial_balance_mismatch',
    'duplicate_party_codes', 'stock_movements_outside_company', 'negative_stock',
  ]) assert.ok(types.has(expected), `expected ${expected}, got ${[...types].join(', ')}`);
  assert.equal(result.trialBalance.balanced, false);
  assert.ok(result.trialBalance.difference > 0);
  const unbalanced = result.issues.find(i => i.type === 'unbalanced_vouchers');
  assert.ok(unbalanced.samples.length >= 1);
  assert.ok(unbalanced.message);
});
