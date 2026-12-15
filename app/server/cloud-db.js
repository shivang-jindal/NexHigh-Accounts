/**
 * cloud-db.js — Connect NexHigh Accounts to cloud databases.
 * Supports PostgreSQL, MySQL/MariaDB, MongoDB, and custom connection strings.
 * Pure-JS drivers only (no native compilation required).
 */

const { Client: PgClient } = require('pg');
const mysql = require('mysql2/promise');
const { MongoClient } = require('mongodb');

const DB_TYPES = {
  postgres: {
    label: 'PostgreSQL',
    hint: 'Supabase · Neon · Render · AWS RDS · Azure',
    port: 5432,
    sample: 'postgresql://user:password@host:5432/database',
  },
  mysql: {
    label: 'MySQL / MariaDB',
    hint: 'PlanetScale · AWS RDS · Google Cloud SQL',
    port: 3306,
    sample: 'mysql://user:password@host:3306/database',
  },
  mongodb: {
    label: 'MongoDB',
    hint: 'MongoDB Atlas · DocumentDB',
    port: 27017,
    sample: 'mongodb+srv://user:password@cluster.mongodb.net/database',
  },
};

function listTypes() {
  return Object.entries(DB_TYPES).map(([key, v]) => ({ key, ...v }));
}

// ---------- Connection testing ----------
async function testConnection(cfg) {
  const type = (cfg.type || '').toLowerCase();
  const started = Date.now();

  if (type === 'postgres') {
    let client;
    try {
      const conn = cfg.connectionString || {
        host: cfg.host, port: Number(cfg.port) || 5432,
        database: cfg.database, user: cfg.username, password: cfg.password,
        ssl: cfg.ssl ? { rejectUnauthorized: false } : undefined,
        connectionTimeoutMillis: 8000,
      };
      client = new PgClient(conn);
      await client.connect();
      const r = await client.query('SELECT version() AS version');
      const version = r.rows[0] && r.rows[0].version;
      await client.end();
      return { ok: true, type, version, latencyMs: Date.now() - started };
    } catch (e) {
      if (client) { try { await client.end(); } catch (_) {} }
      return { ok: false, type, error: e.message };
    }
  }

  if (type === 'mysql') {
    let conn;
    try {
      const opts = cfg.connectionString ? { uri: cfg.connectionString } : {
        host: cfg.host, port: Number(cfg.port) || 3306,
        user: cfg.username, password: cfg.password, database: cfg.database,
        ssl: cfg.ssl ? {} : undefined,
        connectTimeout: 8000,
      };
      conn = await mysql.createConnection(opts);
      const [rows] = await conn.query('SELECT VERSION() AS version');
      await conn.end();
      return { ok: true, type, version: rows[0] && rows[0].version, latencyMs: Date.now() - started };
    } catch (e) {
      if (conn) { try { await conn.end(); } catch (_) {} }
      return { ok: false, type, error: e.message };
    }
  }

  if (type === 'mongodb') {
    let client;
    try {
      const uri = cfg.connectionString || `mongodb://${cfg.host || 'localhost'}:${Number(cfg.port) || 27017}`;
      client = new MongoClient(uri, { serverSelectionTimeoutMS: 8000 });
      await client.connect();
      await client.db(cfg.database || undefined).admin().ping();
      const info = await client.db(cfg.database || undefined).command({ buildInfo: 1 });
      await client.close();
      return { ok: true, type, version: info.version, latencyMs: Date.now() - started };
    } catch (e) {
      if (client) { try { await client.close(); } catch (_) {} }
      return { ok: false, type, error: e.message };
    }
  }

  return { ok: false, type, error: 'Unsupported database type' };
}

// ---------- Schema sync (create tables on the cloud DB) ----------
const TABLE_SQL = {
  postgres: {
    companies: `CREATE TABLE IF NOT EXISTS companies (id SERIAL PRIMARY KEY, name TEXT NOT NULL, books_beginning_from TEXT, financial_year_from TEXT, currency_symbol TEXT, currency_name TEXT, country_code TEXT, tax_name TEXT, tax_rate DOUBLE PRECISION, tax_field1 TEXT, tax_field2 TEXT, accounting_standard TEXT, notation TEXT, gst_no TEXT, pan TEXT, address TEXT, phone TEXT, email TEXT, created_at TEXT)`,
    account_groups: `CREATE TABLE IF NOT EXISTS account_groups (id SERIAL PRIMARY KEY, company_id INTEGER, parent_id INTEGER, name TEXT, nature TEXT, is_primary TEXT, is_addable INTEGER)`,
    ledgers: `CREATE TABLE IF NOT EXISTS ledgers (id SERIAL PRIMARY KEY, company_id INTEGER, group_id INTEGER, name TEXT, opening_balance DOUBLE PRECISION, opening_type TEXT, address TEXT, gstin TEXT, pan TEXT, mobile TEXT, email TEXT, opened_on TEXT, party_type TEXT, customer_code TEXT, supplier_code TEXT, credit_limit DOUBLE PRECISION, credit_period_days INTEGER)`,
    voucher_types: `CREATE TABLE IF NOT EXISTS voucher_types (id SERIAL PRIMARY KEY, company_id INTEGER, name TEXT, alias TEXT, prefix TEXT, next_number INTEGER, affects_stock INTEGER, is_invoice INTEGER, is_active INTEGER)`,
    vouchers: `CREATE TABLE IF NOT EXISTS vouchers (id SERIAL PRIMARY KEY, company_id INTEGER, voucher_type_id INTEGER, voucher_number TEXT, date TEXT, reference TEXT, narration TEXT, is_cancelled INTEGER, is_post_dated INTEGER, created_at TEXT)`,
    voucher_entries: `CREATE TABLE IF NOT EXISTS voucher_entries (id SERIAL PRIMARY KEY, voucher_id INTEGER, ledger_id INTEGER, particulars TEXT, debit_amount DOUBLE PRECISION, credit_amount DOUBLE PRECISION)`,
    stock_groups: `CREATE TABLE IF NOT EXISTS stock_groups (id SERIAL PRIMARY KEY, company_id INTEGER, parent_id INTEGER, name TEXT, is_addable INTEGER)`,
    units: `CREATE TABLE IF NOT EXISTS units (id SERIAL PRIMARY KEY, company_id INTEGER, name TEXT, symbol TEXT, decimal_places INTEGER)`,
    godowns: `CREATE TABLE IF NOT EXISTS godowns (id SERIAL PRIMARY KEY, company_id INTEGER, name TEXT, address TEXT)`,
    stock_items: `CREATE TABLE IF NOT EXISTS stock_items (id SERIAL PRIMARY KEY, company_id INTEGER, stock_group_id INTEGER, unit_id INTEGER, name TEXT, opening_quantity DOUBLE PRECISION, opening_rate DOUBLE PRECISION, opening_value DOUBLE PRECISION, is_batch_wise INTEGER, reorder_level DOUBLE PRECISION, product_category TEXT, material TEXT, color TEXT, design TEXT, hsn_code TEXT, gst_rate DOUBLE PRECISION, selling_unit TEXT, unit_factor DOUBLE PRECISION, style_code TEXT, sku TEXT, barcode TEXT, warehouse TEXT, rack TEXT)`,
    stock_journal: `CREATE TABLE IF NOT EXISTS stock_journal (id SERIAL PRIMARY KEY, company_id INTEGER, journal_number TEXT, date TEXT, reference TEXT, narration TEXT, is_cancelled INTEGER, created_at TEXT)`,
    stock_movements: `CREATE TABLE IF NOT EXISTS stock_movements (id SERIAL PRIMARY KEY, stock_journal_id INTEGER, stock_item_id INTEGER, godown_id INTEGER, batch_no TEXT, is_inward INTEGER, qty DOUBLE PRECISION, rate DOUBLE PRECISION, amount DOUBLE PRECISION)`,
    batches: `CREATE TABLE IF NOT EXISTS batches (id SERIAL PRIMARY KEY, company_id INTEGER, stock_item_id INTEGER, batch_no TEXT, lot_no TEXT, mfg_date TEXT, expiry_date TEXT, color TEXT, design TEXT, qty DOUBLE PRECISION, rate DOUBLE PRECISION, godown_id INTEGER, created_at TEXT)`,
    textile_dims: `CREATE TABLE IF NOT EXISTS textile_dims (id SERIAL PRIMARY KEY, company_id INTEGER, stock_item_id INTEGER, kind TEXT, name TEXT, parent_id INTEGER, created_at TEXT)`,
    wholesale_orders: `CREATE TABLE IF NOT EXISTS wholesale_orders (id SERIAL PRIMARY KEY, company_id INTEGER, customer_ledger_id INTEGER, order_number TEXT, order_date TEXT, expected_date TEXT, due_date TEXT, status TEXT, reference TEXT, notes TEXT, subtotal DOUBLE PRECISION, tax_total DOUBLE PRECISION, total DOUBLE PRECISION, invoice_voucher_id INTEGER, created_by TEXT, created_at TEXT, updated_at TEXT)`,
    wholesale_order_lines: `CREATE TABLE IF NOT EXISTS wholesale_order_lines (id SERIAL PRIMARY KEY, order_id INTEGER, stock_item_id INTEGER, description TEXT, qty DOUBLE PRECISION, unit_rate DOUBLE PRECISION, gst_rate DOUBLE PRECISION, line_subtotal DOUBLE PRECISION, line_tax DOUBLE PRECISION, qty_reserved DOUBLE PRECISION, qty_dispatched DOUBLE PRECISION, qty_returned DOUBLE PRECISION)`,
    stock_reservations: `CREATE TABLE IF NOT EXISTS stock_reservations (id SERIAL PRIMARY KEY, company_id INTEGER, order_id INTEGER, order_line_id INTEGER, stock_item_id INTEGER, qty DOUBLE PRECISION, consumed_qty DOUBLE PRECISION, released_qty DOUBLE PRECISION, status TEXT, created_at TEXT, closed_at TEXT)`,
    wholesale_order_events: `CREATE TABLE IF NOT EXISTS wholesale_order_events (id SERIAL PRIMARY KEY, company_id INTEGER, order_id INTEGER, action TEXT, from_status TEXT, to_status TEXT, details TEXT, actor TEXT, created_at TEXT)`,
    wholesale_order_payments: `CREATE TABLE IF NOT EXISTS wholesale_order_payments (id SERIAL PRIMARY KEY, company_id INTEGER, order_id INTEGER, voucher_id INTEGER, amount DOUBLE PRECISION, idempotency_key TEXT, created_at TEXT)`,
    wholesale_order_returns: `CREATE TABLE IF NOT EXISTS wholesale_order_returns (id SERIAL PRIMARY KEY, company_id INTEGER, order_id INTEGER, order_line_id INTEGER, voucher_id INTEGER, stock_journal_id INTEGER, qty DOUBLE PRECISION, subtotal DOUBLE PRECISION, tax DOUBLE PRECISION, total DOUBLE PRECISION, idempotency_key TEXT, created_at TEXT)`,
    cost_centers: `CREATE TABLE IF NOT EXISTS cost_centers (id SERIAL PRIMARY KEY, company_id INTEGER, parent_id INTEGER, name TEXT)`,
    cost_categories: `CREATE TABLE IF NOT EXISTS cost_categories (id SERIAL PRIMARY KEY, company_id INTEGER, name TEXT)`,
  },
  mysql: {
    companies: `CREATE TABLE IF NOT EXISTS companies (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(255) NOT NULL, books_beginning_from VARCHAR(20), financial_year_from VARCHAR(20), currency_symbol VARCHAR(20), currency_name VARCHAR(100), country_code VARCHAR(10), tax_name VARCHAR(80), tax_rate DOUBLE, tax_field1 VARCHAR(120), tax_field2 VARCHAR(120), accounting_standard VARCHAR(150), notation VARCHAR(100), gst_no VARCHAR(80), pan VARCHAR(80), address TEXT, phone VARCHAR(60), email VARCHAR(120), created_at VARCHAR(30))`,
    account_groups: `CREATE TABLE IF NOT EXISTS account_groups (id INT AUTO_INCREMENT PRIMARY KEY, company_id INT, parent_id INT, name VARCHAR(150), nature VARCHAR(20), is_primary VARCHAR(20), is_addable INT)`,
    ledgers: `CREATE TABLE IF NOT EXISTS ledgers (id INT AUTO_INCREMENT PRIMARY KEY, company_id INT, group_id INT, name VARCHAR(150), opening_balance DOUBLE, opening_type VARCHAR(5), address TEXT, gstin VARCHAR(80), pan VARCHAR(80), mobile VARCHAR(40), email VARCHAR(120), opened_on VARCHAR(20), party_type VARCHAR(20), customer_code VARCHAR(100), supplier_code VARCHAR(100), credit_limit DOUBLE, credit_period_days INT)`,
    voucher_types: `CREATE TABLE IF NOT EXISTS voucher_types (id INT AUTO_INCREMENT PRIMARY KEY, company_id INT, name VARCHAR(100), alias VARCHAR(50), prefix VARCHAR(30), next_number INT, affects_stock INT, is_invoice INT, is_active INT)`,
    vouchers: `CREATE TABLE IF NOT EXISTS vouchers (id INT AUTO_INCREMENT PRIMARY KEY, company_id INT, voucher_type_id INT, voucher_number VARCHAR(50), date VARCHAR(20), reference VARCHAR(120), narration TEXT, is_cancelled INT, is_post_dated INT, created_at VARCHAR(30))`,
    voucher_entries: `CREATE TABLE IF NOT EXISTS voucher_entries (id INT AUTO_INCREMENT PRIMARY KEY, voucher_id INT, ledger_id INT, particulars TEXT, debit_amount DOUBLE, credit_amount DOUBLE)`,
    stock_groups: `CREATE TABLE IF NOT EXISTS stock_groups (id INT AUTO_INCREMENT PRIMARY KEY, company_id INT, parent_id INT, name VARCHAR(150), is_addable INT)`,
    units: `CREATE TABLE IF NOT EXISTS units (id INT AUTO_INCREMENT PRIMARY KEY, company_id INT, name VARCHAR(100), symbol VARCHAR(30), decimal_places INT)`,
    godowns: `CREATE TABLE IF NOT EXISTS godowns (id INT AUTO_INCREMENT PRIMARY KEY, company_id INT, name VARCHAR(150), address TEXT)`,
    stock_items: `CREATE TABLE IF NOT EXISTS stock_items (id INT AUTO_INCREMENT PRIMARY KEY, company_id INT, stock_group_id INT, unit_id INT, name VARCHAR(150), opening_quantity DOUBLE, opening_rate DOUBLE, opening_value DOUBLE, is_batch_wise INT, reorder_level DOUBLE, product_category VARCHAR(100), material VARCHAR(100), color VARCHAR(80), design VARCHAR(120), hsn_code VARCHAR(40), gst_rate DOUBLE, selling_unit VARCHAR(40), unit_factor DOUBLE, style_code VARCHAR(100), sku VARCHAR(100), barcode VARCHAR(100), warehouse VARCHAR(120), rack VARCHAR(80))`,
    stock_journal: `CREATE TABLE IF NOT EXISTS stock_journal (id INT AUTO_INCREMENT PRIMARY KEY, company_id INT, journal_number VARCHAR(50), date VARCHAR(20), reference VARCHAR(120), narration TEXT, is_cancelled INT, created_at VARCHAR(30))`,
    stock_movements: `CREATE TABLE IF NOT EXISTS stock_movements (id INT AUTO_INCREMENT PRIMARY KEY, stock_journal_id INT, stock_item_id INT, godown_id INT, batch_no VARCHAR(80), is_inward INT, qty DOUBLE, rate DOUBLE, amount DOUBLE)`,
    batches: `CREATE TABLE IF NOT EXISTS batches (id INT AUTO_INCREMENT PRIMARY KEY, company_id INT, stock_item_id INT, batch_no VARCHAR(100), lot_no VARCHAR(100), mfg_date VARCHAR(20), expiry_date VARCHAR(20), color VARCHAR(80), design VARCHAR(120), qty DOUBLE, rate DOUBLE, godown_id INT, created_at VARCHAR(30))`,
    textile_dims: `CREATE TABLE IF NOT EXISTS textile_dims (id INT AUTO_INCREMENT PRIMARY KEY, company_id INT, stock_item_id INT, kind VARCHAR(80), name VARCHAR(120), parent_id INT, created_at VARCHAR(30))`,
    wholesale_orders: `CREATE TABLE IF NOT EXISTS wholesale_orders (id INT AUTO_INCREMENT PRIMARY KEY, company_id INT, customer_ledger_id INT, order_number VARCHAR(80), order_date VARCHAR(20), expected_date VARCHAR(20), due_date VARCHAR(20), status VARCHAR(40), reference VARCHAR(120), notes TEXT, subtotal DOUBLE, tax_total DOUBLE, total DOUBLE, invoice_voucher_id INT, created_by VARCHAR(120), created_at VARCHAR(30), updated_at VARCHAR(30))`,
    wholesale_order_lines: `CREATE TABLE IF NOT EXISTS wholesale_order_lines (id INT AUTO_INCREMENT PRIMARY KEY, order_id INT, stock_item_id INT, description VARCHAR(500), qty DOUBLE, unit_rate DOUBLE, gst_rate DOUBLE, line_subtotal DOUBLE, line_tax DOUBLE, qty_reserved DOUBLE, qty_dispatched DOUBLE, qty_returned DOUBLE)`,
    stock_reservations: `CREATE TABLE IF NOT EXISTS stock_reservations (id INT AUTO_INCREMENT PRIMARY KEY, company_id INT, order_id INT, order_line_id INT, stock_item_id INT, qty DOUBLE, consumed_qty DOUBLE, released_qty DOUBLE, status VARCHAR(20), created_at VARCHAR(30), closed_at VARCHAR(30))`,
    wholesale_order_events: `CREATE TABLE IF NOT EXISTS wholesale_order_events (id INT AUTO_INCREMENT PRIMARY KEY, company_id INT, order_id INT, action VARCHAR(80), from_status VARCHAR(40), to_status VARCHAR(40), details TEXT, actor VARCHAR(120), created_at VARCHAR(30))`,
    wholesale_order_payments: `CREATE TABLE IF NOT EXISTS wholesale_order_payments (id INT AUTO_INCREMENT PRIMARY KEY, company_id INT, order_id INT, voucher_id INT, amount DOUBLE, idempotency_key VARCHAR(160), created_at VARCHAR(30))`,
    wholesale_order_returns: `CREATE TABLE IF NOT EXISTS wholesale_order_returns (id INT AUTO_INCREMENT PRIMARY KEY, company_id INT, order_id INT, order_line_id INT, voucher_id INT, stock_journal_id INT, qty DOUBLE, subtotal DOUBLE, tax DOUBLE, total DOUBLE, idempotency_key VARCHAR(160), created_at VARCHAR(30))`,
    cost_centers: `CREATE TABLE IF NOT EXISTS cost_centers (id INT AUTO_INCREMENT PRIMARY KEY, company_id INT, parent_id INT, name VARCHAR(150))`,
    cost_categories: `CREATE TABLE IF NOT EXISTS cost_categories (id INT AUTO_INCREMENT PRIMARY KEY, company_id INT, name VARCHAR(150))`,
  },
};

const TABLE_NAMES = Object.keys(TABLE_SQL.postgres);

const REMOTE_ADDITIONS = {
  ledgers: {
    party_type: 'TEXT', customer_code: 'TEXT', supplier_code: 'TEXT',
    credit_limit: 'DOUBLE PRECISION', credit_period_days: 'INTEGER',
  },
  wholesale_orders: { due_date: 'TEXT' },
  stock_items: {
    product_category: 'TEXT', material: 'TEXT', color: 'TEXT', design: 'TEXT', hsn_code: 'TEXT',
    gst_rate: 'DOUBLE PRECISION', selling_unit: 'TEXT', unit_factor: 'DOUBLE PRECISION',
    style_code: 'TEXT', sku: 'TEXT', barcode: 'TEXT', warehouse: 'TEXT', rack: 'TEXT',
  },
};

async function ensureRemoteAdditions(connection, type) {
  for (const [table, definitions] of Object.entries(REMOTE_ADDITIONS)) {
    let names;
    if (type === 'postgres') {
      const result = await connection.query(`SELECT column_name FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = $1`, [table]);
      names = new Set(result.rows.map(r => r.column_name));
    } else {
      const [rows] = await connection.query(`SHOW COLUMNS FROM ${table}`);
      names = new Set(rows.map(r => r.Field));
    }
    for (const [column, sqlType] of Object.entries(definitions)) {
      if (names.has(column)) continue;
      await connection.query(`ALTER TABLE ${table} ADD COLUMN ${column} ${sqlType}`);
    }
  }
}

// ---------- Sync local encrypted SQLite data → cloud DB ----------
async function syncToCloud(cfg, localDb, log = () => {}) {
  const type = (cfg.type || '').toLowerCase();
  const ddl = TABLE_SQL[type];
  if (!ddl) throw new Error('Sync is supported for PostgreSQL and MySQL only');

  // Gather local data first
  const data = {};
  for (const t of TABLE_NAMES) {
    try { data[t] = localDb.prepare(`SELECT * FROM ${t}`).all(); }
    catch (e) { data[t] = []; log(`Warn: could not read ${t}`); }
  }

  if (type === 'postgres') {
    const client = new PgClient(cfg.connectionString || {
      host: cfg.host, port: Number(cfg.port) || 5432, database: cfg.database,
      user: cfg.username, password: cfg.password,
      ssl: cfg.ssl ? { rejectUnauthorized: false } : undefined,
      connectionTimeoutMillis: 8000,
    });
    await client.connect();
    try {
      for (const t of TABLE_NAMES) { await client.query(ddl[t]); log(`Ensured table: ${t}`); }
      await ensureRemoteAdditions(client, type);
      for (const t of TABLE_NAMES) {
        await client.query(`TRUNCATE TABLE ${t} RESTART IDENTITY CASCADE`);
        const rows = data[t];
        if (!rows.length) continue;
        const cols = Object.keys(rows[0]);
        for (const row of rows) {
          const vals = cols.map(c => row[c] == null ? null : row[c]);
          const ph = cols.map((_, i) => `$${i + 1}`).join(',');
          await client.query(`INSERT INTO ${t} (${cols.join(',')}) VALUES (${ph})`, vals);
        }
        log(`Synced ${t}: ${rows.length} rows`);
      }
    } finally { await client.end(); }
  }

  if (type === 'mysql') {
    const conn = cfg.connectionString
      ? await mysql.createConnection({ uri: cfg.connectionString, multipleStatements: true })
      : await mysql.createConnection({
          host: cfg.host, port: Number(cfg.port) || 3306, user: cfg.username,
          password: cfg.password, database: cfg.database, ssl: cfg.ssl ? {} : undefined,
          connectTimeout: 8000, multipleStatements: true,
        });
    try {
      await conn.query('SET FOREIGN_KEY_CHECKS=0');
      for (const t of TABLE_NAMES) { await conn.query(ddl[t]); log(`Ensured table: ${t}`); }
      await ensureRemoteAdditions(conn, type);
      for (const t of TABLE_NAMES) {
        await conn.query(`DELETE FROM ${t}`);
        const rows = data[t];
        if (!rows.length) continue;
        const cols = Object.keys(rows[0]);
        for (const row of rows) {
          const vals = cols.map(c => row[c] == null ? null : row[c]);
          const ph = cols.map(() => '?').join(',');
          await conn.query(`INSERT INTO ${t} (${cols.join(',')}) VALUES (${ph})`, vals);
        }
        log(`Synced ${t}: ${rows.length} rows`);
      }
      await conn.query('SET FOREIGN_KEY_CHECKS=1');
    } finally { await conn.end(); }
  }

  return { ok: true, tables: TABLE_NAMES.length, rows: Object.values(data).reduce((s, r) => s + r.length, 0) };
}

// MongoDB sync: store each table as a collection of documents
async function syncToMongo(cfg, localDb, log = () => {}) {
  const client = new MongoClient(cfg.connectionString || `mongodb://${cfg.host}:${Number(cfg.port) || 27017}`, { serverSelectionTimeoutMS: 8000 });
  await client.connect();
  try {
    const db = client.db(cfg.database || 'nexhigh');
    for (const t of TABLE_NAMES) {
      const rows = localDb.prepare(`SELECT * FROM ${t}`).all();
      const col = db.collection(t);
      await col.deleteMany({});
      if (rows.length) await col.insertMany(rows);
      log(`Synced ${t}: ${rows.length} docs`);
    }
  } finally { await client.close(); }
  return { ok: true, tables: TABLE_NAMES.length };
}

module.exports = { DB_TYPES, listTypes, testConnection, syncToCloud, syncToMongo, TABLE_NAMES };
