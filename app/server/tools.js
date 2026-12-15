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
  const rows = db.prepare(`SELECT lower(trim(name)) AS key, COUNT(*) AS c, GROUP_CONCAT(name) AS names
    FROM ledgers WHERE company_id = ? GROUP BY key HAVING c > 1 ORDER BY c DESC`).all([companyId]);
  return rows.map(r => ({ key: r.key, count: r.c, names: String(r.names).split(',') }));
}

// ---------------- Data validation scanner ----------------
function validateData(db, companyId) {
  const issues = [];
  // Unbalanced vouchers
  const unbalanced = db.prepare(`
    SELECT v.id, v.voucher_number, SUM(ve.debit_amount) AS dr, SUM(ve.credit_amount) AS cr
    FROM vouchers v JOIN voucher_entries ve ON ve.voucher_id = v.id
    WHERE v.company_id = ? AND v.is_cancelled = 0
    GROUP BY v.id HAVING ABS(dr - cr) > 0.01`).all([companyId]);
  if (unbalanced.length) issues.push({ type: 'unbalanced_vouchers', count: unbalanced.length, severity: 'high', samples: unbalanced.slice(0, 5) });

  // Ledgers with no group
  const noGroup = db.prepare(`SELECT COUNT(*) AS c FROM ledgers l LEFT JOIN account_groups g ON g.id = l.group_id WHERE l.company_id = ? AND g.id IS NULL`).get([companyId]).c;
  if (noGroup) issues.push({ type: 'ledgers_without_group', count: noGroup, severity: 'high' });

  // Vouchers with fewer than 2 entries
  const fewEntries = db.prepare(`SELECT COUNT(*) AS c FROM (
    SELECT v.id FROM vouchers v LEFT JOIN voucher_entries ve ON ve.voucher_id = v.id
    WHERE v.company_id = ? GROUP BY v.id HAVING COUNT(ve.id) < 2)`).get([companyId]).c;
  if (fewEntries) issues.push({ type: 'vouchers_with_single_entry', count: fewEntries, severity: 'high' });

  // Negative opening balances flagged
  const negOpening = db.prepare(`SELECT COUNT(*) AS c FROM ledgers WHERE company_id = ? AND opening_balance < 0`).get([companyId]).c;
  if (negOpening) issues.push({ type: 'negative_opening_balances', count: negOpening, severity: 'medium' });

  // Trial balance difference
  const tb = db.prepare(`SELECT g.nature, g.is_primary,
    SUM(l.opening_balance * (CASE WHEN l.opening_type = 'Cr' THEN -1 ELSE 1 END)) AS opening
    FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE l.company_id = ? GROUP BY l.id`).all([companyId]);
  const dr = tb.filter(r => r.opening > 0).reduce((s, r) => s + r.opening, 0);
  const cr = tb.filter(r => r.opening < 0).reduce((s, r) => s - r.opening, 0);
  const diff = money(Math.abs(dr - cr));
  if (diff > 0.01) issues.push({ type: 'opening_balance_mismatch', difference: diff, severity: 'medium' });

  return { companyId, checkedAt: new Date().toISOString(), issueCount: issues.length, issues };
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
