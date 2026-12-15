/**
 * tools.js — Practical accounting utilities with country awareness.
 * Number-to-words, tax calculator, financial-year helper, exchange rates,
 * duplicate ledger finder, and data validation scanner.
 */

const { getPreset, getRules } = require('./country-presets');

function money(v) { return Math.round((parseFloat(v) || 0) * 100) / 100; }

// ---------------- Number to Words ----------------
const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
  'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function twoWords(n) {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? ' ' + ONES[n % 10] : '');
  return '';
}
function under1000(n) {
  let s = '';
  if (n >= 100) { s += ONES[Math.floor(n / 100)] + ' Hundred'; n %= 100; if (n) s += ' and '; }
  if (n) s += twoWords(n);
  return s;
}

// International (thousands/millions/billions)
function wordsInternational(n) {
  if (n === 0) return 'Zero';
  const scales = ['', 'Thousand', 'Million', 'Billion', 'Trillion'];
  let s = '', i = 0;
  while (n > 0) {
    const chunk = n % 1000;
    if (chunk) {
      let part = under1000(chunk);
      if (scales[i]) part += ' ' + scales[i];
      s = part + (s ? ' ' + s : '');
    }
    n = Math.floor(n / 1000); i++;
  }
  return s.trim();
}

// Indian (lakh/crore)
function wordsIndian(n) {
  if (n === 0) return 'Zero';
  const parts = [];
  const crore = Math.floor(n / 10000000); n %= 10000000;
  const lakh = Math.floor(n / 100000); n %= 100000;
  const thousand = Math.floor(n / 1000); n %= 1000;
  if (crore) parts.push(under1000(crore) + ' Crore');
  if (lakh) parts.push(under1000(lakh) + ' Lakh');
  if (thousand) parts.push(under1000(thousand) + ' Thousand');
  if (n) parts.push(under1000(n));
  return parts.join(' ').replace(/,\s*/g, ' ').trim();
}

function numberToWords(amount, country) {
  const num = Math.abs(money(amount));
  const whole = Math.floor(num);
  const paise = Math.round((num - whole) * 100);
  const preset = getPreset(country);
  const useIndian = /lakh|crore/i.test(preset.notation);
  const words = (useIndian ? wordsIndian(whole) : wordsInternational(whole)) + ' ' + preset.currencyName + (whole !== 1 ? 's' : '');
  let result = words;
  if (paise) result += ' and ' + (useIndian ? wordsIndian(paise) : wordsInternational(paise)) + ' Paise';
  return result.trim() + ' Only';
}

// ---------------- Tax Calculator ----------------
function taxCalculator(amount, country, rateOverride) {
  const preset = getPreset(country);
  const rules = getRules(country);
  const rate = rateOverride != null ? Number(rateOverride) : preset.tax.rate;
  const base = money(amount);
  const inclusive = money(base - base / (1 + rate / 100));
  const exclusive = money(base * rate / 100);
  return {
    country, taxName: preset.tax.name, currency: preset.currency, rate,
    amount: base,
    taxIfInclusive: inclusive, totalIfInclusive: base,
    taxIfExclusive: exclusive, totalIfExclusive: money(base + exclusive),
    regulator: rules.regulator,
  };
}

// ---------------- Financial Year Helper ----------------
function financialYear(dateStr, country) {
  const preset = getPreset(country);
  const d = new Date((dateStr || new Date().toISOString().slice(0, 10)) + 'T00:00:00');
  const [sm, sd] = preset.fiscalStart.split('-').map(Number);
  let startYear = d.getFullYear();
  if (d.getMonth() + 1 < sm) startYear -= 1;
  const start = new Date(startYear, sm - 1, sd);
  const end = new Date(startYear + 1, sm - 1, sd - 1);
  const fmt = x => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  return {
    country, label: preset.fiscalLabel, start: fmt(start), end: fmt(end),
    startYear, endYear: startYear + 1,
  };
}

// ---------------- Exchange rates (static reference set; editable in UI) ----------------
const DEFAULT_RATES = {
  USD: 1, EUR: 0.92, GBP: 0.79, INR: 83.5, AED: 3.67, SAR: 3.75, AUD: 1.52,
  CAD: 1.36, SGD: 1.34, ZAR: 18.7, JPY: 151, BRL: 5.05, NGN: 1480,
};
function convertCurrency(amount, from, to, rates) {
  const r = { ...DEFAULT_RATES, ...(rates || {}) };
  const a = money(amount);
  const fromRate = r[String(from).toUpperCase()] || 1;
  const toRate = r[String(to).toUpperCase()] || 1;
  return { from, to, amount: a, rate: money((toRate / fromRate) * 10000) / 10000, converted: money(a * toRate / fromRate) };
}

// ---------------- Duplicate ledger finder ----------------
function duplicateLedgers(db, companyId) {
  // Group in JS: GROUP_CONCAT cannot round-trip names that contain commas.
  const rows = db.prepare('SELECT id, name FROM ledgers WHERE company_id = ? ORDER BY name').all([companyId]);
  const groups = new Map();
  for (const row of rows) {
    const key = String(row.name || '').trim().toLowerCase();
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row.name);
  }
  return [...groups.entries()].filter(([, names]) => names.length > 1)
    .map(([key, names]) => ({ key, count: names.length, names }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

// ---------------- Data validation scanner ----------------
// Read-only reconciliation checks. Each issue reports a stable type, severity,
// a human message, and up to five sample rows so the operator can investigate.
function validateData(db, companyId) {
  const issues = [];
  const add = (type, severity, count, message, samples) => {
    if (!count) return;
    issues.push({ type, severity, count, message, ...(samples && samples.length ? { samples } : {}) });
  };
  const safeAll = (sql, params) => { try { return db.prepare(sql).all(params); } catch (_) { return []; } };
  const safeOne = (sql, params) => { try { return db.prepare(sql).get(params); } catch (_) { return null; } };

  // 1. Unbalanced posted vouchers
  const unbalanced = safeAll(`
    SELECT v.id, v.voucher_number, ROUND(SUM(ve.debit_amount), 2) AS dr, ROUND(SUM(ve.credit_amount), 2) AS cr
    FROM vouchers v JOIN voucher_entries ve ON ve.voucher_id = v.id
    WHERE v.company_id = ? AND v.is_cancelled = 0
    GROUP BY v.id HAVING ABS(SUM(ve.debit_amount) - SUM(ve.credit_amount)) > 0.01
    ORDER BY v.date DESC LIMIT 5`, [companyId]);
  const unbalancedCount = safeOne(`SELECT COUNT(*) AS c FROM (
    SELECT v.id FROM vouchers v JOIN voucher_entries ve ON ve.voucher_id = v.id
    WHERE v.company_id = ? AND v.is_cancelled = 0
    GROUP BY v.id HAVING ABS(SUM(ve.debit_amount) - SUM(ve.credit_amount)) > 0.01)`, [companyId]);
  add('unbalanced_vouchers', 'high', unbalancedCount ? unbalancedCount.c : 0,
    'Posted vouchers whose debit and credit totals differ.', unbalanced);

  // 2. Vouchers with fewer than two entries
  const fewEntries = safeOne(`SELECT COUNT(*) AS c FROM (
    SELECT v.id FROM vouchers v LEFT JOIN voucher_entries ve ON ve.voucher_id = v.id
    WHERE v.company_id = ? GROUP BY v.id HAVING COUNT(ve.id) < 2)`, [companyId]);
  add('vouchers_with_single_entry', 'high', fewEntries ? fewEntries.c : 0,
    'Vouchers with fewer than two ledger entries.');

  // 3. Ledgers without a valid account group
  const noGroup = safeOne(`SELECT COUNT(*) AS c FROM ledgers l
    LEFT JOIN account_groups g ON g.id = l.group_id AND g.company_id = l.company_id
    WHERE l.company_id = ? AND g.id IS NULL`, [companyId]);
  add('ledgers_without_group', 'high', noGroup ? noGroup.c : 0,
    'Ledgers that point at a missing group or a group in another company.');

  // 4. Voucher entries that reference another company's ledger or no ledger
  const crossCompany = safeAll(`SELECT ve.id, ve.voucher_id, ve.ledger_id, v.voucher_number, l.company_id AS ledger_company
    FROM voucher_entries ve JOIN vouchers v ON v.id = ve.voucher_id
    LEFT JOIN ledgers l ON l.id = ve.ledger_id
    WHERE v.company_id = ? AND (l.id IS NULL OR l.company_id <> v.company_id)
    ORDER BY ve.id LIMIT 5`, [companyId]);
  const crossCompanyCount = safeOne(`SELECT COUNT(*) AS c FROM voucher_entries ve
    JOIN vouchers v ON v.id = ve.voucher_id LEFT JOIN ledgers l ON l.id = ve.ledger_id
    WHERE v.company_id = ? AND (l.id IS NULL OR l.company_id <> v.company_id)`, [companyId]);
  add('entries_outside_company', 'high', crossCompanyCount ? crossCompanyCount.c : 0,
    'Voucher entries that reference a missing ledger or a ledger owned by another company.', crossCompany);

  // 5. Entries with negative amounts or both debit and credit set
  const badAmounts = safeAll(`SELECT ve.id, ve.voucher_id, ve.debit_amount, ve.credit_amount
    FROM voucher_entries ve JOIN vouchers v ON v.id = ve.voucher_id
    WHERE v.company_id = ? AND (ve.debit_amount < 0 OR ve.credit_amount < 0
      OR (ve.debit_amount > 0 AND ve.credit_amount > 0)) ORDER BY ve.id LIMIT 5`, [companyId]);
  const badAmountCount = safeOne(`SELECT COUNT(*) AS c FROM voucher_entries ve
    JOIN vouchers v ON v.id = ve.voucher_id
    WHERE v.company_id = ? AND (ve.debit_amount < 0 OR ve.credit_amount < 0
      OR (ve.debit_amount > 0 AND ve.credit_amount > 0))`, [companyId]);
  add('invalid_entry_amounts', 'high', badAmountCount ? badAmountCount.c : 0,
    'Entries with a negative amount or both a debit and a credit value.', badAmounts);

  // 6. Duplicate voucher numbers among posted vouchers
  const dupNumbers = safeAll(`SELECT voucher_number, COUNT(*) AS c FROM vouchers
    WHERE company_id = ? AND is_cancelled = 0 AND voucher_number IS NOT NULL
    GROUP BY voucher_number HAVING COUNT(*) > 1 ORDER BY c DESC LIMIT 5`, [companyId]);
  const dupNumberCount = safeOne(`SELECT COUNT(*) AS c FROM (
    SELECT voucher_number FROM vouchers WHERE company_id = ? AND is_cancelled = 0 AND voucher_number IS NOT NULL
    GROUP BY voucher_number HAVING COUNT(*) > 1)`, [companyId]);
  add('duplicate_voucher_numbers', 'medium', dupNumberCount ? dupNumberCount.c : 0,
    'The same voucher number is used by more than one posted voucher.', dupNumbers);

  // 7. Vouchers with an unusable date
  const badDates = safeOne(`SELECT COUNT(*) AS c FROM vouchers
    WHERE company_id = ? AND (date IS NULL OR date(vouchers.date) IS NULL)`, [companyId]);
  add('invalid_voucher_dates', 'medium', badDates ? badDates.c : 0,
    'Vouchers with a missing or unparseable date.');

  // 8. Negative opening balances (usually a sign/type mistake)
  const negOpening = safeOne('SELECT COUNT(*) AS c FROM ledgers WHERE company_id = ? AND opening_balance < 0', [companyId]);
  add('negative_opening_balances', 'medium', negOpening ? negOpening.c : 0,
    'Ledgers with a negative opening balance; use the opposite opening type instead.');

  // 9. Opening-balance and full trial-balance checks
  const tb = safeAll(`SELECT l.id, l.opening_balance, l.opening_type,
      COALESCE(SUM(CASE WHEN v.id IS NULL THEN 0 ELSE ve.debit_amount END),0) AS dr,
      COALESCE(SUM(CASE WHEN v.id IS NULL THEN 0 ELSE ve.credit_amount END),0) AS cr
    FROM ledgers l
    LEFT JOIN voucher_entries ve ON ve.ledger_id = l.id
    LEFT JOIN vouchers v ON v.id = ve.voucher_id AND v.is_cancelled = 0
    WHERE l.company_id = ? GROUP BY l.id`, [companyId]);
  const openingNet = tb.reduce((s, r) => s + (r.opening_type === 'Cr' ? -1 : 1) * Number(r.opening_balance || 0), 0);
  if (Math.abs(openingNet) > 0.01) {
    issues.push({ type: 'opening_balance_mismatch', severity: 'medium', difference: money(Math.abs(openingNet)),
      message: 'Opening debit and credit balances do not match.' });
  }
  const closingNet = tb.reduce((s, r) => s + (r.opening_type === 'Cr' ? -1 : 1) * Number(r.opening_balance || 0)
    + Number(r.dr || 0) - Number(r.cr || 0), 0);
  if (Math.abs(closingNet) > 0.01) {
    issues.push({ type: 'trial_balance_mismatch', severity: 'high', difference: money(Math.abs(closingNet)),
      message: 'Trial balance (opening balances plus posted movements) does not net to zero.' });
  }

  // 10. Duplicate party codes inside a company
  const dupParty = safeAll(`SELECT 'customer' AS kind, lower(customer_code) AS code, COUNT(*) AS c FROM ledgers
      WHERE company_id = ? AND customer_code IS NOT NULL AND customer_code <> '' GROUP BY lower(customer_code) HAVING COUNT(*) > 1
    UNION ALL
    SELECT 'supplier', lower(supplier_code), COUNT(*) FROM ledgers
      WHERE company_id = ? AND supplier_code IS NOT NULL AND supplier_code <> '' GROUP BY lower(supplier_code) HAVING COUNT(*) > 1`, [companyId, companyId]);
  add('duplicate_party_codes', 'medium', dupParty.length,
    'Two or more parties share the same customer or supplier code.', dupParty);

  // 11. Stock integrity: cross-company item movements and negative on-hand
  const crossStock = safeOne(`SELECT COUNT(*) AS c FROM stock_movements sm
    JOIN stock_journal sj ON sj.id = sm.stock_journal_id
    JOIN stock_items si ON si.id = sm.stock_item_id
    WHERE sj.company_id = ? AND si.company_id <> sj.company_id`, [companyId]);
  add('stock_movements_outside_company', 'high', crossStock ? crossStock.c : 0,
    'Stock movements that link a stock item owned by another company.');

  const negativeStock = safeAll(`SELECT si.id, si.name,
      ROUND(si.opening_quantity + COALESCE((SELECT SUM(CASE WHEN sm.is_inward = 1 THEN sm.qty ELSE -sm.qty END)
        FROM stock_movements sm JOIN stock_journal sj ON sj.id = sm.stock_journal_id
        WHERE sj.company_id = si.company_id AND sj.is_cancelled = 0 AND sm.stock_item_id = si.id),0), 3) AS on_hand
    FROM stock_items si WHERE si.company_id = ?
    AND si.opening_quantity + COALESCE((SELECT SUM(CASE WHEN sm.is_inward = 1 THEN sm.qty ELSE -sm.qty END)
        FROM stock_movements sm JOIN stock_journal sj ON sj.id = sm.stock_journal_id
        WHERE sj.company_id = si.company_id AND sj.is_cancelled = 0 AND sm.stock_item_id = si.id),0) < -0.005
    ORDER BY on_hand LIMIT 5`, [companyId]);
  const negativeStockCount = safeOne(`SELECT COUNT(*) AS c FROM stock_items si WHERE si.company_id = ?
    AND si.opening_quantity + COALESCE((SELECT SUM(CASE WHEN sm.is_inward = 1 THEN sm.qty ELSE -sm.qty END)
      FROM stock_movements sm JOIN stock_journal sj ON sj.id = sm.stock_journal_id
      WHERE sj.company_id = si.company_id AND sj.is_cancelled = 0 AND sm.stock_item_id = si.id),0) < -0.005`, [companyId]);
  add('negative_stock', 'medium', negativeStockCount ? negativeStockCount.c : negativeStock.length,
    'Stock items whose recorded movements take on-hand quantity below zero.', negativeStock);

  return {
    companyId, checkedAt: new Date().toISOString(), issueCount: issues.length, issues,
    trialBalance: { difference: money(Math.abs(closingNet)), balanced: Math.abs(closingNet) <= 0.01 },
  };
}

function registerTools(app, ctx) {
  const { db, authMiddleware, requireCompany } = ctx;

  app.post('/api/tools/number-to-words', authMiddleware, (req, res) => {
    const { amount, country } = req.body || {};
    res.json({ words: numberToWords(amount, country || 'DEFAULT') });
  });

  app.post('/api/tools/tax-calculator', authMiddleware, (req, res) => {
    const { amount, country, rate } = req.body || {};
    res.json(taxCalculator(amount, country || 'DEFAULT', rate));
  });

  app.get('/api/tools/financial-year', authMiddleware, (req, res) => {
    res.json(financialYear(req.query.date, req.query.country || 'DEFAULT'));
  });

  app.get('/api/tools/exchange-rates', authMiddleware, (req, res) => {
    res.json(DEFAULT_RATES);
  });

  app.post('/api/tools/convert', authMiddleware, (req, res) => {
    const { amount, from, to, rates } = req.body || {};
    res.json(convertCurrency(amount, from, to, rates));
  });

  app.get('/api/tools/duplicates', authMiddleware, requireCompany, (req, res) => {
    res.json(duplicateLedgers(db, req.companyId));
  });

  app.get('/api/tools/validate', authMiddleware, requireCompany, (req, res) => {
    res.json(validateData(db, req.companyId));
  });
}

module.exports = {
  registerTools, numberToWords, taxCalculator, financialYear,
  convertCurrency, duplicateLedgers, validateData, DEFAULT_RATES,
};
