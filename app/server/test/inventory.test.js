const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const initSqlJs = require('sql.js');
const registerInventory = require('../inventory');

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
  };
}

test('stock items keep the full textile field set and batches are company-scoped', async t => {
  const SQL = await initSqlJs();
  const sqlDb = new SQL.Database();
  sqlDb.exec(`
    CREATE TABLE stock_groups (id INTEGER PRIMARY KEY, company_id INTEGER, name TEXT, parent_id INTEGER);
    CREATE TABLE units (id INTEGER PRIMARY KEY, company_id INTEGER, name TEXT, symbol TEXT, decimal_places INTEGER DEFAULT 2);
    CREATE TABLE godowns (id INTEGER PRIMARY KEY, company_id INTEGER, name TEXT, address TEXT);
    CREATE TABLE stock_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT, company_id INTEGER NOT NULL, stock_group_id INTEGER, unit_id INTEGER,
      name TEXT NOT NULL, opening_quantity REAL DEFAULT 0, opening_rate REAL DEFAULT 0, opening_value REAL DEFAULT 0,
      is_batch_wise INTEGER DEFAULT 0, reorder_level REAL DEFAULT 0, product_category TEXT, material TEXT,
      color TEXT, design TEXT, hsn_code TEXT, gst_rate REAL DEFAULT 0, selling_unit TEXT, unit_factor REAL DEFAULT 1,
      style_code TEXT, sku TEXT, barcode TEXT, warehouse TEXT, rack TEXT);
    CREATE TABLE batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT, company_id INTEGER NOT NULL, stock_item_id INTEGER NOT NULL,
      batch_no TEXT, lot_no TEXT, mfg_date TEXT, expiry_date TEXT, color TEXT, design TEXT,
      qty REAL DEFAULT 0, rate REAL DEFAULT 0, godown_id INTEGER, created_at TEXT DEFAULT (datetime('now')));
    INSERT INTO stock_groups VALUES (1,1,'Fabrics',NULL),(2,2,'Other company group',NULL);
    INSERT INTO units VALUES (1,1,'Metres','m',2),(2,2,'Other company unit','x',2);
    INSERT INTO godowns VALUES (1,1,'Main Warehouse','Primary'),(2,1,'Godown B','Overflow'),(3,2,'Other company godown',NULL);
  `);

  const app = express();
  app.use(express.json());
  const auth = (req, res, next) => { req.companyId = 1; req.user = 'test-user'; req.userRole = 'admin'; next(); };
  registerInventory(app, { db: createDb(sqlDb), authMiddleware: auth, requireCompany: auth, money: v => Math.round((Number(v) || 0) * 100) / 100 });
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => { server.close(); sqlDb.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function call(method, path, body) {
    const response = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const text = await response.text();
    return { status: response.status, data: text ? JSON.parse(text) : {} };
  }

  const created = await call('POST', '/api/stock-items', {
    company_id: 1, stock_group_id: 1, unit_id: 1, name: 'Cotton shirting',
    opening_quantity: 10, opening_rate: 25, is_batch_wise: true, reorder_level: 4,
    product_category: 'Shirting', material: 'Cotton', color: 'Blue', design: 'Plain',
    hsn_code: '5208', gst_rate: 5, selling_unit: 'Metre', unit_factor: 1,
    style_code: 'ST-1', sku: 'SKU-1', barcode: '8901234567890', warehouse: 'Main Warehouse', rack: 'A-1',
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));

  let items = (await call('GET', '/api/companies/1/stock-items')).data;
  assert.equal(items.length, 1);
  assert.equal(items[0].material, 'Cotton');
  assert.equal(items[0].color, 'Blue');
  assert.equal(items[0].hsn_code, '5208');
  assert.equal(items[0].gst_rate, 5);
  assert.equal(items[0].unit_factor, 1);
  assert.equal(items[0].is_batch_wise, 1);
  assert.equal(items[0].opening_value, 250);

  for (const invalid of [
    { hsn_code: 'ABCD' },
    { hsn_code: '12' },
    { gst_rate: 101 },
    { gst_rate: -1 },
    { unit_factor: 0 },
    { reorder_level: -5 },
  ]) {
    const response = await call('POST', '/api/stock-items', { company_id: 1, name: 'Bad item', ...invalid });
    assert.equal(response.status, 400, JSON.stringify(invalid));
  }
  assert.equal((await call('POST', '/api/stock-items', { company_id: 1, name: 'Cross group', stock_group_id: 2 })).status, 400);
  assert.equal((await call('POST', '/api/stock-items', { company_id: 1, name: 'Cross unit', unit_id: 2 })).status, 400);

  const id = created.data.id;
  const updated = await call('PUT', `/api/stock-items/${id}`, { opening_quantity: 12, sku: '', gst_rate: 0, rack: 'B-2' });
  assert.equal(updated.status, 200, JSON.stringify(updated.data));
  items = (await call('GET', '/api/companies/1/stock-items')).data;
  assert.equal(items[0].opening_quantity, 12);
  assert.equal(items[0].opening_value, 300, 'value is recomputed from the stored rate');
  assert.equal(items[0].sku, '', 'an explicit empty string clears a textile field');
  assert.equal(items[0].gst_rate, 0);
  assert.equal(items[0].rack, 'B-2');
  assert.equal(items[0].material, 'Cotton', 'fields absent from the payload are preserved');
  assert.equal((await call('PUT', `/api/stock-items/${id}`, { stock_group_id: null })).status, 200);
  items = (await call('GET', '/api/companies/1/stock-items')).data;
  assert.equal(items[0].stock_group_id, null, 'an explicit null clears stock_group_id');
  assert.equal(items[0].unit_id, 1);
  assert.equal((await call('PUT', '/api/stock-items/999', { name: 'Missing' })).status, 404);

  const batch = await call('POST', '/api/batches', {
    stock_item_id: id, batch_no: 'LOT-A', lot_no: 'L1', qty: 5, rate: 20,
    mfg_date: '2026-01-01', expiry_date: '2027-01-01', color: 'Blue', design: 'Plain', godown_id: 1,
  });
  assert.equal(batch.status, 201, JSON.stringify(batch.data));
  let batches = (await call('GET', '/api/companies/1/batches')).data;
  assert.equal(batches.length, 1);
  assert.equal(batches[0].stock_item_name, 'Cotton shirting');
  assert.equal(batches[0].godown_name, 'Main Warehouse');
  assert.equal(batches[0].value, 100);

  assert.equal((await call('POST', '/api/batches', { stock_item_id: id, batch_no: 'X', godown_id: 3 })).status, 400, 'other company godown');
  assert.equal((await call('POST', '/api/batches', { stock_item_id: 999, batch_no: 'X' })).status, 400, 'missing item');
  assert.equal((await call('POST', '/api/batches', { stock_item_id: id, batch_no: '' })).status, 400);
  assert.equal((await call('POST', '/api/batches', { stock_item_id: id, batch_no: 'X', mfg_date: '2026-05-01', expiry_date: '2026-04-01' })).status, 400);
  assert.equal((await call('POST', '/api/batches', { stock_item_id: id, batch_no: 'X', mfg_date: 'not-a-date' })).status, 400);

  const bid = batch.data.id;
  assert.equal((await call('PUT', `/api/batches/${bid}`, { qty: 7, rate: 22, godown_id: 2 })).status, 200);
  batches = (await call('GET', '/api/companies/1/batches')).data;
  assert.equal(batches[0].qty, 7);
  assert.equal(batches[0].rate, 22);
  assert.equal(batches[0].godown_name, 'Godown B');
  assert.equal(batches[0].value, 154);

  sqlDb.run(`INSERT INTO batches (id, company_id, stock_item_id, batch_no, qty, rate) VALUES (50, 2, ${id}, 'OTHER', 1, 1)`);
  assert.equal((await call('PUT', '/api/batches/50', { qty: 9 })).status, 404, 'another company\'s batch is not editable');
  assert.equal((await call('DELETE', '/api/batches/50')).status, 404, 'another company\'s batch is not deletable');
  assert.equal((await call('DELETE', `/api/batches/${bid}`)).status, 200);
  assert.equal((await call('GET', '/api/companies/1/batches')).data.length, 0);

  // Malformed master-data IDs are rejected instead of reaching a SQL bind.
  const badGroup = await call('POST', '/api/stock-items', { company_id: 1, name: 'Bad group', stock_group_id: {} });
  assert.equal(badGroup.status, 400, 'an object stock_group_id is a validation error, not a server crash');
  const badUnit = await call('PUT', `/api/stock-items/${id}`, { unit_id: [] });
  assert.equal(badUnit.status, 400, 'an array unit_id is a validation error');
  const boolGroup = await call('PUT', `/api/stock-items/${id}`, { stock_group_id: true });
  assert.equal(boolGroup.status, 400, 'a boolean is not a stock group ID');

  // Numeric batch fields only accept numbers or numeric strings.
  assert.equal((await call('POST', '/api/batches', { stock_item_id: id, batch_no: 'T1', godown_id: true })).status, 400,
    'a boolean godown_id must not silently become godown 1');
  assert.equal((await call('POST', '/api/batches', { stock_item_id: id, batch_no: 'T2', qty: [] })).status, 400,
    'an array quantity must not silently become 0');
  assert.equal((await call('POST', '/api/batches', { stock_item_id: id, batch_no: 'T3', rate: 'abc' })).status, 400);
  assert.equal((await call('POST', '/api/batches', { stock_item_id: id, batch_no: 'T4', qty: '4.5', rate: '2' })).status, 201,
    'numeric strings from HTML inputs stay accepted');
});
