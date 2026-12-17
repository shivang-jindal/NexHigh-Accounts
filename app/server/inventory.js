/**
 * inventory.js — stock item master data and batch-wise inventory.
 *
 * Stock items carry the textile/wholesale product dimensions. Quantities and
 * valuation remain sourced from stock_journal / stock_movements; `batches` is
 * batch-level master data (godown, quantity, rate, manufacturing/expiry dates)
 * used by the batch inventory view.
 */

const TEXT_FIELDS = {
  product_category: { label: 'Product category', max: 100 },
  material: { label: 'Material', max: 100 },
  color: { label: 'Colour', max: 80 },
  design: { label: 'Design', max: 120 },
  hsn_code: { label: 'HSN code', max: 20 },
  selling_unit: { label: 'Selling unit', max: 40 },
  style_code: { label: 'Style code', max: 100 },
  sku: { label: 'SKU', max: 100 },
  barcode: { label: 'Barcode', max: 100 },
  warehouse: { label: 'Warehouse', max: 120 },
  rack: { label: 'Rack', max: 80 },
};

const BATCH_TEXT_FIELDS = {
  lot_no: { label: 'Lot number', max: 100 },
  color: { label: 'Colour', max: 80 },
  design: { label: 'Design', max: 120 },
};

function textValue(value, label, max) {
  if (value === undefined) return { skip: true };
  if (value === null) return { value: null };
  const s = String(value).trim();
  if (s.length > max) return { error: `${label} must be ${max} characters or fewer` };
  return { value: s };
}

function numberValue(value, label, { min = -Infinity, max = Infinity, exclusiveMin = false } = {}) {
  if (value === undefined || value === null || value === '') return { skip: true };
  // Only real numbers and numeric strings are quantities. Without this,
  // Number(true) === 1 and Number([]) === 0 would silently accept booleans
  // and arrays as valid stock/batch values.
  let n;
  if (typeof value === 'number') n = value;
  else if (typeof value === 'string' && value.trim() !== '') n = Number(value);
  else return { error: `${label} must be a valid number` };
  const belowMin = exclusiveMin ? n <= min : n < min;
  if (!Number.isFinite(n) || belowMin || n > max) {
    const range = Number.isFinite(min) && Number.isFinite(max) ? `from ${min} to ${max}`
      : Number.isFinite(max) ? `no greater than ${max}`
      : Number.isFinite(min) ? (exclusiveMin ? `greater than ${min}` : `at least ${min}`) : 'a valid number';
    return { error: `${label} must be ${range}` };
  }
  return { value: n };
}

// Master-data foreign keys (company/stock group/unit/godown). Booleans, arrays
// and objects are rejected here so they can never reach a SQL bind parameter.
function idValue(value, label) {
  if (value === undefined || value === null || value === '') return { skip: true };
  let n;
  if (typeof value === 'number') n = value;
  else if (typeof value === 'string' && /^\d+$/.test(value.trim())) n = Number(value.trim());
  else return { error: `${label} must be a positive whole number ID` };
  if (!Number.isInteger(n) || n <= 0) return { error: `${label} must be a positive whole number ID` };
  return { value: n };
}

function flagValue(value) {
  if (value === undefined || value === null || value === '') return { skip: true };
  if (value === true || value === 1 || value === '1' || value === 'true') return { value: 1 };
  if (value === false || value === 0 || value === '0' || value === 'false') return { value: 0 };
  return { error: 'Batch-wise must be true or false' };
}

function dateValue(value, label) {
  if (value === undefined) return { skip: true };
  if (value === null || value === '') return { value: null };
  const s = String(value).trim();
  const parsed = new Date(`${s}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== s) {
    return { error: `${label} must be a valid YYYY-MM-DD date` };
  }
  return { value: s };
}

function mergeValues(out, result, key) {
  if (result.error) return result.error;
  if (!result.skip) out[key] = result.value;
  return null;
}

// Normalise and validate stock-item payloads. Unknown keys are ignored; a
// field that is absent is left untouched (PUT) or defaults on insert (POST).
function normalizeStockItemFields(body = {}) {
  const out = {};
  let error = mergeValues(out, textValue(body.name, 'Item name', 150), 'name');
  if (error) return { error };
  for (const [key, spec] of Object.entries(TEXT_FIELDS)) {
    error = mergeValues(out, textValue(body[key], spec.label, spec.max), key);
    if (error) return { error };
  }
  error = mergeValues(out, numberValue(body.gst_rate, 'GST rate', { min: 0, max: 100 }), 'gst_rate');
  if (error) return { error };
  error = mergeValues(out, numberValue(body.unit_factor, 'Unit factor', { min: 0, max: 1000000, exclusiveMin: true }), 'unit_factor');
  if (error) return { error };
  error = mergeValues(out, numberValue(body.reorder_level, 'Reorder level', { min: 0 }), 'reorder_level');
  if (error) return { error };
  error = mergeValues(out, numberValue(body.opening_quantity, 'Opening quantity'), 'opening_quantity');
  if (error) return { error };
  error = mergeValues(out, numberValue(body.opening_rate, 'Opening rate'), 'opening_rate');
  if (error) return { error };
  error = mergeValues(out, flagValue(body.is_batch_wise), 'is_batch_wise');
  if (error) return { error };

  if (out.hsn_code && !/^\d{4,8}$/.test(out.hsn_code)) {
    return { error: 'HSN code must be 4 to 8 digits' };
  }
  if (out.name !== undefined && !out.name) return { error: 'Name required' };
  return { values: out };
}

function normalizeBatchFields(body = {}, { requireItem = true } = {}) {
  const out = {};
  if (requireItem || body.stock_item_id !== undefined) {
    const item = numberValue(body.stock_item_id, 'Stock item', { min: 1 });
    if (item.error || item.skip) return { error: item.error || 'Stock item required' };
    if (!Number.isInteger(item.value)) return { error: 'Stock item must be a whole number ID' };
    out.stock_item_id = item.value;
  }
  if (body.godown_id === null || body.godown_id === '') {
    out.godown_id = null; // explicit clear
  } else {
    const godown = numberValue(body.godown_id, 'Godown', { min: 1 });
    if (godown.error) return { error: godown.error };
    if (!godown.skip) {
      if (!Number.isInteger(godown.value)) return { error: 'Godown must be a whole number ID' };
      out.godown_id = godown.value;
    }
  }
  if (body.batch_no !== undefined || requireItem) {
    const batchNo = textValue(body.batch_no, 'Batch number', 100);
    if (batchNo.error) return { error: batchNo.error };
    if (!batchNo.value) return { error: 'Batch number required' };
    out.batch_no = batchNo.value;
  }
  for (const [key, spec] of Object.entries(BATCH_TEXT_FIELDS)) {
    const result = textValue(body[key], spec.label, spec.max);
    if (result.error) return { error: result.error };
    if (!result.skip) out[key] = result.value;
  }
  for (const [key, label] of [['qty', 'Quantity'], ['rate', 'Rate']]) {
    const result = numberValue(body[key], label, { min: 0 });
    if (result.error) return { error: result.error };
    if (!result.skip) out[key] = result.value;
  }
  for (const [key, label] of [['mfg_date', 'Manufacturing date'], ['expiry_date', 'Expiry date']]) {
    const result = dateValue(body[key], label);
    if (result.error) return { error: result.error };
    if (!result.skip) out[key] = result.value;
  }
  if (out.mfg_date && out.expiry_date && out.expiry_date < out.mfg_date) {
    return { error: 'Expiry date cannot be before the manufacturing date' };
  }
  return { values: out };
}

module.exports = function registerInventory(app, ctx) {
  const { db, authMiddleware, requireCompany, money } = ctx;

  const companyStockItem = (id, companyId) =>
    db.prepare('SELECT * FROM stock_items WHERE id = ? AND company_id = ?').get([id, companyId]);
  const companyGodown = (id, companyId) =>
    db.prepare('SELECT id, name FROM godowns WHERE id = ? AND company_id = ?').get([id, companyId]);

  // ==================== STOCK ITEMS ====================
  app.get('/api/companies/:companyId/stock-items', authMiddleware, (req, res) => {
    const rows = db.prepare(`
      SELECT si.*, sg.name AS stock_group_name, u.name AS unit_name, u.symbol AS unit_symbol
      FROM stock_items si LEFT JOIN stock_groups sg ON sg.id = si.stock_group_id AND sg.company_id = si.company_id
      LEFT JOIN units u ON u.id = si.unit_id AND u.company_id = si.company_id
      WHERE si.company_id = ? ORDER BY si.name`).all([req.companyId]);
    res.json(rows);
  });

  app.post('/api/stock-items', authMiddleware, (req, res) => {
    const body = req.body || {};
    const targetCompany = idValue(body.company_id, 'Company');
    if (targetCompany.error || targetCompany.skip) return res.status(400).json({ error: targetCompany.error || 'Valid company required' });
    const targetCompanyId = targetCompany.value;
    const normalized = normalizeStockItemFields(body);
    if (normalized.error) return res.status(400).json({ error: normalized.error });
    const fields = normalized.values;
    if (!fields.name) return res.status(400).json({ error: 'Name required' });
    const groupId = idValue(body.stock_group_id, 'Stock group');
    if (groupId.error) return res.status(400).json({ error: groupId.error });
    if (groupId.value !== undefined) {
      const groupOwned = db.prepare('SELECT id FROM stock_groups WHERE id = ? AND company_id = ?').get([groupId.value, targetCompanyId]);
      if (!groupOwned) return res.status(400).json({ error: 'Stock group not found in this company' });
    }
    const unitId = idValue(body.unit_id, 'Unit');
    if (unitId.error) return res.status(400).json({ error: unitId.error });
    if (unitId.value !== undefined) {
      const unitOwned = db.prepare('SELECT id FROM units WHERE id = ? AND company_id = ?').get([unitId.value, targetCompanyId]);
      if (!unitOwned) return res.status(400).json({ error: 'Unit not found in this company' });
    }
    const openingQty = fields.opening_quantity || 0;
    const openingRate = fields.opening_rate || 0;
    const openingValue = money(openingQty * openingRate);
    const columns = {
      company_id: targetCompanyId,
      stock_group_id: groupId.value === undefined ? null : groupId.value,
      unit_id: unitId.value === undefined ? null : unitId.value,
      name: fields.name,
      opening_quantity: openingQty,
      opening_rate: openingRate,
      opening_value: openingValue,
      is_batch_wise: fields.is_batch_wise || 0,
      reorder_level: fields.reorder_level || 0,
      gst_rate: fields.gst_rate || 0,
      unit_factor: fields.unit_factor === undefined ? 1 : fields.unit_factor,
    };
    for (const key of Object.keys(TEXT_FIELDS)) {
      if (fields[key] !== undefined) columns[key] = fields[key];
    }
    const keys = Object.keys(columns);
    const info = db.prepare(`INSERT INTO stock_items (${keys.join(', ')})
      VALUES (${keys.map(() => '?').join(', ')})`).run(keys.map(k => columns[k]));
    res.status(201).json({ id: info.lastInsertRowid });
  });

  app.put('/api/stock-items/:id', authMiddleware, (req, res) => {
    const body = req.body || {};
    const current = companyStockItem(req.params.id, req.companyId);
    if (!current) return res.status(404).json({ error: 'Stock item not found' });
    const normalized = normalizeStockItemFields(body);
    if (normalized.error) return res.status(400).json({ error: normalized.error });
    const fields = normalized.values;
    if (fields.name !== undefined && !fields.name) return res.status(400).json({ error: 'Name required' });
    const updates = {};
    for (const [key, label, table] of [['stock_group_id', 'Stock group', 'stock_groups'], ['unit_id', 'Unit', 'units']]) {
      if (!Object.prototype.hasOwnProperty.call(body, key)) continue;
      const id = idValue(body[key], label);
      if (id.error) return res.status(400).json({ error: id.error });
      if (id.value !== undefined) {
        const owned = db.prepare(`SELECT id FROM ${table} WHERE id = ? AND company_id = ?`).get([id.value, req.companyId]);
        if (!owned) return res.status(400).json({ error: `${label} not found in this company` });
      }
      updates[key] = id.value === undefined ? null : id.value;
    }
    const qty = fields.opening_quantity === undefined ? current.opening_quantity : fields.opening_quantity;
    const rate = fields.opening_rate === undefined ? current.opening_rate : fields.opening_rate;
    if (fields.name !== undefined) updates.name = fields.name;
    if (fields.opening_quantity !== undefined) updates.opening_quantity = fields.opening_quantity;
    if (fields.opening_rate !== undefined) updates.opening_rate = fields.opening_rate;
    if (fields.opening_quantity !== undefined || fields.opening_rate !== undefined) updates.opening_value = money(qty * rate);
    if (fields.is_batch_wise !== undefined) updates.is_batch_wise = fields.is_batch_wise;
    if (fields.reorder_level !== undefined) updates.reorder_level = fields.reorder_level;
    if (fields.gst_rate !== undefined) updates.gst_rate = fields.gst_rate;
    if (fields.unit_factor !== undefined) updates.unit_factor = fields.unit_factor;
    for (const key of Object.keys(TEXT_FIELDS)) if (fields[key] !== undefined) updates[key] = fields[key];
    const keys = Object.keys(updates);
    if (!keys.length) return res.json({ ok: true });
    const result = db.prepare(`UPDATE stock_items SET ${keys.map(k => `${k} = ?`).join(', ')}
      WHERE id = ? AND company_id = ?`).run([...keys.map(k => updates[k]), req.params.id, req.companyId]);
    if (!result.changes) return res.status(404).json({ error: 'Stock item not found' });
    res.json({ ok: true });
  });

  // ==================== BATCHES ====================
  app.get('/api/companies/:companyId/batches', authMiddleware, requireCompany, (req, res) => {
    const rows = db.prepare(`
      SELECT b.*, si.name AS stock_item_name, si.sku, si.is_batch_wise,
             g.name AS godown_name
      FROM batches b
      LEFT JOIN stock_items si ON si.id = b.stock_item_id AND si.company_id = b.company_id
      LEFT JOIN godowns g ON g.id = b.godown_id AND g.company_id = b.company_id
      WHERE b.company_id = ?
      ORDER BY si.name, b.batch_no, b.id`).all([req.companyId]);
    res.json(rows.map(r => ({ ...r, value: money((r.qty || 0) * (r.rate || 0)) })));
  });

  app.post('/api/batches', authMiddleware, requireCompany, (req, res) => {
    const normalized = normalizeBatchFields(req.body || {});
    if (normalized.error) return res.status(400).json({ error: normalized.error });
    const b = normalized.values;
    if (!companyStockItem(b.stock_item_id, req.companyId)) return res.status(400).json({ error: 'Stock item not found in this company' });
    if (b.godown_id && !companyGodown(b.godown_id, req.companyId)) return res.status(400).json({ error: 'Godown not found in this company' });
    const info = db.prepare(`INSERT INTO batches
      (company_id, stock_item_id, batch_no, lot_no, mfg_date, expiry_date, color, design, qty, rate, godown_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run([
      req.companyId, b.stock_item_id, b.batch_no, b.lot_no || null, b.mfg_date || null,
      b.expiry_date || null, b.color || null, b.design || null, b.qty || 0, b.rate || 0, b.godown_id || null,
    ]);
    res.status(201).json({ id: info.lastInsertRowid });
  });

  app.put('/api/batches/:id', authMiddleware, requireCompany, (req, res) => {
    const current = db.prepare('SELECT * FROM batches WHERE id = ? AND company_id = ?').get([req.params.id, req.companyId]);
    if (!current) return res.status(404).json({ error: 'Batch not found' });
    const normalized = normalizeBatchFields(req.body || {}, { requireItem: false });
    if (normalized.error) return res.status(400).json({ error: normalized.error });
    const b = normalized.values;
    if (b.stock_item_id && !companyStockItem(b.stock_item_id, req.companyId)) return res.status(400).json({ error: 'Stock item not found in this company' });
    if (b.godown_id && !companyGodown(b.godown_id, req.companyId)) return res.status(400).json({ error: 'Godown not found in this company' });
    const mfg = b.mfg_date === undefined ? current.mfg_date : b.mfg_date;
    const expiry = b.expiry_date === undefined ? current.expiry_date : b.expiry_date;
    if (mfg && expiry && expiry < mfg) return res.status(400).json({ error: 'Expiry date cannot be before the manufacturing date' });
    const updates = {
      stock_item_id: b.stock_item_id, batch_no: b.batch_no, lot_no: b.lot_no,
      mfg_date: b.mfg_date, expiry_date: b.expiry_date, color: b.color, design: b.design,
      qty: b.qty, rate: b.rate, godown_id: b.godown_id,
    };
    const keys = Object.keys(updates).filter(k => updates[k] !== undefined);
    if (!keys.length) return res.json({ ok: true });
    const result = db.prepare(`UPDATE batches SET ${keys.map(k => `${k} = ?`).join(', ')}
      WHERE id = ? AND company_id = ?`).run([...keys.map(k => updates[k]), req.params.id, req.companyId]);
    if (!result.changes) return res.status(404).json({ error: 'Batch not found' });
    res.json({ ok: true });
  });

  app.delete('/api/batches/:id', authMiddleware, requireCompany, (req, res) => {
    const result = db.prepare('DELETE FROM batches WHERE id = ? AND company_id = ?').run([req.params.id, req.companyId]);
    if (!result.changes) return res.status(404).json({ error: 'Batch not found' });
    res.json({ ok: true });
  });
};

module.exports.normalizeStockItemFields = normalizeStockItemFields;
module.exports.normalizeBatchFields = normalizeBatchFields;
