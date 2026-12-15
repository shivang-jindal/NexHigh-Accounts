/**
 * country-presets.js — Country-specific accounting defaults.
 * Gives each new company a personalised setup: currency, fiscal year,
 * tax name/rate, and the chart-of-accounts groups/ledgers common in that country.
 */

const COUNTRIES = {
  IN: {
    name: 'India',
    currency: '₹', currencyName: 'Indian Rupee',
    fiscalStart: '04-01', fiscalLabel: '1 April – 31 March',
    tax: { name: 'GST', rate: 18, fields: ['GSTIN', 'PAN'], gstGroups: true },
    accounting: 'Double-entry (ICAI / Companies Act)',
    groups: ['GST Input', 'GST Output', 'CGST', 'SGST', 'IGST', 'TDS Payable', 'Provident Fund'],
    ledgers: ['GST Input', 'GST Output', 'TDS Payable'],
    notation: 'Indian numbering (Lakh / Crore)',
  },
  US: {
    name: 'United States',
    currency: '$', currencyName: 'US Dollar',
    fiscalStart: '01-01', fiscalLabel: '1 January – 31 December',
    tax: { name: 'Sales Tax', rate: 7.25, fields: ['EIN'], gstGroups: false },
    accounting: 'Double-entry (US GAAP)',
    groups: ['Sales Tax Payable', 'Federal Income Tax', 'State Tax', 'Deferred Tax'],
    ledgers: ['Sales Tax Payable', 'Federal Income Tax'],
    notation: 'US numbering (Thousands / Millions)',
  },
  GB: {
    name: 'United Kingdom',
    currency: '£', currencyName: 'Pound Sterling',
    fiscalStart: '04-06', fiscalLabel: '6 April – 5 April',
    tax: { name: 'VAT', rate: 20, fields: ['VAT Registration No.', 'UTR'], gstGroups: true },
    accounting: 'Double-entry (UK GAAP / FRS)',
    groups: ['VAT Input', 'VAT Output', 'PAYE', 'NI Contributions', 'Corporation Tax'],
    ledgers: ['VAT Input', 'VAT Output', 'PAYE'],
    notation: 'UK numbering (Thousands / Millions)',
  },
  AE: {
    name: 'United Arab Emirates',
    currency: 'د.إ', currencyName: 'UAE Dirham',
    fiscalStart: '01-01', fiscalLabel: '1 January – 31 December',
    tax: { name: 'VAT', rate: 5, fields: ['TRN'], gstGroups: true },
    accounting: 'Double-entry (IFRS)',
    groups: ['VAT Input', 'VAT Output', 'Corporate Tax'],
    ledgers: ['VAT Input', 'VAT Output'],
    notation: 'International numbering',
  },
  SA: {
    name: 'Saudi Arabia',
    currency: '﷼', currencyName: 'Saudi Riyal',
    fiscalStart: '01-01', fiscalLabel: '1 January – 31 December',
    tax: { name: 'VAT', rate: 15, fields: ['VAT Registration No.'], gstGroups: true },
    accounting: 'Double-entry (IFRS / SOCPA)',
    groups: ['VAT Input', 'VAT Output', 'Zakat Payable'],
    ledgers: ['VAT Input', 'VAT Output', 'Zakat Payable'],
    notation: 'International numbering',
  },
  AU: {
    name: 'Australia',
    currency: 'A$', currencyName: 'Australian Dollar',
    fiscalStart: '07-01', fiscalLabel: '1 July – 30 June',
    tax: { name: 'GST', rate: 10, fields: ['ABN', 'TFN'], gstGroups: true },
    accounting: 'Double-entry (AASB / IFRS)',
    groups: ['GST Input', 'GST Output', 'PAYG Withholding', 'Superannuation'],
    ledgers: ['GST Input', 'GST Output', 'PAYG Withholding'],
    notation: 'International numbering',
  },
  CA: {
    name: 'Canada',
    currency: 'C$', currencyName: 'Canadian Dollar',
    fiscalStart: '01-01', fiscalLabel: '1 January – 31 December',
    tax: { name: 'GST/HST', rate: 5, fields: ['Business Number', 'GST/HST No.'], gstGroups: true },
    accounting: 'Double-entry (ASPE / IFRS)',
    groups: ['GST/HST Input', 'GST/HST Output', 'PST Payable', 'CPP', 'EI'],
    ledgers: ['GST/HST Input', 'GST/HST Output'],
    notation: 'International numbering',
  },
  DE: {
    name: 'Germany',
    currency: '€', currencyName: 'Euro',
    fiscalStart: '01-01', fiscalLabel: '1 January – 31 December',
    tax: { name: 'VAT (USt)', rate: 19, fields: ['USt-IdNr.', 'Steuernummer'], gstGroups: true },
    accounting: 'Double-entry (HGB / IFRS)',
    groups: ['Vorsteuer (Input VAT)', 'Umsatzsteuer (Output VAT)', 'Lohnsteuer', 'Körperschaftsteuer'],
    ledgers: ['Input VAT', 'Output VAT'],
    notation: 'European numbering (de-DE)',
  },
  FR: {
    name: 'France',
    currency: '€', currencyName: 'Euro',
    fiscalStart: '01-01', fiscalLabel: '1 January – 31 December',
    tax: { name: 'TVA', rate: 20, fields: ['N° TVA Intracommunautaire', 'SIRET'], gstGroups: true },
    accounting: 'Double-entry (PCG / IFRS)',
    groups: ['TVA Déductible', 'TVA Collectée', 'Charges Sociales', 'Impôt sur les Sociétés'],
    ledgers: ['TVA Déductible', 'TVA Collectée'],
    notation: 'European numbering (fr-FR)',
  },
  SG: {
    name: 'Singapore',
    currency: 'S$', currencyName: 'Singapore Dollar',
    fiscalStart: '01-01', fiscalLabel: '1 January – 31 December',
    tax: { name: 'GST', rate: 9, fields: ['GST Registration No.', 'UEN'], gstGroups: true },
    accounting: 'Double-entry (SFRS / IFRS)',
    groups: ['GST Input', 'GST Output', 'CPF Payable', 'Corporate Tax'],
    ledgers: ['GST Input', 'GST Output', 'CPF Payable'],
    notation: 'International numbering',
  },
  ZA: {
    name: 'South Africa',
    currency: 'R', currencyName: 'South African Rand',
    fiscalStart: '03-01', fiscalLabel: '1 March – 28 February',
    tax: { name: 'VAT', rate: 15, fields: ['VAT Registration No.'], gstGroups: true },
    accounting: 'Double-entry (IFRS / GAAP)',
    groups: ['VAT Input', 'VAT Output', 'PAYE', 'UIF', 'SDL'],
    ledgers: ['VAT Input', 'VAT Output', 'PAYE'],
    notation: 'International numbering',
  },
  JP: {
    name: 'Japan',
    currency: '¥', currencyName: 'Japanese Yen',
    fiscalStart: '04-01', fiscalLabel: '1 April – 31 March',
    tax: { name: 'Consumption Tax', rate: 10, fields: ['Registration No.'], gstGroups: true },
    accounting: 'Double-entry (JGAAP / IFRS)',
    groups: ['Consumption Tax Input', 'Consumption Tax Output', 'Withholding Tax'],
    ledgers: ['Consumption Tax Input', 'Consumption Tax Output'],
    notation: 'Japanese numbering (万 / 億)',
  },
  BR: {
    name: 'Brazil',
    currency: 'R$', currencyName: 'Brazilian Real',
    fiscalStart: '01-01', fiscalLabel: '1 January – 31 December',
    tax: { name: 'ICMS/IPI/PIS/COFINS', rate: 18, fields: ['CNPJ', 'IE'], gstGroups: true },
    accounting: 'Double-entry (BR GAAP / IFRS)',
    groups: ['ICMS Input', 'ICMS Output', 'IPI', 'PIS', 'COFINS', 'FGTS', 'INSS'],
    ledgers: ['ICMS Input', 'ICMS Output'],
    notation: 'Brazilian numbering (pt-BR)',
  },
  NG: {
    name: 'Nigeria',
    currency: '₦', currencyName: 'Nigerian Naira',
    fiscalStart: '01-01', fiscalLabel: '1 January – 31 December',
    tax: { name: 'VAT', rate: 7.5, fields: ['TIN', 'VAT Registration No.'], gstGroups: true },
    accounting: 'Double-entry (IFRS / GAAP)',
    groups: ['VAT Input', 'VAT Output', 'PAYE', 'NSSF', 'NHF', 'WHT'],
    ledgers: ['VAT Input', 'VAT Output', 'PAYE'],
    notation: 'International numbering',
  },
  DEFAULT: {
    name: 'Other / International',
    currency: '$', currencyName: 'US Dollar',
    fiscalStart: '01-01', fiscalLabel: '1 January – 31 December',
    tax: { name: 'VAT / Sales Tax', rate: 0, fields: ['Tax Registration No.'], gstGroups: true },
    accounting: 'Double-entry (IFRS)',
    groups: ['Tax Input', 'Tax Output', 'Withholding Tax'],
    ledgers: ['Tax Input', 'Tax Output'],
    notation: 'International numbering',
  },
};

/**
 * Country-specific logging & compliance rules.
 * Defines which statutory events must be logged, retention periods,
 * filing cadence, and the regulatory body for each jurisdiction.
 */
const COUNTRY_RULES = {
  IN: {
    regulator: 'GSTN / Income Tax Department / MCA',
    retentionYears: 8,
    cadence: 'monthly',
    filings: [
      { name: 'GSTR-1', cadence: 'monthly', due: '11th of next month' },
      { name: 'GSTR-3B', cadence: 'monthly', due: '20th of next month' },
      { name: 'TDS Return', cadence: 'quarterly', due: '31st of following month' },
      { name: 'Income Tax Return', cadence: 'yearly', due: '31 Oct (AY)' },
    ],
    logEvents: ['gst_invoice', 'gst_credit', 'tds_deduction', 'payroll', 'voucher_post', 'balance_change'],
    notes: 'Maintain GST audit trail and input tax credit reconciliation. Books retained 8 years under Companies Act.',
  },
  US: {
    regulator: 'IRS / State Revenue Departments',
    retentionYears: 7,
    cadence: 'quarterly',
    filings: [
      { name: 'Sales Tax Return', cadence: 'monthly/quarterly', due: 'Varies by state' },
      { name: 'Form 941 (Payroll)', cadence: 'quarterly', due: 'Last day of month after quarter' },
      { name: 'Form 1120 / Schedule C', cadence: 'yearly', due: '15 Apr' },
    ],
    logEvents: ['sales_tax', 'payroll', 'voucher_post', 'balance_change'],
    notes: 'Retain records 7 years per IRS. Sales tax nexus rules vary by state.',
  },
  GB: {
    regulator: 'HMRC',
    retentionYears: 6,
    cadence: 'quarterly',
    filings: [
      { name: 'VAT Return (MTD)', cadence: 'quarterly', due: '7 days after quarter end' },
      { name: 'PAYE / NI', cadence: 'monthly', due: '22nd of month' },
      { name: 'Corporation Tax', cadence: 'yearly', due: '9 months after year end' },
    ],
    logEvents: ['vat_invoice', 'vat_reclaim', 'paye', 'voucher_post', 'balance_change'],
    notes: 'HMRC requires digital VAT records (Making Tax Digital). Retain 6 years.',
  },
  AE: {
    regulator: 'FTA (Federal Tax Authority)',
    retentionYears: 5,
    cadence: 'quarterly',
    filings: [
      { name: 'VAT Return', cadence: 'quarterly', due: '28th of month after quarter' },
      { name: 'Corporate Tax Return', cadence: 'yearly', due: '9 months after year end' },
    ],
    logEvents: ['vat_invoice', 'vat_reclaim', 'voucher_post', 'balance_change'],
    notes: 'UAE VAT records retained 5 years. Free-zone businesses may have special rules.',
  },
  SA: {
    regulator: 'ZATCA (Zakat, Tax and Customs Authority)',
    retentionYears: 5,
    cadence: 'monthly',
    filings: [
      { name: 'VAT Return', cadence: 'monthly', due: 'End of following month' },
      { name: 'Zakat / Corporate Tax', cadence: 'yearly', due: 'By 31 December' },
    ],
    logEvents: ['vat_invoice', 'vat_reclaim', 'zakat', 'voucher_post', 'balance_change'],
    notes: 'ZATCA e-invoicing (Fatoora) requires QR codes and XML invoices.',
  },
  AU: {
    regulator: 'ATO (Australian Taxation Office)',
    retentionYears: 5,
    cadence: 'quarterly',
    filings: [
      { name: 'BAS (GST)', cadence: 'quarterly', due: '28 Oct / 28 Feb / 28 Apr / 28 Jul' },
      { name: 'PAYG Withholding', cadence: 'monthly/quarterly', due: '21st of month' },
      { name: 'Tax Return', cadence: 'yearly', due: '31 Oct' },
    ],
    logEvents: ['gst_invoice', 'gst_credit', 'payg', 'superannuation', 'voucher_post', 'balance_change'],
    notes: 'ATO requires 5-year record retention; Single Touch Payroll (STP) for wages.',
  },
  CA: {
    regulator: 'CRA (Canada Revenue Agency)',
    retentionYears: 6,
    cadence: 'quarterly',
    filings: [
      { name: 'GST/HST Return', cadence: 'quarterly/monthly', due: 'Varies by registrant' },
      { name: 'CPP / EI Remittance', cadence: 'monthly', due: '15th of following month' },
      { name: 'T2 / T1 Tax Return', cadence: 'yearly', due: '6 months after year end' },
    ],
    logEvents: ['gst_invoice', 'gst_credit', 'cpp_ei', 'voucher_post', 'balance_change'],
    notes: 'CRA requires 6 years of records. PST/QST varies by province.',
  },
  DE: {
    regulator: 'Bundesfinanzministerium (BMF)',
    retentionYears: 10,
    cadence: 'monthly',
    filings: [
      { name: 'USt-Voranmeldung (VAT)', cadence: 'monthly', due: '10th of following month' },
      { name: 'Lohnsteuer (Payroll)', cadence: 'monthly', due: '10th of following month' },
      { name: 'Körperschaftsteuer', cadence: 'yearly', due: '31 July' },
    ],
    logEvents: ['vat_invoice', 'vat_reclaim', 'lohnsteuer', 'voucher_post', 'balance_change'],
    notes: 'German law requires 10-year retention (§147 AO). GoBD-compliant digital records.',
  },
  FR: {
    regulator: 'DGFiP (Direction Générale des Finances Publiques)',
    retentionYears: 10,
    cadence: 'monthly',
    filings: [
      { name: 'Déclaration TVA', cadence: 'monthly', due: 'By 19-24 of following month' },
      { name: 'DSN (Payroll)', cadence: 'monthly', due: 'By 5th of month' },
      { name: 'Impôt sur les sociétés', cadence: 'yearly', due: '3 months after year end' },
    ],
    logEvents: ['tva_invoice', 'tva_reclaim', 'dsn_payroll', 'voucher_post', 'balance_change'],
    notes: 'French law requires 10-year retention. Electronic invoicing mandates phased in.',
  },
  SG: {
    regulator: 'IRAS (Inland Revenue Authority of Singapore)',
    retentionYears: 5,
    cadence: 'quarterly',
    filings: [
      { name: 'GST Return', cadence: 'quarterly', due: '1 month after quarter' },
      { name: 'CPF Contributions', cadence: 'monthly', due: '14th of following month' },
      { name: 'Corporate Income Tax', cadence: 'yearly', due: '30 Nov (YA)' },
    ],
    logEvents: ['gst_invoice', 'gst_credit', 'cpf', 'voucher_post', 'balance_change'],
    notes: 'IRAS requires 5-year retention. GST registered businesses need proper tax invoices.',
  },
  ZA: {
    regulator: 'SARS (South African Revenue Service)',
    retentionYears: 5,
    cadence: 'monthly',
    filings: [
      { name: 'VAT 201 Return', cadence: 'monthly', due: 'End of following month' },
      { name: 'EMP201 (PAYE)', cadence: 'monthly', due: '7th of following month' },
      { name: 'Corporate Tax', cadence: 'yearly', due: 'Within 12 months of year end' },
    ],
    logEvents: ['vat_invoice', 'vat_reclaim', 'paye', 'uif', 'voucher_post', 'balance_change'],
    notes: 'SARS requires 5-year retention. VAT vendors must issue tax invoices.',
  },
  JP: {
    regulator: 'NTA (National Tax Agency)',
    retentionYears: 7,
    cadence: 'yearly',
    filings: [
      { name: 'Consumption Tax Return', cadence: 'yearly', due: 'End of following March' },
      { name: 'Withholding Tax', cadence: 'monthly', due: '10th of following month' },
      { name: 'Corporate Tax', cadence: 'yearly', due: '2 months after year end' },
    ],
    logEvents: ['consumption_tax', 'withholding_tax', 'voucher_post', 'balance_change'],
    notes: 'Japan requires 7-year retention. Qualified invoice system for consumption tax credits.',
  },
  BR: {
    regulator: 'Receita Federal do Brasil',
    retentionYears: 5,
    cadence: 'monthly',
    filings: [
      { name: 'SPED Fiscal / EFD', cadence: 'monthly', due: 'Varies by state' },
      { name: 'DAS (Simples Nacional)', cadence: 'monthly', due: '20th of following month' },
      { name: 'IRPJ / CSLL', cadence: 'yearly', due: '31 March' },
    ],
    logEvents: ['icms_invoice', 'ipi_invoice', 'pis_cofins', 'fgts_inss', 'voucher_post', 'balance_change'],
    notes: 'Brazil requires digital SPED books and 5-year retention. Complex state-level ICMS rules.',
  },
  NG: {
    regulator: 'FIRS (Federal Inland Revenue Service)',
    retentionYears: 6,
    cadence: 'monthly',
    filings: [
      { name: 'VAT Return', cadence: 'monthly', due: '21st of following month' },
      { name: 'PAYE / WHT', cadence: 'monthly', due: '10th of following month' },
      { name: 'Company Income Tax', cadence: 'yearly', due: 'Within 6 months of year end' },
    ],
    logEvents: ['vat_invoice', 'vat_reclaim', 'paye', 'wht', 'voucher_post', 'balance_change'],
    notes: 'Nigeria VAT at 7.5%. FIRS requires 6-year retention.',
  },
  DEFAULT: {
    regulator: 'Local Tax Authority',
    retentionYears: 7,
    cadence: 'yearly',
    filings: [{ name: 'Annual Tax Return', cadence: 'yearly', due: 'Per local law' }],
    logEvents: ['tax_invoice', 'voucher_post', 'balance_change'],
    notes: 'Retain accounting records per local jurisdiction.',
  },
};

// ---- Local experience layer ----
// Small, dense data used to personalise formatting, greetings, holiday
// reminders and month-end checklists for the country a user selects.
const L = (locale, currencyCode, dateFmt, weekend, greeting, invoiceLabel, holidays, closeTips) =>
  ({ locale, currencyCode, dateFmt, weekend, greeting, invoiceLabel, holidays, closeTips });

const LOCALIZE = {
  IN: L('en-IN','INR','DD/MM/YYYY',[0],'Namaste','Tax Invoice',
    [['Republic Day','01-26'],['Independence Day','08-15'],['Diwali','10-20']],
    ['Reconcile GSTR-1 with GSTR-3B before closing','Verify TDS deposits and input tax credit carried forward']),
  US: L('en-US','USD','MM/DD/YYYY',[0,6],'Hello','Invoice',
    [['Independence Day','07-04'],['Thanksgiving','11-27'],['Christmas','12-25']],
    ['Reconcile sales tax by state','Confirm payroll tax deposits (Form 941)']),
  GB: L('en-GB','GBP','DD/MM/YYYY',[0,6],'Hello','VAT Invoice',
    [['New Year','01-01'],['Bank Holiday','05-04'],['Christmas','12-25']],
    ['Submit VAT return under Making Tax Digital','Reconcile PAYE and NI payments']),
  AE: L('ar-AE','AED','DD/MM/YYYY',[5,6],'مرحباً','VAT Invoice',
    [['National Day','12-02'],['New Year','01-01']],
    ['Reconcile VAT return with FTA portal','Confirm Corporate Tax provision']),
  SA: L('ar-SA','SAR','DD/MM/YYYY',[5,6],'مرحباً','VAT Invoice',
    [['Founding Day','02-22'],['National Day','09-23']],
    ['Validate Fatoora e-invoice QR codes','Review Zakat provision']),
  AU: L('en-AU','AUD','DD/MM/YYYY',[0,6],'G\'day','Tax Invoice',
    [['Australia Day','01-26'],['ANZAC Day','04-25'],['Christmas','12-25']],
    ['Reconcile GST with BAS','Check PAYG withholding and superannuation']),
  CA: L('en-CA','CAD','YYYY-MM-DD',[0,6],'Hello','Invoice',
    [['Canada Day','07-01'],['Christmas','12-25']],
    ['Reconcile GST/HST and PST separately','Verify CPP and EI remittances']),
  DE: L('de-DE','EUR','DD.MM.YYYY',[0,6],'Hallo','Rechnung',
    [['New Year','01-01'],['German Unity Day','10-03'],['Christmas','12-25']],
    ['Reconcile Vorsteuer / Umsatzsteuer','Check Lohnsteuer payments']),
  FR: L('fr-FR','EUR','DD/MM/YYYY',[0,6],'Bonjour','Facture',
    [['Bastille Day','07-14'],['Christmas','12-25']],
    ['Reconcile TVA deductible / collectée','Verify social charges provision']),
  SG: L('en-SG','SGD','DD/MM/YYYY',[0,6],'Hello','Tax Invoice',
    [['National Day','08-09'],['Chinese New Year','02-10']],
    ['Submit GST return to IRAS','Check CPF contributions']),
  ZA: L('en-ZA','ZAR','YYYY/MM/DD',[0,6],'Hello','Tax Invoice',
    [['Freedom Day','04-27'],['Christmas','12-25']],
    ['Reconcile VAT 201 return','Verify PAYE and UIF payments']),
  JP: L('ja-JP','JPY','YYYY/MM/DD',[0,6],'こんにちは','請求書',
    [['New Year','01-01'],['Golden Week','04-29']],
    ['Reconcile consumption tax (消費税)','Review withholding tax records']),
  BR: L('pt-BR','BRL','DD/MM/YYYY',[0,6],'Olá','Nota Fiscal',
    [['Independence Day','09-07'],['Christmas','12-25']],
    ['Reconcile ICMS / PIS / COFINS','Check FGTS and INSS payments']),
  NG: L('en-NG','NGN','DD/MM/YYYY',[0,6],'Hello','Invoice',
    [['Independence Day','10-01'],['Christmas','12-25']],
    ['Reconcile VAT and WHT remittances','Verify PAYE and pension deductions']),
  DEFAULT: L('en-US','USD','YYYY-MM-DD',[0,6],'Welcome','Invoice',
    [['New Year','01-01']],
    ['Review outstanding receivables','Confirm all vouchers posted and balanced']),
};

function getLocalization(code) {
  return LOCALIZE[code] || LOCALIZE.DEFAULT;
}

function getPreset(code) {
  return COUNTRIES[code] || COUNTRIES.DEFAULT;
}

function getRules(code) {
  return COUNTRY_RULES[code] || COUNTRY_RULES.DEFAULT;
}

function listCountries() {
  return Object.entries(COUNTRIES).map(([code, p]) => ({
    code, name: p.name, currency: p.currency, fiscalLabel: p.fiscalLabel,
    taxName: p.tax.name, taxRate: p.tax.rate, accounting: p.accounting,
    regulator: getRules(code).regulator,
    retentionYears: getRules(code).retentionYears,
  }));
}

module.exports = { COUNTRIES, COUNTRY_RULES, LOCALIZE, getPreset, getRules, getLocalization, listCountries };
