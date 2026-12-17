/**
 * extras.js — Features most accounting apps lack:
 * audit trail, templates, recurring vouchers, period locks,
 * attachments, custom fields, notes, duplicate detection, health score,
 * global search, CSV export helpers.
 */

function money(v) { return Math.round((parseFloat(v) || 0) * 100) / 100; }
const { getRules, getPreset } = require('./country-presets');

// ---------- Audit trail (country-aware) ----------
function audit(db, req, action, entity, entityId, detail, category) {
  try {
    // Resolve country from the active company (company_code stored on companies)
    let country = null;
    const cid = req.companyId;
    if (cid) {
      const row = db.prepare('SELECT country_code FROM companies WHERE id = ?').get([cid]);
      country = row ? row.country_code : null;
    }
    db.prepare(`INSERT INTO audit_log
      (username, action, entity, entity_id, detail, ip, company_id, country_code, category)
      VALUES (?,?,?,?,?,?,?,?,?)`).run([
      req.user || 'system', action, entity, String(entityId || ''),
      scrubSecrets(detail), req.socket?.remoteAddress || null,
      cid || null, country, category || entity,
    ]);
  } catch (_) {}
}

// Never let passwords, tokens, secrets or keys reach the audit log.
const SENSITIVE_PATTERN = /password|passwd|pwd|secret|token|api[_-]?key|credential|private_key|master/i;
function scrubSecrets(detail) {
  if (detail == null) return null;
  let s = String(detail);
  const sensitive = 'password|passwd|pwd|secret|token|apiKey|apikey|api[_-]?key|reset_token|master|credential|private_key';
  try {
    // Best case: valid JSON — recursively redact sensitive keys.
    const obj = JSON.parse(s);
    const scrub = (v, keyMatch = false) => {
      if (v == null) return v;
      if (keyMatch) return '[REDACTED]';
      if (Array.isArray(v)) return v.map(x => scrub(x));
      if (typeof v === 'object') {
        const out = {};
        for (const [k, val] of Object.entries(v)) out[k] = scrub(val, new RegExp(sensitive, 'i').test(k));
        return out;
      }
      return v;
    };
    s = JSON.stringify(scrub(obj));
  } catch (_) {
    // Fallback: scrub JSON-ish key/value pairs in free text. JSON-string matching
    // handles escaped quotes; key name is preserved ($1); value replaced.
    s = s.replace(new RegExp('"(' + sensitive + ')"\\s*:\\s*"(?:\\\\.|[^"\\\\])*"', 'gi'), '"$1":"[REDACTED]"');
    s = s.replace(new RegExp('"(' + sensitive + ')"\\s*:\\s*[^,}\\s]+', 'gi'), '"$1":"[REDACTED]"');
  }
  // Redact long hex/base64 blobs that look like tokens/keys.
  s = s.replace(/\bv2:[a-f0-9]{32}:[a-f0-9]{64}\b/gi, '[REDACTED]');
  s = s.replace(/\b[a-f0-9]{32,}\b/gi, '[REDACTED]');
  return s.slice(0, 2000);
}

// Log a statutory/compliance event with country context
function complianceLog(db, req, eventType, reference, amount, taxAmount, description, period) {
  try {
    const cid = req.companyId;
    let country = null;
    if (cid) {
      const row = db.prepare('SELECT country_code FROM companies WHERE id = ?').get([cid]);
      country = row ? row.country_code : null;
    }
    db.prepare(`INSERT INTO compliance_log
      (company_id, country_code, event_type, reference, amount, tax_amount, description, logged_by, period, source)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run([
      cid || null, country, eventType, reference || null,
      money(amount) || 0, money(taxAmount) || 0, description || null,
      req.user || 'system', period || null, 'manual',
    ]);
  } catch (_) {}
}

function registerExtras(app, ctx) {
  const { db, secureDb, authMiddleware, requireAdmin, requireCompany, listFeaturesSync } = ctx;

  // ==================== AUDIT TRAIL (country-aware) ====================
  app.get('/api/audit', authMiddleware, requireAdmin, (req, res) => {
    const limit = Math.min(parseInt(req.query.limit) || 200, 1000);
    const { country, category, company_id } = req.query;
    let sql = 'SELECT * FROM audit_log WHERE 1=1';
    const params = [];
    if (country) { sql += ' AND country_code = ?'; params.push(country); }
    if (category) { sql += ' AND category = ?'; params.push(category); }
    if (company_id) { sql += ' AND company_id = ?'; params.push(company_id); }
    sql += ' ORDER BY id DESC LIMIT ?'; params.push(limit);
    const rows = db.prepare(sql).all(params);
    res.json(rows);
  });

  // Audit summary grouped by country
  app.get('/api/audit/by-country', authMiddleware, requireAdmin, (req, res) => {
    const rows = db.prepare(`SELECT country_code, COUNT(*) AS events, COUNT(DISTINCT company_id) AS companies,
      MAX(ts) AS last_event FROM audit_log GROUP BY country_code ORDER BY events DESC`).all();
    res.json(rows);
  });

  // ==================== COMPLIANCE LOG (country-wise statutory events) ====================
  app.get('/api/compliance/log', authMiddleware, requireAdmin, requireCompany, (req, res) => {
    const { country, event_type, limit } = req.query;
    const lim = Math.min(parseInt(limit) || 200, 1000);
    let sql = 'SELECT * FROM compliance_log WHERE company_id = ?';
    const params = [req.companyId];
    if (country) { sql += ' AND country_code = ?'; params.push(country); }
    if (event_type) { sql += ' AND event_type = ?'; params.push(event_type); }
    sql += ' ORDER BY id DESC LIMIT ?'; params.push(lim);
    res.json(db.prepare(sql).all(params));
  });

  app.post('/api/compliance/log', authMiddleware, (req, res) => {
    const { event_type, reference, amount, tax_amount, description, period } = req.body || {};
    if (!event_type) return res.status(400).json({ error: 'event_type required' });
    complianceLog(db, req, event_type, reference, amount, tax_amount, description, period);
    res.status(201).json({ ok: true });
  });

  // Country compliance profile: rules + this company's logged events
  app.get('/api/compliance/profile', authMiddleware, requireCompany, (req, res) => {
    const { getRules, getPreset } = require('./country-presets');
    const country = req.query.country || (() => {
      const row = db.prepare('SELECT country_code FROM companies WHERE id = ?').get([req.companyId]);
      return row ? row.country_code : 'DEFAULT';
    })();
    const rules = getRules(country);
    const preset = getPreset(country);
    const summary = db.prepare(`SELECT event_type, COUNT(*) AS count, SUM(amount) AS amount, SUM(tax_amount) AS tax
      FROM compliance_log WHERE country_code = ? AND company_id = ? GROUP BY event_type ORDER BY count DESC`).all([country, req.companyId]);
    const recent = db.prepare(`SELECT * FROM compliance_log WHERE country_code = ? AND company_id = ? ORDER BY id DESC LIMIT 10`).all([country, req.companyId]);
    res.json({ country, preset, rules, summary, recent });
  });

  // Compliance calendar — upcoming filings derived from country rules
  app.get('/api/compliance/calendar', authMiddleware, (req, res) => {
    const { getRules } = require('./country-presets');
    const country = req.query.country || (() => {
      const row = db.prepare('SELECT country_code FROM companies WHERE id = ?').get([req.companyId]);
      return row ? row.country_code : 'DEFAULT';
    })();
    const rules = getRules(country);
    res.json({ country, regulator: rules.regulator, cadence: rules.cadence, filings: rules.filings, retentionYears: rules.retentionYears, notes: rules.notes });
  });

  // ==================== GLOBAL SEARCH (command palette) ====================
  app.get('/api/search', authMiddleware, (req, res) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    if (!q) return res.json({ ledgers: [], vouchers: [], companies: [], groups: [] });
    const like = `%${q}%`;
    const allowed = db.prepare('SELECT id FROM companies').all().map(r => r.id); // admin path; non-admin filtered by middleware guard upstream isn't applied here — apply manually
    // respect user access
    let companyIds = allowed;
    if (req.userRole !== 'admin') {
      const u = db.prepare('SELECT id FROM app_users WHERE username = ?').get([req.user]);
      companyIds = u ? db.prepare('SELECT company_id FROM user_company_access WHERE user_id = ?').all([u.id]).map(r => r.company_id) : [];
    }
    const inClause = companyIds.length ? companyIds.map(() => '?').join(',') : 'NULL';
    const ledgers = db.prepare(`SELECT id, name, group_id FROM ledgers WHERE company_id IN (${inClause}) AND lower(name) LIKE ? LIMIT 8`).all(...companyIds, like);
    const vouchers = db.prepare(`SELECT id, voucher_number, date FROM vouchers WHERE company_id IN (${inClause}) AND lower(voucher_number) LIKE ? AND is_cancelled = 0 LIMIT 8`).all(...companyIds, like);
    const groups = db.prepare(`SELECT id, name FROM account_groups WHERE company_id IN (${inClause}) AND lower(name) LIKE ? LIMIT 8`).all(...companyIds, like);
    const companies = db.prepare(`SELECT id, name FROM companies WHERE id IN (${inClause}) AND lower(name) LIKE ? LIMIT 8`).all(...companyIds, like);
    res.json({ ledgers, vouchers, groups, companies });
  });

  // ==================== VOUCHER TEMPLATES ====================
  app.get('/api/templates', authMiddleware, (req, res) => {
    const rows = db.prepare(`SELECT t.*, vt.name AS voucher_type_name FROM voucher_templates t
      LEFT JOIN voucher_types vt ON vt.id = t.voucher_type_id AND vt.company_id = t.company_id
      WHERE t.company_id = ? ORDER BY t.name`).all([req.companyId]);
    res.json(rows.map(r => ({ ...r, entries: safeJson(r.entries_json, []) })));
  });

  app.post('/api/templates', authMiddleware, (req, res) => {
    const { name, voucher_type_id, narration, entries } = req.body || {};
    if (!name) return res.status(400).json({ error: 'Name required' });
    if (voucher_type_id) {
      const typeOwned = db.prepare('SELECT id FROM voucher_types WHERE id = ? AND company_id = ?').get([voucher_type_id, req.companyId]);
      if (!typeOwned) return res.status(400).json({ error: 'Voucher type not found in this company' });
    }
    const templateEntries = Array.isArray(entries) ? entries : [];
    for (const e of templateEntries) {
      if (!e || e.ledger_id === undefined || e.ledger_id === null || e.ledger_id === '') continue;
      const ownedLedger = db.prepare('SELECT id FROM ledgers WHERE id = ? AND company_id = ?').get([e.ledger_id, req.companyId]);
      if (!ownedLedger) return res.status(400).json({ error: 'Template ledger not found in this company' });
    }
    audit(db, req, 'create', 'template', null, name);
    const info = db.prepare(`INSERT INTO voucher_templates (company_id, name, voucher_type_id, narration, entries_json)
      VALUES (?,?,?,?,?)`).run([req.companyId, name, voucher_type_id || null, narration || null, JSON.stringify(templateEntries)]);
    res.status(201).json({ id: info.lastInsertRowid });
  });

  app.delete('/api/templates/:id', authMiddleware, (req, res) => {
    const info = db.prepare('DELETE FROM voucher_templates WHERE id = ? AND company_id = ?').run([req.params.id, req.companyId]);
    if (!info.changes) return res.status(404).json({ error: 'Template not found' });
    audit(db, req, 'delete', 'template', req.params.id);
    res.json({ ok: true });
  });

  // ==================== RECURRING VOUCHERS ====================
  app.get('/api/recurring', authMiddleware, (req, res) => {
    const rows = db.prepare(`SELECT r.*, t.name AS template_name FROM recurring_vouchers r
      LEFT JOIN voucher_templates t ON t.id = r.template_id AND t.company_id = r.company_id
      WHERE r.company_id = ? ORDER BY r.next_date`).all([req.companyId]);
    res.json(rows);
  });

  app.post('/api/recurring', authMiddleware, (req, res) => {
    const { name, template_id, frequency, next_date } = req.body || {};
    if (!name || !template_id || !frequency || !next_date) return res.status(400).json({ error: 'Name, template, frequency and next date required' });
    if (!['monthly', 'quarterly', 'yearly', 'weekly'].includes(frequency)) return res.status(400).json({ error: 'Invalid frequency' });
    const templateOwned = db.prepare('SELECT id FROM voucher_templates WHERE id = ? AND company_id = ?').get([template_id, req.companyId]);
    if (!templateOwned) return res.status(400).json({ error: 'Template not found in this company' });
    audit(db, req, 'create', 'recurring', null, name);
    const info = db.prepare(`INSERT INTO recurring_vouchers (company_id, name, template_id, frequency, next_date)
      VALUES (?,?,?,?,?)`).run([req.companyId, name, template_id, frequency, next_date]);
    res.status(201).json({ id: info.lastInsertRowid });
  });

  app.put('/api/recurring/:id', authMiddleware, (req, res) => {
    const { active, next_date } = req.body || {};
    const updates = [], params = [];
    if (active !== undefined) { updates.push('active = ?'); params.push(active ? 1 : 0); }
    if (next_date) { updates.push('next_date = ?'); params.push(next_date); }
    if (updates.length) db.prepare(`UPDATE recurring_vouchers SET ${updates.join(',')} WHERE id = ? AND company_id = ?`).run(...params, req.params.id, req.companyId);
    res.json({ ok: true });
  });

  app.delete('/api/recurring/:id', authMiddleware, (req, res) => {
    audit(db, req, 'delete', 'recurring', req.params.id);
    db.prepare('DELETE FROM recurring_vouchers WHERE id = ? AND company_id = ?').run([req.params.id, req.companyId]);
    res.json({ ok: true });
  });

  // Generate due recurring vouchers (called manually from UI; safe/idempotent)
  app.post('/api/recurring/run', authMiddleware, (req, res) => {
    const today = new Date().toISOString().slice(0, 10);
    const due = db.prepare(`SELECT r.*, t.voucher_type_id, t.narration, t.entries_json FROM recurring_vouchers r
      JOIN voucher_templates t ON t.id = r.template_id AND t.company_id = r.company_id
      WHERE r.company_id = ? AND r.active = 1 AND r.next_date <= ?`).all([req.companyId, today]);
    let created = 0;
    for (const r of due) {
      // Never post into a closed period, even from automation.
      if (typeof ctx.isDateLocked === 'function' && ctx.isDateLocked(req.companyId, today)) continue;
      const entries = safeJson(r.entries_json, []);
      if (!Array.isArray(entries) || entries.length < 2 || entries.some(e => !e)) continue;
      const dr = entries.reduce((s, e) => s + money(e.debit_amount), 0);
      const cr = entries.reduce((s, e) => s + money(e.credit_amount), 0);
      if (Math.abs(dr - cr) > 0.005) continue; // skip invalid templates
      const vt = db.prepare('SELECT prefix, next_number FROM voucher_types WHERE id = ? AND company_id = ?').get([r.voucher_type_id, req.companyId]);
      if (!vt) continue;
      // Prove every referenced ledger belongs to THIS company. This protects
      // against invalid/injected templates as well as newly created ones.
      let referencesValid = true;
      for (const e of entries) {
        const ledgerId = Number(e.ledger_id);
        if (!Number.isInteger(ledgerId)) { referencesValid = false; break; }
        const ownedLedger = db.prepare('SELECT id FROM ledgers WHERE id = ? AND company_id = ?').get([ledgerId, req.companyId]);
        if (!ownedLedger) { referencesValid = false; break; }
      }
      if (!referencesValid) continue;

      const vno = `${vt.prefix}${String(vt.next_number).padStart(3, '0')}`;
      const next = nextDate(r.next_date, r.frequency);
      db.transaction(() => {
        const vi = db.prepare(`INSERT INTO vouchers (company_id, voucher_type_id, voucher_number, date, reference, narration, is_cancelled, created_at)
          VALUES (?,?,?,?,?,?,0,datetime('now'))`).run([req.companyId, r.voucher_type_id, vno, today, `REC-${r.id}`, r.narration || r.name]);
        for (const e of entries) db.prepare(`INSERT INTO voucher_entries (voucher_id, ledger_id, particulars, debit_amount, credit_amount, cost_center_id) VALUES (?,?,?,?,?,?)`)
          .run([vi.lastInsertRowid, Number(e.ledger_id), e.particulars || null, money(e.debit_amount), money(e.credit_amount), e.cost_center_id || null]);
        db.prepare('UPDATE voucher_types SET next_number = next_number + 1 WHERE id = ? AND company_id = ?').run([r.voucher_type_id, req.companyId]);
        db.prepare('UPDATE recurring_vouchers SET last_run = ?, next_date = ? WHERE id = ? AND company_id = ?').run([today, next, r.id, req.companyId]);
      })();
      audit(db, req, 'generate', 'recurring', r.id, vno);
      created++;
    }
    res.json({ created });
  });

  // ==================== PERIOD LOCKS ====================
  app.get('/api/period-locks', authMiddleware, (req, res) => {
    res.json(db.prepare('SELECT * FROM period_locks WHERE company_id = ? ORDER BY from_date DESC').all([req.companyId]));
  });

  app.post('/api/period-locks', authMiddleware, requireAdmin, (req, res) => {
    const { from_date, to_date, note } = req.body || {};
    if (!from_date || !to_date) return res.status(400).json({ error: 'From and to dates required' });
    audit(db, req, 'create', 'period_lock', null, `${from_date} → ${to_date}`);
    const info = db.prepare(`INSERT INTO period_locks (company_id, from_date, to_date, note, locked_by) VALUES (?,?,?,?,?)`)
      .run([req.companyId, from_date, to_date, note || null, req.user]);
    res.status(201).json({ id: info.lastInsertRowid });
  });

  app.delete('/api/period-locks/:id', authMiddleware, requireAdmin, (req, res) => {
    audit(db, req, 'delete', 'period_lock', req.params.id);
    db.prepare('DELETE FROM period_locks WHERE id = ? AND company_id = ?').run([req.params.id, req.companyId]);
    res.json({ ok: true });
  });

  // Check if a date is locked (used by voucher posting) — exported as helper below
  ctx.isDateLocked = (companyId, date) => {
    const rows = db.prepare(`SELECT id FROM period_locks WHERE company_id = ? AND date(?) BETWEEN date(from_date) AND date(to_date)`).all([companyId, date]);
    return rows.length ? rows[0].id : null;
  };

  // ==================== ATTACHMENTS (encrypted at rest) ====================
  app.get('/api/attachments', authMiddleware, (req, res) => {
    const { entity, entity_id } = req.query;
    if (!entity || !entity_id) return res.status(400).json({ error: 'entity and entity_id required' });
    const rows = db.prepare(`SELECT id, filename, mime, size, uploaded_by, created_at FROM attachments
      WHERE company_id = ? AND entity = ? AND entity_id = ? ORDER BY id DESC`).all([req.companyId, entity, entity_id]);
    res.json(rows);
  });

  app.post('/api/attachments', authMiddleware, (req, res) => {
    const { entity, entity_id, filename, mime, dataBase64 } = req.body || {};
    if (!entity || !entity_id || !filename || !dataBase64) return res.status(400).json({ error: 'entity, entity_id, filename and data required' });
    // Limit to 5 MB
    const buf = Buffer.from(dataBase64, 'base64');
    if (buf.length > 5 * 1024 * 1024) return res.status(413).json({ error: 'File too large (max 5 MB)' });
    const enc = secureDb.encryptSecret(dataBase64);
    audit(db, req, 'attach', entity, entity_id, filename);
    const info = db.prepare(`INSERT INTO attachments (company_id, entity, entity_id, filename, mime, size, data_encrypted, uploaded_by)
      VALUES (?,?,?,?,?,?,?,?)`).run([req.companyId, entity, entity_id, filename, mime || 'application/octet-stream', buf.length, enc, req.user]);
    res.status(201).json({ id: info.lastInsertRowid, size: buf.length });
  });

  app.get('/api/attachments/:id/download', authMiddleware, (req, res) => {
    const row = db.prepare('SELECT * FROM attachments WHERE id = ? AND company_id = ?').get([req.params.id, req.companyId]);
    if (!row) return res.status(404).json({ error: 'Attachment not found' });
    const data = secureDb.decryptSecret(row.data_encrypted);
    res.json({ filename: row.filename, mime: row.mime, dataBase64: data });
  });

  app.delete('/api/attachments/:id', authMiddleware, (req, res) => {
    db.prepare('DELETE FROM attachments WHERE id = ? AND company_id = ?').run([req.params.id, req.companyId]);
    res.json({ ok: true });
  });

  // ==================== CUSTOM FIELDS ====================
  app.get('/api/custom-fields', authMiddleware, (req, res) => {
    res.json(db.prepare(`SELECT * FROM custom_fields WHERE company_id = ? ORDER BY entity, name`).all([req.companyId]));
  });

  app.post('/api/custom-fields', authMiddleware, requireAdmin, (req, res) => {
    const { entity, name, type } = req.body || {};
    if (!entity || !name) return res.status(400).json({ error: 'entity and name required' });
    const info = db.prepare(`INSERT INTO custom_fields (company_id, entity, name, type) VALUES (?,?,?,?)`)
      .run([req.companyId, entity, name, type || 'text']);
    res.status(201).json({ id: info.lastInsertRowid });
  });

  app.delete('/api/custom-fields/:id', authMiddleware, requireAdmin, (req, res) => {
    const removed = db.transaction(() => {
      const owned = db.prepare('SELECT id FROM custom_fields WHERE id = ? AND company_id = ?').get([req.params.id, req.companyId]);
      if (!owned) return false;
      db.prepare('DELETE FROM custom_field_values WHERE field_id = ?').run([req.params.id]);
      db.prepare('DELETE FROM custom_fields WHERE id = ? AND company_id = ?').run([req.params.id, req.companyId]);
      return true;
    })();
    if (!removed) return res.status(404).json({ error: 'Custom field not found' });
    res.json({ ok: true });
  });

  const customEntityTables = {
    ledger: 'ledgers', ledgers: 'ledgers', customer: 'ledgers', customers: 'ledgers', supplier: 'ledgers', suppliers: 'ledgers', party: 'ledgers',
    voucher: 'vouchers', vouchers: 'vouchers',
    stock: 'stock_items', stock_item: 'stock_items', stock_items: 'stock_items', inventory: 'stock_items',
    godown: 'godowns', godowns: 'godowns', warehouse: 'godowns',
    template: 'voucher_templates', voucher_template: 'voucher_templates', voucher_templates: 'voucher_templates',
    employee: 'employees', employees: 'employees',
    asset: 'fixed_assets', fixed_asset: 'fixed_assets', fixed_assets: 'fixed_assets',
    order: 'wholesale_orders', orders: 'wholesale_orders', wholesale_order: 'wholesale_orders', wholesale_orders: 'wholesale_orders',
    company: 'companies', companies: 'companies',
  };
  function customEntityTargetOwned(entity, entityId, companyId) {
    const numericEntityId = Number(entityId);
    if (!Number.isInteger(numericEntityId) || numericEntityId <= 0) return false;
    const normalized = String(entity || '').trim().toLowerCase().replace(/[ -]/g, '_');
    const table = customEntityTables[normalized]; // hard-coded table name; values remain bound
    if (!table) return false; // cannot prove target-entity company ownership for unknown entity types
    if (table === 'companies') return numericEntityId === Number(companyId);
    return !!db.prepare(`SELECT id FROM ${table} WHERE id = ? AND company_id = ?`).get([numericEntityId, companyId]);
  }

  app.get('/api/custom-fields/:entity/:entityId/values', authMiddleware, (req, res) => {
    const numericEntityId = Number(req.params.entityId);
    if (!Number.isInteger(numericEntityId)) return res.status(400).json({ error: 'Valid entity ID required' });
    if (!customEntityTargetOwned(req.params.entity, numericEntityId, req.companyId)) return res.json({});
    const rows = db.prepare(`SELECT v.field_id, v.value, f.name FROM custom_field_values v
      JOIN custom_fields f ON f.id = v.field_id
      WHERE v.entity_id = ? AND f.entity = ? AND f.company_id = ?`).all([numericEntityId, req.params.entity, req.companyId]);
    res.json(Object.fromEntries(rows.map(r => [r.field_id, r.value])));
  });

  app.post('/api/custom-fields/values', authMiddleware, (req, res) => {
    const { entity, entity_id, values } = req.body || {};
    if (!entity || entity_id === undefined || entity_id === null || entity_id === '' || !values || typeof values !== 'object' || Array.isArray(values)) {
      return res.status(400).json({ error: 'Invalid payload' });
    }
    const numericEntityId = Number(entity_id);
    if (!Number.isInteger(numericEntityId) || numericEntityId <= 0) return res.status(400).json({ error: 'Valid entity ID required' });
    if (!customEntityTargetOwned(entity, numericEntityId, req.companyId)) return res.status(400).json({ error: 'Entity not found in this company' });
    for (const [fieldId, value] of Object.entries(values)) {
      const field = db.prepare('SELECT id, entity FROM custom_fields WHERE id = ? AND company_id = ?').get([fieldId, req.companyId]);
      if (!field || field.entity !== entity) return res.status(400).json({ error: 'Custom field not found in this company' });
      const exists = db.prepare(`SELECT v.id FROM custom_field_values v
        JOIN custom_fields f ON f.id = v.field_id
        WHERE v.field_id = ? AND v.entity_id = ? AND f.company_id = ? AND f.entity = ?`)
        .get([fieldId, numericEntityId, req.companyId, entity]);
      const storedValue = value === undefined || value === null ? null : String(value);
      if (exists) db.prepare('UPDATE custom_field_values SET value = ? WHERE id = ?').run([storedValue, exists.id]);
      else db.prepare('INSERT INTO custom_field_values (field_id, entity_id, value) VALUES (?,?,?)').run([fieldId, numericEntityId, storedValue]);
    }
    res.json({ ok: true });
  });

  // ==================== NOTES ====================
  app.get('/api/notes', authMiddleware, (req, res) => {
    res.json(db.prepare('SELECT * FROM app_notes WHERE company_id = ? ORDER BY pinned DESC, id DESC').all([req.companyId]));
  });
  app.post('/api/notes', authMiddleware, (req, res) => {
    const { title, body, pinned } = req.body || {};
    if (!title) return res.status(400).json({ error: 'Title required' });
    const info = db.prepare('INSERT INTO app_notes (company_id, title, body, pinned) VALUES (?,?,?,?)')
      .run([req.companyId, title, body || null, pinned ? 1 : 0]);
    res.status(201).json({ id: info.lastInsertRowid });
  });
  app.delete('/api/notes/:id', authMiddleware, (req, res) => {
    db.prepare('DELETE FROM app_notes WHERE id = ? AND company_id = ?').run([req.params.id, req.companyId]);
    res.json({ ok: true });
  });

  // ==================== FINANCIAL HEALTH SCORE ====================
  app.get('/api/reports/health', authMiddleware, (req, res) => {
    const cid = req.companyId;
    const asOf = req.query.as_of || new Date().toISOString().slice(0, 10);
    const tb = db.prepare(`
      SELECT g.nature, g.is_primary,
        SUM(CASE WHEN ve.debit_amount > 0 THEN ve.debit_amount ELSE 0 END) AS dr,
        SUM(CASE WHEN ve.credit_amount > 0 THEN ve.credit_amount ELSE 0 END) AS cr
      FROM ledgers l JOIN account_groups g ON g.id = l.group_id
      LEFT JOIN voucher_entries ve ON ve.ledger_id = l.id
      LEFT JOIN vouchers v ON v.id = ve.voucher_id
      WHERE l.company_id = ? AND (ve.id IS NULL OR (v.date <= ? AND v.is_cancelled = 0))
      GROUP BY l.id`).all([cid, asOf]);
    const assets = tb.filter(r => r.nature === 'Asset').reduce((s, r) => s + r.dr - r.cr, 0);
    const liabilities = tb.filter(r => r.nature === 'Liability' && r.is_primary !== 'Capital').reduce((s, r) => s + r.cr - r.dr, 0);
    const capital = tb.filter(r => r.is_primary === 'Capital').reduce((s, r) => s + r.cr - r.dr, 0);
    const income = tb.filter(r => r.nature === 'Income').reduce((s, r) => s + r.cr - r.dr, 0);
    const expenses = tb.filter(r => r.nature === 'Expense').reduce((s, r) => s + r.dr - r.cr, 0);
    const profit = income - expenses;

    const currentAssets = db.prepare(`SELECT COALESCE(SUM(l.opening_balance + COALESCE((SELECT SUM(ve.debit_amount - ve.credit_amount) FROM voucher_entries ve JOIN vouchers v ON v.id = ve.voucher_id AND v.date <= ? AND v.is_cancelled = 0 WHERE ve.ledger_id = l.id),0)),0) AS amt
      FROM ledgers l JOIN account_groups g ON g.id = l.group_id
      WHERE l.company_id = ? AND g.name IN ('Current Assets')`).get([asOf, cid]).amt || 0;
    const currentLiabilities = db.prepare(`SELECT COALESCE(SUM(l.opening_balance + COALESCE((SELECT SUM(ve.credit_amount - ve.debit_amount) FROM voucher_entries ve JOIN vouchers v ON v.id = ve.voucher_id AND v.date <= ? AND v.is_cancelled = 0 WHERE ve.ledger_id = l.id),0)),0) AS amt
      FROM ledgers l JOIN account_groups g ON g.id = l.group_id
      WHERE l.company_id = ? AND g.name IN ('Current Liabilities')`).get([asOf, cid]).amt || 0;

    const currentRatio = currentLiabilities ? currentAssets / currentLiabilities : null;
    const debtEquity = capital ? liabilities / Math.abs(capital) : null;
    const margin = income ? profit / income : null;

    // Score components (0-25 each)
    let score = 0;
    score += currentRatio == null ? 12 : Math.max(0, Math.min(25, currentRatio * 10));
    score += debtEquity == null ? 20 : Math.max(0, Math.min(25, 25 - debtEquity * 12));
    score += margin == null ? 12 : Math.max(0, Math.min(25, margin * 50 + 12));
    score += Math.abs(assets - (liabilities + capital)) < 0.01 ? 25 : 10; // balance integrity
    score = Math.round(Math.max(0, Math.min(100, score)));

    const grade = score >= 85 ? 'Excellent' : score >= 70 ? 'Good' : score >= 50 ? 'Fair' : 'Needs Attention';
    res.json({
      asOf, score, grade,
      metrics: {
        currentRatio: currentRatio == null ? null : money(currentRatio * 100) / 100,
        debtEquity: debtEquity == null ? null : money(debtEquity * 100) / 100,
        profitMargin: margin == null ? null : money(margin * 100),
        assets: money(assets), liabilities: money(liabilities), capital: money(capital),
        income: money(income), expenses: money(expenses), profit: money(profit),
        balanced: Math.abs(assets - (liabilities + capital)) < 0.01,
      },
    });
  });

  // ==================== CSV EXPORT ====================
  app.get('/api/export/:report', authMiddleware, (req, res) => {
    const cid = req.companyId;
    const asOf = req.query.as_of || new Date().toISOString().slice(0, 10);
    let rows = [], name = req.params.report;
    if (name === 'trial-balance') {
      const tbRows = db.prepare(`
        SELECT l.name AS ledger_name, g.name AS group_name, l.opening_balance, l.opening_type,
               COALESCE(SUM(CASE WHEN v.id IS NULL THEN 0 ELSE ve.debit_amount END),0) AS total_debit,
               COALESCE(SUM(CASE WHEN v.id IS NULL THEN 0 ELSE ve.credit_amount END),0) AS total_credit
        FROM ledgers l JOIN account_groups g ON g.id = l.group_id
        LEFT JOIN voucher_entries ve ON ve.ledger_id = l.id
        LEFT JOIN vouchers v ON v.id = ve.voucher_id AND v.date <= ? AND v.is_cancelled = 0 AND v.company_id = l.company_id
        WHERE l.company_id = ? GROUP BY l.id ORDER BY l.name`).all([asOf, cid]);
      rows = tbRows.map(r => {
        const opening = (r.opening_type === 'Cr' ? -1 : 1) * (r.opening_balance || 0);
        const balance = opening + Number(r.total_debit || 0) - Number(r.total_credit || 0);
        return { Ledger: r.ledger_name, Group: r.group_name, Debit: money(Math.max(balance, 0)), Credit: money(Math.max(-balance, 0)) };
      });
    } else if (name === 'ledgers') {
      rows = db.prepare(`SELECT l.name AS Ledger, g.name AS \`Group\`, l.opening_balance AS Opening, l.opening_type AS Type FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE l.company_id = ? ORDER BY l.name`).all([cid]);
    } else if (name === 'vouchers') {
      rows = db.prepare(`SELECT v.voucher_number AS Voucher, vt.name AS Type, v.date AS Date, v.reference AS Reference, v.narration AS Narration
        FROM vouchers v JOIN voucher_types vt ON vt.id = v.voucher_type_id WHERE v.company_id = ? AND v.is_cancelled = 0 ORDER BY v.date DESC`).all([cid]);
    } else {
      return res.status(400).json({ error: 'Unknown export' });
    }
    const csv = toCsv(rows);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}-${asOf}.csv"`);
    res.send(csv);
  });

  // ==================== SAVE STATUS ====================
  app.get('/api/system/save-status', authMiddleware, (req, res) => {
    res.json(secureDb.getSaveStatus());
  });
  app.post('/api/system/save', authMiddleware, (req, res) => {
    const saved = secureDb.flush();
    if (saved === false) return res.status(500).json({ error: secureDb.getSaveStatus().lastSaveError || 'Could not save encrypted database', ...secureDb.getSaveStatus() });
    res.json({ ok: true, ...secureDb.getSaveStatus() });
  });

  // ==================== TRASH + FACTORY RESET ====================
  app.get('/api/system/trash', authMiddleware, requireAdmin, (req, res) => {
    res.json(secureDb.listTrash());
  });

  app.post('/api/system/reset', authMiddleware, requireAdmin, (req, res) => {
    const { confirm, password, reason } = req.body || {};
    if (confirm !== 'RESET') return res.status(400).json({ error: 'Type RESET to confirm' });
    const admin = db.prepare('SELECT password_hash FROM app_users WHERE role = ? ORDER BY id LIMIT 1').get(['admin']);
    if (!password || !admin || !secureDb.verifyPassword(password, admin.password_hash)) {
      return res.status(403).json({ error: 'Administrator password is incorrect' });
    }
    const result = secureDb.resetToFactory(password, reason || 'Reset to factory defaults');
    res.json({ ok: true, ...result });
  });

  app.post('/api/system/trash/:id/restore', authMiddleware, requireAdmin, (req, res) => {
    try {
      const result = secureDb.restoreFromTrash(req.params.id);
      res.json({ ok: true, ...result, note: 'Snapshot restored. Sign out and unlock again if data looks stale.' });
    } catch (e) { res.status(400).json({ error: e.message }); }
  });

  app.delete('/api/system/trash/:id', authMiddleware, requireAdmin, (req, res) => {
    secureDb.deleteTrashItem(req.params.id);
    res.json({ ok: true });
  });

  app.post('/api/system/trash/empty', authMiddleware, requireAdmin, (req, res) => {
    secureDb.emptyTrash();
    res.json({ ok: true });
  });

  // ==================== WORKSHEETS (Excel-like accounting sheets) ====================
  app.get('/api/worksheets', authMiddleware, requireCompany, (req, res) => {
    const rows = db.prepare(`SELECT id, name, created_at, updated_at FROM worksheets WHERE company_id = ? ORDER BY updated_at DESC`).all([req.companyId]);
    res.json(rows);
  });

  app.get('/api/worksheets/:id', authMiddleware, requireCompany, (req, res) => {
    const row = db.prepare(`SELECT * FROM worksheets WHERE id = ? AND company_id = ?`).get([req.params.id, req.companyId]);
    if (!row) return res.status(404).json({ error: 'Worksheet not found' });
    let cells = {};
    try { cells = JSON.parse(row.data_json || '{}'); } catch (_) {}
    res.json({ id: row.id, name: row.name, cells, created_at: row.created_at, updated_at: row.updated_at });
  });

  app.post('/api/worksheets', authMiddleware, requireCompany, (req, res) => {
    const { name, cells } = req.body || {};
    if (!name) return res.status(400).json({ error: 'Name required' });
    const info = db.prepare(`INSERT INTO worksheets (company_id, name, data_json) VALUES (?,?,?)`)
      .run([req.companyId, name, JSON.stringify(cells || {})]);
    audit(db, req, 'create', 'worksheet', info.lastInsertRowid, name);
    res.status(201).json({ id: info.lastInsertRowid });
  });

  app.put('/api/worksheets/:id', authMiddleware, requireCompany, (req, res) => {
    const { name, cells } = req.body || {};
    const row = db.prepare('SELECT id FROM worksheets WHERE id = ? AND company_id = ?').get([req.params.id, req.companyId]);
    if (!row) return res.status(404).json({ error: 'Worksheet not found' });
    db.prepare(`UPDATE worksheets SET name = COALESCE(?, name), data_json = COALESCE(?, data_json), updated_at = datetime('now') WHERE id = ?`)
      .run([name || null, cells ? JSON.stringify(cells) : null, req.params.id]);
    audit(db, req, 'update', 'worksheet', req.params.id, name || 'saved');
    res.json({ ok: true });
  });

  app.delete('/api/worksheets/:id', authMiddleware, requireCompany, (req, res) => {
    db.prepare('DELETE FROM worksheets WHERE id = ? AND company_id = ?').run([req.params.id, req.companyId]);
    audit(db, req, 'delete', 'worksheet', req.params.id);
    res.json({ ok: true });
  });

  // ==================== PORTABLE VAULT (export/import plaintext payload; encryption is client-side) ====================
  app.get('/api/vault/export', authMiddleware, (req, res) => {
    const cid = req.companyId;
    if (!cid) return res.status(400).json({ error: 'Select a company first' });
    const company = db.prepare('SELECT * FROM companies WHERE id = ?').get([cid]);
    if (!company) return res.status(404).json({ error: 'Company not found' });
    const tables = ['account_groups','ledgers','voucher_types','vouchers','voucher_entries',
      'stock_groups','units','godowns','stock_items','stock_journal','stock_movements','batches',
      'cost_centers','cost_categories','voucher_templates','recurring_vouchers','period_locks',
      'custom_fields','custom_field_values','app_notes'];
    // Child tables have no company_id — scope them through their parent.
    const scoped = {
      voucher_entries: 'SELECT t.* FROM voucher_entries t JOIN vouchers p ON p.id = t.voucher_id WHERE p.company_id = ?',
      stock_movements: 'SELECT t.* FROM stock_movements t JOIN stock_journal p ON p.id = t.stock_journal_id WHERE p.company_id = ?',
      custom_field_values: 'SELECT t.* FROM custom_field_values t JOIN custom_fields p ON p.id = t.field_id WHERE p.company_id = ?',
    };
    const payload = { format: 'nexhigh-vault-payload', version: 1, exportedAt: new Date().toISOString(), company, data: {} };
    for (const t of tables) {
      const sql = scoped[t] || `SELECT * FROM ${t} WHERE company_id = ?`;
      payload.data[t] = db.prepare(sql).all([cid]);
    }
    res.json(payload);
  });

  app.post('/api/vault/import', authMiddleware, (req, res) => {
    const { payload, mode = 'replace' } = req.body || {};
    if (!payload || payload.format !== 'nexhigh-vault-payload') return res.status(400).json({ error: 'Invalid vault payload' });
    if (req.userRole !== 'admin') return res.status(403).json({ error: 'Admin access required to import' });
    const cid = req.companyId;
    if (!cid) return res.status(400).json({ error: 'Select a company first' });
    if (payload.data && payload.data.notes && !payload.data.app_notes) payload.data.app_notes = payload.data.notes;
    const order = ['account_groups','stock_groups','units','godowns','ledgers','voucher_types','vouchers',
      'voucher_entries','stock_items','stock_journal','stock_movements','batches','cost_centers','cost_categories',
      'voucher_templates','recurring_vouchers','period_locks','custom_fields','custom_field_values','app_notes'];
    const direct = new Set(['account_groups','ledgers','voucher_types','vouchers','stock_groups','units',
      'godowns','stock_items','stock_journal','cost_centers','cost_categories','voucher_templates',
      'recurring_vouchers','period_locks','custom_fields','app_notes','batches']);
    // Foreign keys must be remapped: imported rows get new ids in the target company.
    const fkMap = {
      account_groups: { parent_id: 'account_groups' },
      stock_groups: { parent_id: 'stock_groups' },
      ledgers: { group_id: 'account_groups' },
      vouchers: { voucher_type_id: 'voucher_types' },
      voucher_entries: { voucher_id: 'vouchers', ledger_id: 'ledgers' },
      stock_items: { stock_group_id: 'stock_groups', unit_id: 'units' },
      stock_movements: { stock_journal_id: 'stock_journal', stock_item_id: 'stock_items', godown_id: 'godowns' },
      batches: { stock_item_id: 'stock_items', godown_id: 'godowns' },
      custom_field_values: { field_id: 'custom_fields' },
      voucher_templates: { voucher_type_id: 'voucher_types' },
      recurring_vouchers: { template_id: 'voucher_templates' },
      cost_centers: { parent_id: 'cost_centers' },
    };
    const idMaps = {};
    let imported = 0;
    const sourceCustomFieldsById = {};
    if (Array.isArray(payload.data?.custom_fields)) {
      for (const field of payload.data.custom_fields) if (field && field.id != null) sourceCustomFieldsById[String(field.id)] = field;
    }
    function orderParentFirst(rows) {
      const pending = [...rows], result = [], emitted = new Set();
      while (pending.length) {
        let progressed = false;
        for (let i = 0; i < pending.length; i++) {
          const row = pending[i], parentId = row.parent_id;
          const hasParent = parentId !== undefined && parentId !== null && parentId !== '' && Number(parentId) !== 0;
          if (hasParent && !emitted.has(String(parentId)) && pending.some(x => String(x.id) === String(parentId))) continue;
          result.push(row); if (row.id != null) emitted.add(String(row.id)); pending.splice(i, 1); i--; progressed = true;
        }
        if (!progressed) { result.push(...pending); break; }
      }
      return result;
    }
    db.transaction(() => {
      if (mode === 'replace') {
        // Remove children before parents. Clearing in insertion order violates FKs
        // on a non-empty company; only supplied tables + owned children are touched.
        const replaceTables = order.filter(t => Array.isArray(payload.data[t]));
        const replacing = (t) => replaceTables.includes(t);
        if (replaceTables.length) {
          const needCustomValues = replacing('custom_field_values') || replacing('custom_fields');
          const needVoucherEntries = replacing('voucher_entries') || replacing('vouchers') || replacing('ledgers') || replacing('voucher_types');
          const needStockMovements = replacing('stock_movements') || replacing('stock_journal') || replacing('stock_items') || replacing('godowns');
          const needBatches = replacing('batches') || replacing('stock_items') || replacing('godowns');
          if (needCustomValues) db.prepare('DELETE FROM custom_field_values WHERE field_id IN (SELECT id FROM custom_fields WHERE company_id = ?)').run([cid]);
          if (needVoucherEntries) db.prepare('DELETE FROM voucher_entries WHERE voucher_id IN (SELECT id FROM vouchers WHERE company_id = ?)').run([cid]);
          if (needStockMovements) db.prepare('DELETE FROM stock_movements WHERE stock_journal_id IN (SELECT id FROM stock_journal WHERE company_id = ?)').run([cid]);
          if (needBatches) db.prepare('DELETE FROM batches WHERE company_id = ?').run([cid]);
          if (replacing('account_groups')) db.prepare('UPDATE account_groups SET parent_id = NULL WHERE company_id = ?').run([cid]);
          if (replacing('stock_groups')) db.prepare('UPDATE stock_groups SET parent_id = NULL WHERE company_id = ?').run([cid]);
          if (replacing('cost_centers')) db.prepare('UPDATE cost_centers SET parent_id = NULL WHERE company_id = ?').run([cid]);
          for (const t of [...replaceTables].reverse()) {
            if (direct.has(t)) db.prepare(`DELETE FROM ${t} WHERE company_id = ?`).run([cid]); // hard-coded table names
            else if (t === 'voucher_entries') db.prepare('DELETE FROM voucher_entries WHERE voucher_id IN (SELECT id FROM vouchers WHERE company_id = ?)').run([cid]);
            else if (t === 'stock_movements') db.prepare('DELETE FROM stock_movements WHERE stock_journal_id IN (SELECT id FROM stock_journal WHERE company_id = ?)').run([cid]);
            else if (t === 'custom_field_values') db.prepare('DELETE FROM custom_field_values WHERE field_id IN (SELECT id FROM custom_fields WHERE company_id = ?)').run([cid]);
          }
        }
      }
      for (const t of order) {
        let rows = payload.data[t];
        if (!Array.isArray(rows)) continue;
        if (['account_groups', 'stock_groups', 'cost_centers'].includes(t)) rows = orderParentFirst(rows);
        idMaps[t] = idMaps[t] || {};
        for (const row of rows) {
          const cols = Object.keys(row).filter(c => c !== 'id' && c !== 'company_id');
          const vals = cols.map(c => {
            let v = row[c];
            const src = (fkMap[t] || {})[c];
            if (src && v != null) v = (idMaps[src] && idMaps[src][v]) || null;
            if (t === 'voucher_templates' && c === 'entries_json' && v != null) {
              let templateEntries = [];
              try { templateEntries = Array.isArray(v) ? v : JSON.parse(v); } catch (_) { templateEntries = []; }
              if (Array.isArray(templateEntries)) {
                templateEntries = templateEntries.map(e => {
                  if (!e || typeof e !== 'object') return e;
                  const copy = { ...e };
                  if (copy.ledger_id === undefined || copy.ledger_id === null || copy.ledger_id === '') return copy;
                  copy.ledger_id = (idMaps.ledgers && idMaps.ledgers[copy.ledger_id]) || null; // never retain source/victim IDs
                  return copy;
                });
                v = JSON.stringify(templateEntries);
              } else v = '[]';
            }
            if (t === 'custom_field_values' && c === 'entity_id' && v !== undefined && v !== null && v !== '') {
              const sourceField = sourceCustomFieldsById[String(row.field_id)] || {};
              const normalized = String(sourceField.entity || '').trim().toLowerCase().replace(/[ -]/g, '_');
              const table = customEntityTables[normalized];
              const numericEntityId = Number(v);
              if (!Number.isInteger(numericEntityId) || numericEntityId <= 0) v = null;
              else if (table === 'companies') v = cid;
              else if (!table) v = null; // cannot prove target-company ownership for unknown entity types
              else if (idMaps[table] && idMaps[table][v]) v = idMaps[table][v];
              else {
                let targetOwned = false;
                if (Number.isInteger(numericEntityId)) {
                  targetOwned = !!db.prepare(`SELECT id FROM ${table} WHERE id = ? AND company_id = ?`).get([numericEntityId, cid]); // table from hard-coded map
                }
                v = targetOwned ? numericEntityId : null;
              }
            }
            return v;
          });
          const names = direct.has(t) ? ['company_id', ...cols] : cols;
          const params = direct.has(t) ? [cid, ...vals] : vals;
          try {
            const info = db.prepare(`INSERT INTO ${t} (${names.join(',')}) VALUES (${names.map(() => '?').join(',')})`).run(params);
            if (row.id != null) idMaps[t][row.id] = info.lastInsertRowid;
            imported++;
          } catch (_) { /* skip incompatible rows */ }
        }
      }
    })();
    audit(db, req, 'import', 'vault', null, `Imported ${imported} rows from vault (mode: ${mode})`);
    res.json({ ok: true, imported });
  });

  // ==================== BACKUP ====================
  app.get('/api/backup', authMiddleware, requireAdmin, (req, res) => {
    const encPath = require('path').join(__dirname, '..', '..', 'data', 'accounts.db.enc');
    try {
      if (secureDb.flush() === false) throw new Error(secureDb.getSaveStatus?.().lastSaveError || 'Could not save current database before backup');
      const data = require('fs').readFileSync(encPath).toString('base64');
      const sha = require('fs').existsSync(encPath + '.sha256') ? require('fs').readFileSync(encPath + '.sha256', 'utf8') : '';
      res.json({ data, sha, createdAt: new Date().toISOString() });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/backup/restore', authMiddleware, requireAdmin, (req, res) => {
    const { data, sha } = req.body || {};
    if (!data) return res.status(400).json({ error: 'Backup data required' });
    try {
      const buf = Buffer.from(data, 'base64');
      const crypto = require('crypto');
      const actual = crypto.createHash('sha256').update(buf).digest('hex');
      if (sha && actual !== sha) return res.status(400).json({ error: 'Checksum mismatch — backup may be corrupted' });
      const path = require('path');
      const fs = require('fs');
      const encPath = path.join(__dirname, '..', '..', 'data', 'accounts.db.enc');
      // Save + clear any pending in-memory write before replacing disk bytes;
      // no scheduled save from the pre-restore database may run afterward.
      if (secureDb.flush() === false) throw new Error(secureDb.getSaveStatus?.().lastSaveError || 'Could not clear pending save before restore');
      fs.writeFileSync(encPath, buf);
      fs.writeFileSync(encPath + '.sha256', actual);
      res.json({ ok: true, note: 'Backup restored. Please sign out and unlock again.' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Backup settings
  function getBackupSettings() {
    const read = (key, fallback) => {
      const r = db.prepare('SELECT value FROM app_settings WHERE key = ?').get([key]);
      return r ? r.value : fallback;
    };
    return {
      enabled: read('backup_enabled', '0') === '1',
      frequency: read('backup_frequency', 'daily'), // daily, weekly, monthly
      time: read('backup_time', '02:00'), // HH:MM
      retention: parseInt(read('backup_retention', '30') || '30', 10), // days
      last_run: read('backup_last_run', null),
      next_run: read('backup_next_run', null)
    };
  }

  app.get('/api/backup/settings', authMiddleware, requireAdmin, (req, res) => {
    res.json(getBackupSettings());
  });

  app.post('/api/backup/settings', authMiddleware, requireAdmin, (req, res) => {
    const { enabled, frequency, time, retention } = req.body || {};
    const put = (k, v) => db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run([k, String(v)]);
    if (enabled !== undefined) put('backup_enabled', enabled ? '1' : '0');
    if (frequency) put('backup_frequency', frequency);
    if (time) put('backup_time', time);
    if (retention !== undefined) put('backup_retention', Math.max(1, Math.min(365, Number(retention) || 30)));
    res.json(getBackupSettings());
  });

  // Trigger manual backup
  app.post('/api/backup/run', authMiddleware, requireAdmin, async (req, res) => {
    const encPath = require('path').join(__dirname, '..', '..', 'data', 'accounts.db.enc');
    try {
      if (secureDb.flush() === false) throw new Error(secureDb.getSaveStatus?.().lastSaveError || 'Could not save current database before backup');
      const data = require('fs').readFileSync(encPath).toString('base64');
      const sha = require('fs').existsSync(encPath + '.sha256') ? require('fs').readFileSync(encPath + '.sha256', 'utf8') : '';
      const backupDir = require('path').join(__dirname, '..', '..', 'data', 'backups');
      require('fs').mkdirSync(backupDir, { recursive: true });
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const backupPath = require('path').join(backupDir, `accounts_${timestamp}.enc.bak`);
      require('fs').writeFileSync(backupPath, data);
      // Update last run
      db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(['backup_last_run', new Date().toISOString()]);
      res.json({ ok: true, file: backupPath, size: data.length, sha, createdAt: new Date().toISOString() });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Background backup scheduler (runs when DB is unlocked)
  let backupScheduler = null;
  function scheduleBackups() {
    if (backupScheduler) clearInterval(backupScheduler);
    backupScheduler = setInterval(async () => {
      if (!db) return; // DB not unlocked
      const settings = getBackupSettings();
      if (!settings.enabled) return;
      const now = new Date();
      const [h, m] = settings.time.split(':').map(Number);
      const target = new Date(now);
      target.setHours(h, m, 0, 0);
      // Check if it's time to run (within 1 minute window)
      const diff = Math.abs(now - target);
      if (diff <= 60000) {
        const lastRun = settings.last_run ? new Date(settings.last_run) : null;
        const shouldRun = !lastRun || (now - lastRun) >= 12 * 3600000; // At least 12 hours since last run
        if (shouldRun) {
          try {
            const encPath = require('path').join(__dirname, '..', '..', 'data', 'accounts.db.enc');
            if (secureDb.flush() === false) throw new Error(secureDb.getSaveStatus?.().lastSaveError || 'Could not save');
            const data = require('fs').readFileSync(encPath).toString('base64');
            const backupDir = require('path').join(__dirname, '..', '..', 'data', 'backups');
            require('fs').mkdirSync(backupDir, { recursive: true });
            const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
            const backupPath = require('path').join(backupDir, `accounts_${timestamp}.enc.bak`);
            require('fs').writeFileSync(backupPath, data);
            // Update last run
            db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(['backup_last_run', new Date().toISOString()]);
            // Cleanup old backups
            const files = require('fs').readdirSync(backupDir)
              .filter(f => f.startsWith('accounts_') && f.endsWith('.enc.bak'))
              .map(f => ({ name: f, mtime: require('fs').statSync(require('path').join(backupDir, f)).mtime }))
              .sort((a, b) => b.mtime - a.mtime);
            const cutoff = new Date(Date.now() - settings.retention * 24 * 3600000);
            for (let i = 0; i < files.length; i++) {
              if (files[i].mtime < cutoff) {
                require('fs').unlinkSync(require('path').join(backupDir, files[i].name));
              }
            }
            console.log(`[Backup] Scheduled backup completed: ${backupPath}`);
          } catch (err) {
            console.error('[Backup] Scheduled backup failed:', err.message);
          }
        }
      }
    }, 60000); // Check every minute
  }

  // Call scheduleBackups when DB is unlocked (add to unlock endpoint)
  // This is a placeholder - actual call is in server.js unlock endpoint
  function startBackupScheduler() {
    scheduleBackups();
  }

  function stopBackupScheduler() {
    if (backupScheduler) clearInterval(backupScheduler);
    backupScheduler = null;
  }

  // ==================== DOCUMENT MANAGEMENT ====================
  app.get('/api/documents', authMiddleware, requireCompany, (req, res) => {
    const { category, entity_type, entity_id, status, search } = req.query;
    let sql = 'SELECT * FROM documents WHERE company_id = ?';
    const params = [req.companyId];
    if (category) { sql += ' AND category = ?'; params.push(category); }
    if (entity_type) { sql += ' AND entity_type = ?'; params.push(entity_type); }
    if (entity_id) { sql += ' AND entity_id = ?'; params.push(entity_id); }
    if (status) { sql += ' AND status = ?'; params.push(status); }
    if (search) { sql += ' AND (title LIKE ? OR description LIKE ? OR tags LIKE ?)'; const s = '%' + search + '%'; params.push(s, s, s); }
    sql += ' ORDER BY uploaded_at DESC';
    res.json(db.prepare(sql).all(params));
  });
  app.post('/api/documents', authMiddleware, requireCompany, (req, res) => {
    const { category, entity_type, entity_id, title, description, file_path, file_name, mime_type, file_size, tags, version, is_template, expiry_date, reminder_days, status } = req.body || {};
    if (!category || !title) return res.status(400).json({ error: 'Category and title required' });
    const info = db.prepare(`INSERT INTO documents
      (company_id, category, entity_type, entity_id, title, description, file_path, file_name, mime_type, file_size, tags, version, is_template, expiry_date, reminder_days, status, uploaded_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run([req.companyId, category, entity_type || null, entity_id || null, title, description || null, file_path || null, file_name || null, mime_type || null, file_size || null, tags || null, version || 1, is_template ? 1 : 0, expiry_date || null, reminder_days || null, status || 'active', req.user || null]);
    res.status(201).json({ id: info.lastInsertRowid });
  });
  app.put('/api/documents/:id', authMiddleware, requireCompany, (req, res) => {
    const { category, entity_type, entity_id, title, description, file_path, file_name, mime_type, file_size, tags, version, is_template, expiry_date, reminder_days, status } = req.body || {};
    const updates = [], params = [];
    if (category) { updates.push('category = ?'); params.push(category); }
    if (entity_type !== undefined) { updates.push('entity_type = ?'); params.push(entity_type); }
    if (entity_id !== undefined) { updates.push('entity_id = ?'); params.push(entity_id); }
    if (title) { updates.push('title = ?'); params.push(title); }
    if (description !== undefined) { updates.push('description = ?'); params.push(description); }
    if (file_path) { updates.push('file_path = ?'); params.push(file_path); }
    if (file_name) { updates.push('file_name = ?'); params.push(file_name); }
    if (mime_type) { updates.push('mime_type = ?'); params.push(mime_type); }
    if (file_size) { updates.push('file_size = ?'); params.push(file_size); }
    if (tags !== undefined) { updates.push('tags = ?'); params.push(tags); }
    if (version) { updates.push('version = ?'); params.push(version); }
    if (is_template !== undefined) { updates.push('is_template = ?'); params.push(is_template ? 1 : 0); }
    if (expiry_date !== undefined) { updates.push('expiry_date = ?'); params.push(expiry_date); }
    if (reminder_days !== undefined) { updates.push('reminder_days = ?'); params.push(reminder_days); }
    if (status) { updates.push('status = ?'); params.push(status); }
    if (updates.length) {
      params.push(req.params.id, req.companyId);
      db.prepare(`UPDATE documents SET ${updates.join(', ')} WHERE id = ? AND company_id = ?`).run(params);
    }
    res.json({ ok: true });
  });
  app.delete('/api/documents/:id', authMiddleware, requireCompany, (req, res) => {
    db.prepare('DELETE FROM documents WHERE id = ? AND company_id = ?').run([req.params.id, req.companyId]);
    res.json({ ok: true });
  });

  // Document expiry reminders
  app.get('/api/documents/expiring', authMiddleware, requireCompany, (req, res) => {
    const { days = 30 } = req.query;
    const cutoff = new Date(Date.now() + parseInt(days) * 24 * 3600000).toISOString().slice(0, 10);
    const docs = db.prepare(`SELECT * FROM documents WHERE company_id = ? AND status = 'active' AND expiry_date IS NOT NULL AND expiry_date <= ? ORDER BY expiry_date`)
      .all([req.companyId, cutoff]);
    res.json({ documents: docs });
  });

  // ==================== E-WAY BILL GENERATION ====================
  app.get('/api/eway-bills', authMiddleware, requireCompany, (req, res) => {
    const { status, from, to, voucher_id } = req.query;
    let sql = 'SELECT * FROM eway_bills WHERE company_id = ?';
    const params = [req.companyId];
    if (status) { sql += ' AND status = ?'; params.push(status); }
    if (from) { sql += ' AND ewaybill_date >= ?'; params.push(from); }
    if (to) { sql += ' AND ewaybill_date <= ?'; params.push(to); }
    if (voucher_id) { sql += ' AND voucher_id = ?'; params.push(voucher_id); }
    sql += ' ORDER BY ewaybill_date DESC, id DESC';
    res.json(db.prepare(sql).all(params));
  });
  app.get('/api/eway-bills/:id', authMiddleware, requireCompany, (req, res) => {
    const bill = db.prepare('SELECT * FROM eway_bills WHERE id = ? AND company_id = ?').get([req.params.id, req.companyId]);
    if (!bill) return res.status(404).json({ error: 'E-way bill not found' });
    res.json(bill);
  });
  app.post('/api/eway-bills', authMiddleware, requireCompany, (req, res) => {
    const b = req.body || {};
    if (!b.voucher_id) return res.status(400).json({ error: 'Voucher ID required' });
    // Fetch voucher and party details
    const voucher = db.prepare(`SELECT v.*, vt.name AS voucher_type_name FROM vouchers v JOIN voucher_types vt ON vt.id = v.voucher_type_id WHERE v.id = ? AND v.company_id = ?`).get([b.voucher_id, req.companyId]);
    if (!voucher) return res.status(404).json({ error: 'Voucher not found' });
    if (voucher.is_cancelled) return res.status(400).json({ error: 'Cannot generate e-way bill for cancelled voucher' });
    
    // Get party details from voucher entries
    const entries = db.prepare(`SELECT ve.*, l.name, l.gstin, l.address, l.state_code
      FROM voucher_entries ve JOIN ledgers l ON l.id = ve.ledger_id
      WHERE ve.voucher_id = ? AND l.party_type = 'customer' LIMIT 1`).get([voucher.id]);
    
    // Calculate totals
    const taxable = money(db.prepare(`SELECT COALESCE(SUM(CASE WHEN l.name NOT LIKE '%GST%' AND l.name NOT LIKE '%Tax%' THEN ve.credit_amount ELSE 0 END),0) AS t FROM voucher_entries ve JOIN ledgers l ON l.id = ve.ledger_id WHERE ve.voucher_id = ?`).get([voucher.id]).t || 0);
    const tax = money(db.prepare(`SELECT COALESCE(SUM(CASE WHEN l.name LIKE '%GST%' OR l.name LIKE '%Tax%' THEN ve.credit_amount ELSE 0 END),0) AS t FROM voucher_entries ve JOIN ledgers l ON l.id = ve.ledger_id WHERE ve.voucher_id = ?`).get([voucher.id]).t || 0);
    
    const company = db.prepare('SELECT name, gst_no, address, state_code FROM companies WHERE id = ?').get([req.companyId]);
    const distance = parseInt(b.distance) || 100; // Default 100km
    const validFrom = new Date().toISOString().slice(0, 10);
    const validUntil = new Date(Date.now() + distance * 24 * 3600000).toISOString().slice(0, 10); // 1 day per 100km approx
    
    const info = db.prepare(`INSERT INTO eway_bills
      (company_id, ewaybill_no, ewaybill_date, valid_from, valid_until, voucher_id,
       consignor_gstin, consignor_name, consignor_address,
       consignee_gstin, consignee_name, consignee_address,
       transporter_id, transporter_name, vehicle_no, distance,
       hsn_code, quantity, taxable_value, tax_rate, status)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run([req.companyId, '', validFrom, validFrom, validUntil, b.voucher_id,
        company?.gst_no || '', company?.name || '', company?.address || '',
        entries?.gstin || '', entries?.name || '', entries?.address || '',
        b.transporter_id || '', b.transporter_name || '', b.vehicle_no || '', distance,
        b.hsn_code || '', 1, taxable, b.tax_rate || 18, 'draft']);
    
    res.status(201).json({ id: info.lastInsertRowid, message: 'E-way bill saved as a local draft. Government portal submission is not configured.' });
  });
  app.post('/api/eway-bills/:id/generate', authMiddleware, requireAdmin, (req, res) => {
    const bill = db.prepare('SELECT * FROM eway_bills WHERE id = ? AND company_id = ?').get([req.params.id, req.companyId]);
    if (!bill) return res.status(404).json({ error: 'E-way bill not found' });
    // Never mark a local draft as government-issued: no NIC/GSTN integration is configured.
    return res.status(503).json({
      error: 'Government e-way bill submission is not configured. The draft was not changed.',
      code: 'EWAYBILL_SUBMISSION_UNAVAILABLE',
    });
  });
  app.post('/api/eway-bills/:id/cancel', authMiddleware, requireAdmin, (req, res) => {
    const { reason } = req.body || {};
    const bill = db.prepare('SELECT id, status FROM eway_bills WHERE id = ? AND company_id = ?').get([req.params.id, req.companyId]);
    if (!bill) return res.status(404).json({ error: 'E-way bill not found' });
    if (bill.status === 'cancelled') return res.status(409).json({ error: 'E-way bill is already cancelled' });
    db.prepare('UPDATE eway_bills SET status = ?, error_message = ?, cancelled_at = datetime(\'now\') WHERE id = ? AND company_id = ?')
      .run(['cancelled', reason || 'Cancelled by user', req.params.id, req.companyId]);
    res.json({ ok: true });
  });
}

function safeJson(s, fallback) {
  try { return JSON.parse(s); } catch (_) { return fallback; }
}
function nextDate(dateStr, freq) {
  const d = new Date(dateStr + 'T00:00:00');
  if (freq === 'weekly') d.setDate(d.getDate() + 7);
  else if (freq === 'monthly') d.setMonth(d.getMonth() + 1);
  else if (freq === 'quarterly') d.setMonth(d.getMonth() + 3);
  else if (freq === 'yearly') d.setFullYear(d.getFullYear() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function toCsv(rows) {
  if (!rows.length) return '';
  const keys = Object.keys(rows[0]);
  const esc = v => {
    const raw = String(v == null ? '' : v);
    // Prevent spreadsheet formula execution in text cells; numeric negatives stay numeric.
    const safe = typeof v === 'string' && /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  return [keys.map(esc).join(','), ...rows.map(r => keys.map(k => esc(r[k])).join(','))].join('\r\n');
}

module.exports = { registerExtras, audit, complianceLog, nextDate };
