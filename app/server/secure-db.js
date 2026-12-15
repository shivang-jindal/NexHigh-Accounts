/**
 * secure-db.js — Encrypted in-memory SQLite (sql.js) wrapper.
 * 
 * All data is encrypted at rest with AES-256-GCM. A master password
 * (scrypt-derived key) is required to decrypt the database on startup.
 * The plaintext never touches disk — it lives only in RAM while running.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, '..', '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'accounts.db');
const ENC_PATH = path.join(DATA_DIR, 'accounts.db.enc');

const ALGORITHM = 'aes-256-gcm';
const IV_LEN = 12;
const TAG_LEN = 16;
// Legacy global salt — retained ONLY to read databases created by older versions,
// then re-key/migrate them to a per-installation random salt. Not a secret.
const LEGACY_SALT = Buffer.from('nexhigh-accounts-v3-salt', 'utf8');
const DB_SALT_PATH = path.join(DATA_DIR, 'db.salt');
const KDF_OPTS = { N: 16384, r: 8, p: 1 };

let sqlDb = null;
let sqlCtor = null;     // SQL.js constructor (kept for reset/restore)
let masterKey = null;   // 32-byte AES key (in RAM only)
let passwordHash = null;// stored hash to verify login
let dbSalt = null;      // per-installation scrypt salt (random, not secret)
const TRASH_DIR = path.join(DATA_DIR, 'trash');

function deriveKey(password, saltBuf) {
  return crypto.scryptSync(password, saltBuf || dbSalt || LEGACY_SALT, 32, KDF_OPTS);
}

// Verify a password against the in-memory master key (constant time).
function verifyMasterPassword(pw) {
  if (!masterKey) return false;
  try { return crypto.timingSafeEqual(deriveKey(pw, dbSalt), masterKey); } catch (_) { return false; }
}
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(password, salt, 32, KDF_OPTS);
  return 'v2:' + salt.toString('hex') + ':' + key.toString('hex');
}

// Encrypt/decrypt arbitrary secrets (cloud DB passwords) with the master key
function encryptSecret(plain) {
  if (!plain) return '';
  if (!masterKey) throw new Error('Cannot encrypt secret before database unlock');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', masterKey, iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString('base64');
}
function decryptSecret(enc) {
  if (!enc) return '';
  if (!masterKey) return ''; // locked output must never expose stored key material
  try {
    const buf = Buffer.from(enc, 'base64');
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const data = buf.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', masterKey, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch (_) { return ''; }
}

function verifyPassword(password, stored) {
  if (!stored || typeof stored !== 'string') return false;
  const parts = stored.split(':');
  // v2 hashes use their own random salt (correct salting)
  if (parts[0] === 'v2' && parts.length === 3) {
    try {
      const key = crypto.scryptSync(password, Buffer.from(parts[1], 'hex'), 32, KDF_OPTS);
      return safeEqualHex(key.toString('hex'), parts[2]);
    } catch (_) { return false; }
  }
  // Legacy hashes were derived with the old global salt — keep them working
  // for one-time migration only. A v1 hash is re-hashed to v2 on next successful login.
  if (parts.length !== 2) return false;
  try {
    const key = crypto.scryptSync(password, LEGACY_SALT, 32, KDF_OPTS);
    return safeEqualHex(key.toString('hex'), parts[1]);
  } catch (_) { return false; }
}

// Constant-time comparison of equal-length hex strings (length check first).
function safeEqualHex(actualHex, expectedHex) {
  if (typeof actualHex !== 'string' || typeof expectedHex !== 'string') return false;
  if (actualHex.length !== expectedHex.length || actualHex.length === 0) return false;
  const a = Buffer.from(actualHex, 'utf8');
  const b = Buffer.from(expectedHex, 'utf8');
  return crypto.timingSafeEqual(a, b);
}

function encryptBuffer(plain, key) {
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]);
}

function decryptBuffer(enc, key) {
  const iv = enc.subarray(0, IV_LEN);
  const tag = enc.subarray(IV_LEN, IV_LEN + TAG_LEN);
  const data = enc.subarray(IV_LEN + TAG_LEN);
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

// ---------- Public API ----------

let saveTimer;
let lastSaveAt = 0;
let lastSaveError = null;

function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer);
  // Debounce rapid changes, but guarantee persistence within 400ms
  saveTimer = setTimeout(() => { saveTimer = null; saveEncrypted(); }, 400);
}

// Atomic save: write to a temp file then rename, so a crash can never
// leave a half-written (corrupt) database file.
function saveEncrypted() {
  if (!sqlDb || !masterKey) { lastSaveError = 'Database is locked; nothing was saved'; return false; }
  try {
    const plain = Buffer.from(sqlDb.export());
    const enc = encryptBuffer(plain, masterKey);
    const sha = crypto.createHash('sha256').update(enc).digest('hex');
    const tmp = ENC_PATH + '.tmp';
    fs.writeFileSync(tmp, enc);
    fs.writeFileSync(tmp + '.sha256', sha);
    fs.renameSync(tmp, ENC_PATH);           // atomic replace
    fs.renameSync(tmp + '.sha256', ENC_PATH + '.sha256');
    lastSaveAt = Date.now(); lastSaveError = null;
    return true;
  } catch (e) {
    lastSaveError = e.message || 'Unknown save failure';
    console.error('SAVE FAILED:', lastSaveError);
    return false;
  }
}

// Flush any pending save immediately (used before shutdown/reset/backup)
function flush() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  return saveEncrypted();
}

function getSaveStatus() {
  return { lastSaveAt: lastSaveAt ? new Date(lastSaveAt).toISOString() : null, pending: !!saveTimer, lastSaveError };
}

// Ensure pending data is flushed when the process exits
process.on('exit', () => { if (saveTimer) saveEncrypted(); });
process.on('SIGTERM', () => { flush(); process.exit(0); });
process.on('SIGINT', () => { flush(); process.exit(0); });

function init(password) {
  return new Promise((resolve, reject) => {
    try {
      const SQLFactory = require('sql.js');
      (async () => {
        const SQL = await SQLFactory();
        let buf = null;

        // Per-installation scrypt salt (not secret, but not hard-coded).
        if (fs.existsSync(DB_SALT_PATH)) {
          dbSalt = Buffer.from(fs.readFileSync(DB_SALT_PATH, 'utf8').trim(), 'hex');
        } else {
          dbSalt = crypto.randomBytes(32);
          try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (_) {}
          fs.writeFileSync(DB_SALT_PATH, dbSalt.toString('hex'));
        }

        // Try to load existing encrypted DB
        if (fs.existsSync(ENC_PATH)) {
          const enc = fs.readFileSync(ENC_PATH);
          // Repair a checksum left stale by a crash between the two renames.
          const shaPath = ENC_PATH + '.sha256';
          if (fs.existsSync(shaPath)) {
            const actual = crypto.createHash('sha256').update(enc).digest('hex');
            if (fs.readFileSync(shaPath, 'utf8').trim() !== actual) fs.writeFileSync(shaPath, actual);
          }
          // First try per-installation salt, then migrate legacy hard-coded-salt DBs.
          let plain = null, migrated = false;
          try {
            masterKey = deriveKey(password, dbSalt);
            plain = decryptBuffer(enc, masterKey);
          } catch (_) { /* fall through to legacy */ }
          if (plain === null) {
            try {
              const legacyKey = crypto.scryptSync(password, LEGACY_SALT, 32, KDF_OPTS);
              plain = decryptBuffer(enc, legacyKey);
              masterKey = deriveKey(password, dbSalt); // re-key to per-installation salt
              migrated = true;
            } catch (e) {
              masterKey = null;
              return reject(new Error('Invalid master password'));
            }
          }
          buf = plain;
          sqlCtor = SQL;
          sqlDb = new SQL.Database(buf);
          sqlDb.exec('PRAGMA foreign_keys = ON');
          if (migrated) saveEncrypted(); // re-encrypt under the per-installation salt
        } else {
          masterKey = deriveKey(password, dbSalt);
          sqlCtor = SQL;
          sqlDb = new SQL.Database(buf);
          sqlDb.exec('PRAGMA foreign_keys = ON');
        }

        // Stamp / verify password hash
        ensureAuthTables(password);
        migrateSchema();
        saveEncrypted(); // persist any schema migrations immediately

        resolve({ prepare, exec, pragma, saveEncrypted, flush, changePassword, lock, transaction, resetToFactory, listTrash, restoreFromTrash, deleteTrashItem, emptyTrash });
      })().catch(reject);
    } catch (e) { reject(e); }
  });
}

// Add columns to existing DBs created before country personalisation was added
function migrateSchema() {
  // Textile / wholesale non-breaking product dimensions (Phase 1).
  const siStmt = sqlDb.prepare(`PRAGMA table_info(stock_items)`);
  const siCols = []; while (siStmt.step()) siCols.push(siStmt.getAsObject()); siStmt.free();
  const siNames = siCols.map(c => c.name);
  const siAdd = (col, def) => { if (!siNames.includes(col)) sqlDb.exec(`ALTER TABLE stock_items ADD COLUMN ${col} ${def}`); };
  siAdd('product_category', 'TEXT');
  siAdd('material', 'TEXT');
  siAdd('color', 'TEXT');
  siAdd('design', 'TEXT');
  siAdd('hsn_code', 'TEXT');
  siAdd('gst_rate', 'REAL DEFAULT 0');
  siAdd('selling_unit', 'TEXT');     // e.g. piece / metre / kilogram / roll / gross
  siAdd('unit_factor', 'REAL DEFAULT 1'); // how many selling units make one base unit
  siAdd('style_code', 'TEXT');
  siAdd('sku', 'TEXT');
  siAdd('barcode', 'TEXT');
  siAdd('warehouse', 'TEXT');
  siAdd('rack', 'TEXT');

  const lgStmt = sqlDb.prepare(`PRAGMA table_info(ledgers)`);
  const lgCols = []; while (lgStmt.step()) lgCols.push(lgStmt.getAsObject()); lgStmt.free();
  const lgNames = lgCols.map(c => c.name);
  const lgAdd = (col, def) => { if (!lgNames.includes(col)) sqlDb.exec(`ALTER TABLE ledgers ADD COLUMN ${col} ${def}`); };
  lgAdd('party_type', 'TEXT');
  lgAdd('customer_code', 'TEXT');
  lgAdd('supplier_code', 'TEXT');
  lgAdd('credit_limit', 'REAL DEFAULT 0');
  lgAdd('credit_period_days', 'INTEGER DEFAULT 0');
  sqlDb.exec(`UPDATE ledgers SET party_type = CASE
      WHEN EXISTS (SELECT 1 FROM account_groups g LEFT JOIN account_groups p ON p.id = g.parent_id
        WHERE g.id = ledgers.group_id AND (lower(g.name || ' ' || COALESCE(p.name,'')) LIKE '%debtor%'
          OR lower(g.name || ' ' || COALESCE(p.name,'')) LIKE '%customer%')) THEN 'customer'
      WHEN EXISTS (SELECT 1 FROM account_groups g LEFT JOIN account_groups p ON p.id = g.parent_id
        WHERE g.id = ledgers.group_id AND (lower(g.name || ' ' || COALESCE(p.name,'')) LIKE '%creditor%'
          OR lower(g.name || ' ' || COALESCE(p.name,'')) LIKE '%supplier%')) THEN 'supplier'
      ELSE party_type END WHERE party_type IS NULL`);
  sqlDb.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_ledgers_customer_code
      ON ledgers(company_id, customer_code) WHERE customer_code IS NOT NULL AND customer_code <> ''`);
  sqlDb.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_ledgers_supplier_code
      ON ledgers(company_id, supplier_code) WHERE supplier_code IS NOT NULL AND supplier_code <> ''`);

  const stmt = sqlDb.prepare(`PRAGMA table_info(companies)`);
  const cols = [];
  while (stmt.step()) cols.push(stmt.getAsObject());
  stmt.reset();
  const names = cols.map(c => c.name);
  const add = (col, def) => {
    if (!names.includes(col)) {
      sqlDb.exec(`ALTER TABLE companies ADD COLUMN ${col} ${def}`);
    }
  };
  add('country_code', "TEXT DEFAULT 'IN'");
  add('tax_name', "TEXT DEFAULT 'GST'");
  add('tax_rate', "REAL DEFAULT 18");
  add('tax_field1', 'TEXT');
  add('tax_field2', 'TEXT');
  add('accounting_standard', 'TEXT');
  add('notation', 'TEXT');

  // app_users security columns
  const us = sqlDb.prepare(`PRAGMA table_info(app_users)`);
  const ucols = [];
  while (us.step()) ucols.push(us.getAsObject());
  us.reset();
  const unames = ucols.map(c => c.name);
  const uadd = (col, def) => { if (!unames.includes(col)) sqlDb.exec(`ALTER TABLE app_users ADD COLUMN ${col} ${def}`); };
  uadd('is_active', 'INTEGER DEFAULT 1');
  uadd('failed_attempts', 'INTEGER DEFAULT 0');
  uadd('locked_until', 'TEXT');
  uadd('data_access_hash', 'TEXT');
  uadd('reset_token_hash', 'TEXT');
  uadd('reset_token_expires', 'TEXT');
  uadd('must_change_password', 'INTEGER DEFAULT 0');

  // audit_log country columns (for country-wise logging)
  const als = sqlDb.prepare(`PRAGMA table_info(audit_log)`);
  const alcols = [];
  while (als.step()) alcols.push(als.getAsObject());
  als.reset();
  const alnames = alcols.map(c => c.name);
  const aladd = (col, def) => { if (!alnames.includes(col)) sqlDb.exec(`ALTER TABLE audit_log ADD COLUMN ${col} ${def}`); };
  aladd('company_id', 'INTEGER');
  aladd('country_code', 'TEXT');
  aladd('category', 'TEXT');

  // Ensure new tables exist (CREATE IF NOT EXISTS already in ensureAuthTables)
  sqlDb.exec(`CREATE TABLE IF NOT EXISTS user_restrictions (user_id INTEGER NOT NULL, module TEXT NOT NULL, PRIMARY KEY (user_id, module), FOREIGN KEY (user_id) REFERENCES app_users(id) ON DELETE CASCADE)`);
  sqlDb.exec(`CREATE TABLE IF NOT EXISTS security_alerts (id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, username TEXT, user_id INTEGER, ip TEXT, detail TEXT, created_at TEXT DEFAULT (datetime('now')), acknowledged INTEGER DEFAULT 0)`);
  sqlDb.exec(`CREATE TABLE IF NOT EXISTS compliance_log (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT DEFAULT (datetime('now')), company_id INTEGER, country_code TEXT, event_type TEXT, reference TEXT, amount REAL, tax_amount REAL, description TEXT, logged_by TEXT, period TEXT, source TEXT)`);

  // Additive wholesale order workflow.  Orders are operational documents;
  // posted accounting remains in vouchers and physical stock in stock_journal.
  sqlDb.exec(`
    CREATE TABLE IF NOT EXISTS wholesale_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL,
      customer_ledger_id INTEGER NOT NULL,
      order_number TEXT NOT NULL,
      order_date TEXT NOT NULL,
      expected_date TEXT,
      due_date TEXT,
      status TEXT NOT NULL DEFAULT 'draft',
      reference TEXT,
      notes TEXT,
      subtotal REAL NOT NULL DEFAULT 0,
      tax_total REAL NOT NULL DEFAULT 0,
      total REAL NOT NULL DEFAULT 0,
      invoice_voucher_id INTEGER,
      created_by TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      UNIQUE(company_id, order_number),
      FOREIGN KEY (company_id) REFERENCES companies(id),
      FOREIGN KEY (customer_ledger_id) REFERENCES ledgers(id),
      FOREIGN KEY (invoice_voucher_id) REFERENCES vouchers(id)
    );
    CREATE TABLE IF NOT EXISTS wholesale_order_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      stock_item_id INTEGER NOT NULL,
      description TEXT,
      qty REAL NOT NULL CHECK(qty > 0),
      unit_rate REAL NOT NULL CHECK(unit_rate >= 0),
      gst_rate REAL NOT NULL DEFAULT 0 CHECK(gst_rate >= 0 AND gst_rate <= 100),
      line_subtotal REAL NOT NULL,
      line_tax REAL NOT NULL DEFAULT 0,
      qty_reserved REAL NOT NULL DEFAULT 0,
      qty_dispatched REAL NOT NULL DEFAULT 0,
      qty_returned REAL NOT NULL DEFAULT 0,
      FOREIGN KEY (order_id) REFERENCES wholesale_orders(id) ON DELETE CASCADE,
      FOREIGN KEY (stock_item_id) REFERENCES stock_items(id)
    );
    CREATE TABLE IF NOT EXISTS stock_reservations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL,
      order_id INTEGER NOT NULL,
      order_line_id INTEGER NOT NULL,
      stock_item_id INTEGER NOT NULL,
      qty REAL NOT NULL CHECK(qty > 0),
      consumed_qty REAL NOT NULL DEFAULT 0,
      released_qty REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT DEFAULT (datetime('now')),
      closed_at TEXT,
      FOREIGN KEY (company_id) REFERENCES companies(id),
      FOREIGN KEY (order_id) REFERENCES wholesale_orders(id) ON DELETE CASCADE,
      FOREIGN KEY (order_line_id) REFERENCES wholesale_order_lines(id) ON DELETE CASCADE,
      FOREIGN KEY (stock_item_id) REFERENCES stock_items(id)
    );
    CREATE TABLE IF NOT EXISTS wholesale_order_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL,
      order_id INTEGER NOT NULL,
      action TEXT NOT NULL,
      from_status TEXT,
      to_status TEXT,
      details TEXT,
      actor TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (company_id) REFERENCES companies(id),
      FOREIGN KEY (order_id) REFERENCES wholesale_orders(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS wholesale_order_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL,
      order_id INTEGER NOT NULL,
      voucher_id INTEGER NOT NULL,
      amount REAL NOT NULL CHECK(amount > 0),
      idempotency_key TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now')),
      UNIQUE(company_id, idempotency_key),
      FOREIGN KEY (company_id) REFERENCES companies(id),
      FOREIGN KEY (order_id) REFERENCES wholesale_orders(id) ON DELETE CASCADE,
      FOREIGN KEY (voucher_id) REFERENCES vouchers(id)
    );
    CREATE TABLE IF NOT EXISTS wholesale_order_returns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL,
      order_id INTEGER NOT NULL,
      order_line_id INTEGER NOT NULL,
      voucher_id INTEGER NOT NULL,
      stock_journal_id INTEGER NOT NULL,
      qty REAL NOT NULL CHECK(qty > 0),
      subtotal REAL NOT NULL,
      tax REAL NOT NULL DEFAULT 0,
      total REAL NOT NULL,
      idempotency_key TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now')),
      UNIQUE(company_id, idempotency_key),
      FOREIGN KEY (company_id) REFERENCES companies(id),
      FOREIGN KEY (order_id) REFERENCES wholesale_orders(id) ON DELETE CASCADE,
      FOREIGN KEY (order_line_id) REFERENCES wholesale_order_lines(id),
      FOREIGN KEY (voucher_id) REFERENCES vouchers(id),
      FOREIGN KEY (stock_journal_id) REFERENCES stock_journal(id)
    );
    CREATE INDEX IF NOT EXISTS idx_wholesale_orders_company_date ON wholesale_orders(company_id, order_date, id);
    CREATE INDEX IF NOT EXISTS idx_wholesale_order_lines_order ON wholesale_order_lines(order_id, id);
    CREATE INDEX IF NOT EXISTS idx_stock_reservations_item ON stock_reservations(company_id, stock_item_id, status);
    CREATE INDEX IF NOT EXISTS idx_wholesale_order_events_order ON wholesale_order_events(order_id, id);
    CREATE INDEX IF NOT EXISTS idx_wholesale_order_returns_order ON wholesale_order_returns(order_id, id);
  `);
  const woStmt = sqlDb.prepare(`PRAGMA table_info(wholesale_orders)`);
  const woCols = []; while (woStmt.step()) woCols.push(woStmt.getAsObject()); woStmt.free();
  if (!woCols.some(c => c.name === 'due_date')) sqlDb.exec('ALTER TABLE wholesale_orders ADD COLUMN due_date TEXT');

  // Child groups created by older versions had no nature. Inherit it from the
  // parent so balance sheet / P&L / health reports can classify their ledgers.
  for (let pass = 0; pass < 4; pass++) {
    sqlDb.exec(`UPDATE account_groups SET nature = (
      SELECT p.nature FROM account_groups p WHERE p.id = account_groups.parent_id
    ) WHERE nature IS NULL AND parent_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM account_groups p WHERE p.id = account_groups.parent_id AND p.nature IS NOT NULL
    )`);
  }

  // Older seeds were 10,000 out of balance. Repair once via a suspense ledger
  // rather than silently editing any existing ledger the user may have changed.
  const marker = sqlDb.prepare(`SELECT value FROM app_settings WHERE key = 'tb_balance_fix_v2'`);
  let repaired = false;
  if (marker.step()) repaired = true;
  marker.free();
  if (!repaired) {
    // Remove the v1 suspense adjustment so it is replaced by a classified one.
    sqlDb.exec(`DELETE FROM ledgers WHERE name = 'Opening Balance Adjustment'`);
    const companies = [];
    const cs = sqlDb.prepare('SELECT id FROM companies');
    while (cs.step()) companies.push(cs.getAsObject().id);
    cs.free();
    for (const cid of companies) {
      let dr = 0, cr = 0;
      const ls = sqlDb.prepare(`SELECT l.opening_balance, l.opening_type,
        COALESCE((SELECT SUM(ve.debit_amount) FROM voucher_entries ve JOIN vouchers v ON v.id = ve.voucher_id WHERE ve.ledger_id = l.id AND v.is_cancelled = 0),0) AS d,
        COALESCE((SELECT SUM(ve.credit_amount) FROM voucher_entries ve JOIN vouchers v ON v.id = ve.voucher_id WHERE ve.ledger_id = l.id AND v.is_cancelled = 0),0) AS c
        FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE l.company_id = ?`);
      ls.bind([cid]);
      while (ls.step()) {
        const r = ls.getAsObject();
        const bal = ((r.opening_type === 'Cr' ? -1 : 1) * (r.opening_balance || 0)) + r.d - r.c;
        if (bal >= 0) dr += bal; else cr += -bal;
      }
      ls.free();
      const diff = Math.round((dr - cr) * 100) / 100;
      if (Math.abs(diff) > 0.01) {
        // Put the adjustment in a classified group so the Balance Sheet agrees too.
        const groupName = diff < 0 ? 'Stock-in-Hand' : 'Current Liabilities';
        const type = diff < 0 ? 'Dr' : 'Cr';
        const gs = sqlDb.prepare(`SELECT id FROM account_groups WHERE company_id = ? AND name = ? LIMIT 1`);
        gs.bind([cid, groupName]);
        let gid = null;
        if (gs.step()) gid = gs.getAsObject().id;
        gs.free();
        if (gid) {
          sqlDb.prepare(`INSERT INTO ledgers (company_id, group_id, name, opening_balance, opening_type) VALUES (?,?,?,?,?)`)
            .run([cid, gid, 'Opening Balance Adjustment', Math.abs(diff), type]);
        }
      }
    }
    sqlDb.prepare(`INSERT OR REPLACE INTO app_settings (key, value) VALUES ('tb_balance_fix_v2', '1')`).run();
  }
}

function ensureAuthTables(masterPassword) {
  sqlDb.exec(`
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT
    );
    CREATE TABLE IF NOT EXISTS feature_flags (
      name TEXT PRIMARY KEY,
      enabled INTEGER DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS app_users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT DEFAULT 'user',
      is_active INTEGER DEFAULT 1,
      failed_attempts INTEGER DEFAULT 0,
      locked_until TEXT,
      data_access_hash TEXT,
      reset_token_hash TEXT, reset_token_expires TEXT,
      must_change_password INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS user_restrictions (
      user_id INTEGER NOT NULL,
      module TEXT NOT NULL,
      PRIMARY KEY (user_id, module),
      FOREIGN KEY (user_id) REFERENCES app_users(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS security_alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL,
      username TEXT,
      user_id INTEGER,
      ip TEXT,
      detail TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      acknowledged INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts TEXT DEFAULT (datetime('now')),
      username TEXT, action TEXT, entity TEXT, entity_id TEXT, detail TEXT, ip TEXT,
      company_id INTEGER, country_code TEXT, category TEXT
    );
    CREATE TABLE IF NOT EXISTS compliance_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts TEXT DEFAULT (datetime('now')),
      company_id INTEGER, country_code TEXT,
      event_type TEXT, reference TEXT, amount REAL, tax_amount REAL,
      description TEXT, logged_by TEXT, period TEXT, source TEXT
    );
    CREATE TABLE IF NOT EXISTS voucher_templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER, name TEXT, voucher_type_id INTEGER,
      narration TEXT, entries_json TEXT, created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS recurring_vouchers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER, name TEXT, template_id INTEGER,
      frequency TEXT, next_date TEXT, last_run TEXT, active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS period_locks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER, from_date TEXT, to_date TEXT,
      note TEXT, locked_by TEXT, created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS attachments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER, entity TEXT, entity_id INTEGER,
      filename TEXT, mime TEXT, size INTEGER, data_encrypted TEXT,
      uploaded_by TEXT, created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL,
      category TEXT NOT NULL,              -- voucher, ledger, party, stock, contract, compliance, other
      entity_type TEXT, entity_id INTEGER, -- linked entity (voucher, ledger, party, etc.)
      title TEXT NOT NULL,
      description TEXT,
      file_path TEXT,                      -- local file path or reference
      file_name TEXT, mime_type TEXT, file_size INTEGER,
      tags TEXT,                           -- comma-separated tags
      version INTEGER DEFAULT 1,
      is_template INTEGER DEFAULT 0,
      expiry_date TEXT,                    -- for compliance documents
      reminder_days INTEGER,               -- days before expiry to remind
      status TEXT DEFAULT 'active',        -- active, archived, expired
      uploaded_by TEXT, uploaded_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (company_id) REFERENCES companies(id)
    );
    CREATE TABLE IF NOT EXISTS eway_bills (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL,
      ewaybill_no TEXT,                    -- Generated e-way bill number
      ewaybill_date TEXT,
      valid_from TEXT, valid_until TEXT,
      voucher_id INTEGER,                  -- Linked sales voucher
      consignor_gstin TEXT, consignor_name TEXT, consignor_address TEXT,
      consignee_gstin TEXT, consignee_name TEXT, consignee_address TEXT,
      transporter_id TEXT, transporter_name TEXT, vehicle_no TEXT,
      distance INTEGER,                    -- Distance in km
      hsn_code TEXT, quantity REAL, taxable_value REAL, tax_rate REAL,
      status TEXT DEFAULT 'draft',         -- draft, generated, cancelled, expired
      error_message TEXT,
      generated_at TEXT, cancelled_at TEXT,
      FOREIGN KEY (company_id) REFERENCES companies(id),
      FOREIGN KEY (voucher_id) REFERENCES vouchers(id)
    );
    CREATE TABLE IF NOT EXISTS custom_fields (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER, entity TEXT, name TEXT, type TEXT DEFAULT 'text',
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS custom_field_values (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      field_id INTEGER, entity_id INTEGER, value TEXT
    );
    CREATE TABLE IF NOT EXISTS app_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER, title TEXT, body TEXT, pinned INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS worksheets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER, name TEXT, data_json TEXT,
      created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS budgets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER, group_id INTEGER, ledger_id INTEGER,
      period TEXT, amount REAL DEFAULT 0, note TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS currencies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER, code TEXT, name TEXT, symbol TEXT, rate REAL DEFAULT 1,
      is_base INTEGER DEFAULT 0, updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS forex_rates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL,
      from_currency TEXT NOT NULL, to_currency TEXT NOT NULL,
      rate REAL NOT NULL, date TEXT NOT NULL,
      source TEXT DEFAULT 'manual', created_at TEXT DEFAULT (datetime('now')),
      UNIQUE(company_id, from_currency, to_currency, date)
    );
    CREATE TABLE IF NOT EXISTS forex_gain_loss (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL,
      voucher_id INTEGER, voucher_number TEXT, voucher_date TEXT,
      realized_gain_loss REAL DEFAULT 0, unrealized_gain_loss REAL DEFAULT 0,
      currency_code TEXT, base_currency_code TEXT,
      period TEXT, created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS bank_reconciliation (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER, ledger_id INTEGER, txn_date TEXT, description TEXT,
      amount REAL DEFAULT 0, direction TEXT, status TEXT DEFAULT 'unreconciled',
      reference TEXT, matched_voucher_id INTEGER,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER, type TEXT, title TEXT, body TEXT, link TEXT,
      is_read INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS user_preferences (
      username TEXT, key TEXT, value TEXT,
      PRIMARY KEY (username, key)
    );
    CREATE TABLE IF NOT EXISTS recent_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT, company_id INTEGER, route TEXT, label TEXT, visited_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS fixed_assets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL, asset_name TEXT NOT NULL, asset_code TEXT,
      group_id INTEGER, ledger_id INTEGER, purchase_date TEXT NOT NULL,
      purchase_value REAL DEFAULT 0, salvage_value REAL DEFAULT 0,
      useful_life_years REAL DEFAULT 0, method TEXT DEFAULT 'SLM', rate REAL DEFAULT 0,
      accumulated_depreciation REAL DEFAULT 0, disposed_on TEXT, disposal_value REAL DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS depreciation_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT, company_id INTEGER, asset_id INTEGER,
      period TEXT, amount REAL, posted_voucher_id INTEGER, created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS employees (
      id INTEGER PRIMARY KEY AUTOINCREMENT, company_id INTEGER NOT NULL,
      name TEXT NOT NULL, code TEXT, department TEXT, designation TEXT,
      monthly_salary REAL DEFAULT 0, bank_account TEXT, tax_id TEXT,
      -- Statutory compliance fields
      uan TEXT, pf_number TEXT, esi_number TEXT, pt_number TEXT,
      pf_rate REAL DEFAULT 12, esi_rate REAL DEFAULT 1.75, pt_state TEXT,
      is_active INTEGER DEFAULT 1, created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS payroll_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, company_id INTEGER NOT NULL, period TEXT NOT NULL,
      employee_id INTEGER, basic REAL DEFAULT 0, allowances REAL DEFAULT 0, gross REAL DEFAULT 0,
      pf REAL DEFAULT 0, esi REAL DEFAULT 0, tax REAL DEFAULT 0, deductions REAL DEFAULT 0,
      net REAL DEFAULT 0, posted_voucher_id INTEGER, created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS loans (
      id INTEGER PRIMARY KEY AUTOINCREMENT, company_id INTEGER NOT NULL,
      loan_name TEXT NOT NULL, lender TEXT, principal REAL DEFAULT 0, rate REAL DEFAULT 0,
      months INTEGER DEFAULT 0, start_date TEXT, emi REAL DEFAULT 0,
      is_active INTEGER DEFAULT 1, created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS loan_schedule (
      id INTEGER PRIMARY KEY AUTOINCREMENT, loan_id INTEGER NOT NULL, installment INTEGER,
      due_date TEXT, opening REAL DEFAULT 0, principal_component REAL DEFAULT 0,
      interest_component REAL DEFAULT 0, emi REAL DEFAULT 0, closing REAL DEFAULT 0,
      paid INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS cheques (
      id INTEGER PRIMARY KEY AUTOINCREMENT, company_id INTEGER NOT NULL,
      cheque_no TEXT, party TEXT, amount REAL DEFAULT 0, cheque_date TEXT, deposit_date TEXT,
      direction TEXT DEFAULT 'issued', status TEXT DEFAULT 'pending',
      voucher_id INTEGER, note TEXT, created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS user_company_access (
      user_id INTEGER NOT NULL,
      company_id INTEGER NOT NULL,
      PRIMARY KEY (user_id, company_id),
      FOREIGN KEY (user_id) REFERENCES app_users(id) ON DELETE CASCADE,
      FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS data_connections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      host TEXT, port INTEGER, database TEXT, username TEXT,
      password_encrypted TEXT, connection_string_encrypted TEXT,
      ssl INTEGER DEFAULT 0,
      is_active INTEGER DEFAULT 0,
      last_tested TEXT, last_test_ok INTEGER, last_sync TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS companies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      books_beginning_from TEXT,
      financial_year_from TEXT,
      currency_symbol TEXT DEFAULT '₹',
      currency_name TEXT DEFAULT 'Indian Rupee',
      country_code TEXT DEFAULT 'IN',
      tax_name TEXT DEFAULT 'GST',
      tax_rate REAL DEFAULT 18,
      tax_field1 TEXT,
      tax_field2 TEXT,
      accounting_standard TEXT,
      notation TEXT,
      gst_no TEXT, pan TEXT, address TEXT, phone TEXT, email TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS account_groups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL,
      parent_id INTEGER,
      name TEXT NOT NULL,
      nature TEXT,
      is_primary TEXT,
      is_addable INTEGER DEFAULT 1,
      FOREIGN KEY (company_id) REFERENCES companies(id),
      FOREIGN KEY (parent_id) REFERENCES account_groups(id)
    );
    CREATE TABLE IF NOT EXISTS ledgers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL,
      group_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      opening_balance REAL DEFAULT 0,
      opening_type TEXT DEFAULT 'Dr',
      address TEXT, gstin TEXT, pan TEXT, mobile TEXT, email TEXT,
      party_type TEXT, customer_code TEXT, supplier_code TEXT,
      credit_limit REAL DEFAULT 0, credit_period_days INTEGER DEFAULT 0,
      opened_on TEXT DEFAULT (date('now')),
      FOREIGN KEY (company_id) REFERENCES companies(id),
      FOREIGN KEY (group_id) REFERENCES account_groups(id)
    );
    CREATE TABLE IF NOT EXISTS voucher_types (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL,
      name TEXT NOT NULL, alias TEXT, prefix TEXT NOT NULL,
      next_number INTEGER DEFAULT 1,
      affects_stock INTEGER DEFAULT 0, is_invoice INTEGER DEFAULT 0, is_active INTEGER DEFAULT 1,
      FOREIGN KEY (company_id) REFERENCES companies(id)
    );
    CREATE TABLE IF NOT EXISTS vouchers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL,
      voucher_type_id INTEGER NOT NULL,
      voucher_number TEXT NOT NULL,
      date TEXT NOT NULL, reference TEXT, narration TEXT,
      is_cancelled INTEGER DEFAULT 0, is_post_dated INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (company_id) REFERENCES companies(id),
      FOREIGN KEY (voucher_type_id) REFERENCES voucher_types(id)
    );
    CREATE TABLE IF NOT EXISTS voucher_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      voucher_id INTEGER NOT NULL,
      ledger_id INTEGER NOT NULL,
      particulars TEXT,
      debit_amount REAL DEFAULT 0, credit_amount REAL DEFAULT 0,
      cost_center_id INTEGER,
      FOREIGN KEY (voucher_id) REFERENCES vouchers(id) ON DELETE CASCADE,
      FOREIGN KEY (ledger_id) REFERENCES ledgers(id),
      FOREIGN KEY (cost_center_id) REFERENCES cost_centers(id)
    );
    CREATE TABLE IF NOT EXISTS stock_groups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL, parent_id INTEGER,
      name TEXT NOT NULL, is_addable INTEGER DEFAULT 1,
      FOREIGN KEY (company_id) REFERENCES companies(id),
      FOREIGN KEY (parent_id) REFERENCES stock_groups(id)
    );
    CREATE TABLE IF NOT EXISTS units (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL, name TEXT NOT NULL, symbol TEXT, decimal_places INTEGER DEFAULT 2,
      FOREIGN KEY (company_id) REFERENCES companies(id)
    );
    CREATE TABLE IF NOT EXISTS godowns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL, name TEXT NOT NULL, address TEXT,
      FOREIGN KEY (company_id) REFERENCES companies(id)
    );
    CREATE TABLE IF NOT EXISTS stock_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL, stock_group_id INTEGER, unit_id INTEGER,
      name TEXT NOT NULL, opening_quantity REAL DEFAULT 0,
      opening_rate REAL DEFAULT 0, opening_value REAL DEFAULT 0,
      is_batch_wise INTEGER DEFAULT 0, reorder_level REAL DEFAULT 0,
      FOREIGN KEY (company_id) REFERENCES companies(id),
      FOREIGN KEY (stock_group_id) REFERENCES stock_groups(id),
      FOREIGN KEY (unit_id) REFERENCES units(id)
    );
    CREATE TABLE IF NOT EXISTS batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT, company_id INTEGER NOT NULL,
      stock_item_id INTEGER NOT NULL, batch_no TEXT, lot_no TEXT,
      mfg_date TEXT, expiry_date TEXT, color TEXT, design TEXT,
      qty REAL DEFAULT 0, rate REAL DEFAULT 0, godown_id INTEGER,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS textile_dims (
      id INTEGER PRIMARY KEY AUTOINCREMENT, company_id INTEGER NOT NULL,
      stock_item_id INTEGER, kind TEXT NOT NULL, name TEXT NOT NULL,
      parent_id INTEGER, created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS stock_journal (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL, journal_number TEXT NOT NULL,
      date TEXT NOT NULL, reference TEXT, narration TEXT,
      is_cancelled INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (company_id) REFERENCES companies(id)
    );
    CREATE TABLE IF NOT EXISTS stock_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      stock_journal_id INTEGER NOT NULL, stock_item_id INTEGER NOT NULL,
      godown_id INTEGER, batch_no TEXT, is_inward INTEGER NOT NULL,
      qty REAL NOT NULL, rate REAL DEFAULT 0, amount REAL DEFAULT 0,
      FOREIGN KEY (stock_journal_id) REFERENCES stock_journal(id) ON DELETE CASCADE,
      FOREIGN KEY (stock_item_id) REFERENCES stock_items(id),
      FOREIGN KEY (godown_id) REFERENCES godowns(id)
    );
    CREATE TABLE IF NOT EXISTS cost_centers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL, parent_id INTEGER, name TEXT NOT NULL,
      FOREIGN KEY (company_id) REFERENCES companies(id),
      FOREIGN KEY (parent_id) REFERENCES cost_centers(id)
    );
    CREATE TABLE IF NOT EXISTS cost_categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL, name TEXT NOT NULL,
      FOREIGN KEY (company_id) REFERENCES companies(id)
    );
    CREATE TABLE IF NOT EXISTS bom (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL,           -- Finished good stock item
      product_qty REAL DEFAULT 1,          -- Quantity produced by this BOM
      name TEXT,                           -- BOM name/version
      is_active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (company_id) REFERENCES companies(id),
      FOREIGN KEY (product_id) REFERENCES stock_items(id)
    );
    CREATE TABLE IF NOT EXISTS bom_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bom_id INTEGER NOT NULL,
      stock_item_id INTEGER NOT NULL,      -- Raw material / component
      quantity REAL NOT NULL,              -- Qty required per unit of product
      unit_id INTEGER,                     -- Unit of measure
      scrap_pct REAL DEFAULT 0,            -- Scrap/waste percentage
      sequence INTEGER DEFAULT 0,          -- Operation sequence
      FOREIGN KEY (bom_id) REFERENCES bom(id) ON DELETE CASCADE,
      FOREIGN KEY (stock_item_id) REFERENCES stock_items(id),
      FOREIGN KEY (unit_id) REFERENCES units(id)
    );
    CREATE TABLE IF NOT EXISTS production_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL,
      order_number TEXT NOT NULL,
      date TEXT NOT NULL,
      product_id INTEGER NOT NULL,         -- Finished good to produce
      bom_id INTEGER,                      -- BOM to use (optional)
      planned_qty REAL NOT NULL,
      produced_qty REAL DEFAULT 0,
      status TEXT DEFAULT 'planned',       -- planned, in_progress, completed, cancelled
      priority INTEGER DEFAULT 0,
      start_date TEXT, target_date TEXT,
      notes TEXT, reference TEXT,
      created_by TEXT, created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (company_id) REFERENCES companies(id),
      FOREIGN KEY (product_id) REFERENCES stock_items(id),
      FOREIGN KEY (bom_id) REFERENCES bom(id)
    );
    CREATE TABLE IF NOT EXISTS work_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL,
      wo_number TEXT NOT NULL,
      production_order_id INTEGER,
      date TEXT NOT NULL,
      operation TEXT,                      -- Operation name (cutting, assembly, etc.)
      work_center TEXT,                    -- Machine/Work center
      assigned_to TEXT,                    -- Employee/Operator
      planned_qty REAL, completed_qty REAL DEFAULT 0,
      rejected_qty REAL DEFAULT 0,
      status TEXT DEFAULT 'pending',       -- pending, in_progress, completed, cancelled
      start_time TEXT, end_time TEXT,
      notes TEXT,
      FOREIGN KEY (company_id) REFERENCES companies(id),
      FOREIGN KEY (production_order_id) REFERENCES production_orders(id)
    );
    CREATE TABLE IF NOT EXISTS job_work_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL,
      jwo_number TEXT NOT NULL,
      date TEXT NOT NULL,
      party_ledger_id INTEGER NOT NULL,    -- Job worker (supplier)
      stock_item_id INTEGER NOT NULL,      -- Item sent for job work
      process_name TEXT,                   -- Process (plating, heat treatment, etc.)
      qty_sent REAL NOT NULL,
      qty_received REAL DEFAULT 0,
      rate REAL DEFAULT 0,                 -- Rate per unit
      amount REAL DEFAULT 0,
      status TEXT DEFAULT 'pending',       -- pending, sent, received, completed, cancelled
      expected_date TEXT, reference TEXT,
      FOREIGN KEY (company_id) REFERENCES companies(id),
      FOREIGN KEY (party_ledger_id) REFERENCES ledgers(id),
      FOREIGN KEY (stock_item_id) REFERENCES stock_items(id)
    );
    CREATE TABLE IF NOT EXISTS production_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL,
      production_order_id INTEGER NOT NULL,
      movement_type TEXT NOT NULL,         -- 'issue', 'receipt', 'scrap', 'byproduct'
      stock_item_id INTEGER NOT NULL,
      godown_id INTEGER,
      qty REAL NOT NULL,
      rate REAL DEFAULT 0,
      date TEXT NOT NULL,
      reference TEXT,                      -- WO number, JWO number, etc.
      notes TEXT,
      FOREIGN KEY (company_id) REFERENCES companies(id),
      FOREIGN KEY (production_order_id) REFERENCES production_orders(id),
      FOREIGN KEY (stock_item_id) REFERENCES stock_items(id),
      FOREIGN KEY (godown_id) REFERENCES godowns(id)
    );
    CREATE INDEX IF NOT EXISTS idx_vouchers_date ON vouchers(company_id, date);
    CREATE INDEX IF NOT EXISTS idx_voucher_entries_voucher ON voucher_entries(voucher_id);
    CREATE INDEX IF NOT EXISTS idx_voucher_entries_ledger ON voucher_entries(ledger_id);
    CREATE INDEX IF NOT EXISTS idx_stock_movements_item ON stock_movements(stock_item_id);
    CREATE INDEX IF NOT EXISTS idx_stock_journal_date ON stock_journal(company_id, date);
  `);

  // Seed default feature flags (10 features)
  const defaults = [
    ['multi_company', 1],
    ['gst_taxation', 1],
    ['inventory_management', 1],
    ['cost_centers', 1],
    ['budgeting', 0],
    ['multi_currency', 0],
    ['bank_reconciliation', 0],
    ['payroll', 0],
    ['audit_trail', 1],
    ['ai_assistant', 1],
  ];
  const ins = sqlDb.prepare(`INSERT OR IGNORE INTO feature_flags (name, enabled) VALUES (?, ?)`);
  for (const [name, enabled] of defaults) ins.run([name, enabled]);
  ins.free();

  // No known default admin is created. On a fresh install the application
  // requires explicit first-install administrator setup (POST /api/auth/setup)
  // with a unique username and a strong, separate password.
}

function changePassword(username, oldPassword, newPassword) {
  const stmt = sqlDb.prepare(`SELECT password_hash FROM app_users WHERE username = ? LIMIT 1`);
  stmt.bind([username]);
  let row = null;
  if (stmt.step()) row = stmt.getAsObject();
  stmt.free();
  const stored = row && row.password_hash ? row.password_hash : null;
  if (!stored) throw new Error('User not found');
  if (!verifyPassword(oldPassword, stored)) throw new Error('Current password is incorrect');
  const newHash = hashPassword(newPassword);
  const upd = sqlDb.prepare(`UPDATE app_users SET password_hash = ? WHERE username = ?`);
  upd.run([newHash, username]);
  upd.free();
  if (saveEncrypted() === false) throw new Error(lastSaveError || 'Could not persist password change');
}

function lock() {
  try { flush(); } catch (_) {} // persist pending changes before discarding the key
  masterKey = null;
  if (sqlDb) { try { sqlDb.close(); } catch (_) {} }
  sqlDb = null;
}

// ---------- Statement wrapper (sql.js 1.16 step/getAsObject API) ----------

function normalizeParams(args) {
  const params = Array.isArray(args[0]) ? args[0] : args;
  // sql.js cannot bind undefined; coerce to NULL
  return params.map ? params.map(p => p === undefined ? null : p) : params;
}

function prepare(sql) {
  const stmt = sqlDb.prepare(sql);
  return {
    all(...args) {
      const params = normalizeParams(args);
      stmt.reset();
      if (params != null) stmt.bind(params);
      const rows = [];
      while (stmt.step()) rows.push(stmt.getAsObject());
      stmt.reset();
      scheduleSave();
      return rows;
    },
    get(...args) {
      const params = normalizeParams(args);
      stmt.reset();
      if (params != null) stmt.bind(params);
      let row = null;
      if (stmt.step()) row = stmt.getAsObject();
      stmt.reset();
      scheduleSave();
      return row;
    },
    run(...args) {
      const params = normalizeParams(args);
      stmt.reset();
      if (params.length) stmt.bind(params);
      stmt.step();
      const changes = (typeof sqlDb.getRowsModified === 'function') ? sqlDb.getRowsModified() : 1;
      const lastId = lastInsertRowId();
      stmt.reset();
      scheduleSave();
      return { lastInsertRowid: lastId, changes };
    },
  };
}

// Standalone helpers (used by ensureAuthTables)
function get(sql, ...params) {
  const p = params.flat().map(v => v === undefined ? null : v);
  const stmt = sqlDb.prepare(sql);
  stmt.reset();
  if (p.length) stmt.bind(p);
  let row = null;
  if (stmt.step()) row = stmt.getAsObject();
  stmt.reset();
  scheduleSave();
  return row;
}
function run(sql, ...params) {
  const p = params.flat().map(v => v === undefined ? null : v);
  const stmt = sqlDb.prepare(sql);
  stmt.reset();
  if (p.length) stmt.bind(p);
  stmt.step();
  const changes = (typeof sqlDb.getRowsModified === 'function') ? sqlDb.getRowsModified() : 1;
  const lastId = lastInsertRowId();
  stmt.reset();
  scheduleSave();
  return { lastInsertRowid: lastId, changes };
}

function lastInsertRowId() {
  const stmt = sqlDb.prepare('SELECT last_insert_rowid() AS id');
  let id = null;
  if (stmt.step()) id = stmt.getAsObject().id;
  stmt.reset();
  return id;
}

function exec(sql) {
  sqlDb.exec(sql);
  scheduleSave();
}

function pragma(sql) {
  sqlDb.exec(sql);
}

function transaction(fn) {
  return function (...args) {
    exec('BEGIN');
    try {
      const result = fn(...args);
      exec('COMMIT');
      return result;
    } catch (e) {
      try { exec('ROLLBACK'); } catch (_) {}
      throw e;
    }
  };
}

// Load password hash into memory after init
function _loadPasswordHash() {
  const stmt = sqlDb.prepare(`SELECT password_hash FROM app_users WHERE role = 'admin' ORDER BY id LIMIT 1`);
  let row = null;
  if (stmt.step()) row = stmt.getAsObject();
  stmt.free();
  passwordHash = row && row.password_hash ? row.password_hash : null;
}

// ========================================================================
// TRASH + FACTORY RESET
// ========================================================================
function ensureTrashDir() {
  if (!fs.existsSync(TRASH_DIR)) fs.mkdirSync(TRASH_DIR, { recursive: true });
}

function listTrash() {
  ensureTrashDir();
  const files = fs.readdirSync(TRASH_DIR).filter(f => f.endsWith('.enc'));
  return files.map(f => {
    const stat = fs.statSync(path.join(TRASH_DIR, f));
    const metaFile = path.join(TRASH_DIR, f + '.json');
    let meta = {};
    if (fs.existsSync(metaFile)) { try { meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')); } catch (_) {} }
    return {
      id: f,
      createdAt: meta.createdAt || stat.mtime.toISOString(),
      reason: meta.reason || 'Reset to defaults',
      size: stat.size,
      counts: meta.counts || null,
    };
  }).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

function countRows() {
  const tables = ['companies', 'ledgers', 'vouchers', 'voucher_entries', 'stock_items', 'users'];
  let users = null;
  try { users = dbCount('app_users'); } catch (_) {}
  const out = {};
  for (const t of tables) { try { out[t] = dbCount(t); } catch (_) { out[t] = 0; } }
  out.app_users = users;
  return out;
}
function dbCount(table) {
  const st = sqlDb.prepare(`SELECT COUNT(*) AS c FROM ${table}`);
  st.step();
  const c = st.getAsObject().c;
  st.free();
  return c;
}

// Archive the current database into the trash (encrypted copy).
// Restores use the same master key, so the snapshot stays decryptable.
function archiveCurrent(reason) {
  ensureTrashDir();
  if (flush() === false) throw new Error(lastSaveError || 'Could not save current database before snapshot');
  if (!fs.existsSync(ENC_PATH)) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const id = `snapshot-${stamp}.enc`;
  fs.copyFileSync(ENC_PATH, path.join(TRASH_DIR, id));
  const checksum = fs.existsSync(ENC_PATH + '.sha256') ? fs.readFileSync(ENC_PATH + '.sha256', 'utf8') : '';
  fs.writeFileSync(path.join(TRASH_DIR, id + '.sha256'), checksum);
  fs.writeFileSync(path.join(TRASH_DIR, id + '.json'), JSON.stringify({
    createdAt: new Date().toISOString(), reason: reason || 'Reset to factory defaults', counts: countRows(),
  }));
  return id;
}

// Wipe all business data and return to a clean, freshly-seeded state.
// The current data is first archived to the trash (recoverable).
function resetToFactory(password, reason) {
  const archivedId = archiveCurrent(reason);
  // Capture admin credentials so sign-in continues to work after reset
  let admin = null;
  try {
    const st = sqlDb.prepare(`SELECT username, password_hash, role FROM app_users WHERE role = 'admin' ORDER BY id LIMIT 1`);
    if (st.step()) admin = st.getAsObject();
    st.free();
  } catch (_) {}

  // Replace the in-memory DB with a brand-new empty one
  sqlDb = new sqlCtor.Database();
  sqlDb.exec('PRAGMA foreign_keys = ON');
  ensureAuthTables(password);   // creates schema + feature flags (no known default admin)
  migrateSchema();

  // Restore admin credentials (username/password/role) but no other data.
  // No known default admin is seeded; if none existed, re-setup is required.
  if (admin) {
    sqlDb.prepare(`INSERT INTO app_users (username, password_hash, role, is_active) VALUES (?,?,?,1)`)
      .run([admin.username, admin.password_hash, admin.role]);
  }

  passwordHash = admin ? admin.password_hash : null;
  if (saveEncrypted() === false) throw new Error(lastSaveError || 'Could not persist factory reset'); // immediately persist
  return { archivedId, counts: countRows() };
}

function restoreFromTrash(id) {
  ensureTrashDir();
  const file = path.join(TRASH_DIR, path.basename(id));
  if (!fs.existsSync(file)) throw new Error('Snapshot not found in trash');
  const checksum = fs.existsSync(file + '.sha256') ? fs.readFileSync(file + '.sha256', 'utf8') : '';
  const actual = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  if (checksum && actual !== checksum) throw new Error('Snapshot checksum mismatch — it may be corrupted');
  // Verify we can decrypt with current key before replacing anything
  const dec = decryptBuffer(fs.readFileSync(file), masterKey);
  // Flush + clear pending saves so an older in-memory DB cannot overwrite restore.
  if (flush() === false) throw new Error(lastSaveError || 'Could not clear pending save before restore');
  // Replace current database with restored snapshot
  fs.copyFileSync(file, ENC_PATH);
  fs.writeFileSync(ENC_PATH + '.sha256', actual);
  sqlDb = new sqlCtor.Database(dec);
  sqlDb.exec('PRAGMA foreign_keys = ON');
  _loadPasswordHash();
  if (saveEncrypted() === false) throw new Error(lastSaveError || 'Could not persist restored snapshot');
  return { ok: true, counts: countRows() };
}

function deleteTrashItem(id) {
  ensureTrashDir();
  const base = path.join(TRASH_DIR, path.basename(id));
  for (const suffix of ['', '.sha256', '.json']) {
    const f = base + suffix;
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }
  return { ok: true };
}

function emptyTrash() {
  ensureTrashDir();
  for (const f of fs.readdirSync(TRASH_DIR)) {
    try { fs.unlinkSync(path.join(TRASH_DIR, f)); } catch (_) {}
  }
  return { ok: true };
}

// expose for internal use
module.exports = { init, prepare, exec, pragma, saveEncrypted, flush, getSaveStatus, changePassword, lock, transaction, _loadPasswordHash, hashPassword, verifyPassword, verifyMasterPassword, encryptSecret, decryptSecret, resetToFactory, listTrash, restoreFromTrash, deleteTrashItem, emptyTrash };
