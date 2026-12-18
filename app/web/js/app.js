/* ==========================================================================
   NexHigh Accounts — SPA Application (v3.0)
   Encrypted, password-protected, AI-ready
   ========================================================================== */

const API = '/api';
let state = {
  token: sessionStorage.getItem('nh_token') || null,
  googleToken: sessionStorage.getItem('nh_google_token') || null,
  companyId: null,
  user: sessionStorage.getItem('nh_user') || '',
  userRole: sessionStorage.getItem('nh_role') || 'user',
  companies: [],
  countries: null,
  countryDetails: null,
  features: {},
  route: null,
  openTabs: ['dashboard'],
  entries: [],
  voucherTypes: [],
  ledgers: [],
  parties: [],
  groups: [],
  stockItems: [],
  units: [],
  godowns: [],
  stockGroups: [],
  costCenters: [],
  aiConfig: {},
  aiMessages: [],
  personalization: null,
};

// ---------- DOM helpers ----------
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => Array.from(root.querySelectorAll(s));
const el = (tag, cls, html) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html !== undefined) e.innerHTML = html;
  return e;
};
const esc = (t) => String(t == null ? '' : t)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const money = (v) => {
  const n = Math.round((parseFloat(v) || 0) * 100) / 100;
  const p = (typeof state !== 'undefined' && state.personalization) || null;
  if (p && p.country === 'IN') {
    const neg = n < 0, abs = Math.abs(n), [int, dec] = abs.toFixed(2).split('.');
    let out = int.length > 3 ? int.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + int.slice(-3) : int;
    return (neg ? '-' : '') + out + '.' + dec;
  }
  return n.toLocaleString(p?.locale || undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};
const moneyPlain = (v) => Math.round((parseFloat(v) || 0) * 100) / 100;
// Escape for a JS string literal embedded in a double-quoted HTML attribute.
const escJs = (t) => String(t == null ? '' : t)
  .replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '&quot;')
  .replace(/</g, '&lt;').replace(/>/g, '&gt;');
const fmtDate = (d) => {
  if (!d) return '';
  // Date-only strings (YYYY-MM-DD) need T00:00:00 to avoid UTC parsing shift;
  // timestamps (YYYY-MM-DD HH:MM:SS) parse natively — handle both.
  const str = String(d).trim().replace(' ', 'T');
  const dd = /^\d{4}-\d{2}-\d{2}$/.test(str) ? new Date(str + 'T00:00:00') : new Date(str);
  if (isNaN(dd.getTime())) return '';
  return dd.toLocaleDateString((typeof state !== 'undefined' && state.personalization?.locale) || undefined, { day: '2-digit', month: 'short', year: 'numeric' });
};

// ---------- API client ----------
async function api(method, path, body, opts = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (state.token) headers['Authorization'] = state.token;
  if (state.googleToken) headers['X-Google-Token'] = state.googleToken;
  if (state.companyId) headers['X-Company-Id'] = state.companyId;
  let url = path;
  const qs = [];
  if (opts.query) {
    for (const [k, v] of Object.entries(opts.query)) {
      if (v !== undefined && v !== null && v !== '') qs.push(`${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
    }
  }
  if (qs.length) url += '?' + qs.join('&');

  const res = await fetch(API + url, {
    method,
    headers: {
      ...headers,
      'X-CSRF-Token': sessionStorage.getItem('nh_csrf') || '',
    },
    body: body ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch (e) { data = text; }
  if (!res.ok) {
    if (res.status === 429 || (res.status === 403 && data && data.code === 'CSRF_FAILED')) {
      try { window.nhFirebaseLog?.('security_block', { status: res.status, code: data?.code || '', path: String(path).split('?')[0].slice(0, 60) }); } catch (_) {}
    }
    if (res.status === 401 && data && data.code === 'GOOGLE_REQUIRED') {
      sessionStorage.removeItem('nh_token'); sessionStorage.removeItem('nh_google_token');
      window.location.replace('/'); return new Promise(() => {});
    }
    if (res.status === 401) { sessionStorage.removeItem('nh_token'); window.location.href = '/'; return new Promise(() => {}); }
    if (res.status === 429) { toast('Too many unlock attempts. Please try again shortly.', 'error'); throw new Error('Rate limited'); }
    const err = data && data.error ? data.error : (text || `HTTP ${res.status}`);
    throw new Error(err);
  }
  return data;
}

function toast(msg, type = 'info') {
  const container = $('#toast');
  const item = el('div', `toast-item ${type || ''}`, esc(msg));
  container.appendChild(item);
  setTimeout(() => { item.style.opacity = 0; setTimeout(() => item.remove(), 300); }, 3500);
}

// ---------- App ----------
function renderRequiredPasswordChange() {
  document.body.innerHTML = `
    <main class="card" style="max-width:520px;margin:10vh auto;padding:0" aria-labelledby="required-pw-title">
      <div class="card-header"><div class="card-title" id="required-pw-title">Change your password</div></div>
      <div class="card-body">
        <p class="hint">An administrator requires a new password before you can continue. Use 10+ characters with upper/lower/digit/symbol, or 14+ characters; avoid common passwords.</p>
        <form id="requiredPasswordForm" style="display:grid;gap:12px;margin-top:16px">
          <div class="form-group"><label class="form-label">Current password</label><input class="form-control" id="required-current" type="password" autocomplete="current-password" required></div>
          <div class="form-group"><label class="form-label">New password</label><input class="form-control" id="required-new" type="password" autocomplete="new-password" required></div>
          <div class="form-group"><label class="form-label">Confirm new password</label><input class="form-control" id="required-confirm" type="password" autocomplete="new-password" required></div>
          <div class="error" id="required-pw-error" style="display:none"></div>
          <button class="btn btn-primary" type="submit">Save new password</button>
        </form>
      </div>
    </main>`;
  const form = document.getElementById('requiredPasswordForm');
  const errorBox = document.getElementById('required-pw-error');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errorBox.style.display = 'none'; errorBox.textContent = '';
    const current = document.getElementById('required-current').value;
    const newPw = document.getElementById('required-new').value;
    const confirm = document.getElementById('required-confirm').value;
    const showError = (msg) => { errorBox.textContent = msg; errorBox.style.display = 'block'; };
    if (!current || !newPw) return showError('Enter current password and a new password');
    if (newPw !== confirm) return showError('New passwords do not match');
    if (current === newPw) return showError('New password must differ from current password');
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true; button.textContent = 'Saving…';
    try {
      await api('POST', '/auth/change-password', { current_password: current, new_password: newPw });
      window.location.replace('/app');
    } catch (err) {
      showError(err.message || 'Password change failed');
      button.disabled = false; button.textContent = 'Save new password';
    }
  });
  document.getElementById('required-current').focus();
}

// One source of truth for page titles, descriptions and permission modules.
// This removes duplicate title maps and makes every tab/status label readable.
const PAGE_META = {
  dashboard: { t: 'Dashboard', s: 'Your books at a glance', m: null },
  companies: { t: 'Companies', s: 'Manage your companies and books', m: null },
  masters: { t: 'Masters', s: 'Set up your accounting structure', m: 'masters' },
  groups: { t: 'Account Groups', s: 'Organise your chart of accounts', m: 'masters' },
  ledgers: { t: 'Ledgers', s: 'All accounts and their balances', m: 'masters' },
  parties: { t: 'Customers & Suppliers', s: 'Party profiles, balances and credit controls', m: 'masters' },
  vouchertypes: { t: 'Voucher Types', s: 'Define how transactions are recorded', m: 'masters' },
  'voucher-entry': { t: 'Create Voucher', s: 'Record a balanced double-entry transaction', m: 'vouchers' },
  'voucher-list': { t: 'Voucher Register', s: 'All recorded transactions', m: 'vouchers' },
  'sales-orders': { t: 'Wholesale Orders', s: 'Quotes, reservations, fulfilment, invoices and returns', m: 'vouchers' },
  'stock-items': { t: 'Stock Items', s: 'Your inventory catalogue', m: 'inventory' },
  'stock-batches': { t: 'Batches', s: 'Batch-wise inventory by godown, rate and expiry', m: 'inventory' },
  'stock-units': { t: 'Units of Measure', s: 'Units used by your inventory', m: 'inventory' },
  'stock-godowns': { t: 'Godowns', s: 'Storage locations', m: 'inventory' },
  'stock-groups': { t: 'Stock Groups', s: 'Inventory classification', m: 'inventory' },
  'cost-centers': { t: 'Cost Centers', s: 'Track costs by department', m: 'costing' },
  'cost-categories': { t: 'Cost Categories', s: 'Classify your costs', m: 'costing' },
  'trial-balance': { t: 'Trial Balance', s: 'Debits and credits as of a date', m: 'reports' },
  'profit-loss': { t: 'Profit & Loss', s: 'Income and expenses for the period', m: 'reports' },
  'balance-sheet': { t: 'Balance Sheet', s: 'Financial position as of a date', m: 'reports' },
  'day-book': { t: 'Day Book', s: 'Chronological transaction list', m: 'reports' },
  'ledger-report': { t: 'Ledger', s: 'Transaction history for an account', m: 'reports' },
  'group-summary': { t: 'Group Summary', s: 'Balances by account group', m: 'reports' },
  'stock-summary': { t: 'Stock Summary', s: 'Closing stock valuation', m: 'reports' },
  'wholesale-intelligence': { t: 'Wholesale Reports', s: 'Sales, stock availability, dispatch and warehouse activity', m: 'reports' },
  operations: { t: 'Operations Board', s: 'Live orders, stock risk, receivables and today’s posting load', m: 'reports' },
  'cash-flow': { t: 'Cash Flow Statement', s: 'Where cash came from and where it went', m: 'reports' },
  'tax-summary': { t: 'Tax Summary', s: 'Output tax, input tax and net payable', m: 'reports' },
  compare: { t: 'Compare Periods', s: 'This period vs the previous one, with percentage changes', m: 'reports' },
  ratios: { t: 'Ratio Analysis', s: 'Liquidity, leverage and profitability ratios', m: null },
  ageing: { t: 'Ageing Analysis', s: 'Who owes what and for how long', m: null },
  gstr1: { t: 'GSTR-1', s: 'Outward supplies summary', m: null },
  gstr3b: { t: 'GSTR-3B', s: 'GST tax payment summary', m: null },
  'tds-summary': { t: 'TDS Summary', s: 'Tax deducted at source', m: null },
  'tcs-summary': { t: 'TCS Summary', s: 'Tax collected at source', m: null },
  budgets: { t: 'Budgets', s: 'Track planned vs actual spending', m: 'reports' },
  currencies: { t: 'Multi-Currency', s: 'Manage exchange rates', m: 'reports' },
  'bank-recon': { t: 'Bank Reconciliation', s: 'Match bank statement lines with vouchers', m: 'reports' },
  receivables: { t: 'Outstanding Money', s: 'Receivables and payables ageing', m: 'reports' },
  'day-end': { t: 'Day-End Summary', s: 'Today’s posting summary', m: 'reports' },
  'pro-features': { t: 'More Tools', s: 'Power tools that most accounting apps skip', m: 'tools' },
  audit: { t: 'Audit Trail', s: 'Complete change history of every action', m: 'tools' },
  health: { t: 'Book Health', s: 'Ratios and a health score for your books', m: 'tools' },
  system: { t: 'Backup & Recovery', s: 'Save, restore, trash and factory reset', m: 'tools' },
  utilities: { t: 'Utilities', s: 'Calculators, converters and data checks', m: 'tools' },
  worksheets: { t: 'Worksheets', s: 'Excel-like accounting sheets with formulas', m: 'tools' },
  compliance: { t: 'Compliance', s: 'Country-wise statutory log and filing calendar', m: 'tools' },
  favourites: { t: 'Favourite Ledgers', s: 'Your pinned ledgers for instant access', m: null },
  personalized: { t: 'Preferences', s: 'Your country, close checklist and smart alerts', m: null },
  assets: { t: 'Fixed Assets', s: 'Capital assets, depreciation and written-down value', m: 'tools' },
  payroll: { t: 'Payroll', s: 'Employees, salary runs, payslips and statutory dues', m: 'tools' },
  loans: { t: 'Loans & EMI', s: 'Loan accounts, EMI schedules and repayment posting', m: 'tools' },
  cheques: { t: 'Cheque Register', s: 'Post-dated and issued cheques with clearance tracking', m: 'tools' },
  'party-statement': { t: 'Party Statement', s: 'Printable statement of account for any ledger', m: 'tools' },
  'voucher-import': { t: 'Import Vouchers', s: 'Bring vouchers in from a CSV file', m: 'tools' },
  'stock-transfer': { t: 'Stock Transfer', s: 'Move stock between godowns with paired movements', m: 'tools' },
  fiscal: { t: 'Year-End Carry Forward', s: 'Open the next financial year with carried-forward balances', m: 'tools' },
  bom: { t: 'Bill of Materials', s: 'Products, components and quantities', m: null },
  'production-orders': { t: 'Production Orders', s: 'Plan, schedule and track production runs', m: null },
  'work-orders': { t: 'Work Orders', s: 'Operation-level tracking with time and cost', m: null },
  'job-work': { t: 'Job Work', s: 'External processing and subcontractor management', m: null },
  'production-cost': { t: 'Production Cost', s: 'Cost analysis for production runs', m: null },
  users: { t: 'Users', s: 'Manage who can access these books', m: 'admin' },
  'master-password': { t: 'Master Password', s: 'Database encryption key', m: 'admin' },
  'data-sources': { t: 'Cloud Data Sources', s: 'Link this project to a cloud database', m: 'integrations' },
  'security-alerts': { t: 'Security Alerts', s: 'Failed access attempts and security events', m: 'admin' },
};

const app = {
  async init() {
    // Enforce login: if no valid token, redirect to login page
    if (!state.token || !state.googleToken) {
      window.location.replace('/');
      return;
    }

    // Refresh identity + current role from the server session (never trust stale client state).
    let mustChangePassword = false;
    try {
      const res = await fetch(`${API}/auth/session`, { headers: { Authorization: state.token, 'X-Google-Token': state.googleToken || '' } });
      const d = await res.json().catch(() => ({}));
      if (d && d.authenticated) {
        if (d.user) { state.user = d.user; sessionStorage.setItem('nh_user', d.user); }
        if (d.role) { state.userRole = d.role; sessionStorage.setItem('nh_role', d.role); }
        if (d.companyId) {
          state.companyId = Number(d.companyId);
          sessionStorage.setItem('nh_company', String(state.companyId));
        }
        mustChangePassword = !!d.must_change_password;
      }
    } catch (_) {}
    if (mustChangePassword) { renderRequiredPasswordChange(); return; }

    // CSRF token is bound to the verified Google session; use the one issued at sign-in.
    // (The public csrf-token endpoint remains for compatibility only.)

    // If no token, server redirects to login. If token, we're in app.html already.
    const sel = $('#companyPicker');
    sel.addEventListener('change', (e) => {
      const id = parseInt(e.target.value, 10);
      if (id) this.selectCompany(id);
    });
    // Theme — dark is the default; saved / server preference can opt into light
    let theme = localStorage.getItem('nh_theme') || 'dark';
    try { const p = await api('GET', '/prefs'); if (p.theme === 'dark' || p.theme === 'light') { theme = p.theme; localStorage.setItem('nh_theme', theme); } } catch (_) {}
    this.applyTheme(theme);

    $('#btnNewCompany').addEventListener('click', () => this.createCompany());
    $('#btnRefresh').addEventListener('click', () => this.render(state.route || 'dashboard'));

    // Command palette input
    $('#cmdInput').addEventListener('input', (e) => this.renderPalette(e.target.value));
    $('#cmdInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { const first = $('#cmdResults .cmd-item'); if (first) first.click(); } });

    // Close menus on outside click
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.menu') && !e.target.closest('.dropdown')) {
        $$('.dropdown').forEach(d => d.style.display = 'none');
      }
    });

    // Status bar clock
    const tick = () => { const e = $('#stTime'); if (e) e.textContent = new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }); };
    tick(); setInterval(tick, 30000);

    // Admin menu visibility based on user role
    this.updateAdminMenu();
    const uname = sessionStorage.getItem('nh_user') || state.user || 'user';
    $('#userChip').textContent = uname.slice(0, 2).toUpperCase();
    $('#userChip').title = `Signed in as ${uname}`;

    // Re-render whenever the hash (route) changes
    window.addEventListener('hashchange', () => {
      const route = location.hash.replace(/^#/, '') || 'dashboard';
      this.render(route);
    });

    // Global keyboard shortcuts (customizable via Ctrl+K)
    document.addEventListener('keydown', (e) => this.handleKey(e));
    this.loadShortcuts();
    this.renderShortcutBar();

    // AI
    $('#aiInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') this.sendAIMessage(); });

    // Password change form
    $('#pwForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const current = $('#pw-current').value;
      const newPw = $('#pw-new').value;
      if (!current || !newPw) return toast('Enter current password and a new password', 'error');
      try {
        await api('POST', '/auth/change-password', { current_password: current, new_password: newPw });
        toast('Password updated — you are all set now', 'success');
        $('#pw-current').value = ''; $('#pw-new').value = '';
      } catch (err) { toast(err.message, 'error'); }
    });

    // Load shared state in parallel, then render once everything is in sync
    await Promise.all([
      this.loadCompanies(),
      this.loadFeatures(),
      this.loadAIConfig(),
    ]);
    this.renderCompanyPicker();
    if (state.companyId && state.companies.some(c => Number(c.id) === Number(state.companyId))) await this.loadPersonalization();
    this.updateAIAvailability();

    // Admin red-flag indicator + notifications
    if (state.userRole === 'admin') this.updateAlertBadge();
    this.loadNotifications();

    const hash = location.hash.replace(/^#/, '') || 'dashboard';
    this.goto(hash);
  },

  updateAdminMenu() {
    const isAdmin = state.userRole === 'admin';
    const adminTree = $('#adminTree');
    if (adminTree) adminTree.style.display = isAdmin ? 'block' : 'none';
  },

  async loadCompanies() {
    state.companies = await api('GET', '/companies');
  },
  renderCompanyPicker() {
    const wrap = $('#companyPickerWrap');
    const sel = $('#companyPicker');
    sel.innerHTML = '<option value="">-- Select Company --</option>';
    for (const c of state.companies) {
      const o = el('option', '', c.name);
      o.value = c.id;
      sel.appendChild(o);
    }
    if (state.companyId) sel.value = state.companyId;
    wrap.style.display = state.companies.length ? 'flex' : 'none';
  },

  async selectCompany(id) {
    const c = state.companies.find(x => x.id === id);
    if (!c) return;
    await api('POST', '/auth/select-company', { company_id: id });
    state.companyId = id;
    sessionStorage.setItem('nh_company', String(id));
    sessionStorage.setItem('nh_companies', JSON.stringify(state.companies));
    $('#companyPicker').value = id;
    document.title = `NexHigh Accounts — ${c.name}`;
    await this.loadPersonalization();
    $('#dateChip').textContent = new Date().toLocaleDateString(state.personalization?.locale || undefined, { day: '2-digit', month: 'short', year: 'numeric' });
    this.updateStatus();
    await this.render(state.route || 'dashboard');
  },

  async loadPersonalization() {
    state.personalization = null;
    try { state.personalization = await api('GET', '/personalize'); } catch (_) {}
  },

  // Country-aware number formatting (Indian lakh/crore grouping when relevant)
  moneyLocal(v) {
    const p = state.personalization;
    const n = moneyPlain(v);
    if (!p || p.country !== 'IN') return n.toLocaleString(p?.locale || undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const neg = n < 0, abs = Math.abs(n);
    const [int, dec] = abs.toFixed(2).split('.');
    let out = '';
    if (int.length > 3) {
      const last3 = int.slice(-3), rest = int.slice(0, -3);
      out = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + last3;
    } else out = int;
    return (neg ? '-' : '') + out + '.' + dec;
  },

  async loadFeatures() {
    state.features = await api('GET', '/settings/features');
  },
  renderFeaturePanel() {
    const container = $('#featureList');
    const order = ['multi_company', 'gst_taxation', 'inventory_management', 'cost_centers', 'budgeting',
                   'multi_currency', 'bank_reconciliation', 'payroll', 'audit_trail', 'ai_assistant'];
    const labels = {
      multi_company: 'Multi-Company',
      gst_taxation: 'GST / Taxation',
      inventory_management: 'Inventory Management',
      cost_centers: 'Cost Centers',
      budgeting: 'Budgeting',
      multi_currency: 'Multi-Currency',
      bank_reconciliation: 'Bank Reconciliation',
      payroll: 'Payroll',
      audit_trail: 'Audit Trail',
      ai_assistant: 'AI Assistant',
    };
    const descs = {
      multi_company: 'Manage multiple companies/books',
      gst_taxation: 'GST input/output ledgers and tax vouchers',
      inventory_management: 'Stock items, godowns, stock journal',
      cost_centers: 'Cost centers and categories',
      budgeting: 'Budget vs actual comparison',
      multi_currency: 'Foreign currency ledgers',
      bank_reconciliation: 'Bank statement matching',
      payroll: 'Employee salary processing',
      audit_trail: 'Track voucher changes',
      ai_assistant: 'AI-powered accounting help',
    };
    let html = '';
    for (const name of order) {
      const enabled = state.features[name] === true;
      html += `
        <div class="feature-item">
          <div class="feature-copy">
            <div class="name">${esc(labels[name] || name)}</div>
            <div class="desc">${esc(descs[name] || '')}</div>
          </div>
          <div class="toggle-box">
            <label class="toggle">
              <input type="checkbox" ${enabled ? 'checked' : ''} onchange="app.toggleFeature('${name}', this.checked)">
              <span class="toggle-slider"></span>
            </label>
          </div>
        </div>`;
    }
    container.innerHTML = html;
  },

  async toggleFeature(name, enabled) {
    try {
      await api('POST', '/settings/features', { flags: { [name]: enabled } });
      state.features[name] = enabled;
      if (name === 'ai_assistant') this.updateAIAvailability();
      toast(`${name.replace(/_/g, ' ')} ${enabled ? 'enabled' : 'disabled'}`, 'success');
    } catch (e) { toast(e.message, 'error'); }
  },

  toggleFeaturePanel() {
    const p = $('#featurePanel');
    const visible = p.style.display !== 'none';
    p.style.display = visible ? 'none' : 'block';
    if (!visible) this.renderFeaturePanel();
  },

  async loadAIConfig() {
    try {
      state.aiConfig = await api('GET', '/settings/ai');
    } catch (e) { state.aiConfig = {}; }
    $('#ai-provider').value = state.aiConfig.provider || 'openai';
    $('#ai-model').value = state.aiConfig.model || '';
    $('#ai-endpoint').value = state.aiConfig.endpoint || 'https://api.openai.com/v1/chat/completions';
    $('#ai-api-key').value = state.aiConfig.apiKey ? '••••••••' : '';
    this.onAIProviderChange();
    this.updateAIAvailability();
  },

  // AI is available only when the feature is on and a provider key is configured.
  aiAvailable() {
    const featureOn = state.features && state.features.ai_assistant !== false;
    const hasKey = !!(state.aiConfig && state.aiConfig.apiKey);
    return featureOn && hasKey;
  },

  updateAIAvailability() {
    const btn = $('#aiToggle');
    if (!btn) return;
    const ok = this.aiAvailable();
    btn.classList.toggle('locked', !ok);
    btn.title = ok ? 'AI Assistant' : 'AI Assistant — configure in Settings to enable';
    const dot = btn.querySelector('.ai-dot');
    const label = btn.querySelector('span:last-child');
    if (label) label.textContent = ok ? 'AI Assistant' : 'AI · Setup';
  },

  onAIProviderChange() {
    const provider = $('#ai-provider').value;
    const endpoint = $('#ai-endpoint');
    const model = $('#ai-model');
    const apiKey = $('#ai-api-key');
    const presets = {
      openai: { endpoint: 'https://api.openai.com/v1/chat/completions', model: 'gpt-3.5-turbo' },
      anthropic: { endpoint: 'https://api.anthropic.com/v1/messages', model: 'claude-3-haiku-20240307' },
      google: { endpoint: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-pro:generateContent', model: 'gemini-pro' },
      openrouter: { endpoint: 'https://openrouter.ai/api/v1/chat/completions', model: 'openrouter/auto' },
      custom: { endpoint: '', model: '' }
    };
    const p = presets[provider] || presets.custom;
    if (provider !== 'custom') { endpoint.value = p.endpoint; model.value = p.model; }
    apiKey.placeholder = 'Your provider API key';
    apiKey.disabled = false;
  },

  async saveAIConfig() {
    try {
      await api('POST', '/settings/ai', {
        provider: $('#ai-provider').value,
        endpoint: $('#ai-endpoint').value,
        model: $('#ai-model').value,
        apiKey: $('#ai-api-key').value.includes('•') ? '' : $('#ai-api-key').value,
      });
      toast('AI settings saved', 'success');
      await this.loadAIConfig();
    } catch (e) { toast(e.message, 'error'); }
  },

  async toggleAI() {
    const p = $('#aiPanel');
    // Gate: AI disabled until the user configures their own API key
    if (!p.classList.contains('open') && !this.aiAvailable()) {
      toast('Add your AI API key in Settings to enable the assistant.', 'error');
      this.toggleFeaturePanel();
      return;
    }
    const open = p.classList.toggle('open');
    const btn = $('#aiToggle');
    if (btn) btn.classList.toggle('open', open);
    if (open) {
      $('#aiInput').focus();
    }
  },
  async sendAIMessage() {
    const input = $('#aiInput');
    const text = input.value.trim();
    if (!text) return;
    if (!this.aiAvailable()) return toast('Configure AI in Settings first', 'error');
    const btn = document.querySelector('.ai-compose button'); if (btn) { btn.disabled = true; btn.textContent = 'Sending...'; }
    this.addAIMessage(text, 'user');
    input.value = '';
    try {
      const data = await api('POST', '/ai/chat', { message: text });
      this.addAIMessage(data.reply, 'bot');
    } catch (e) {
      this.addAIMessage('Error: ' + esc(e.message), 'bot');
    } finally {
      const b = document.querySelector('.ai-compose button'); if (b) { b.disabled = false; b.textContent = 'Send'; }
    }
  },
  addAIMessage(text, who) {
    const body = $('#aiBody');
    const div = el('div', `ai-msg ${who}`, esc(text));
    body.appendChild(div);
    body.scrollTop = body.scrollHeight;
  },

  // ========================================================================
  // CUSTOMIZABLE SHORTCUT BAR + KEYBOARD
  // ========================================================================

  // Catalog of commands that can be assigned to function keys
  SHORTCUT_COMMANDS() {
    return {
      help:          { label: 'Help' },
      date:          { label: 'Change Date' },
      company:       { label: 'Switch Company' },
      contra:        { label: 'Contra Voucher' },
      payment:       { label: 'Payment Voucher' },
      receipt:       { label: 'Receipt Voucher' },
      journal:       { label: 'Journal Voucher' },
      sales:         { label: 'Sales Voucher' },
      purchase:      { label: 'Purchase Voucher' },
      masters:       { label: 'Masters' },
      features:      { label: 'Features / Settings' },
      back:          { label: 'Back to Dashboard' },
      dashboard:     { label: 'Dashboard' },
      groups:        { label: 'Account Groups' },
      ledgers:       { label: 'Ledgers' },
      vouchers:      { label: 'Voucher Register' },
      trialbalance:  { label: 'Trial Balance' },
      profitloss:    { label: 'Profit & Loss' },
      balancesheet:  { label: 'Balance Sheet' },
      daybook:       { label: 'Day Book' },
      stockitems:    { label: 'Stock Items' },
      users:         { label: 'Users (admin)' },
      alerts:        { label: 'Security Alerts (admin)' },
      datasources:   { label: 'Cloud Data Sources' },
      ai:            { label: 'AI Assistant' },
      refresh:       { label: 'Refresh Page' },
      none:          { label: '— Unassigned —' },
    };
  },

  DEFAULT_SHORTCUTS() {
    return {
      F1: 'help', F2: 'date', F3: 'company', F4: 'contra', F5: 'payment', F6: 'receipt',
      F7: 'journal', F8: 'sales', F9: 'purchase', F10: 'masters', F11: 'features', Esc: 'back',
    };
  },

  loadShortcuts() {
    try {
      const saved = JSON.parse(localStorage.getItem('nh_shortcuts') || 'null');
      state.shortcuts = saved && typeof saved === 'object' ? saved : this.DEFAULT_SHORTCUTS();
    } catch (_) { state.shortcuts = this.DEFAULT_SHORTCUTS(); }
  },

  saveShortcuts() {
    localStorage.setItem('nh_shortcuts', JSON.stringify(state.shortcuts));
  },

  runCommand(cmd) {
    switch (cmd) {
      case 'help': this.help(); break;
      case 'date': this.changeDate(); break;
      case 'company': this.focusCompany(); break;
      case 'contra': this.openVoucher('Contra'); break;
      case 'payment': this.openVoucher('Payment'); break;
      case 'receipt': this.openVoucher('Receipt'); break;
      case 'journal': this.openVoucher('Journal'); break;
      case 'sales': this.openVoucher('Sales'); break;
      case 'purchase': this.openVoucher('Purchase'); break;
      case 'masters': this.goto('masters'); break;
      case 'features': this.toggleFeaturePanel(); break;
      case 'back': case 'dashboard': this.goto('dashboard'); break;
      case 'groups': this.goto('groups'); break;
      case 'ledgers': this.goto('ledgers'); break;
      case 'vouchers': this.goto('voucher-list'); break;
      case 'trialbalance': this.goto('trial-balance'); break;
      case 'profitloss': this.goto('profit-loss'); break;
      case 'balancesheet': this.goto('balance-sheet'); break;
      case 'daybook': this.goto('day-book'); break;
      case 'stockitems': this.goto('stock-items'); break;
      case 'users': this.goto('users'); break;
      case 'alerts': this.goto('security-alerts'); break;
      case 'datasources': this.goto('data-sources'); break;
      case 'ai': this.toggleAI(); break;
      case 'refresh': this.render(state.route || 'dashboard'); break;
    }
  },

  renderShortcutBar() {
    const list = $('#fnList');
    if (!list) return;
    const cmds = this.SHORTCUT_COMMANDS();
    const keys = Object.keys(state.shortcuts);
    let html = '';
    keys.forEach((k, idx) => {
      if (idx === 3 || idx === 9) html += '<span class="fn-sep"></span>';
      const cmd = state.shortcuts[k];
      const label = cmds[cmd] ? cmds[cmd].label : k;
      html += `<button class="fn" onclick="app.runCommand('${cmd}')" title="${esc(label)} (${k})"><kbd>${k}</kbd> ${esc(label)}</button>`;
    });
    list.innerHTML = html;
  },

  openShortcutEditor() {
    const cmds = this.SHORTCUT_COMMANDS();
    const rows = Object.keys(state.shortcuts).map(k => `
      <div class="shortcut-row">
        <kbd>${k}</kbd>
        <select onchange="app.setShortcut('${k}', this.value)">
          ${Object.entries(cmds).map(([id, c]) => `<option value="${id}" ${state.shortcuts[k] === id ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}
        </select>
      </div>`).join('');
    $('#shortcutRows').innerHTML = rows;
    $('#shortcutModal').style.display = 'flex';
  },

  closeShortcutEditor() {
    $('#shortcutModal').style.display = 'none';
  },

  setShortcut(key, cmd) {
    state.shortcuts[key] = cmd;
    this.saveShortcuts();
    this.renderShortcutBar();
    toast(`${key} → ${this.SHORTCUT_COMMANDS()[cmd].label}`, 'success');
  },

  resetShortcuts() {
    state.shortcuts = this.DEFAULT_SHORTCUTS();
    this.saveShortcuts();
    this.renderShortcutBar();
    this.openShortcutEditor();
    toast('Default shortcuts restored', 'success');
  },

  handleKey(e) {
    const tag = (e.target.tagName || '').toLowerCase();
    const typing = tag === 'input' || tag === 'textarea' || tag === 'select';

    // Escape always closes overlays / navigates back
    if (e.key === 'Escape') {
      if ($('#cmdPalette').style.display === 'flex') { this.closePalette(); return; }
      if ($('#calcModal').style.display === 'flex') { this.closeCalculator(); return; }
      if ($('#shortcutModal').style.display === 'flex') { this.closeShortcutEditor(); return; }
      if ($('#helpOverlay').style.display === 'flex') { this.help(); return; }
      if ($('#aiPanel').classList.contains('open')) { this.toggleAI(); return; }
      if ($('#featurePanel').style.display !== 'none') { this.toggleFeaturePanel(); return; }
      // Esc may be remapped; if it's 'back' use default behavior, else run assigned command
      if ((state.shortcuts.Esc || 'back') === 'back') {
        if (!typing) this.goto('dashboard');
      } else if (!typing) { e.preventDefault(); this.runCommand(state.shortcuts.Esc); }
      return;
    }

    if (typing) return;

    // The shared ask dialog owns keyboard input while it is open.
    if ($('#askModal').style.display === 'flex') return;

    // Ctrl+Shift+C — calculator
    if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'c') { e.preventDefault(); this.openCalculator(); return; }
    // Ctrl+P — command palette
    if (e.ctrlKey && e.key.toLowerCase() === 'p') {
      e.preventDefault();
      this.openPalette();
      return;
    }
    // Ctrl+A — accept the visible form
    if (e.ctrlKey && e.key.toLowerCase() === 'a') {
      const form = $('#pageBody form');
      if (form) { e.preventDefault(); form.requestSubmit ? form.requestSubmit() : form.submit(); }
      return;
    }
    // Ctrl+K — customize the shortcut bar
    if (e.ctrlKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      this.openShortcutEditor();
      return;
    }
    if (e.ctrlKey || e.altKey || e.metaKey) return;

    // Arrow / Enter navigation
    if (this.handleArrowNav(e)) return;

    // Function keys dispatch via customizable mapping
    const key = e.key;
    if (state.shortcuts[key] && state.shortcuts[key] !== 'none') {
      e.preventDefault();
      this.runCommand(state.shortcuts[key]);
    }
  },

  // ---------- Arrow-key navigation (Tally-style) ----------
  handleArrowNav(e) {
    const key = e.key;
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter'].includes(key)) return false;

    // In the command palette, arrows move through results
    if ($('#cmdPalette').style.display === 'flex') {
      const items = [...document.querySelectorAll('#cmdResults .cmd-item')];
      if (!items.length) return false;
      let idx = items.findIndex(x => x.classList.contains('sel'));
      if (key === 'ArrowDown') idx = Math.min(items.length - 1, idx + 1);
      else if (key === 'ArrowUp') idx = Math.max(0, idx - 1 < 0 ? items.length - 1 : idx - 1);
      else if (key === 'Enter') { (items[idx >= 0 ? idx : 0]).click(); return true; }
      items.forEach(x => x.classList.remove('sel'));
      if (items[idx]) { items[idx].classList.add('sel'); items[idx].scrollIntoView({ block: 'nearest' }); }
      e.preventDefault();
      return true;
    }

    // In text inputs, arrows move the caret — don't hijack
    const tag = (e.target.tagName || '').toLowerCase();
    const typing = tag === 'input' || tag === 'textarea' || tag === 'select';

    // Tally-style vertical movement inside voucher entry grid cells
    if (!typing && state.route === 'voucher-entry') {
      const cells = [...document.querySelectorAll('#entryRows .entry-row input, #entryRows .entry-row select')];
      const cur = document.activeElement;
      const ci = cells.indexOf(cur);
      if (ci >= 0 && (key === 'ArrowUp' || key === 'ArrowDown')) {
        e.preventDefault();
        const next = cells[ci + (key === 'ArrowDown' ? 1 : -1)];
        if (next) next.focus();
        return true;
      }
    }

    // Move focus among focusable elements (buttons, links, inputs) with Up/Down.
    // Skip when typing so normal text navigation works.
    if (!typing && (key === 'ArrowUp' || key === 'ArrowDown')) {
      const scope = $('#pageBody');
      const els = [...(scope ? scope.querySelectorAll('button, a, input, select, [tabindex="0"]') : [])]
        .filter(x => x.offsetParent !== null);
      const cur = document.activeElement;
      const ci = els.indexOf(cur);
      if (els.length) {
        e.preventDefault();
        let next;
        if (ci < 0) next = key === 'ArrowDown' ? els[0] : els[els.length - 1];
        else next = els[ci + (key === 'ArrowDown' ? 1 : -1)];
        if (next) { next.focus(); next.scrollIntoView({ block: 'nearest' }); }
        return true;
      }
    }

    // Enter on a focused button naturally triggers it; nothing extra needed.
    return false;
  },

  help() {
    const o = $('#helpOverlay');
    o.style.display = o.style.display === 'flex' ? 'none' : 'flex';
  },

  focusCompany() {
    const sel = $('#companyPicker');
    if (sel) { sel.focus(); sel.style.outline = '2px solid var(--green)'; setTimeout(() => sel.style.outline = '', 2000); }
    toast('Use the Company picker at the top to switch companies', 'info');
  },

  changeDate() {
    // Reports use a date; jump to Trial Balance where the as-of date is shown
    this.goto('trial-balance');
    toast('Reporting date shown at the top of Trial Balance', 'info');
  },

  openVoucher(typeName) {
    // Remember the desired type; pageVoucherEntry applies it after rendering
    state.defaultVoucherType = typeName;
    this.goto('voucher-entry');
  },

  // ---------- Tabbed workspace ----------
  renderTabs() {
    const bar = $('#tabbar');
    if (!bar) return;
    const titles = this.pageTitleCache();
    bar.innerHTML = state.openTabs.map(r => `
      <div class="tab ${r === state.route ? 'active' : ''}" onclick="app.goto('${r}')">
        <span>${esc(titles[r] || r)}</span>
        ${r !== 'dashboard' ? `<span class="tab-x" title="Close" onclick="app.closeTab('${r}', event)">&times;</span>` : ''}
      </div>`).join('') + `<div class="tab-add" onclick="app.openTabMenu()" title="Open page">+</div>`;
  },

  openTabMenu() {
    // The + button opens the same searchable page picker as Ctrl+P.
    this.openPalette();
  },

  closeTab(route, e) {
    if (e) e.stopPropagation();
    const idx = state.openTabs.indexOf(route);
    if (idx >= 0) state.openTabs.splice(idx, 1);
    if (state.route === route) {
      const next = state.openTabs[Math.max(0, idx - 1)] || 'dashboard';
      if (!state.openTabs.length) state.openTabs.push('dashboard');
      this.goto(next);
    } else this.renderTabs();
  },

  pageTitleCache() {
    return Object.fromEntries(Object.entries(PAGE_META).map(([route, meta]) => [route, meta.t]));
  },

  goto(route) {
    state.route = route;
    if (!state.openTabs.includes(route)) state.openTabs.push(route);
    this.trackRecent(route);
    this.renderTabs();
    if (location.hash.replace(/^#/, '') !== route) location.hash = route;
    this.render(route);
  },

  async render(route) {
    state.route = route;
    $('#pageTitle').textContent = this.pageTitle(route);
    $('#pageSubtitle').textContent = this.pageSubtitle(route);
    const eyebrow = $('#pageEyebrow');
    if (eyebrow) {
      const mod = this.routeModule(route);
      eyebrow.textContent = mod ? mod.toUpperCase() + ' / WORKSPACE' : 'WORKSPACE';
    }
    this.updatePrintHeader(route);
    $('#pageBody').innerHTML = `<div style="padding:40px;display:flex;flex-direction:column;align-items:center;gap:12px;color:var(--muted)"><img src="${document.body.classList.contains('light') ? '/img/logo-light.svg?v=1' : '/img/logo.svg?v=8'}" style="width:38px;height:38px;opacity:.9" alt="NexHigh"><div class="spinner"></div><div>Loading your books...</div></div>`;
    $('#pageActions').innerHTML = '';
    // Active state in navigation tree
    $$('.tree-item[data-route]').forEach(n => n.classList.remove('active'));
    $$(`[data-route="${route}"]`).forEach(n => n.classList.add('active'));
    this.renderTabs();
    this.updateStatus();

    try {
      await this.renderPage(route);
    } catch (e) {
      $('#pageBody').innerHTML = `
        <div class="error-state" role="alert">
          <div class="error-icon"><svg class="icon" aria-hidden="true"><use href="#i-alert"></use></svg></div>
          <div class="error-title">This page could not be loaded</div>
          <p class="error-message">${esc(e.message || 'The server did not respond.')}</p>
          <div class="error-actions">
            <button class="btn ghost" onclick="app.goto('dashboard')">Go to dashboard</button>
            <button class="btn solid" onclick="app.render('${escJs(route)}')">Try again</button>
          </div>
        </div>`;
      toast(e.message, 'error');
    }
  },

  // Printed pages carry an official letterhead: product, company, report and
  // generation time, so a printout is self-describing once it leaves the screen.
  updatePrintHeader(route) {
    const head = $('#printHead');
    const foot = $('#printFoot');
    if (!head) return;
    const c = state.companies.find(x => x.id === state.companyId);
    const when = new Date();
    head.innerHTML = `
      <div class="print-brand">NexHigh Accounts</div>
      <div class="print-company">${esc(c ? c.name : 'No company selected')}</div>
      <div class="print-meta">${esc(this.pageTitle(route))}${c && c.books_beginning_from ? ` · Books from ${esc(fmtDate(c.books_beginning_from))}` : ''} · Generated ${esc(when.toLocaleString())}</div>`;
    if (foot) foot.innerHTML = `<span>NexHigh Accounts · confidential accounting document</span><span>${esc(c ? c.name : '')}</span>`;
  },

  // ---------- Status bar ----------
  updateStatus() {
    const set = (sel, txt) => { const e = $(sel); if (e) e.textContent = txt; };
    const c = state.companies.find(x => x.id === state.companyId);
    set('#stCompany', c ? c.name : 'No company');
    set('#stModule', this.pageTitleCache()[state.route] || 'Dashboard');
    set('#stFeatures', Object.values(state.features).filter(Boolean).length + ' features on');
    set('#stUser', state.user);
  },

  // ---------- Menu bar ----------
  toggleMenu(event, id) {
    event.stopPropagation();
    const menu = document.getElementById(id);
    const willOpen = !menu.style.display || menu.style.display === 'none';
    $$('.dropdown').forEach(d => { if (d !== menu) d.style.display = 'none'; });
    if (!willOpen) { menu.style.display = 'none'; return; }
    menu.style.display = 'block';
    const anchor = event.currentTarget || event.target;
    if (anchor && anchor.getBoundingClientRect) {
      const rect = anchor.getBoundingClientRect();
      const width = menu.offsetWidth || 232;
      menu.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)) + 'px';
      menu.style.top = rect.bottom + 'px';
    }
  },

  toggleTree(head) {
    head.parentElement.classList.toggle('collapsed');
  },

  pageTitle(route) {
    return PAGE_META[route]?.t || route;
  },

  pageSubtitle(route) {
    return PAGE_META[route]?.s || '';
  },

  routeModule(route) {
    return PAGE_META[route]?.m || null;
  },

  async renderPage(route) {
    // Railguard: restricted modules require the data access password
    const module = this.routeModule(route);
    if (module && state.userRole !== 'admin') {
      try {
        const access = await api('GET', `/auth/access/${module}`);
        if (access.restricted && !access.unlocked) {
          this.showAccessModal(module, access.hasPassword);
          return;
        }
      } catch (_) {}
    }

    // Pages that don't require a selected company
    const companyFreeRoutes = ['companies', 'users', 'master-password', 'data-sources', 'security-alerts', 'pro-features', 'audit', 'health', 'system', 'utilities', 'compliance', 'worksheets'];
    if (!state.companyId && !companyFreeRoutes.includes(route)) {
      $('#pageBody').innerHTML = `
        <div class="empty" style="padding-top:70px">
          <div style="font-size:30px;margin-bottom:12px"><svg class="icon" aria-hidden="true"><use href="#i-file"></use></svg></div>
          <div style="font-size:17px;font-weight:700;margin-bottom:6px">Which books would you like to open?</div>
          <div style="color:var(--muted)">Pick a company from the picker at the top, or create a new one to get started.</div>
        </div>`;
      return;
    }
    const handlers = {
      dashboard: () => this.pageDashboard(),
      companies: () => this.pageCompanies(),
      masters: () => this.pageMasters(),
      groups: () => this.pageGroups(),
      ledgers: () => this.pageLedgers(),
      parties: () => this.pageParties(),
      vouchertypes: () => this.pageVoucherTypes(),
      'voucher-entry': () => this.pageVoucherEntry(),
      'voucher-list': () => this.pageVoucherList(),
      'sales-orders': () => this.pageWholesaleOrders(),
      'stock-items': () => this.pageStockItems(),
      'stock-batches': () => this.pageStockBatches(),
      'stock-units': () => this.pageUnits(),
      'stock-godowns': () => this.pageGodowns(),
      'stock-groups': () => this.pageStockGroups(),
      'cost-centers': () => this.pageCostCenters(),
      'cost-categories': () => this.pageCostCategories(),
      'trial-balance': () => this.pageTrialBalance(),
      'profit-loss': () => this.pageProfitLoss(),
      'balance-sheet': () => this.pageBalanceSheet(),
      'day-book': () => this.pageDayBook(),
      'ledger-report': () => this.pageLedgerReport(),
      'group-summary': () => this.pageGroupSummary(),
      'stock-summary': () => this.pageStockSummary(),
      'wholesale-intelligence': () => this.pageWholesaleIntelligence(),
      operations: () => this.pageOperations(),
      users: () => this.pageUsers(),
      'master-password': () => this.pageMasterPassword(),
      'data-sources': () => this.pageDataSources(),
      'security-alerts': () => this.pageSecurityAlerts(),
      'pro-features': () => this.pageProFeatures(),
      audit: () => this.pageAudit(),
      health: () => this.pageHealth(),
      system: () => this.pageSystem(),
      utilities: () => this.pageUtilities(),
      compliance: () => this.pageCompliance(),
      worksheets: () => this.pageWorksheets(),
      budgets: () => this.pageBudgets(), currencies: () => this.pageCurrencies(),
      'bank-recon': () => this.pageBankRecon(), receivables: () => this.pageReceivables(), 'day-end': () => this.pageDayEnd(),
      'cash-flow': () => this.pageCashFlow(), 'tax-summary': () => this.pageTaxSummary(), favourites: () => this.pageFavourites(),
      'gstr1': () => this.pageGSTR1(), 'gstr3b': () => this.pageGSTR3B(),
      'tds-summary': () => this.pageTDSSummary(), 'tcs-summary': () => this.pageTCSSummary(),
      'ratios': () => this.pageRatios(), 'ageing': () => this.pageAgeing(),
      compare: () => this.pageCompare(), personalized: () => this.pagePersonalized(),
      assets: () => this.pageAssets(), payroll: () => this.pagePayroll(), loans: () => this.pageLoans(),
      cheques: () => this.pageCheques(), 'party-statement': () => this.pagePartyStatement(),
      'voucher-import': () => this.pageVoucherImport(), 'stock-transfer': () => this.pageStockTransfer(),
      fiscal: () => this.pageFiscal(),
      bom: () => this.pageBOM(), 'production-orders': () => this.pageProductionOrders(),
      'work-orders': () => this.pageWorkOrders(), 'job-work': () => this.pageJobWork(),
      'production-cost': () => this.pageProductionCost(),
    };
    await handlers[route]();
  },

  logout() {
    try { window.nhFirebaseLog?.('sign_out', { username: state.user }); } catch (_) {}
    const gToken = state.googleToken || sessionStorage.getItem('nh_google_token');
    try { fetch('/api/auth/google-signout', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Google-Token': gToken || '', 'X-CSRF-Token': sessionStorage.getItem('nh_csrf') || '' } }).catch(() => {}); } catch (_) {}
    sessionStorage.removeItem('nh_token');
    sessionStorage.removeItem('nh_google_token');
    sessionStorage.removeItem('nh_google_email');
    state.companyId = null;
    state.token = null;
    state.googleToken = null;
    window.location.href = '/?signout=1';
  },

  // ========================================================================
  // DASHBOARD (Main Overview Screen)
  // ========================================================================
  async pageDashboard() {
    const asOf = new Date().toISOString().slice(0, 10);
    let tb = null, dashboard = null;
    try {
      tb = await api('GET', '/reports/trial-balance', null, { query: { company_id: state.companyId, as_of: asOf } });
    } catch (_) {}
    try {
      dashboard = await api('GET', '/companies/' + state.companyId + '/dashboard?as_of=' + asOf);
    } catch (_) {}

    const totalDr = tb ? tb.totalDebit : 0;
    const totalCr = tb ? tb.totalCredit : 0;
    const balanced = Math.abs(totalDr - totalCr) < 0.005;

    let html = `
      <div class="welcome-banner" id="welcomeBanner">
        <div class="welcome-icon"><svg class="icon" aria-hidden="true"><use href="#i-spark"></use></svg></div>
        <div class="welcome-text">
          <span class="welcome-title">Good to see you back!</span>
          <span class="welcome-sub">Your books are ready. What would you like to do today?</span>
        </div>
        <button class="btn btn-ghost btn-sm" style="margin-left:auto" onclick="$('#welcomeBanner').style.display='none'">Dismiss</button>
      </div>
      <div class="kpi-strip">
        <div class="kpi">
          <div class="kpi-label">Ledgers</div>
          <div class="kpi-value">${dashboard ? dashboard.ledger_count : 0}</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">Vouchers</div>
          <div class="kpi-value">${dashboard ? dashboard.voucher_count : 0}</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">Total Debit</div>
          <div class="kpi-value">${money(totalDr)}</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">Total Credit</div>
          <div class="kpi-value">${money(totalCr)}</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">Trial Balance</div>
          <div class="kpi-value ${balanced ? 'pos' : 'neg'}">${balanced ? 'BALANCED' : 'OUT OF BALANCE'}</div>
        </div>
      </div>

      <div class="feature-cards" id="homeExtras">
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-calendar"></use></svg></div><h3>Today</h3><p id="homeDay">Loading…</p><button class="btn ghost sm" onclick="app.goto('day-end')">Day-End Summary</button></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-box"></use></svg></div><h3>Stock Alerts</h3><p id="homeStock">Loading…</p><button class="btn ghost sm" onclick="app.goto('stock-items')">View Stock</button></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-bell"></use></svg></div><h3>Notifications</h3><p id="homeNotif">Loading…</p><button class="btn ghost sm" onclick="app.openNotifications()">Open</button></div>
      </div>

      <div class="card" style="margin-top:12px">
        <div class="card-header"><div class="card-title">Income vs Expense — last 12 months</div>
          <button class="btn ghost sm" onclick="app.goto('compare')">Compare periods &rarr;</button></div>
        <div class="card-body"><div id="homeTrend" style="min-height:120px;color:var(--muted)">Loading chart…</div></div>
      </div>

      <div class="card" style="margin-top:12px" id="homePersonal">
        <div class="card-header"><div class="card-title"><svg class="icon" aria-hidden="true"><use href="#i-globe"></use></svg> Your Workspace</div>
          <button class="btn ghost sm" onclick="app.goto('personalized')">Open Preferences &rarr;</button></div>
        <div class="card-body" style="font-size:12px;color:var(--muted)">Loading your country profile…</div>
      </div>

      <div class="feature-cards" style="margin-top:12px">
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-users"></use></svg></div><h3>Top Customers</h3><div id="homeDebtors">Loading…</div></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-cart"></use></svg></div><h3>Top Suppliers</h3><div id="homeCreditors">Loading…</div></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-bolt"></use></svg></div><h3>Quick Actions</h3>
          <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px">
            <button class="btn ghost sm" onclick="app.goto('voucher-entry')">New Voucher</button>
            <button class="btn ghost sm" onclick="app.openCalculator()">Calculator</button>
            <button class="btn ghost sm" onclick="app.goto('favourites')">Favourites</button>
          </div>
        </div>
      </div>

      <div class="dashboard-grid">
        <div class="card">
          <div class="card-header"><div class="card-title">Masters</div></div>
          <div class="card-body" style="display:flex;flex-direction:column;gap:6px">
            <button class="btn btn-ghost btn-block" style="text-align:left" onclick="app.goto('groups')"><svg class="icon" aria-hidden="true"><use href="#i-folder"></use></svg> Account Groups</button>
            <button class="btn btn-ghost btn-block" style="text-align:left" onclick="app.goto('ledgers')"><svg class="icon" aria-hidden="true"><use href="#i-calendar"></use></svg> Ledgers</button>
            <button class="btn btn-ghost btn-block" style="text-align:left" onclick="app.goto('vouchertypes')"><svg class="icon" aria-hidden="true"><use href="#i-trend"></use></svg> Voucher Types</button>
          </div>
        </div>
        <div class="card">
          <div class="card-header"><div class="card-title">Vouchers</div></div>
          <div class="card-body" style="display:flex;flex-direction:column;gap:6px">
            <button class="btn btn-primary btn-block" style="text-align:left" onclick="app.goto('voucher-entry')"><svg class="icon" aria-hidden="true"><use href="#i-check"></use></svg> Create Voucher</button>
            <div class="quick-vouchers">
              <button onclick="app.openVoucher('Receipt')" title="F6">Receipt</button>
              <button onclick="app.openVoucher('Payment')" title="F5">Payment</button>
              <button onclick="app.openVoucher('Contra')" title="F4">Contra</button>
              <button onclick="app.openVoucher('Journal')" title="F7">Journal</button>
              <button onclick="app.openVoucher('Sales')" title="F8">Sales</button>
              <button onclick="app.openVoucher('Purchase')" title="F9">Purchase</button>
            </div>
            <button class="btn btn-ghost btn-block" style="text-align:left" onclick="app.goto('voucher-list')"><svg class="icon" aria-hidden="true"><use href="#i-pin"></use></svg> Voucher Register</button>
          </div>
        </div>
        <div class="card">
          <div class="card-header"><div class="card-title">Inventory</div></div>
          <div class="card-body" style="display:flex;flex-direction:column;gap:6px">
            <button class="btn btn-ghost btn-block" style="text-align:left" onclick="app.goto('stock-items')"><svg class="icon" aria-hidden="true"><use href="#i-book"></use></svg> Stock Items</button>
            <button class="btn btn-ghost btn-block" style="text-align:left" onclick="app.goto('stock-batches')"><svg class="icon" aria-hidden="true"><use href="#i-box"></use></svg> Batches</button>
            <button class="btn btn-ghost btn-block" style="text-align:left" onclick="app.goto('stock-units')"><svg class="icon" aria-hidden="true"><use href="#i-paperclip"></use></svg> Units</button>
            <button class="btn btn-ghost btn-block" style="text-align:left" onclick="app.goto('stock-godowns')"><svg class="icon" aria-hidden="true"><use href="#i-chart"></use></svg> Godowns</button>
          </div>
        </div>
        <div class="card">
          <div class="card-header"><div class="card-title">Reports</div></div>
          <div class="card-body" style="display:flex;flex-direction:column;gap:6px">
            <button class="btn btn-ghost btn-block" style="text-align:left" onclick="app.goto('trial-balance')"><svg class="icon" aria-hidden="true"><use href="#i-trend"></use></svg> Trial Balance</button>
            <button class="btn btn-ghost btn-block" style="text-align:left" onclick="app.goto('profit-loss')"><svg class="icon" aria-hidden="true"><use href="#i-message"></use></svg> Profit &amp; Loss</button>
            <button class="btn btn-ghost btn-block" style="text-align:left" onclick="app.goto('balance-sheet')"><svg class="icon" aria-hidden="true"><use href="#i-wallet"></use></svg> Balance Sheet</button>
          </div>
        </div>
      </div>

      ${tb ? `
      <div class="card">
        <div class="card-header"><div class="card-title">Trial Balance (as on ${fmtDate(asOf)})</div></div>
        <div class="card-body">
          <div class="table-wrap"><table class="data">
            <thead><tr><th style="width:40px">#</th><th>Ledger</th><th>Group</th><th class="num">Debit</th><th class="num">Credit</th></tr></thead>
            <tbody>
              ${tb.rows.slice(0, 10).map((r, i) => `
                <tr>
                  <td>${i + 1}</td>
                  <td>${esc(r.ledger_name)}</td>
                  <td>${esc(r.group_name)}</td>
                  <td class="num ${r.dr ? 'dr' : ''}">${money(r.dr)}</td>
                  <td class="num ${r.cr ? 'cr' : ''}">${money(r.cr)}</td>
                </tr>`).join('')}
              ${tb.rows.length > 10 ? `<tr><td colspan="5" class="empty">... and ${tb.rows.length - 10} more ledgers. View full Trial Balance.</td></tr>` : ''}
              <tr class="tfoot-row"><td colspan="3" style="font-weight:700">Total</td><td class="num">${money(tb.totalDebit)}</td><td class="num">${money(tb.totalCredit)}</td></tr>
            </tbody>
          </table></div>
        </div>
      </div>` : ''}
    `;
    $('#pageBody').innerHTML = html;
    $('#pageActions').innerHTML = `<button class="btn btn-primary" onclick="app.goto('voucher-entry')">+ Create Voucher</button> <button class="btn btn-ghost" onclick="app.goto('trial-balance')">Full Trial Balance</button> <button class="btn ghost" onclick="app.exportCSV('ledgers')"><svg class="icon" aria-hidden="true"><use href="#i-arrow-down"></use></svg> CSV</button>`;

    // Async home widgets (non-blocking)
    api('GET', '/reports/day-end').then(d => { const e = $('#homeDay'); if (e) e.textContent = `${d.totalVouchers} voucher(s) posted · cash ${money(d.cashMovement)}`; }).catch(()=>{});
    api('GET', '/stock/reorder').then(d => { const e = $('#homeStock'); if (e) e.textContent = d.length ? `${d.length} item(s) need reordering` : 'All stock levels healthy'; }).catch(()=>{});
    api('GET', '/notifications').then(d => { const e = $('#homeNotif'); if (e) e.textContent = d.unread ? `${d.unread} unread alert(s)` : 'No unread alerts'; }).catch(()=>{});
    const P = state.personalization;
    const hp = $('#homePersonal');
    if (hp && P) hp.innerHTML = `<div class="card-header"><div class="card-title"><svg class="icon" aria-hidden="true"><use href="#i-globe"></use></svg> ${esc(P.greeting || 'Welcome')}, ${esc(P.name || '')}</div>
        <button class="btn ghost sm" onclick="app.goto('personalized')">Open Preferences &rarr;</button></div>
      <div class="card-body" style="display:flex;gap:18px;flex-wrap:wrap;font-size:11.5px">
        <span><b style="color:var(--green)">${esc(P.currency || '')}</b> ${esc(P.currencyCode || '')}</span>
        <span><b style="color:var(--green)">${esc(P.tax?.name || '')}</b> @ ${P.tax?.rate ?? '—'}%</span>
        <span><svg class="icon" aria-hidden="true"><use href="#i-calendar"></use></svg> ${esc(P.dateFormat || '')}</span>
        <span><svg class="icon" aria-hidden="true"><use href="#i-bank"></use></svg> ${esc(P.regulator || '')}</span>
        <span><svg class="icon" aria-hidden="true"><use href="#i-calendar"></use></svg> Next: ${esc(P.holidays?.[0]?.name || '—')} (${fmtDate(P.holidays?.[0]?.date)})</span>
      </div>`;

    api('GET', '/reports/trend', null, { query: { company_id: state.companyId } }).then(d => {
      const e = $('#homeTrend'); if (!e) return;
      const max = Math.max(1, ...d.months.flatMap(m => [m.income, m.expense]));
      const bars = d.months.map(m => {
        const hi = Math.max(2, Math.round((m.income / max) * 86)), he = Math.max(2, Math.round((m.expense / max) * 86));
        return `<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:4px;min-width:0">
          <div style="display:flex;align-items:flex-end;gap:2px;height:86px">
            <div title="Income ${money(m.income)}" style="width:9px;height:${hi}px;background:var(--green);border-radius:2px 2px 0 0"></div>
            <div title="Expense ${money(m.expense)}" style="width:9px;height:${he}px;background:var(--amber);border-radius:2px 2px 0 0"></div>
          </div><div style="font-size:9px;color:var(--muted)">${esc(m.label)}</div></div>`;
      }).join('');
      e.innerHTML = `<div style="display:flex;gap:3px;align-items:flex-end">${bars}</div>
        <div style="font-size:10px;margin-top:8px"><span style="color:var(--green)"><span class="legend-dot" style="background:currentColor"></span></span> Income &nbsp; <span style="color:var(--amber)"><span class="legend-dot" style="background:currentColor"></span></span> Expense</div>`;
    }).catch(()=>{});
    api('GET', '/reports/top-parties', null, { query: { company_id: state.companyId } }).then(d => {
      const rows = a => a.length ? a.map(x => `<div style="display:flex;justify-content:space-between;gap:8px;font-size:11.5px"><span>${esc(x.name)}</span><b style="font-family:var(--mono)">${money(x.balance)}</b></div>`).join('') : '<div class="empty" style="padding:6px">None</div>';
      const de = $('#homeDebtors'), cr = $('#homeCreditors');
      if (de) de.innerHTML = rows(d.debtors);
      if (cr) cr.innerHTML = rows(d.creditors);
    }).catch(()=>{});
  },

  // ========================================================================
  // COMPANIES
  // ========================================================================
  async pageCompanies() {
    const rows = await api('GET', '/companies');
    let html = `
      <div class="kpi-strip"><div class="kpi"><div class="kpi-label">Total Companies</div><div class="kpi-value">${rows.length}</div></div></div>
      <div class="card">
        <div class="card-header"><div class="card-title">Company List</div>
          <button class="btn btn-primary btn-sm" onclick="app.createCompany()">+ Create Company</button>
        </div>
        <div class="card-body">
          <div class="table-wrap"><table class="data">
            <thead><tr><th style="width:40px">#</th><th>Name</th><th>Books From</th><th>Currency</th><th>GST No.</th><th>PAN</th><th style="width:210px">Actions</th></tr></thead>
            <tbody>
              ${rows.map((c, i) => `
                <tr>
                  <td>${i + 1}</td>
                  <td><b>${esc(c.name)}</b></td>
                  <td>${fmtDate(c.books_beginning_from) || '—'}</td>
                  <td>${esc(c.currency_symbol)} ${esc(c.currency_name)}</td>
                  <td>${esc(c.gst_no) || '—'}</td>
                  <td>${esc(c.pan) || '—'}</td>
                  <td>
                    <div class="row-actions"><button class="btn btn-ghost btn-sm" onclick="app.selectCompany(${c.id})">Select</button></div>
                  </td>
                </tr>`).join('') || '<tr><td colspan="7" class="empty">No companies.</td></tr>'}
            </tbody>
          </table></div>
        </div>
      </div>`;
    $('#pageBody').innerHTML = html;
    $('#pageActions').innerHTML = `<button class="btn btn-primary" onclick="app.createCompany()">+ Create Company</button>`;
  },

  async createCompany() {
    // Load countries if not cached
    if (!state.countries) {
      try { state.countries = await api('GET', '/countries'); }
      catch (e) { toast(e.message, 'error'); return; }
    }
    const sel = $('#cm-country');
    sel.innerHTML = '<option value="">— Select a country —</option>' +
      state.countries.map(c => `<option value="${c.code}">${esc(c.name)} — ${esc(c.currency)} (${esc(c.taxName)} ${c.taxRate}%)</option>`).join('');
    $('#cm-name').value = '';
    $('#cm-date').value = new Date().toISOString().slice(0, 10);
    $('#cm-address').value = ''; $('#cm-phone').value = ''; $('#cm-email').value = '';
    $('#cm-tax1').value = ''; $('#cm-tax2').value = '';
    $('#cm-preview').innerHTML = '<div class="pp-item" style="grid-column:1/-1"><span class="pp-value" style="color:var(--muted)">Select a country to see its accounting profile.</span></div>';
    $('#companyModal').style.display = 'flex';
    sel.focus();
  },

  closeCompanyModal() {
    $('#companyModal').style.display = 'none';
  },

  async onCountryChange() {
    const code = $('#cm-country').value;
    if (!code || !state.countries) return;
    const c = state.countries.find(x => x.code === code);
    if (!c) return;
    $('#cm-currency').value = c.currency;
    const fyPrefix = { IN: '04', GB: '04', AU: '07', ZA: '03', JP: '04' }[code] || '01';
    $('#cm-date').value = `${new Date().getFullYear()}-${fyPrefix}-01`;
    $('#cm-taxlbl1').textContent = 'Tax Registration No. (' + c.taxName + ')';
    if (!state.countryDetails) state.countryDetails = {};
    if (!state.countryDetails[code]) {
      try { state.countryDetails[code] = await api('GET', '/countries/' + code); }
      catch (e) { /* fall back to summary */ }
    }
    const p = state.countryDetails[code];
    if (p) {
      $('#cm-taxlbl1').textContent = (p.tax.fields[0] || 'Tax Registration No.');
      $('#cm-taxlbl2').textContent = (p.tax.fields[1] || 'Secondary Tax ID');
      $('#cm-preview').innerHTML = `
        <div class="pp-item"><span class="pp-label">Currency</span><span class="pp-value">${esc(p.currency)} ${esc(p.currencyName)}</span></div>
        <div class="pp-item"><span class="pp-label">Financial Year</span><span class="pp-value">${esc(p.fiscalLabel)}</span></div>
        <div class="pp-item"><span class="pp-label">Tax System</span><span class="pp-value">${esc(p.tax.name)} @ ${p.tax.rate}%</span></div>
        <div class="pp-item"><span class="pp-label">Accounting Basis</span><span class="pp-value">${esc(p.accounting)}</span></div>
        <div class="pp-item"><span class="pp-label">Number Notation</span><span class="pp-value">${esc(p.notation)}</span></div>
        <div class="pp-item"><span class="pp-label">Statutory Groups Added</span><span class="pp-value">${p.groups.length} groups</span></div>`;
    }
  },

  async submitCompany() {
    const name = $('#cm-name').value.trim();
    const code = $('#cm-country').value;
    if (!name) return toast('Enter a company name', 'error');
    if (!code) return toast('Select a country', 'error');
    try {
      const c = await api('POST', '/companies', {
        name, country_code: code,
        currency_symbol: $('#cm-currency').value.trim() || undefined,
        books_beginning_from: $('#cm-date').value || undefined,
        tax_reg1: $('#cm-tax1').value.trim(), tax_reg2: $('#cm-tax2').value.trim(),
        gst_no: $('#cm-tax1').value.trim(), pan: $('#cm-tax2').value.trim(),
        address: $('#cm-address').value.trim(), phone: $('#cm-phone').value.trim(), email: $('#cm-email').value.trim(),
      });
      this.closeCompanyModal();
      toast(`Welcome to ${c.name}! ${c.preset ? c.preset.country + ' preset applied.' : 'Books opened.'}`, 'success');
      await this.loadCompanies();
      this.renderCompanyPicker();
      await this.selectCompany(c.id);
      this.goto('dashboard');
    } catch (e) { toast(e.message, 'error'); }
  },

  // ========================================================================
  // USER MANAGEMENT (Admin)
  // ========================================================================
  async pageUsers() {
    try {
      const users = await api('GET', '/auth/users');
      let rows = users.map((u, i) => `
        <tr>
          <td>${i + 1}</td>
          <td><b>${esc(u.username)}</b> ${u.redFlags > 0 ? `<span class="badge badge-danger" title="${u.redFlags} unread security alerts"><svg class="icon" aria-hidden="true"><use href="#i-alert"></use></svg> ${u.redFlags}</span>` : ''}</td>
          <td><span class="badge badge-info">${esc(u.role)}</span></td>
          <td>
            <label class="toggle" title="${u.is_active ? 'Enabled' : 'Disabled'}">
              <input type="checkbox" ${u.is_active ? 'checked' : ''} onchange="app.toggleUserActive(${u.id}, this.checked)" ${u.username === state.user ? 'disabled' : ''}>
              <span class="toggle-slider"></span>
            </label>
            <span class="badge ${u.is_active ? 'badge-ok' : 'badge-danger'}" style="margin-left:6px">${u.is_active ? 'Active' : 'Disabled'}</span>
          </td>
          <td>${fmtDate(u.created_at)}</td>
          <td>
            <div class="row-actions">
              <button class="btn btn-ghost btn-sm" onclick="app.userRestrictions(${u.id}, '${escJs(u.username)}')">Restrictions</button>
              <button class="btn btn-ghost btn-sm" onclick="app.userAccess(${u.id}, '${escJs(u.username)}')">Companies</button>
              <button class="btn btn-ghost btn-sm" onclick="app.userEdit(${u.id}, '${escJs(u.username)}', '${escJs(u.role)}')">Edit</button>
              ${u.username !== state.user ? `<button class="btn btn-ghost btn-sm btn-danger-ghost" onclick="app.userDelete(${u.id}, '${escJs(u.username)}')">Delete</button>` : ''}
            </div>
          </td>
        </tr>`).join('');
      if (!rows) rows = '<tr><td colspan="6" class="empty">No users.</td></tr>';

      let html = `
        <div class="card">
          <div class="card-header"><div class="card-title">Users &amp; Roles</div>
            <button class="btn btn-primary btn-sm" onclick="app.userAdd()">+ Add User</button>
          </div>
          <div class="card-body">
            <div class="table-wrap"><table class="data">
              <thead><tr><th style="width:40px">#</th><th>Username</th><th>Role</th><th>Status</th><th>Created</th><th style="width:260px">Actions</th></tr></thead>
              <tbody>${rows}</tbody>
            </table></div>
          </div>
        </div>
        <div class="card" style="margin-top:14px;border-top:2px solid var(--green)">
          <div class="card-body">
            <div class="section-title">Add New User</div>
            <div class="form-grid">
              <div class="form-group"><label class="form-label">Username</label><input class="form-control sm" id="usr-name" placeholder="e.g. manager, auditor"></div>
              <div class="form-group"><label class="form-label">Password</label><input type="password" class="form-control sm" id="usr-pass"></div>
              <div class="form-group"><label class="form-label">Role</label>
                <select class="form-control sm" id="usr-role">
                  <option value="user">User</option>
                  <option value="admin">Admin</option>
                </select>
              </div>
            </div>
            <div class="form-actions"><button class="btn btn-primary btn-sm" onclick="app.userAdd()">+ Add User</button></div>
          </div>
        </div>`;
      $('#pageBody').innerHTML = html;
    } catch (e) {
      $('#pageBody').innerHTML = `<div class="empty">${esc(e.message)}</div>`;
      toast(e.message, 'error');
    }
  },

  async toggleUserActive(id, active) {
    try {
      await api('PUT', `/auth/users/${id}/active`, { is_active: active });
      toast(active ? 'User enabled' : 'User disabled', 'success');
      this.render('users');
    } catch (e) {
      toast(e.message, 'error');
      this.render('users');
    }
  },

  async userRestrictions(id, username) {
    const data = await api('GET', `/auth/users/${id}/restrictions`);
    const labels = {
      masters: 'Masters — Groups, Ledgers, Voucher Types',
      vouchers: 'Vouchers — Create & Register',
      inventory: 'Inventory — Items, Units, Godowns, Groups',
      costing: 'Costing — Cost Centers & Categories',
      reports: 'Reports — TB, P&L, Balance Sheet & more',
      integrations: 'Integrations — Cloud Data Sources',
      admin: 'Administration — Users, Security, Master Password',
    };
    const checks = data.modules.map(m => `
      <label class="restrict-item">
        <input type="checkbox" class="restrict-cb" value="${m}" ${data.restricted.includes(m) ? 'checked' : ''}>
        <span><b>${esc(labels[m] || m)}</b><small>${m}</small></span>
      </label>`).join('');
    $('#pageBody').innerHTML = `
      <div class="card" style="max-width:680px">
        <div class="card-header"><div class="card-title">Data Restrictions — ${esc(username)}</div>
          <button class="btn btn-ghost btn-sm" onclick="app.goto('users')">Back</button>
        </div>
        <div class="card-body">
          <p class="modal-hint">Tick the data areas this user must NOT see without a password. Unticked areas are fully accessible.</p>
          <div class="restrict-list">${checks}</div>
          <div class="form-group" style="margin-top:16px">
            <label class="form-label">Data Access Password ${data.hasDataPassword ? '(leave blank to keep current)' : ''}</label>
            <input type="password" class="form-control" id="restrict-pass" placeholder="Password required to unlock restricted areas">
          </div>
          <div class="form-actions">
            <button class="btn btn-primary" onclick="app.saveRestrictions(${id}, '${escJs(username)}', ${data.hasDataPassword})">Save Restrictions</button>
            ${data.hasDataPassword ? `<button class="btn btn-ghost" onclick="app.removeDataPassword(${id})">Remove Password</button>` : ''}
          </div>
        </div>
      </div>`;
  },

  async saveRestrictions(id, username, hadPassword) {
    const modules = $$('.restrict-cb:checked').map(cb => cb.value);
    const pass = $('#restrict-pass').value;
    const payload = { modules };
    if (pass) payload.dataPassword = pass;
    try {
      await api('PUT', `/auth/users/${id}/restrictions`, payload);
      toast(`Restrictions saved for ${username}`, 'success');
      this.goto('users');
    } catch (e) { toast(e.message, 'error'); }
  },

  async removeDataPassword(id) {
    if (!(await this.ask({
      title: 'Remove data access password',
      message: 'This user will no longer need a password to open restricted modules. Continue?',
      confirmLabel: 'Remove password',
      danger: true,
    }))) return;
    try {
      await api('DELETE', `/auth/users/${id}/data-password`);
      toast('Data access password removed', 'success');
      this.render('users');
    } catch (e) { toast(e.message, 'error'); }
  },

  async userAdd() {
    const name = $('#usr-name').value.trim();
    const pass = $('#usr-pass').value;
    const role = $('#usr-role').value;
    if (!name || !pass) return toast('Enter username and password', 'error');
    try {
      await api('POST', '/auth/users', { username: name, password: pass, role });
      toast(`User "${name}" created — they can now sign in`, 'success');
      this.goto('users');
    } catch (e) { toast(e.message, 'error'); }
  },

  async userEdit(id, currentName = '', currentRole = 'user') {
    const r = await this.ask({
      title: 'Edit user',
      message: 'Change the account name or its role. The password is not affected.',
      confirmLabel: 'Save changes',
      fields: [
        { id: 'name', label: 'Username', value: currentName, required: true },
        { id: 'role', label: 'Role', type: 'select', value: currentRole,
          options: [{ value: 'user', label: 'User' }, { value: 'admin', label: 'Admin' }],
          help: 'Admins can manage users, settings and every company.' },
      ],
    });
    if (!r) return;
    try {
      await api('PUT', `/auth/users/${id}`, { username: r.name.trim(), role: r.role || 'user' });
      toast('User updated', 'success');
      this.goto('users');
    } catch (e) { toast(e.message, 'error'); }
  },

  async userDelete(id, username = '') {
    if (!(await this.ask({
      title: 'Delete user',
      message: `Delete${username ? ` "${username}"` : ' this user'}? They will lose access immediately and this cannot be undone.`,
      confirmLabel: 'Delete user',
      danger: true,
    }))) return;
    try {
      await api('DELETE', `/auth/users/${id}`);
      toast('User deleted', 'success');
      this.goto('users');
    } catch (e) { toast(e.message, 'error'); }
  },

  async userAccess(userId, username) {
    try {
      const data = await api('GET', `/auth/users/${userId}/companies`);
      const isAdmin = data.isAdmin;
      let rows = data.companies.map(c => `
        <tr>
          <td>${esc(c.name)}</td>
          <td style="text-align:center">
            <input type="checkbox" class="access-cb" value="${c.id}" ${c.granted ? 'checked' : ''} ${isAdmin ? 'disabled' : ''}>
          </td>
        </tr>`).join('');
      if (!rows) rows = '<tr><td colspan="2" class="empty">No companies yet. Create a company first.</td></tr>';

      const note = isAdmin
        ? `<div class="badge badge-info" style="display:block;padding:8px;margin-bottom:8px">Admins automatically have access to ALL companies — no restrictions needed.</div>`
        : `<div class="badge badge-warn" style="display:block;padding:8px;margin-bottom:8px">Tick the companies this user is allowed to access. Unticked companies will be completely hidden from them.</div>`;

      $('#pageBody').innerHTML = `
        <div class="card" style="max-width:640px">
          <div class="card-header"><div class="card-title">Company Access — ${esc(username)}</div>
            <button class="btn btn-ghost btn-sm" onclick="app.goto('users')">Back</button>
          </div>
          <div class="card-body">
            ${note}
            <div class="table-wrap"><table class="data">
              <thead><tr><th>Company</th><th style="width:80px;text-align:center">Access</th></tr></thead>
              <tbody>${rows}</tbody>
            </table></div>
            ${!isAdmin ? `<div class="form-actions"><button class="btn btn-primary" onclick="app.userAccessSave(${userId}, '${escJs(username)}')">Save Access</button></div>` : ''}
          </div>
        </div>`;
    } catch (e) { toast(e.message, 'error'); }
  },

  async userAccessSave(userId, username) {
    const companyIds = $$('.access-cb:checked').map(cb => Number(cb.value));
    try {
      await api('PUT', `/auth/users/${userId}/companies`, { companyIds });
      toast(`Company access updated for ${username}`, 'success');
      this.goto('users');
    } catch (e) { toast(e.message, 'error'); }
  },

  async pageMasterPassword() {
    $('#pageBody').innerHTML = `
      <div class="card">
        <div class="card-header"><div class="card-title">Master Password</div></div>
        <div class="card-body">
          <div class="section-title">What is the master password?</div>
          <p style="margin-bottom:8px">
            The <b>master password</b> is the one you type to open your encrypted database.
            It's different from your account passwords — you set it when you first unlock the database.
          </p>
          <div class="section-title">After unlocking, sign in with your account</div>
          <p style="margin-bottom:8px">
            Once you open the database, you sign in as a user (username + password).
            Your account password is what you type at the sign-in screen.
          </p>
          <div class="section-title">Current status</div>
          <p style="color:var(--cr)"><b><svg class="icon" aria-hidden="true"><use href="#i-check"></use></svg> Database unlocked.</b> You can sign in at any time.</p>
        </div>
      </div>`;
  },

  // ========================================================================
  // CLOUD DATA SOURCES
  // ========================================================================
  async pageDataSources() {
    const [sources, types] = await Promise.all([
      api('GET', '/data-sources'),
      api('GET', '/data-sources/types'),
    ]);
    state.dsTypes = types;
    const typeLabels = Object.fromEntries(types.map(t => [t.key, t.label]));

    const cards = sources.map(s => {
      const ok = s.last_test_ok === true;
      const bad = s.last_test_ok === false;
      const status = s.is_active
        ? '<span class="badge badge-ok">Active</span>'
        : '<span class="badge badge-off">Inactive</span>';
      const testBadge = ok ? '<span class="badge badge-ok">Connected</span>'
        : bad ? '<span class="badge badge-danger">Failed</span>'
        : '<span class="badge badge-off">Not tested</span>';
      const conn = s.has_connection_string
        ? 'URI connection configured'
        : `${s.host || 'localhost'}${s.port ? ':' + s.port : ''}${s.database ? '/' + s.database : ''}`;
      return `
        <div class="card ds-card ${s.is_active ? 'active' : ''}">
          <div class="card-body">
            <div class="ds-top">
              <div class="ds-icon">${s.type === 'postgres' ? '<svg class="icon" aria-hidden="true"><use href="#i-database"></use></svg>' : s.type === 'mysql' ? '<svg class="icon" aria-hidden="true"><use href="#i-database"></use></svg>' : s.type === 'mongodb' ? '<svg class="icon" aria-hidden="true"><use href="#i-database"></use></svg>' : '<svg class="icon" aria-hidden="true"><use href="#i-database"></use></svg>'}</div>
              <div class="ds-title">
                <div style="font-size:13px;font-weight:800;color:var(--ink)">${esc(s.name)} ${status}</div>
                <div style="font-size:11px;color:var(--muted);margin-top:2px">${esc(typeLabels[s.type] || s.type)} · ${esc(conn)}</div>
              </div>
              ${testBadge}
            </div>
            <div class="ds-meta">
              <div><span class="pp-label">User</span><span class="pp-value">${esc(s.username || '—')}</span></div>
              <div><span class="pp-label">SSL</span><span class="pp-value">${s.ssl ? 'Enabled' : 'Disabled'}</span></div>
              <div><span class="pp-label">Last test</span><span class="pp-value">${s.last_tested ? fmtDate(s.last_tested) : 'Never'}</span></div>
              <div><span class="pp-label">Last sync</span><span class="pp-value">${s.last_sync ? fmtDate(s.last_sync) : 'Never'}</span></div>
            </div>
            <div class="ds-actions">
              <button class="btn btn-ghost btn-sm" onclick="app.dsTest(${s.id})">Test</button>
              <button class="btn btn-ghost btn-sm" onclick="app.dsSync(${s.id})">Sync Data</button>
              ${s.is_active
                ? `<button class="btn btn-ghost btn-sm" onclick="app.dsActivate(${s.id}, false)">Deactivate</button>`
                : `<button class="btn btn-primary btn-sm" onclick="app.dsActivate(${s.id}, true)">Set Active</button>`}
              <button class="btn btn-ghost btn-sm" onclick="app.dsEdit(${s.id})">Edit</button>
              <button class="btn btn-ghost btn-sm btn-danger-ghost" onclick="app.dsDelete(${s.id})">Delete</button>
            </div>
          </div>
        </div>`;
    }).join('');

    $('#pageBody').innerHTML = `
      <div class="ds-intro card">
        <div class="card-body" style="display:flex;align-items:center;gap:14px">
          <div style="font-size:26px"><svg class="icon" aria-hidden="true"><use href="#i-cloud"></use></svg></div>
          <div style="flex:1">
            <div style="font-size:13px;font-weight:800;color:var(--ink)">Link NexHigh Accounts to any cloud database</div>
            <div style="font-size:11.5px;color:var(--muted);margin-top:2px">Connect to PostgreSQL, MySQL/MariaDB or MongoDB. Credentials are encrypted with your master password. Test the connection, then sync your books to the cloud.</div>
          </div>
          <button class="btn btn-primary" onclick="app.dsForm()">+ Add Connection</button>
        </div>
      </div>
      ${cards || `<div class="card"><div class="card-body"><div class="empty">No cloud connections yet. Add one to get started.</div></div></div>`}
      <div class="card" style="margin-top:14px">
        <div class="card-header"><div class="card-title">How it works</div></div>
        <div class="card-body" style="font-size:12px;color:var(--ink-2);line-height:1.8">
          <div><b>1.</b> Add a connection with your provider's details or a full connection string.</div>
          <div><b>2.</b> Click <b>Test</b> to verify NexHigh can reach the database.</div>
          <div><b>3.</b> Click <b>Sync Data</b> to copy your chart of accounts, vouchers and reports into the cloud database.</div>
          <div><b>4.</b> Mark a connection <b>Active</b> to designate it as your primary cloud data source.</div>
          <div style="margin-top:8px;color:var(--muted)"><b>Note:</b> Your local encrypted database remains the source of truth. Sync pushes a copy to the cloud for backup, reporting and external access.</div>
        </div>
      </div>`;
    $('#pageActions').innerHTML = `<button class="btn btn-primary" onclick="app.dsForm()">+ Add Connection</button>`;
  },

  dsForm(existing = null) {
    const types = state.dsTypes || [];
    const t = existing || {};
    const opts = types.map(x => `<option value="${x.key}" ${t.type === x.key ? 'selected' : ''}>${esc(x.label)}</option>`).join('');
    const sample = (types.find(x => x.key === t.type) || types[0] || {}).sample || '';
    $('#pageBody').innerHTML = `
      <div class="card" style="max-width:760px">
        <div class="card-header"><div class="card-title">${existing ? 'Edit' : 'Add'} Cloud Database Connection</div>
          <button class="btn btn-ghost btn-sm" onclick="app.goto('data-sources')">Back</button>
        </div>
        <div class="card-body">
          <form id="dsFormEl">
            <div class="form-grid">
              <div class="form-group"><label class="form-label">Connection Name</label><input class="form-control" id="ds-name" value="${esc(t.name || '')}" placeholder="e.g. Production Postgres" required></div>
              <div class="form-group"><label class="form-label">Database Type</label><select class="form-control" id="ds-type" onchange="app.dsTypeHint()">${opts}</select></div>
              <div class="form-group full"><label class="form-label">Connection String (recommended)</label><input class="form-control" id="ds-cs" value="" placeholder="${esc(sample)}"><div class="form-help">Paste a full URI from your provider. If provided, host/port/user fields below are ignored.</div></div>
              <div class="form-group"><label class="form-label">Host</label><input class="form-control" id="ds-host" value="${esc(t.host || '')}" placeholder="db.example.com"></div>
              <div class="form-group"><label class="form-label">Port</label><input class="form-control" id="ds-port" value="${esc(t.port || '')}" placeholder="5432"></div>
              <div class="form-group"><label class="form-label">Database</label><input class="form-control" id="ds-db" value="${esc(t.database || '')}" placeholder="nexhigh"></div>
              <div class="form-group"><label class="form-label">Username</label><input class="form-control" id="ds-user" value="${esc(t.username || '')}" placeholder="dbuser"></div>
              <div class="form-group"><label class="form-label">Password</label><input type="password" class="form-control" id="ds-pass" placeholder="${existing ? 'Leave blank to keep current' : '••••••••'}"></div>
              <div class="form-group"><label class="form-label">SSL / TLS</label><select class="form-control" id="ds-ssl"><option value="0" ${t.ssl ? '' : 'selected'}>Disabled</option><option value="1" ${t.ssl ? 'selected' : ''}>Enabled</option></select></div>
            </div>
            <div class="form-help" id="ds-hint" style="margin-top:10px"></div>
            <div class="form-actions">
              <button type="button" class="btn btn-ghost" onclick="app.goto('data-sources')">Cancel</button>
              <button type="submit" class="btn btn-primary">${existing ? 'Save Changes' : 'Add Connection'}</button>
            </div>
          </form>
        </div>
      </div>`;
    this.dsTypeHint();
    $('#dsFormEl').addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = {
        name: $('#ds-name').value.trim(),
        type: $('#ds-type').value,
        connectionString: $('#ds-cs').value.trim(),
        host: $('#ds-host').value.trim(), port: $('#ds-port').value.trim(),
        database: $('#ds-db').value.trim(), username: $('#ds-user').value.trim(),
        password: $('#ds-pass').value,
        ssl: $('#ds-ssl').value === '1',
      };
      try {
        if (existing) await api('PUT', `/data-sources/${existing.id}`, payload);
        else await api('POST', '/data-sources', payload);
        toast(existing ? 'Connection updated' : 'Cloud connection added', 'success');
        this.goto('data-sources');
      } catch (err) { toast(err.message, 'error'); }
    });
  },

  dsTypeHint() {
    const type = $('#ds-type') ? $('#ds-type').value : '';
    const info = (state.dsTypes || []).find(x => x.key === type);
    const hint = $('#ds-hint');
    if (hint && info) hint.textContent = info.hint + (info.sample ? ' — Example: ' + info.sample : '');
  },

  async dsTest(id) {
    toast('Testing connection...', 'info');
    try {
      const r = await api('POST', `/data-sources/${id}/test`, {});
      if (r.ok) toast(`Connected to ${r.version || r.type} (${r.latencyMs}ms)`, 'success');
      else toast(`Connection failed: ${r.error}`, 'error');
    } catch (e) { toast(e.message, 'error'); }
    this.goto('data-sources');
  },

  async dsSync(id) {
    if (!(await this.ask({
      title: 'Sync to cloud database',
      message: 'All accounting data for this company will be written to the cloud database. Rows already there are replaced.',
      confirmLabel: 'Sync data',
      danger: true,
    }))) return;
    toast('Syncing data to cloud...', 'info');
    try {
      const r = await api('POST', `/data-sources/${id}/sync`, {});
      toast(`Synced ${r.rows || 0} rows across ${r.tables || 0} tables`, 'success');
    } catch (e) {
      toast('Sync failed: ' + e.message, 'error');
      if (e.logs) console.warn(e.logs);
    }
    this.goto('data-sources');
  },

  async dsActivate(id, active) {
    try {
      await api('POST', `/data-sources/${id}/${active ? 'activate' : 'deactivate'}`, {});
      toast(active ? 'Cloud connection set as active' : 'Cloud connection deactivated', 'success');
      this.goto('data-sources');
    } catch (e) { toast(e.message, 'error'); }
  },

  async dsEdit(id) {
    // Need details including secrets? We only expose masked fields; re-fetch raw list via API not possible.
    // Use the masked list from state (reload list then find) — password intentionally stays blank.
    const sources = await api('GET', '/data-sources');
    const s = sources.find(x => x.id === id);
    if (!s) return toast('Connection not found', 'error');
    this.dsForm(s);
  },

  async dsDelete(id) {
    if (!(await this.ask({
      title: 'Delete cloud connection',
      message: 'This removes the saved connection. Data already synced to the cloud database is not deleted.',
      confirmLabel: 'Delete connection',
      danger: true,
    }))) return;
    try {
      await api('DELETE', `/data-sources/${id}`);
      toast('Connection removed', 'success');
      this.goto('data-sources');
    } catch (e) { toast(e.message, 'error'); }
  },

  // ========================================================================
  // SECURITY — restricted access + red flags
  // ========================================================================
  showAccessModal(module, hasPassword) {
    state.pendingAccessModule = module;
    $('#accessModuleName').textContent = module.replace(/_/g, ' ');
    $('#accessPassword').value = '';
    $('#accessError').style.display = 'none';
    if (!hasPassword) {
      $('#accessError').textContent = 'No data access password has been configured by your administrator.';
      $('#accessError').style.display = 'block';
    }
    $('#accessModal').style.display = 'flex';
    setTimeout(() => $('#accessPassword').focus(), 50);
  },

  closeAccessModal() {
    $('#accessModal').style.display = 'none';
    state.pendingAccessModule = null;
    this.goto('dashboard');
  },

  async verifyAccess() {
    const module = state.pendingAccessModule;
    const password = $('#accessPassword').value;
    if (!password) { $('#accessError').textContent = 'Enter the password'; $('#accessError').style.display = 'block'; return; }
    try {
      await api('POST', `/auth/access/${module}/verify`, { password });
      $('#accessModal').style.display = 'none';
      state.pendingAccessModule = null;
      toast('Access granted', 'success');
      this.render(module === 'reports' ? 'trial-balance' : module === 'vouchers' ? 'voucher-list' : 'dashboard');
    } catch (e) {
      $('#accessError').textContent = e.message;
      $('#accessError').style.display = 'block';
      $('#accessPassword').value = '';
    }
  },

  // ========================================================================
  // PRO FEATURES — tools most accounting apps don't have
  // ========================================================================
  async pageProFeatures() {
    const [templates, recurring, locks, notes, fields] = await Promise.all([
      api('GET', '/templates'), api('GET', '/recurring'), api('GET', '/period-locks'),
      api('GET', '/notes'), api('GET', '/custom-fields'),
    ]);
    const featureCards = `
      <div class="feature-cards">
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-bolt"></use></svg></div><h3>Command Palette</h3><p>Ctrl+P — instantly search and jump to any ledger, voucher, company or page.</p><button class="btn ghost sm" onclick="app.openPalette()">Open Palette</button></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-note"></use></svg></div><h3>Voucher Templates</h3><p>Save recurring transaction patterns and create vouchers in one click.</p><button class="btn ghost sm" onclick="app.goto('pro-features')">${templates.length} saved</button></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-refresh"></use></svg></div><h3>Recurring Vouchers</h3><p>Auto-generate monthly, quarterly or yearly entries on schedule.</p><button class="btn ghost sm" onclick="app.runRecurring()">Run Due Now</button></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-lock"></use></svg></div><h3>Period Locking</h3><p>Close a date range so no backdated entries can be posted.</p><button class="btn ghost sm" onclick="app.lockPeriodPrompt()">Lock Period</button></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-paperclip"></use></svg></div><h3>Attachments</h3><p>Attach invoices/receipts to vouchers, encrypted at rest.</p><button class="btn ghost sm" onclick="app.goto('voucher-list')">Open Vouchers</button></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-settings"></use></svg></div><h3>Custom Fields</h3><p>Add your own fields to ledgers for industry-specific data.</p><button class="btn ghost sm" onclick="app.addCustomFieldPrompt()">Add Field</button></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-clipboard"></use></svg></div><h3>CSV Export</h3><p>Export ledgers, vouchers and trial balance to CSV.</p><button class="btn ghost sm" onclick="app.exportCSV('ledgers')">Export Ledgers</button></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-trend"></use></svg></div><h3>Book Health</h3><p>Automatic ratios and a 0–100 health score for your books.</p><button class="btn ghost sm" onclick="app.goto('health')">View Score</button></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-scroll"></use></svg></div><h3>Audit Trail</h3><p>Every action logged with user, time and IP.</p><button class="btn ghost sm" onclick="app.goto('audit')">View Log</button></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-save"></use></svg></div><h3>Backup &amp; Restore</h3><p>Download an encrypted copy of your entire database.</p><button class="btn ghost sm" onclick="app.downloadBackup()">Download Backup</button></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-note"></use></svg></div><h3>Notes</h3><p>Pin notes and reminders to your books.</p><button class="btn ghost sm" onclick="app.addNotePrompt()">Add Note</button></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-search"></use></svg></div><h3>Duplicate Detection</h3><p>Warns when posting a voucher that matches an existing one.</p><span class="badge badge-ok">Active</span></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-lock"></use></svg></div><h3>Secure Vault</h3><p>Encrypt your books into a portable file protected by a password you set. Share it with anyone — only the password unlocks it.</p><button class="btn ghost sm" onclick="window.open('/vault','_blank')">Open Vault</button></div>
      </div>`;

    const tmplRows = templates.map(t => `<tr><td>${esc(t.name)}</td><td>${esc(t.voucher_type_name || t.voucher_type_id)}</td><td>${t.entries ? t.entries.length : 0}</td><td><div class="row-actions"><button class="btn ghost sm" onclick="app.useTemplate(${t.id})">Use</button><button class="btn ghost sm btn-danger-ghost" onclick="app.delTemplate(${t.id})">Del</button></div></td></tr>`).join('') || '<tr><td colspan="4" class="empty">No templates yet — save one from the voucher entry page.</td></tr>';
    const recRows = recurring.map(r => `<tr><td>${esc(r.name)}</td><td>${esc(r.frequency)}</td><td>${esc(r.next_date)}</td><td><span class="badge ${r.active ? 'badge-ok' : 'badge-off'}">${r.active ? 'Active' : 'Paused'}</span></td><td><div class="row-actions"><button class="btn ghost sm" onclick="app.toggleRecurring(${r.id}, ${r.active ? 0 : 1})">${r.active ? 'Pause' : 'Resume'}</button><button class="btn ghost sm btn-danger-ghost" onclick="app.delRecurring(${r.id})">Del</button></div></td></tr>`).join('') || '<tr><td colspan="5" class="empty">No recurring vouchers.</td></tr>';
    const lockRows = locks.map(l => `<tr><td>${esc(l.from_date)} → ${esc(l.to_date)}</td><td>${esc(l.note || '')}</td><td>${esc(l.locked_by)}</td><td><button class="btn ghost sm btn-danger-ghost" onclick="app.unlockPeriod(${l.id})">Unlock</button></td></tr>`).join('') || '<tr><td colspan="4" class="empty">No locked periods.</td></tr>';
    const noteRows = notes.map(n => `<tr><td>${n.pinned ? '<svg class="icon" aria-hidden="true"><use href="#i-pin"></use></svg>' : ''} <b>${esc(n.title)}</b></td><td>${esc(n.body || '')}</td><td><button class="btn ghost sm btn-danger-ghost" onclick="app.delNote(${n.id})">Del</button></td></tr>`).join('') || '<tr><td colspan="3" class="empty">No notes.</td></tr>';
    const fieldRows = fields.map(f => `<tr><td>${esc(f.entity)}</td><td>${esc(f.name)}</td><td>${esc(f.type)}</td><td><button class="btn ghost sm btn-danger-ghost" onclick="app.delField(${f.id})">Del</button></td></tr>`).join('') || '<tr><td colspan="4" class="empty">No custom fields.</td></tr>';

    $('#pageBody').innerHTML = featureCards + `
      <div class="card"><div class="card-header"><div class="card-title">Voucher Templates</div><button class="btn solid sm" onclick="app.saveCurrentAsTemplate()">Save Current Voucher as Template</button></div><div class="card-body"><div class="table-wrap"><table class="data"><thead><tr><th>Name</th><th>Type</th><th>Entries</th><th>Actions</th></tr></thead><tbody>${tmplRows}</tbody></table></div></div></div>
      <div class="card" style="margin-top:12px"><div class="card-header"><div class="card-title">Recurring Vouchers</div><button class="btn solid sm" onclick="app.addRecurringPrompt()">+ Add Recurring</button></div><div class="card-body"><div class="table-wrap"><table class="data"><thead><tr><th>Name</th><th>Frequency</th><th>Next Date</th><th>Status</th><th>Actions</th></tr></thead><tbody>${recRows}</tbody></table></div></div></div>
      <div class="card" style="margin-top:12px"><div class="card-header"><div class="card-title">Period Locks</div></div><div class="card-body"><div class="table-wrap"><table class="data"><thead><tr><th>Range</th><th>Note</th><th>Locked By</th><th>Actions</th></tr></thead><tbody>${lockRows}</tbody></table></div></div></div>
      <div class="card" style="margin-top:12px"><div class="card-header"><div class="card-title">Custom Fields &amp; Notes</div></div><div class="card-body">
        <div class="section-title">Custom Fields</div><div class="table-wrap"><table class="data"><thead><tr><th>Entity</th><th>Name</th><th>Type</th><th>Actions</th></tr></thead><tbody>${fieldRows}</tbody></table></div>
        <div class="section-title" style="margin-top:16px">Notes</div><div class="table-wrap"><table class="data"><thead><tr><th>Title</th><th>Body</th><th>Actions</th></tr></thead><tbody>${noteRows}</tbody></table></div>
      </div></div>`;
    $('#pageActions').innerHTML = `<button class="btn ghost" onclick="app.openPalette()"><svg class="icon" aria-hidden="true"><use href="#i-search"></use></svg> Quick Search</button><button class="btn solid" onclick="app.goto('health')">Health Score</button>`;
  },

  async pageAudit() {
    const rows = await api('GET', '/audit?limit=300');
    let html = rows.map(a => `<tr><td>${esc(a.ts)}</td><td>${esc(a.username)}</td><td><span class="badge badge-info">${esc(a.action)}</span></td><td>${esc(a.entity)}</td><td>${esc(a.entity_id)}</td><td>${esc(a.detail || '')}</td><td>${esc(a.ip || '')}</td></tr>`).join('');
    if (!html) html = '<tr><td colspan="7" class="empty">No activity recorded yet.</td></tr>';
    $('#pageBody').innerHTML = `<div class="card"><div class="card-header"><div class="card-title">Audit Trail <span class="badge badge-off" style="margin-left:6px">${rows.length} events</span></div></div><div class="card-body"><div class="table-wrap"><table class="data"><thead><tr><th>Time</th><th>User</th><th>Action</th><th>Entity</th><th>ID</th><th>Detail</th><th>IP</th></tr></thead><tbody>${html}</tbody></table></div></div></div>`;
  },

  // ========================================================================
  // FINANCE PAGES — budgets, currencies, bank recon, ageing, day-end
  // ========================================================================
  async pageBudgets() {
    const [budgets, groups, variance] = await Promise.all([
      api('GET', '/budgets'),
      api('GET', `/companies/${state.companyId}/groups`),
      api('GET', '/reports/budget-variance', null, { query: { company_id: state.companyId, period: new Date().toISOString().slice(0, 7) } }).catch(() => null)
    ]);
    
    const rows = budgets.map(b => {
      const pct = Math.min(100, b.pct);
      const color = b.pct > 100 ? 'var(--rose)' : b.pct > 80 ? 'var(--amber)' : 'var(--cr)';
      return `<tr><td>${esc(b.period)}</td><td>${esc(b.group_name || b.ledger_name || '—')}</td><td class="num">${money(b.amount)}</td><td class="num">${money(b.actual)}</td><td class="num ${b.variance > 0 ? 'neg' : 'pos'}">${money(b.variance)}</td><td style="min-width:120px"><div style="background:var(--line);height:8px;border-radius:4px;overflow:hidden"><div style="width:${pct}%;height:100%;background:${color}"></div></div><span style="font-size:9.5px;color:var(--muted)">${b.pct}%</span></td><td><button class="btn ghost sm btn-danger-ghost" onclick="app.delBudget(${b.id})">Del</button></td></tr>`;
    }).join('') || '<tr><td colspan="7" class="empty">No budgets set. Add one below.</td></tr>';
    
    let varianceHtml = '';
    if (variance) {
      const vRows = variance.details.map(d => `
        <tr>
          <td>${esc(d.group_name || d.ledger_name || '—')}</td>
          <td class="num">${money(d.budget)}</td>
          <td class="num">${money(d.actual)}</td>
          <td class="num ${d.variance > 0 ? 'neg' : 'pos'}">${money(d.variance)}</td>
          <td class="num">${d.pct}%</td>
          <td><span class="badge ${d.status === 'favorable' ? 'badge-ok' : 'badge-warn'}">${d.status}</span></td>
        </tr>`).join('');
      
      varianceHtml = `
        <div class="card" style="margin-top:12px">
          <div class="card-header"><div class="card-title">Variance Analysis — ${variance.period}</div>
            <div style="display:flex;gap:12px;align-items:center">
              <span style="font-size:12px;color:var(--muted)">Total Budget: ${money(variance.summary.total_budget)} | Actual: ${money(variance.summary.total_actual)} | Variance: ${money(variance.summary.total_variance)} (${variance.summary.pct}%)</span>
            </div>
          </div>
          <div class="card-body"><div class="table-wrap"><table class="data">
            <thead><tr><th>Account</th><th class="num">Budget</th><th class="num">Actual</th><th class="num">Variance</th><th class="num">% of Budget</th><th>Status</th></tr></thead>
            <tbody>${vRows}</tbody>
            <tfoot><tr class="tfoot-row"><td><b>Total</b></td><td class="num">${money(variance.summary.total_budget)}</td><td class="num">${money(variance.summary.total_actual)}</td><td class="num">${money(variance.summary.total_variance)}</td><td class="num">${variance.summary.pct}%</td><td></td></tr></tfoot>
          </table></div></div>
        </div>`;
    }
    
    $('#pageBody').innerHTML = `
      <div class="card"><div class="card-header"><div class="card-title">Budgets vs Actual</div></div><div class="card-body">
        <div class="table-wrap"><table class="data"><thead><tr><th>Period</th><th>Account</th><th class="num">Budget</th><th class="num">Actual</th><th class="num">Variance</th><th>Progress</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
        <div class="section-title" style="margin-top:16px">Add Budget</div>
        <div class="form-grid">
          <div class="form-group"><label class="form-label">Period (e.g. 2026-11)</label><input class="form-control sm" id="bud-period" value="${new Date().toISOString().slice(0,7)}"></div>
          <div class="form-group"><label class="form-label">Group</label><select class="form-control sm" id="bud-group"><option value="">-- All --</option>${groups.map(g=>`<option value="${g.id}">${esc(g.name)}</option>`).join('')}</select></div>
          <div class="form-group"><label class="form-label">Amount</label><input type="number" class="form-control sm" id="bud-amount"></div>
          <div class="form-group"><label class="form-label">Note</label><input class="form-control sm" id="bud-note"></div>
        </div>
        <div class="form-actions"><button class="btn solid" onclick="app.addBudget()">Add Budget</button></div>
      </div></div>
      ${varianceHtml}`;
    $('#pageActions').innerHTML = `<button class="btn ghost" onclick="app.goto('utilities')">Utilities</button>`;
  },
  async addBudget() {
    try { await api('POST', '/budgets', { period: $('#bud-period').value, group_id: $('#bud-group').value || null, amount: $('#bud-amount').value, note: $('#bud-note').value }); toast('Budget added', 'success'); this.render('budgets'); }
    catch (e) { toast(e.message, 'error'); }
  },
  async delBudget(id) {
    if (!(await this.ask({ title: 'Delete budget', message: 'Delete this budget line? The actual figures are not affected.', confirmLabel: 'Delete', danger: true }))) return;
    try { await api('DELETE', '/budgets/' + id); toast('Budget deleted', 'success'); this.render('budgets'); }
    catch (e) { toast(e.message, 'error'); }
  },

  async pageCurrencies() {
    const [rows, forexRates, glReport] = await Promise.all([
      api('GET', '/currencies'),
      api('GET', '/forex/rates').catch(() => []),
      api('GET', '/reports/forex-gain-loss', null, { query: { company_id: state.companyId, from: this.rangeFrom(), to: this.rangeTo() } }).catch(() => null)
    ]);
    
    const body = rows.map(c => `<tr><td><b>${esc(c.code)}</b></td><td>${esc(c.name || '')}</td><td>${esc(c.symbol || '')}</td><td class="num">${c.rate}</td><td>${c.is_base ? '<span class="badge badge-ok">Base</span>' : ''}</td><td><div class="row-actions"><button class="btn ghost sm" onclick="app.editCurrencyRate(${c.id}, ${c.rate})">Edit Rate</button><button class="btn ghost sm btn-danger-ghost" onclick="app.delCurrency(${c.id})">Del</button></div></td></tr>`).join('') || '<tr><td colspan="6" class="empty">No currencies configured.</td></tr>';
    
    const forexBody = forexRates.map(f => `<tr><td>${esc(f.from_currency)}</td><td>${esc(f.to_currency)}</td><td class="num">${f.rate}</td><td>${fmtDate(f.date)}</td><td>${esc(f.source || 'manual')}</td><td><button class="btn ghost sm btn-danger-ghost" onclick="app.deleteForexRate(${f.id})">Del</button></td></tr>`).join('') || '<tr><td colspan="6" class="empty">No forex rates defined.</td></tr>';
    
    let glHtml = '';
    if (glReport) {
      glHtml = `
        <div class="card" style="margin-top:12px"><div class="card-header"><div class="card-title">Forex Gain/Loss — ${fmtDate(glReport.from)} to ${fmtDate(glReport.to)}</div></div>
        <div class="card-body">
          <div class="feature-cards">
            <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-card"></use></svg></div><h3>Realized</h3><p style="font-family:var(--mono);font-size:18px;color:${glReport.realized_gain_loss >= 0 ? 'var(--cr)' : 'var(--rose)'}">${money(glReport.realized_gain_loss)}</p></div>
            <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-trend"></use></svg></div><h3>Unrealized</h3><p style="font-family:var(--mono);font-size:18px;color:${glReport.unrealized_gain_loss >= 0 ? 'var(--cr)' : 'var(--rose)'}">${money(glReport.unrealized_gain_loss)}</p></div>
            <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-scale"></use></svg></div><h3>Total</h3><p style="font-family:var(--mono);font-size:18px;color:${glReport.total_gain_loss >= 0 ? 'var(--cr)' : 'var(--rose)'}">${money(glReport.total_gain_loss)}</p></div>
          </div>
          ${glReport.unrealized_details?.length ? `<h4 style="margin:16px 0 8px">Unrealized by Ledger</h4><div class="table-wrap"><table class="data"><thead><tr><th>Ledger</th><th>Currency</th><th class="num">Balance</th><th class="num">Rate</th><th class="num">Base Value</th><th class="num">Unrealized GL</th></tr></thead><tbody>${glReport.unrealized_details.map(u => `<tr><td>${esc(u.name)}</td><td>${esc(u.currency_code)}</td><td class="num">${money(u.balance)}</td><td class="num">${u.current_rate || '—'}</td><td class="num">${money(u.base_value || 0)}</td><td class="num ${u.unrealized_gl >= 0 ? 'pos' : 'neg'}">${money(u.unrealized_gl || 0)}</td></tr>`).join('')}</tbody></table></div>` : ''}
        </div></div>`;
    }
    
    $('#pageBody').innerHTML = `<div class="card"><div class="card-header"><div class="card-title">Multi-Currency &amp; Forex</div></div><div class="card-body">
      <p class="hint">Add currencies and their exchange rate relative to your base currency. Use the Currency Converter in Utilities for quick calculations.</p>
      <div class="table-wrap"><table class="data"><thead><tr><th>Code</th><th>Name</th><th>Symbol</th><th class="num">Rate</th><th>Base</th><th>Actions</th></tr></thead><tbody>${body}</tbody></table></div>
      <div class="section-title" style="margin-top:16px">Add Currency</div>
      <div class="form-grid">
        <div class="form-group"><label class="form-label">Code</label><input class="form-control sm" id="cur-code" placeholder="EUR"></div>
        <div class="form-group"><label class="form-label">Name</label><input class="form-control sm" id="cur-name" placeholder="Euro"></div>
        <div class="form-group"><label class="form-label">Symbol</label><input class="form-control sm" id="cur-symbol" placeholder="€"></div>
        <div class="form-group"><label class="form-label">Rate</label><input type="number" class="form-control sm" id="cur-rate" value="1" step="0.0001"></div>
      </div>
      <div class="form-actions"><button class="btn solid" onclick="app.addCurrency()">Add Currency</button></div>
      
      <hr style="margin:20px 0">
      <div class="section-title">Forex Rates (Daily)</div>
      <div class="table-wrap"><table class="data"><thead><tr><th>From</th><th>To</th><th class="num">Rate</th><th>Date</th><th>Source</th><th>Actions</th></tr></thead><tbody>${forexBody}</tbody></table></div>
      <div class="section-title" style="margin-top:16px">Add Forex Rate</div>
      <div class="form-grid">
        <div class="form-group"><label class="form-label">From</label><input class="form-control sm" id="fx-from" placeholder="USD"></div>
        <div class="form-group"><label class="form-label">To</label><input class="form-control sm" id="fx-to" placeholder="INR"></div>
        <div class="form-group"><label class="form-label">Rate</label><input type="number" class="form-control sm" id="fx-rate" value="1" step="0.0001"></div>
        <div class="form-group"><label class="form-label">Date</label><input type="date" class="form-control sm" id="fx-date" value="${new Date().toISOString().slice(0,10)}"></div>
      </div>
      <div class="form-actions"><button class="btn solid" onclick="app.addForexRate()">Add Rate</button></div>
      
      ${glHtml}
    </div></div>`;
  },
  async addCurrency() { try { await api('POST', '/currencies', { code: $('#cur-code').value, name: $('#cur-name').value, symbol: $('#cur-symbol').value, rate: $('#cur-rate').value }); toast('Currency added', 'success'); this.render('currencies'); } catch(e) { toast(e.message,'error'); } },
  async editCurrencyRate(id, rate) {
    const r = await this.ask({
      title: 'Edit exchange rate',
      message: 'The rate is how many base-currency units one unit of this currency is worth.',
      confirmLabel: 'Save rate',
      fields: [{ id: 'rate', label: 'Exchange rate', type: 'number', value: rate, step: '0.0001', min: 0, required: true }],
    });
    if (!r) return;
    try { await api('PUT', '/currencies/' + id, { rate: r.rate }); toast('Exchange rate updated', 'success'); this.render('currencies'); }
    catch (e) { toast(e.message, 'error'); }
  },
  async delCurrency(id) {
    if (!(await this.ask({ title: 'Delete currency', message: 'Delete this currency? Ledgers already using it keep their recorded balances.', confirmLabel: 'Delete', danger: true }))) return;
    try { await api('DELETE', '/currencies/' + id); toast('Currency deleted', 'success'); this.render('currencies'); }
    catch (e) { toast(e.message, 'error'); }
  },

  // Forex Rate Management
  async addForexRate() { try { await api('POST', '/forex/rates', { from_currency: $('#fx-from').value.toUpperCase(), to_currency: $('#fx-to').value.toUpperCase(), rate: parseFloat($('#fx-rate').value), date: $('#fx-date').value }); toast('Forex rate added', 'success'); this.render('currencies'); } catch(e) { toast(e.message,'error'); } },
  async deleteForexRate(id) {
    if (!(await this.ask({ title: 'Delete forex rate', message: 'Delete this daily rate? Past conversions keep the rate they were posted with.', confirmLabel: 'Delete', danger: true }))) return;
    try { await api('DELETE', '/forex/rates/' + id); toast('Forex rate deleted', 'success'); this.render('currencies'); }
    catch (e) { toast(e.message, 'error'); }
  },

  async pageBankRecon() {
    const [data, ledgers, position] = await Promise.all([
      api('GET','/bank-recon'),
      api('GET', `/companies/${state.companyId}/ledgers`),
      api('GET','/bank-recon/summary').catch(() => null),
    ]);
    const bankLedgers = ledgers.filter(l => /bank|cash/i.test(l.group_name || '') || /bank/i.test(l.name));
    const rows = data.items.map(x => `<tr><td>${esc(x.txn_date)}</td><td>${esc(x.description||'')}${x.matched_voucher_number ? `<div class="muted" style="font-size:11px">Voucher ${esc(x.matched_voucher_number)}</div>` : ''}</td><td class="num ${x.amount<0?'neg':'pos'}">${money(x.amount)}</td><td>${esc(x.direction||'')}</td><td>${x.status==='reconciled'?'<span class="badge badge-ok">Matched</span>':'<span class="badge badge-warn">Unreconciled</span>'}</td><td><div class="row-actions">${x.status!=='reconciled'?`<button class="btn ghost sm" onclick="app.openBankMatch(${x.id})">Match</button>`:''}<button class="btn ghost sm btn-danger-ghost" onclick="app.delBank(${x.id})">Del</button></div></td></tr>`).join('') || '<tr><td colspan="6" class="empty">No bank transactions. Add below or import a CSV.</td></tr>';
    const bookBalance = position?.totals?.book_balance ?? null;
    const difference = position?.totals?.difference ?? null;
    $('#pageBody').innerHTML = `
      <div class="feature-cards">
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-bank"></use></svg></div><h3>Book Balance</h3><p style="font-family:var(--mono);font-size:18px">${bookBalance === null ? '—' : money(bookBalance)}</p><p>per ledger records</p></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-note"></use></svg></div><h3>Statement Net</h3><p style="font-family:var(--mono);font-size:18px">${money(data.summary.statement_net)}</p><p>${data.summary.total} imported line(s)</p></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-check"></use></svg></div><h3>Reconciled</h3><p style="font-family:var(--mono);font-size:18px;color:var(--cr)">${data.summary.reconciled}</p><p>${money(data.summary.reconciled_net)} net</p></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-alert"></use></svg></div><h3>Unreconciled</h3><p style="font-family:var(--mono);font-size:18px;color:var(--amber)">${data.summary.unreconciled}</p><p>${money(data.summary.unreconciled_net)} net</p></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-scale"></use></svg></div><h3>Book vs Statement</h3><p style="font-family:var(--mono);font-size:18px;color:${difference === 0 ? 'var(--cr)' : 'var(--amber)'}">${difference === null ? '—' : money(difference)}</p><p>difference</p></div>
      </div>
      <div class="card"><div class="card-header"><div class="card-title">Bank Statement Lines</div></div><div class="card-body">
        <div class="table-wrap"><table class="data"><thead><tr><th>Date</th><th>Description</th><th class="num">Amount</th><th>Direction</th><th>Status</th><th>Actions</th></tr></thead><tbody>${rows}</tbody></table></div>
        <div class="section-title" style="margin-top:16px">Add Transaction</div>
        <div class="form-grid">
          <div class="form-group"><label class="form-label">Bank Ledger</label><select class="form-control sm" id="bank-ledger"><option value="">-- None --</option>${bankLedgers.map(l=>`<option value="${l.id}">${esc(l.name)}</option>`).join('')}</select></div>
          <div class="form-group"><label class="form-label">Date</label><input type="date" class="form-control sm" id="bank-date" value="${new Date().toISOString().slice(0,10)}"></div>
          <div class="form-group full"><label class="form-label">Description</label><input class="form-control sm" id="bank-desc"></div>
          <div class="form-group"><label class="form-label">Amount</label><input type="number" class="form-control sm" id="bank-amount"></div>
          <div class="form-group"><label class="form-label">Reference</label><input class="form-control sm" id="bank-ref"></div>
        </div>
        <div class="form-actions"><button class="btn solid" onclick="app.addBankTxn()">Add</button><button class="btn ghost" onclick="app.importBankCSV()">Import CSV</button><button class="btn btn-primary" onclick="app.autoMatchBank()">Auto-Match</button></div>
      </div></div>`;
  },
  async addBankTxn() { try { await api('POST','/bank-recon',{ledger_id:$('#bank-ledger').value||null,txn_date:$('#bank-date').value,description:$('#bank-desc').value,amount:$('#bank-amount').value,reference:$('#bank-ref').value}); toast('Transaction added','success'); this.render('bank-recon'); } catch(e){toast(e.message,'error');} },
  async openBankMatch(id) {
    const d = await api('GET', `/bank-recon/${id}/candidates`);
    const line = d.line;
    const options = d.candidates.map(c => `<option value="${c.voucher_id}">${esc(c.date)} · ${esc(c.voucher_number)} · ${esc(c.ledgers.join(', '))} · ${money(c.bank_amount)}${c.amount_diff ? ` (diff ${money(c.amount_diff)})` : ''}</option>`).join('');
    $('#modalTitle').textContent = `Match ${fmtDate(line.txn_date)} · ${money(line.signed_amount)}`;
    $('#modalBody').innerHTML = `
      <p class="modal-hint">${esc(line.description || 'Bank statement line')}${line.reference ? ` · ${esc(line.reference)}` : ''}${line.ledger_name ? ` · ${esc(line.ledger_name)}` : ''}</p>
      <div class="form-group"><label class="form-label">Voucher</label>
        <select class="form-control" id="bank-match-voucher"><option value="">Mark reconciled without a voucher</option>${options}</select>
      </div>
      ${d.candidates.length ? '' : '<p class="modal-hint">No voucher matches this line within the tolerance. You can mark it reconciled manually or adjust the tolerance.</p>'}
      <div class="form-actions"><button class="btn solid" onclick="app.confirmBankMatch(${id})">Match</button><button class="btn ghost" onclick="app.closeModal()">Cancel</button></div>`;
    $('#modal').style.display = 'flex';
  },
  async confirmBankMatch(id) {
    const voucher = $('#bank-match-voucher').value;
    try {
      await api('PUT',`/bank-recon/${id}/match`,{voucher_id:voucher||null});
      this.closeModal(); toast('Marked as reconciled','success'); this.render('bank-recon');
    } catch (e) { toast(e.message, 'error'); }
  },
  async delBank(id) {
    if (!(await this.ask({ title: 'Delete bank line', message: 'Delete this statement line? The matching voucher is not affected.', confirmLabel: 'Delete line', danger: true }))) return;
    try { await api('DELETE','/bank-recon/'+id); toast('Statement line deleted', 'success'); this.render('bank-recon'); }
    catch (e) { toast(e.message, 'error'); }
  },
  async importBankCSV() {
    const r = await this.ask({
      title: 'Import bank statement',
      message: 'Paste CSV rows with a header row: Date, Description, Amount.',
      confirmLabel: 'Import lines',
      fields: [{ id: 'csv', label: 'CSV data', type: 'textarea', rows: 8, placeholder: 'Date,Description,Amount\n2026-12-01,Card settlement,1250.00', required: true }],
    });
    if (!r) return;
    try {
      const res = await api('POST','/bank-recon/import',{ csv: r.csv, ledger_id: $('#bank-ledger').value || null });
      toast(`Imported ${res.imported} line(s)`, 'success');
      this.render('bank-recon');
    } catch (e) { toast(e.message, 'error'); }
  },

  async autoMatchBank() {
    const r = await this.ask({
      title: 'Auto-match statement lines',
      message: 'Match unreconciled lines to vouchers by date and amount. Tighter tolerances give fewer, safer matches.',
      confirmLabel: 'Run auto-match',
      fields: [
        { id: 'days', label: 'Date tolerance (days)', type: 'number', value: 2, min: 0 },
        { id: 'amount', label: 'Amount tolerance (0 for exact)', type: 'number', value: 0, min: 0, step: '0.01' },
      ],
    });
    if (!r) return;
    try {
      const res = await api('POST', '/bank-recon/auto-match', { date_tolerance_days: parseInt(r.days) || 2, amount_tolerance: parseFloat(r.amount) || 0 });
      toast(`Auto-matched ${res.matched} of ${res.total_unreconciled} transactions${res.ambiguous ? ` · ${res.ambiguous} ambiguous` : ''}${res.unmatched ? ` · ${res.unmatched} unmatched` : ''}`, 'success');
      this.render('bank-recon');
    } catch (e) { toast(e.message, 'error'); }
  },

  async pageReceivables() {
    const d = await api('GET','/reports/ageing', null, { query: { company_id: state.companyId } });
    const rows = d.data.map(x => `<tr><td><b>${esc(x.name)}</b></td><td>${esc(x.nature)}</td><td class="num">${money(x.balance)}</td><td class="num">${x.days}</td><td><span class="badge ${x.bucket==='180+'?'badge-danger':x.bucket==='91-180'?'badge-warn':'badge-info'}">${esc(x.bucket)}</span></td></tr>`).join('') || '<tr><td colspan="5" class="empty">No outstanding balances.</td></tr>';
    const receivableBuckets = d.summary.receivable_buckets || d.summary;
    const overdue = money((receivableBuckets['91-180'] || 0) + (receivableBuckets['180+'] || 0));
    $('#pageBody').innerHTML = `<div class="feature-cards">
      <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-card"></use></svg></div><h3>Receivables</h3><p style="font-family:var(--mono);font-size:18px">${money(d.summary.total_receivables)}</p></div>
      <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-currency"></use></svg></div><h3>Payables</h3><p style="font-family:var(--mono);font-size:18px">${money(d.summary.total_payables)}</p></div>
      <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-scale"></use></svg></div><h3>Net Position</h3><p style="font-family:var(--mono);font-size:18px;color:${d.summary.net_position>=0?'var(--cr)':'var(--rose)'}">${money(d.summary.net_position)}</p></div>
      <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-siren"></use></svg></div><h3>Over 90 days</h3><p style="font-family:var(--mono);font-size:18px;color:var(--amber)">${overdue}</p></div>
      </div><div class="card"><div class="card-header"><div class="card-title">Outstanding Ageing — As on ${fmtDate(d.as_of)}</div></div><div class="card-body"><div class="table-wrap"><table class="data"><thead><tr><th>Party</th><th>Type</th><th class="num">Balance</th><th class="num">Oldest days</th><th>Bucket</th></tr></thead><tbody>${rows}</tbody></table></div></div></div>`;
  },

  async pageDayEnd() {
    const d = await api('GET','/reports/day-end');
    const rows = d.vouchers.map(v => `<tr><td>${esc(v.type)}</td><td class="num">${v.count}</td><td class="num">${money(v.amount)}</td></tr>`).join('') || '<tr><td colspan="3" class="empty">No vouchers posted today.</td></tr>';
    $('#pageBody').innerHTML = `<div class="feature-cards"><div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-calendar"></use></svg></div><h3>${esc(d.date)}</h3><p style="font-family:var(--mono);font-size:20px">${d.totalVouchers}</p><p>vouchers posted</p></div><div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-wallet"></use></svg></div><h3>Cash Movement</h3><p style="font-family:var(--mono);font-size:20px;color:${d.cashMovement>=0?'var(--cr)':'var(--rose)'}">${money(d.cashMovement)}</p></div></div>
      <div class="card"><div class="card-header"><div class="card-title">Voucher Breakdown</div></div><div class="card-body"><div class="table-wrap"><table class="data"><thead><tr><th>Type</th><th class="num">Count</th><th class="num">Amount</th></tr></thead><tbody>${rows}</tbody></table></div><div class="form-actions"><button class="btn ghost" onclick="app.refreshNotifications()"><svg class="icon" aria-hidden="true"><use href="#i-bell"></use></svg> Scan for issues</button></div></div></div>`;
  },

  async printVoucher(id) {
    const d = await api('GET', `/vouchers/${id}/print`);
    const v = d.voucher;
    const html = `<!DOCTYPE html><html><head><title>Voucher ${v.voucher_number}</title><style>
      body{font-family:Arial,sans-serif;padding:40px;color:#111}h1{font-size:22px;margin-bottom:4px}.co{font-size:18px;font-weight:bold}.meta{font-size:12px;color:#555;margin-top:4px}
      table{width:100%;border-collapse:collapse;margin-top:24px;font-size:12px}th,td{border:1px solid #ccc;padding:8px;text-align:left}
      .r{text-align:right}.tot{font-weight:bold;background:#f5f5f5}.words{margin-top:16px;font-style:italic;font-size:12px}
      .sign{margin-top:60px;display:flex;justify-content:space-between;font-size:12px}
      @media print{body{padding:0}}
    </style></head><body>
      <div style="display:flex;align-items:center;gap:9px;margin-bottom:18px;padding-bottom:12px;border-bottom:2px solid #16a34a">
        <img src="${location.origin}/img/logo.svg" alt="NexHigh Accounts" style="width:34px;height:34px">
        <b style="font-size:15px;color:#0a1c12">NexHigh Accounts</b>
      </div>
      <div class="co">${esc(v.company_name)}</div><div class="meta">${esc(v.company_address||'')}</div>
      ${v.company_gstin?`<div class="meta">${esc(v.tax_name)} No: ${esc(v.company_gstin)}</div>`:''}
      <h1>${esc(v.voucher_type_name)} Voucher — ${esc(v.voucher_number)}</h1>
      <div class="meta">Date: ${fmtDate(v.date)} &nbsp;|&nbsp; Ref: ${esc(v.reference||'—')}</div>
      <table><thead><tr><th>#</th><th>Ledger</th><th>Particulars</th><th class="r">Debit</th><th class="r">Credit</th></tr></thead><tbody>
      ${d.entries.map((e,i)=>`<tr><td>${i+1}</td><td>${esc(e.ledger_name)}</td><td>${esc(e.particulars||'')}</td><td class="r">${money(e.debit_amount)}</td><td class="r">${money(e.credit_amount)}</td></tr>`).join('')}
      <tr class="tot"><td colspan="3">Total</td><td class="r">${money(v.total_debit)}</td><td class="r">${money(v.total_credit)}</td></tr>
      </tbody></table>
      <div class="words">Amount in words: ${esc(d.words)}</div>
      <div class="sign"><span>Prepared by: ______________</span><span>Authorised by: ______________</span></div>
      <script>window.onload=()=>window.print()<\/script>
    </body></html>`;
    const w = window.open('', '_blank'); w.document.write(html); w.document.close();
  },

  // ========================================================================
  // THEME + NOTIFICATIONS + RECENTS
  // ========================================================================
  applyTheme(theme) {
    const dark = theme !== 'light';
    document.body.classList.toggle('dark', dark);
    document.body.classList.toggle('light', !dark);
    localStorage.setItem('nh_theme', dark ? 'dark' : 'light');
    const logoSrc = dark ? '/img/logo.svg?v=8' : '/img/logo-light.svg?v=1';
    $$('.logo-icon').forEach(i => i.setAttribute('src', logoSrc));
    const favicon = document.querySelector('link[rel="icon"]');
    if (favicon) favicon.href = logoSrc;
  },
  async toggleTheme() {
    const dark = !document.body.classList.contains('dark');
    this.applyTheme(dark ? 'dark' : 'light');
    try { await api('PUT', '/prefs', { key: 'theme', value: dark ? 'dark' : 'light' }); } catch (_) {}
    toast(dark ? 'Dark mode on' : 'Light mode on', 'info');
  },

  async openNotifications() {
    $('#notifDrawer').classList.add('open');
    await this.loadNotifications();
  },
  closeNotifications() { $('#notifDrawer').classList.remove('open'); },
  async loadNotifications() {
    const data = await api('GET', '/notifications');
    const badge = $('#bellBadge');
    if (badge) { badge.textContent = data.unread; badge.style.display = data.unread ? 'flex' : 'none'; }
    const list = $('#notifList');
    if (!list) return;
    const icons = { stock: '<svg class="icon" aria-hidden="true"><use href="#i-box"></use></svg>', accounting: '<svg class="icon" aria-hidden="true"><use href="#i-scale"></use></svg>', bank: '<svg class="icon" aria-hidden="true"><use href="#i-bank"></use></svg>', receivables: '<svg class="icon" aria-hidden="true"><use href="#i-calendar"></use></svg>' };
    list.innerHTML = data.items.map(n => `
      <div class="notif-item ${n.is_read ? '' : 'unread'}" onclick="app.openNotif(${n.id}, '${n.link || ''}')">
        <div class="nt">${icons[n.type] || '<svg class="icon" aria-hidden="true"><use href="#i-alert"></use></svg>'} ${esc(n.title)}</div>
        <div class="nb">${esc(n.body || '')}</div>
        <div class="nm">${esc(new Date(n.created_at).toLocaleString())}</div>
      </div>`).join('') || '<div class="empty">No notifications yet. Use Refresh to scan for issues.</div>';
  },
  async refreshNotifications() {
    const r = await api('POST', '/notifications/refresh', {});
    // Also surface smart anomalies as notifications (non-persistent, computed live).
    const a = await api('GET', '/reports/anomalies').catch(() => ({ anomalies: [] }));
    for (const x of (a.anomalies || []).slice(0, 5)) {
      try { await api('POST', '/notifications', { type: 'accounting', title: x.message, body: 'Smart anomaly detection', link: x.link }); } catch (_) {}
    }
    const r2 = await api('POST', '/notifications/refresh', {});
    toast((r.created || r2.created) ? `${(r.created || 0) + (r2.created || 0)} new alert(s)` : 'Everything looks good', (r.created || r2.created) ? 'info' : 'success');
    await this.loadNotifications();
  },
  async openNotif(id, link) {
    try { await api('POST', '/notifications/read', { id }); } catch (_) {}
    this.closeNotifications();
    if (link) this.goto(link);
    else this.loadNotifications();
  },
  async trackRecent(route) {
    try { await api('POST', '/recent', { route, label: this.pageTitleCache()[route] || route }); } catch (_) {}
  },

  // ========================================================================
  // CALCULATOR
  // ========================================================================
  calcExpr: '0',
  openCalculator() { $('#calcModal').style.display = 'flex'; this.calcRender(); },
  closeCalculator() { $('#calcModal').style.display = 'none'; },
  calcRender() { $('#calcDisplay').textContent = this.calcExpr || '0'; },
  calcKey(k) {
    if (k === 'C') this.calcExpr = '0';
    else if (k === 'BS') this.calcExpr = this.calcExpr.length > 1 ? this.calcExpr.slice(0, -1) : '0';
    else if (k === '=') {
      try {
        // safe expression evaluation: digits, operators, parentheses, decimals only
        if (!/^[0-9+\-*/(). ]+$/.test(this.calcExpr)) throw new Error('Invalid expression');
        const val = Function('"use strict";return (' + this.calcExpr + ')')();
        if (!isFinite(val)) throw new Error('Invalid result');
        this.calcExpr = String(Math.round(val * 1000000) / 1000000);
      } catch (e) { this.calcExpr = 'Error'; }
    } else {
      if (this.calcExpr === '0' || this.calcExpr === 'Error') this.calcExpr = k === '.' ? '0.' : k;
      else this.calcExpr += k;
    }
    this.calcRender();
  },
  calcTax(mode) {
    const amt = parseFloat($('#calcTaxAmt').value) || 0;
    const rate = parseFloat($('#calcTaxRate').value) || 0;
    const tax = mode === 'inclusive' ? amt - amt / (1 + rate / 100) : amt * rate / 100;
    const net = mode === 'inclusive' ? amt - tax : amt;
    const total = mode === 'inclusive' ? amt : amt + tax;
    $('#calcTaxResult').innerHTML = `<div class="preset" style="grid-template-columns:1fr 1fr">
      <div class="pp-item"><span class="pp-label">Base (net)</span><span class="pp-value">${net.toFixed(2)}</span></div>
      <div class="pp-item"><span class="pp-label">Tax (${rate}%)</span><span class="pp-value">${tax.toFixed(2)}</span></div>
      <div class="pp-item"><span class="pp-label">Total</span><span class="pp-value">${total.toFixed(2)}</span></div>
    </div>`;
  },
  calcCopy() {
    const val = $('#calcDisplay').textContent;
    if (navigator.clipboard) navigator.clipboard.writeText(val).then(() => toast('Copied ' + val, 'success'));
    else toast(val, 'info');
  },

  // ========================================================================
  // WORKSHEETS — Excel-like accounting sheets
  // ========================================================================
  wsState: { id: null, name: '', cells: {}, rows: 30, cols: 8 },
  async pageWorksheets() {
    const sheets = await api('GET', '/worksheets');
    const list = sheets.map(s => `<div class="row-actions" style="justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--line)">
      <span onclick="app.loadWorksheet(${s.id})" style="cursor:pointer;font-weight:600">${esc(s.name)}</span>
      <span style="display:flex;gap:5px"><span style="font-size:9.5px;color:var(--faint)">${new Date(s.updated_at).toLocaleDateString()}</span><button class="btn ghost sm btn-danger-ghost" onclick="app.deleteWorksheet(${s.id})">Del</button></span>
    </div>`).join('') || '<p class="hint">No saved worksheets yet.</p>';
    $('#pageBody').innerHTML = `
      <div class="card"><div class="card-header"><div class="card-title">Saved Worksheets</div><button class="btn solid sm" onclick="app.newWorksheet()">+ New Sheet</button></div>
        <div class="card-body"><div style="max-width:420px">${list}</div></div></div>
      <div class="card" id="wsEditor" style="margin-top:12px;display:none">
        <div class="card-header"><div class="card-title" id="wsTitle">Untitled Worksheet</div>
          <div class="ws-toolbar">
            <input class="form-control sm" id="wsName" placeholder="Sheet name" style="width:160px">
            <button class="btn ghost sm" onclick="app.wsSave()"><svg class="icon" aria-hidden="true"><use href="#i-save"></use></svg> Save</button>
            <button class="btn ghost sm" onclick="app.wsExportCSV()"><svg class="icon" aria-hidden="true"><use href="#i-arrow-down"></use></svg> CSV</button>
            <button class="btn ghost sm" onclick="app.wsImportCSV()"><svg class="icon" aria-hidden="true"><use href="#i-arrow-up"></use></svg> Paste CSV</button>
            <button class="btn ghost sm" onclick="app.wsAddRow()">+ Row</button>
            <button class="btn ghost sm" onclick="app.wsAddCol()">+ Col</button>
          </div>
        </div>
        <div class="card-body">
          <p class="hint">Type values or formulas like <code>=SUM(B1:B5)</code>, <code>=B1*1.18</code>. Click a cell and use arrows / Enter to move.</p>
          <div class="ws-grid-wrap"><table class="ws-grid" id="wsGrid"></table></div>
          <div class="ws-status"><span id="wsStatus">Ready</span><span id="wsCellInfo"></span></div>
        </div>
      </div>`;
  },

  newWorksheet() {
    this.wsState = { id: null, name: 'Untitled Worksheet', cells: {}, rows: 30, cols: 8 };
    $('#wsName').value = this.wsState.name;
    $('#wsTitle').textContent = 'New Worksheet';
    $('#wsEditor').style.display = '';
    this.wsRender();
  },

  async loadWorksheet(id) {
    const ws = await api('GET', '/worksheets/' + id);
    this.wsState = { id: ws.id, name: ws.name, cells: ws.cells || {}, rows: 30, cols: 8 };
    $('#wsName').value = ws.name;
    $('#wsTitle').textContent = ws.name;
    $('#wsEditor').style.display = '';
    this.wsRender();
    toast('Worksheet loaded', 'success');
  },

  async deleteWorksheet(id) {
    if (!(await this.ask({ title: 'Delete worksheet', message: 'Delete this worksheet and all of its cells? This cannot be undone.', confirmLabel: 'Delete worksheet', danger: true }))) return;
    try { await api('DELETE', '/worksheets/' + id); toast('Worksheet deleted', 'success'); this.render('worksheets'); }
    catch (e) { toast(e.message, 'error'); }
  },

  wsColName(i) { let s = ''; while (i >= 0) { s = String.fromCharCode(65 + (i % 26)) + s; i = Math.floor(i / 26) - 1; } return s; },
  wsCellId(r, c) { return this.wsColName(c) + (r + 1); },

  wsRender() {
    const { rows, cols, cells } = this.wsState;
    let html = '<thead><tr><th class="ws-rowhead"></th>';
    for (let c = 0; c < cols; c++) html += `<th>${this.wsColName(c)}</th>`;
    html += '</tr></thead><tbody>';
    for (let r = 0; r < rows; r++) {
      html += `<tr><th class="ws-rowhead">${r + 1}</th>`;
      for (let c = 0; c < cols; c++) {
        const id = this.wsCellId(r, c);
        const raw = cells[id] || '';
        const isFormula = String(raw).startsWith('=');
        const display = isFormula ? this.wsEval(String(raw).slice(1), cells) : raw;
        const val = (display === '' || display == null) ? '' : (isNaN(display) ? display : display);
        html += `<td class="${isFormula ? 'formula-cell' : ''}"><input data-cell="${id}" value="${this.escAttr(String(val))}" onfocus="app.wsFocus('${id}')" oninput="app.wsInput('${id}', this.value)" onkeydown="app.wsKey(event,'${id}',${r},${c})"></td>`;
      }
      html += '</tr>';
    }
    html += '</tbody>';
    $('#wsGrid').innerHTML = html;
  },

  escAttr(s) { return String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;'); },

  wsEval(expr, cells) {
    try {
      let e = String(expr).trim();
      // SUM(A1:B5) ranges
      e = e.replace(/SUM\(([A-Z]+\d+):([A-Z]+\d+)\)/gi, (m, a, b) => {
        const parse = x => { const col = x.match(/[A-Z]+/)[0], row = parseInt(x.match(/\d+/)[0]) - 1; let ci = 0; for (const ch of col) ci = ci * 26 + (ch.charCodeAt(0) - 64); return { r: row, c: ci - 1 }; };
        const A = parse(a), B = parse(b); let sum = 0;
        for (let r = A.r; r <= B.r; r++) for (let c = A.c; c <= B.c; c++) { const v = parseFloat(cells[this.wsCellId(r, c)]); if (!isNaN(v)) sum += v; }
        return String(sum);
      });
      // replace cell refs with values
      e = e.replace(/[A-Z]+\d+/gi, id => { const v = parseFloat(cells[id]); return isNaN(v) ? '0' : String(v); });
      if (!/^[0-9+\-*/(). %]+$/.test(e)) return '#ERR';
      const val = Function('"use strict";return (' + e + ')')();
      return isFinite(val) ? Math.round(val * 1000000) / 1000000 : '#ERR';
    } catch (_) { return '#ERR'; }
  },

  wsFocus(id) { $('#wsCellInfo').textContent = 'Cell ' + id; },
  wsInput(id, value) { this.wsState.cells[id] = value; },
  wsKey(e, id, r, c) {
    const { rows, cols } = this.wsState;
    let nr = r, nc = c;
    if (e.key === 'Enter') { e.preventDefault(); nr = e.shiftKey ? r - 1 : r + 1; }
    else if (e.key === 'Tab') { e.preventDefault(); nc = e.shiftKey ? c - 1 : c + 1; }
    else if (e.key === 'ArrowDown') { e.preventDefault(); nr = r + 1; }
    else if (e.key === 'ArrowUp') { e.preventDefault(); nr = r - 1; }
    else if (e.key === 'ArrowRight' && e.target.selectionStart === e.target.value.length) { e.preventDefault(); nc = c + 1; }
    else if (e.key === 'ArrowLeft' && e.target.selectionStart === 0) { e.preventDefault(); nc = c - 1; }
    else return;
    if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) return;
    const next = document.querySelector(`[data-cell="${this.wsCellId(nr, nc)}"]`);
    if (next) { next.focus(); }
  },
  wsAddRow() { this.wsState.rows += 5; this.wsRender(); },
  wsAddCol() { this.wsState.cols += 1; this.wsRender(); },

  async wsSave() {
    const name = $('#wsName').value.trim() || 'Untitled Worksheet';
    this.wsState.name = name;
    try {
      if (this.wsState.id) await api('PUT', '/worksheets/' + this.wsState.id, { name, cells: this.wsState.cells });
      else { const r = await api('POST', '/worksheets', { name, cells: this.wsState.cells }); this.wsState.id = r.id; }
      $('#wsTitle').textContent = name;
      toast('Worksheet saved', 'success');
    } catch (e) { toast(e.message, 'error'); }
  },

  wsExportCSV() {
    const { rows, cols, cells } = this.wsState;
    const lines = [];
    for (let r = 0; r < rows; r++) {
      const row = [];
      for (let c = 0; c < cols; c++) {
        const id = this.wsCellId(r, c), raw = cells[id] || '';
        const val = String(raw).startsWith('=') ? this.wsEval(String(raw).slice(1), cells) : raw;
        row.push('"' + String(val == null ? '' : val).replace(/"/g,'""') + '"');
      }
      lines.push(row.join(','));
    }
    const blob = new Blob([lines.join('\r\n')], { type: 'text/csv' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = (this.wsState.name || 'worksheet').replace(/[^a-z0-9]+/gi,'-') + '.csv'; a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),1000);
    toast('CSV exported', 'success');
  },

  async wsImportCSV() {
    const r = await this.ask({
      title: 'Paste CSV into worksheet',
      message: 'Comma-separated, one row per line. Values fill from the top-left cell and overwrite existing cells.',
      confirmLabel: 'Paste',
      fields: [{ id: 'csv', label: 'CSV data', type: 'textarea', rows: 8, placeholder: 'Account,Debit,Credit\nSales,0,12000', required: true }],
    });
    if (!r) return;
    const text = r.csv;
    const lines = text.split(/\r?\n/);
    lines.forEach((line, row) => {
      const parts = line.match(/("([^"]|"")*"|[^,]+)/g) || [];
      parts.forEach((p, c) => { if (c >= this.wsState.cols) return; const id = this.wsCellId(row, c); this.wsState.cells[id] = p.replace(/^"|"$/g,'').replace(/""/g,'"'); });
    });
    this.wsRender();
    toast('CSV pasted into worksheet', 'success');
  },

  // ========================================================================
  // UTILITIES — calculators, converters, validators
  // ========================================================================
  async pageUtilities() {
    const [rates, dupes, validation, countries] = await Promise.all([
      api('GET', '/tools/exchange-rates'),
      api('GET', '/tools/duplicates'),
      api('GET', '/tools/validate'),
      api('GET', '/countries'),
    ]);
    state.fxRates = rates;
    const countryOpts = countries.map(c => `<option value="${c.code}">${esc(c.name)} — ${esc(c.currency)} (${esc(c.taxName)} ${c.taxRate}%)</option>`).join('');
    const dupeRows = dupes.map(d => `<tr><td>${esc(d.key)}</td><td>${d.count}</td><td>${esc(d.names.join(', '))}</td></tr>`).join('') || '<tr><td colspan="3" class="empty">No duplicate ledgers found.</td></tr>';
    const issueRows = validation.issues.map(i => `<tr><td><span class="badge ${i.severity === 'high' ? 'badge-danger' : 'badge-warn'}">${esc(i.severity)}</span></td><td>${esc(i.type.replace(/_/g, ' '))}${i.message ? `<div class="muted" style="font-size:12px">${esc(i.message)}</div>` : ''}${i.samples && i.samples.length ? `<details><summary>${i.samples.length} sample(s)</summary><code style="font-size:11px;white-space:pre-wrap">${esc(JSON.stringify(i.samples, null, 1))}</code></details>` : ''}</td><td>${i.count || i.difference || '—'}</td></tr>`).join('') || '<tr><td colspan="3" class="empty"><span class="badge badge-ok">All checks passed</span> — no data issues found.</td></tr>';

    $('#pageBody').innerHTML = `
      <div class="feature-cards">
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-calculator"></use></svg></div><h3>Accounting Calculator</h3><p>Fast calculator with GST/VAT inclusive &amp; exclusive splits. Ctrl+Shift+C.</p><button class="btn ghost sm" onclick="app.openCalculator()">Open Calculator</button></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-note"></use></svg></div><h3>Number to Words</h3><p>Convert amounts to words for invoices, with country-specific currency names.</p><button class="btn ghost sm" onclick="app.scrollTool('toolWords')">Open Tool</button></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-scale"></use></svg></div><h3>Tax Calculator</h3><p>Calculate inclusive/exclusive tax using your country's rate (GST, VAT, Sales Tax).</p><button class="btn ghost sm" onclick="app.scrollTool('toolTax')">Open Tool</button></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-calendar"></use></svg></div><h3>Financial Year</h3><p>Find the financial year for any date in your country's calendar.</p><button class="btn ghost sm" onclick="app.scrollTool('toolFY')">Open Tool</button></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-wallet"></use></svg></div><h3>Currency Converter</h3><p>Convert between currencies using editable reference rates.</p><button class="btn ghost sm" onclick="app.scrollTool('toolFX')">Open Tool</button></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-trend"></use></svg></div><h3>EMI / Interest</h3><p>Loan EMI and simple interest in one place.</p><button class="btn ghost sm" onclick="app.scrollTool('toolEMI')">Open Tool</button></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-search"></use></svg></div><h3>Duplicate Ledgers</h3><p>Find ledgers with the same name (case-insensitive).</p><span class="badge ${dupes.length ? 'badge-warn' : 'badge-ok'}">${dupes.length} found</span></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-check"></use></svg></div><h3>Data Validation</h3><p>Reconciles vouchers, ledgers, trial balance, party codes and stock integrity.</p><span class="badge ${validation.issueCount ? 'badge-warn' : 'badge-ok'}">${validation.issueCount} issues${validation.trialBalance ? ` · TB ${validation.trialBalance.balanced ? 'balanced' : 'off by ' + money(validation.trialBalance.difference)}` : ''}</span></div>
      </div>

      <div class="card" id="toolEMI"><div class="card-header"><div class="card-title">EMI / Interest Calculator</div></div><div class="card-body">
        <div class="form-grid">
          <div class="form-group"><label class="form-label">Mode</label><select class="form-control" id="emi-mode" onchange="app.runEMI()"><option value="emi">Loan EMI</option><option value="simple">Simple Interest</option></select></div>
          <div class="form-group"><label class="form-label">Principal</label><input class="form-control" id="emi-principal" type="number" value="100000"></div>
          <div class="form-group"><label class="form-label">Rate (% p.a.)</label><input class="form-control" id="emi-rate" type="number" step="0.01" value="10"></div>
          <div class="form-group"><label class="form-label">Months / Years</label><input class="form-control" id="emi-term" type="number" value="12"></div>
        </div>
        <div class="form-actions"><button class="btn solid" onclick="app.runEMI()">Calculate</button></div>
        <div id="emi-result" style="margin-top:12px"></div>
      </div>

      <div class="card" id="toolWords"><div class="card-header"><div class="card-title">Number to Words</div></div><div class="card-body">
        <div class="form-grid">
          <div class="form-group"><label class="form-label">Amount</label><input class="form-control" id="ut-amount" type="number" value="1234567.50"></div>
          <div class="form-group"><label class="form-label">Country</label><select class="form-control" id="ut-country">${countryOpts}</select></div>
        </div>
        <div class="form-actions"><button class="btn solid" onclick="app.runNumberToWords()">Convert</button></div>
        <div id="ut-words" style="margin-top:12px;padding:12px;background:var(--cream);border:1px solid var(--line);border-radius:var(--r);font-family:var(--serif);font-size:14px;color:var(--ink)">Result will appear here.</div>
      </div></div>

      <div class="card" id="toolTax" style="margin-top:12px"><div class="card-header"><div class="card-title">Tax Calculator</div></div><div class="card-body">
        <div class="form-grid">
          <div class="form-group"><label class="form-label">Amount</label><input class="form-control" id="tax-amount" type="number" value="1000"></div>
          <div class="form-group"><label class="form-label">Country</label><select class="form-control" id="tax-country">${countryOpts}</select></div>
          <div class="form-group"><label class="form-label">Rate % (optional override)</label><input class="form-control" id="tax-rate" type="number" placeholder="Leave blank for country default"></div>
        </div>
        <div class="form-actions"><button class="btn solid" onclick="app.runTaxCalc()">Calculate</button></div>
        <div id="tax-result" style="margin-top:12px"></div>
      </div></div>

      <div class="card" id="toolFY" style="margin-top:12px"><div class="card-header"><div class="card-title">Financial Year</div></div><div class="card-body">
        <div class="form-grid">
          <div class="form-group"><label class="form-label">Date</label><input class="form-control" id="fy-date" type="date" value="${new Date().toISOString().slice(0,10)}"></div>
          <div class="form-group"><label class="form-label">Country</label><select class="form-control" id="fy-country">${countryOpts}</select></div>
        </div>
        <div class="form-actions"><button class="btn solid" onclick="app.runFY()">Find Financial Year</button></div>
        <div id="fy-result" style="margin-top:12px"></div>
      </div></div>

      <div class="card" id="toolFX" style="margin-top:12px"><div class="card-header"><div class="card-title">Currency Converter</div></div><div class="card-body">
        <div class="form-grid">
          <div class="form-group"><label class="form-label">Amount</label><input class="form-control" id="fx-amount" type="number" value="100"></div>
          <div class="form-group"><label class="form-label">From</label><select class="form-control" id="fx-from">${Object.keys(rates).map(k=>`<option value="${k}" ${k==='USD'?'selected':''}>${k}</option>`).join('')}</select></div>
          <div class="form-group"><label class="form-label">To</label><select class="form-control" id="fx-to">${Object.keys(rates).map(k=>`<option value="${k}" ${k==='INR'?'selected':''}>${k}</option>`).join('')}</select></div>
        </div>
        <div class="form-actions"><button class="btn solid" onclick="app.runFX()">Convert</button></div>
        <div id="fx-result" style="margin-top:12px"></div>
      </div></div>

      <div class="card" style="margin-top:12px"><div class="card-header"><div class="card-title">Duplicate Ledgers</div></div><div class="card-body"><div class="table-wrap"><table class="data"><thead><tr><th>Normalized Name</th><th>Count</th><th>Ledgers</th></tr></thead><tbody>${dupeRows}</tbody></table></div></div></div>
      <div class="card" style="margin-top:12px"><div class="card-header"><div class="card-title">Data Validation — ${esc(new Date(validation.checkedAt).toLocaleString())}</div></div><div class="card-body"><div class="table-wrap"><table class="data"><thead><tr><th>Severity</th><th>Issue</th><th>Detail</th></tr></thead><tbody>${issueRows}</tbody></table></div><button class="btn ghost sm" style="margin-top:12px" onclick="app.render('utilities')">Re-scan</button></div></div>`;
  },

  scrollTool(id) { const e = document.getElementById(id); if (e) e.scrollIntoView({ behavior: 'smooth', block: 'start' }); },

  async runNumberToWords() {
    try { const r = await api('POST', '/tools/number-to-words', { amount: $('#ut-amount').value, country: $('#ut-country').value }); $('#ut-words').textContent = r.words; }
    catch (e) { toast(e.message, 'error'); }
  },
  async runTaxCalc() {
    try {
      const rate = $('#tax-rate').value;
      const body = { amount: $('#tax-amount').value, country: $('#tax-country').value };
      if (rate) body.rate = rate;
      const r = await api('POST', '/tools/tax-calculator', body);
      $('#tax-result').innerHTML = `<div class="preset">
        <div class="pp-item"><span class="pp-label">${esc(r.taxName)} Rate</span><span class="pp-value">${r.rate}%</span></div>
        <div class="pp-item"><span class="pp-label">Regulator</span><span class="pp-value">${esc(r.regulator)}</span></div>
        <div class="pp-item"><span class="pp-label">If tax-inclusive</span><span class="pp-value">${r.currency} ${money(r.taxIfInclusive)} tax</span></div>
        <div class="pp-item"><span class="pp-label">If tax-exclusive</span><span class="pp-value">${r.currency} ${money(r.taxIfExclusive)} tax → ${r.currency} ${money(r.totalIfExclusive)} total</span></div>
      </div>`;
    } catch (e) { toast(e.message, 'error'); }
  },
  async runFY() {
    try {
      const r = await api('GET', `/tools/financial-year?date=${$('#fy-date').value}&country=${$('#fy-country').value}`);
      $('#fy-result').innerHTML = `<div class="preset">
        <div class="pp-item"><span class="pp-label">Financial Year</span><span class="pp-value">${esc(r.label)}</span></div>
        <div class="pp-item"><span class="pp-label">Period</span><span class="pp-value">${r.start} → ${r.end}</span></div>
        <div class="pp-item"><span class="pp-label">Year</span><span class="pp-value">${r.startYear}–${r.endYear}</span></div>
      </div>`;
    } catch (e) { toast(e.message, 'error'); }
  },
  async runFX() {
    try {
      const r = await api('POST', '/tools/convert', { amount: $('#fx-amount').value, from: $('#fx-from').value, to: $('#fx-to').value, rates: state.fxRates });
      $('#fx-result').innerHTML = `<div class="preset">
        <div class="pp-item"><span class="pp-label">Rate</span><span class="pp-value">1 ${r.from} = ${r.rate} ${r.to}</span></div>
        <div class="pp-item"><span class="pp-label">Converted</span><span class="pp-value" style="font-family:var(--mono);font-size:16px">${r.converted} ${r.to}</span></div>
      </div>`;
    } catch (e) { toast(e.message, 'error'); }
  },
  async runEMI() {
    try {
      const mode = $('#emi-mode').value;
      const body = { mode, principal: $('#emi-principal').value, rate: $('#emi-rate').value };
      body[mode === 'simple' ? 'years' : 'months'] = $('#emi-term').value;
      const r = await api('POST', '/tools/interest', body);
      $('#emi-result').innerHTML = `<div class="preset">
        ${r.emi != null ? `<div class="pp-item"><span class="pp-label">Monthly EMI</span><span class="pp-value" style="font-family:var(--mono);font-size:16px">${money(r.emi)}</span></div>` : ''}
        <div class="pp-item"><span class="pp-label">Total Interest</span><span class="pp-value">${money(r.interest)}</span></div>
        <div class="pp-item"><span class="pp-label">Total Payable</span><span class="pp-value" style="font-weight:700">${money(r.total)}</span></div>
      </div>`;
    } catch (e) { toast(e.message, 'error'); }
  },

  // ========================================================================
  // COMPLIANCE — country-wise statutory logging & calendar
  // ========================================================================
  async pageCompliance() {
    const countries = await api('GET', '/countries');
    const code = state.companyCountry || (state.companies.find(c => c.id === state.companyId) || {}).country_code || 'IN';
    const [profile, calendar, log, auditByCountry] = await Promise.all([
      api('GET', '/compliance/profile?country=' + code),
      api('GET', '/compliance/calendar?country=' + code),
      api('GET', '/compliance/log?country=' + code),
      api('GET', '/audit/by-country'),
    ]);
    state.complianceCountry = code;
    const countryOpts = countries.map(c => `<option value="${c.code}" ${c.code === code ? 'selected' : ''}>${esc(c.name)} — ${esc(c.taxName)}</option>`).join('');
    const filingRows = calendar.filings.map(f => `<tr><td><b>${esc(f.name)}</b></td><td>${esc(f.cadence)}</td><td>${esc(f.due)}</td></tr>`).join('');
    const summaryRows = profile.summary.map(s => `<tr><td>${esc(s.event_type.replace(/_/g,' '))}</td><td>${s.count}</td><td>${money(s.amount)}</td><td>${money(s.tax)}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">No compliance events logged yet.</td></tr>';
    const logRows = log.slice(0, 30).map(l => `<tr><td>${esc(l.ts)}</td><td>${esc(l.event_type)}</td><td>${esc(l.reference || '')}</td><td>${money(l.amount)}</td><td>${money(l.tax_amount)}</td><td>${esc(l.logged_by)}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">No log entries for this country.</td></tr>';
    const countryRows = auditByCountry.map(a => `<tr><td>${esc(a.country_code || '—')}</td><td>${a.events}</td><td>${a.companies}</td><td>${esc(a.last_event)}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">No audit data.</td></tr>';

    $('#pageBody').innerHTML = `
      <div class="card"><div class="card-header"><div class="card-title">Country Profile</div>
        <div style="display:flex;gap:8px;align-items:center"><label class="form-label" style="margin:0">Country</label><select class="form-control sm" style="width:220px" onchange="app.switchComplianceCountry(this.value)">${countryOpts}</select></div>
      </div><div class="card-body">
        <div class="preset">
          <div class="pp-item"><span class="pp-label">Country</span><span class="pp-value">${esc(profile.preset.name)}</span></div>
          <div class="pp-item"><span class="pp-label">Tax System</span><span class="pp-value">${esc(profile.preset.tax.name)} @ ${profile.preset.tax.rate}%</span></div>
          <div class="pp-item"><span class="pp-label">Regulator</span><span class="pp-value">${esc(profile.rules.regulator)}</span></div>
          <div class="pp-item"><span class="pp-label">Record Retention</span><span class="pp-value">${profile.rules.retentionYears} years</span></div>
          <div class="pp-item"><span class="pp-label">Filing Cadence</span><span class="pp-value">${esc(profile.rules.cadence)}</span></div>
          <div class="pp-item"><span class="pp-label">Accounting Basis</span><span class="pp-value">${esc(profile.preset.accounting)}</span></div>
        </div>
        <p class="lead" style="margin-top:12px">${esc(profile.rules.notes)}</p>
      </div></div>

      <div class="card" style="margin-top:12px"><div class="card-header"><div class="card-title">Filing Calendar — ${esc(calendar.regulator)}</div></div><div class="card-body">
        <div class="table-wrap"><table class="data"><thead><tr><th>Filing</th><th>Cadence</th><th>Due</th></tr></thead><tbody>${filingRows}</tbody></table></div>
      </div></div>

      <div class="card" style="margin-top:12px"><div class="card-header"><div class="card-title">Log a Statutory Event</div></div><div class="card-body">
        <div class="form-grid">
          <div class="form-group"><label class="form-label">Event Type</label><select class="form-control" id="cl-event">${profile.rules.logEvents.map(e=>`<option value="${e}">${esc(e.replace(/_/g,' '))}</option>`).join('')}</select></div>
          <div class="form-group"><label class="form-label">Reference</label><input class="form-control" id="cl-ref" placeholder="Invoice / return no."></div>
          <div class="form-group"><label class="form-label">Amount</label><input class="form-control" id="cl-amount" type="number" value="0"></div>
          <div class="form-group"><label class="form-label">Tax Amount</label><input class="form-control" id="cl-tax" type="number" value="0"></div>
          <div class="form-group"><label class="form-label">Period</label><input class="form-control" id="cl-period" placeholder="e.g. 2026-11"></div>
          <div class="form-group full"><label class="form-label">Description</label><input class="form-control" id="cl-desc" placeholder="Details"></div>
        </div>
        <div class="form-actions"><button class="btn solid" onclick="app.logComplianceEvent('${code}')">Log Event</button></div>
      </div></div>

      <div class="card" style="margin-top:12px"><div class="card-header"><div class="card-title">Compliance Summary — ${esc(code)}</div></div><div class="card-body"><div class="table-wrap"><table class="data"><thead><tr><th>Event</th><th>Count</th><th>Amount</th><th>Tax</th></tr></thead><tbody>${summaryRows}</tbody></table></div></div></div>
      <div class="card" style="margin-top:12px"><div class="card-header"><div class="card-title">Compliance Log — ${esc(code)}</div></div><div class="card-body"><div class="table-wrap"><table class="data"><thead><tr><th>Time</th><th>Event</th><th>Ref</th><th>Amount</th><th>Tax</th><th>By</th></tr></thead><tbody>${logRows}</tbody></table></div></div></div>
      <div class="card" style="margin-top:12px"><div class="card-header"><div class="card-title">Audit Events by Country</div></div><div class="card-body"><div class="table-wrap"><table class="data"><thead><tr><th>Country</th><th>Events</th><th>Companies</th><th>Last Event</th></tr></thead><tbody>${countryRows}</tbody></table></div></div></div>`;
  },

  switchComplianceCountry(code) { state.companyCountry = code; this.render('compliance'); },

  async logComplianceEvent(code) {
    try {
      await api('POST', '/compliance/log', {
        event_type: $('#cl-event').value, reference: $('#cl-ref').value,
        amount: $('#cl-amount').value, tax_amount: $('#cl-tax').value,
        description: $('#cl-desc').value, period: $('#cl-period').value,
      });
      toast('Compliance event logged', 'success');
      this.render('compliance');
    } catch (e) { toast(e.message, 'error'); }
  },

  async pageSystem() {
    const [status, trash, backupSettings] = await Promise.all([
      api('GET', '/system/save-status'),
      api('GET', '/system/trash'),
      api('GET', '/backup/settings').catch(() => ({ enabled: false, frequency: 'daily', time: '02:00', retention: 30 }))
    ]);
    const trashRows = trash.map(t => `
      <tr>
        <td>${esc(t.createdAt)}</td>
        <td>${esc(t.reason)}</td>
        <td>${esc(t.counts ? Object.entries(t.counts).map(([k,v])=>k+':'+v).join(', ') : '—')}</td>
        <td>${(t.size/1024).toFixed(1)} KB</td>
        <td><div class="row-actions">
          <button class="btn ghost sm" onclick="app.restoreTrash('${escJs(t.id)}')">Restore</button>
          <button class="btn ghost sm btn-danger-ghost" onclick="app.deleteTrashItem('${escJs(t.id)}')">Delete</button>
        </div></td>
      </tr>`).join('') || '<tr><td colspan="5" class="empty">Trash is empty — nothing to recover.</td></tr>';

    $('#pageBody').innerHTML = `
      <div class="card">
        <div class="card-header"><div class="card-title">Data Persistence</div><button class="btn ghost sm" onclick="app.saveNow()">Save Now</button></div>
        <div class="card-body">
          <div style="display:flex;gap:24px;flex-wrap:wrap">
            <div><span class="pp-label">Last saved</span><div style="font-family:var(--mono);font-size:13px">${status.lastSaveAt ? esc(new Date(status.lastSaveAt).toLocaleString()) : '—'}</div></div>
            <div><span class="pp-label">Pending changes</span><div style="font-family:var(--mono);font-size:13px">${status.pending ? '<span class="badge badge-warn">Saving…</span>' : '<span class="badge badge-ok">All saved</span>'}</div></div>
            <div><span class="pp-label">Storage</span><div style="font-family:var(--mono);font-size:13px">AES-256-GCM encrypted</div></div>
          </div>
          <p class="lead" style="margin-top:14px">All changes are automatically saved to the encrypted database. You can force a save at any time with the button above.</p>
        </div>
      </div>

      <div class="card" style="margin-top:14px">
        <div class="card-header"><div class="card-title">Automated Backups</div></div>
        <div class="card-body">
          <div class="form-grid">
            <div class="form-group"><label class="form-label">Enabled</label><label class="toggle"><input type="checkbox" id="bk-enabled" ${backupSettings.enabled ? 'checked' : ''} onchange="app.saveBackupSettings()"><span class="toggle-slider"></span></label></div>
            <div class="form-group"><label class="form-label">Frequency</label><select class="form-control" id="bk-frequency" onchange="app.saveBackupSettings()"><option value="daily" ${backupSettings.frequency === 'daily' ? 'selected' : ''}>Daily</option><option value="weekly" ${backupSettings.frequency === 'weekly' ? 'selected' : ''}>Weekly</option><option value="monthly" ${backupSettings.frequency === 'monthly' ? 'selected' : ''}>Monthly</option></select></div>
            <div class="form-group"><label class="form-label">Time (24h)</label><input type="time" class="form-control" id="bk-time" value="${backupSettings.time}" onchange="app.saveBackupSettings()"></div>
            <div class="form-group"><label class="form-label">Retention (days)</label><input type="number" class="form-control" id="bk-retention" value="${backupSettings.retention}" min="1" max="365" onchange="app.saveBackupSettings()"></div>
          </div>
          <div style="display:flex;gap:8px;margin-top:12px">
            <button class="btn btn-primary" onclick="app.runManualBackup()">Run Backup Now</button>
            <button class="btn btn-ghost" onclick="app.downloadBackup()">Download Current Backup</button>
          </div>
          <p class="lead" style="margin-top:10px;color:var(--muted);font-size:11px">Backups are encrypted copies of your database stored locally. Only admin can configure and run backups.</p>
        </div>
      </div>

      <div class="card" style="margin-top:14px">
        <div class="card-header">
          <div class="card-title">Trash <span class="badge badge-off" style="margin-left:6px">${trash.length} snapshot(s)</span></div>
          <button class="btn ghost sm" onclick="app.emptyTrash()">Empty Trash</button>
        </div>
        <div class="card-body">
          <p class="lead">When you reset to defaults, all data is moved here as an encrypted snapshot. You can restore it at any time using the same master password.</p>
          <div class="table-wrap"><table class="data">
            <thead><tr><th>Archived</th><th>Reason</th><th>Contents</th><th>Size</th><th>Actions</th></tr></thead>
            <tbody>${trashRows}</tbody>
          </table></div>
        </div>
      </div>

      <div class="card" style="margin-top:14px;border-color:#f2b8c6">
        <div class="card-header" style="background:var(--rose-soft)"><div class="card-title" style="color:var(--rose)">Danger Zone — Reset to Factory Defaults</div></div>
        <div class="card-body">
          <p class="lead" style="color:var(--rose);font-weight:600">Removes ALL data (companies, ledgers, vouchers, notes, settings) and ships it to the Trash. Your admin sign-in is preserved.</p>
          <button class="btn danger" onclick="app.openResetModal()"><svg class="icon" aria-hidden="true"><use href="#i-alert"></use></svg> Reset Everything to Default</button>
        </div>
      </div>`;
    $('#pageActions').innerHTML = `<button class="btn ghost" onclick="app.saveNow()">Save Now</button>`;
  },

  async saveBackupSettings() {
    try {
      await api('POST', '/backup/settings', {
        enabled: $('#bk-enabled').checked,
        frequency: $('#bk-frequency').value,
        time: $('#bk-time').value,
        retention: parseInt($('#bk-retention').value, 10)
      });
      toast('Backup settings saved', 'success');
    } catch (e) { toast(e.message, 'error'); }
  },

  async runManualBackup() {
    try {
      const btn = event.target;
      btn.disabled = true; btn.textContent = 'Running...';
      const r = await api('POST', '/backup/run', {});
      btn.disabled = false; btn.textContent = 'Run Backup Now';
      toast(`Backup saved: ${r.file} (${(r.size/1024).toFixed(1)} KB)`, 'success');
    } catch (e) { toast(e.message, 'error'); }
  },

  async downloadBackup() {
    try {
      const r = await api('GET', '/backup');
      const blob = new Blob([r.data], { type: 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = `backup_${new Date().toISOString().slice(0,10)}.enc.bak`;
      a.click();
      toast('Backup downloaded', 'success');
    } catch (e) { toast(e.message, 'error'); }
  },

  async saveNow() {
    try { const r = await api('POST', '/system/save', {}); toast('All data saved to disk', 'success'); this.render('system'); }
    catch (e) { toast(e.message, 'error'); }
  },

  openResetModal() { $('#resetConfirm').value = ''; $('#resetPassword').value = ''; $('#resetModal').style.display = 'flex'; },
  closeResetModal() { $('#resetModal').style.display = 'none'; },

  async confirmReset() {
    const confirm = $('#resetConfirm').value.trim();
    const password = $('#resetPassword').value;
    if (confirm !== 'RESET') return toast('Type RESET exactly to confirm', 'error');
    if (!password) return toast('Enter your admin password', 'error');
    try {
      const r = await api('POST', '/system/reset', { confirm, password, reason: 'Reset from interface' });
      this.closeResetModal();
      toast(`Everything moved to Trash. ${r.archivedId ? 'Snapshot saved.' : ''}`, 'success');
      // Switch to a clean state
      state.companyId = null;
      state.openTabs = ['dashboard'];
      await this.loadCompanies();
      this.renderCompanyPicker();
      this.goto('dashboard');
    } catch (e) { toast(e.message, 'error'); }
  },

  async restoreTrash(id) {
    if (!(await this.ask({
      title: 'Restore snapshot',
      message: 'Current data will be replaced by this snapshot. The current state is archived to Trash first, so this is reversible.',
      confirmLabel: 'Restore snapshot',
    }))) return;
    try { const r = await api('POST', '/system/trash/' + encodeURIComponent(id) + '/restore', {}); toast('Snapshot restored', 'success'); await this.loadCompanies(); this.render('system'); }
    catch (e) { toast(e.message, 'error'); }
  },

  async deleteTrashItem(id) {
    if (!(await this.ask({ title: 'Delete snapshot', message: 'Permanently delete this snapshot? This cannot be undone.', confirmLabel: 'Delete permanently', danger: true }))) return;
    try { await api('DELETE', '/system/trash/' + encodeURIComponent(id)); toast('Snapshot deleted', 'success'); this.render('system'); }
    catch (e) { toast(e.message, 'error'); }
  },

  async emptyTrash() {
    if (!(await this.ask({ title: 'Empty Trash', message: 'Permanently delete ALL snapshots in Trash? This cannot be undone.', confirmLabel: 'Empty Trash', danger: true }))) return;
    try { await api('POST', '/system/trash/empty', {}); toast('Trash emptied', 'success'); this.render('system'); }
    catch (e) { toast(e.message, 'error'); }
  },

  async pageHealth() {
    const d = await api('GET', '/reports/health');
    const m = d.metrics;
    const scoreColor = d.score >= 70 ? 'var(--cr)' : d.score >= 50 ? 'var(--amber)' : 'var(--rose)';
    $('#pageBody').innerHTML = `
      <div class="card">
        <div class="card-body" style="display:flex;align-items:center;gap:24px;padding:24px">
          <div style="width:120px;height:120px;border-radius:50%;border:8px solid var(--line);border-top-color:${scoreColor};display:flex;align-items:center;justify-content:center;flex-shrink:0">
            <span style="font-family:var(--serif);font-size:38px;font-weight:700;color:${scoreColor}">${d.score}</span>
          </div>
          <div>
            <div class="eyebrow">FINANCIAL HEALTH</div>
            <h2 style="font-family:var(--serif);font-size:26px;color:var(--ink)">${esc(d.grade)}</h2>
            <p style="color:var(--muted);font-size:12px;margin-top:4px">Based on liquidity, leverage, profitability and balance integrity as of ${fmtDate(d.asOf)}.</p>
          </div>
        </div>
      </div>
      <div class="feature-cards" style="margin-top:14px">
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-scale"></use></svg></div><h3>Current Ratio</h3><p style="font-family:var(--mono);font-size:20px;color:var(--ink)">${m.currentRatio == null ? '—' : m.currentRatio}</p><p>${m.currentRatio == null ? 'No current assets/liabilities' : m.currentRatio >= 1.5 ? 'Healthy short-term liquidity' : 'Below 1.5 — watch liquidity'}</p></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-trend"></use></svg></div><h3>Debt / Equity</h3><p style="font-family:var(--mono);font-size:20px;color:var(--ink)">${m.debtEquity == null ? '—' : m.debtEquity}</p><p>${m.debtEquity == null ? 'No capital deployed' : m.debtEquity <= 1 ? 'Conservative leverage' : 'High leverage'}</p></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-wallet"></use></svg></div><h3>Profit Margin</h3><p style="font-family:var(--mono);font-size:20px;color:var(--ink)">${m.profitMargin == null ? '—' : m.profitMargin + '%'}</p><p>${m.profit == null ? '' : (m.profit >= 0 ? 'Profitable' : 'Loss-making') + ' — income ' + money(m.income) + ' / expenses ' + money(m.expenses)}</p></div>
        <div class="feature-card"><div class="fc-icon">${m.balanced ? '<svg class="icon" aria-hidden="true"><use href="#i-check"></use></svg>' : '<svg class="icon" aria-hidden="true"><use href="#i-alert"></use></svg>'}</div><h3>Balance Integrity</h3><p style="font-family:var(--mono);font-size:20px;color:${m.balanced ? 'var(--cr)' : 'var(--rose)'}">${m.balanced ? 'Balanced' : 'Out of balance'}</p><p>Assets ${money(m.assets)} vs Liabilities + Capital ${money(m.liabilities + m.capital)}</p></div>
      </div>`;
  },

  // ---------- Pro feature actions ----------
  async openPalette() { $('#cmdPalette').style.display = 'flex'; $('#cmdInput').value = ''; $('#cmdInput').focus(); this.renderPalette(''); },
  closePalette() { $('#cmdPalette').style.display = 'none'; },
  async renderPalette(q) {
    const data = q ? await api('GET', '/search?q=' + encodeURIComponent(q)) : { ledgers: [], vouchers: [], groups: [], companies: [] };
    const pages = this.pageTitleCache();
    const pageMatches = q ? Object.entries(pages).filter(([r, t]) => t.toLowerCase().includes(q.toLowerCase())).slice(0, 6) : Object.entries(pages).slice(0, 6);
    let html = '';
    if (pageMatches.length) { html += '<div class="cmd-group">Pages</div>' + pageMatches.map(([r, t]) => `<div class="cmd-item" onclick="app.paletteGo('page','${r}')"><span class="ci-icon"><svg class="icon" aria-hidden="true"><use href="#i-file"></use></svg></span>${esc(t)}<small>${r}</small></div>`).join(''); }
    if (data.ledgers.length) { html += '<div class="cmd-group">Ledgers</div>' + data.ledgers.map(x => `<div class="cmd-item" onclick="app.paletteGo('ledger',${x.id})"><span class="ci-icon"><svg class="icon" aria-hidden="true"><use href="#i-clipboard"></use></svg></span>${esc(x.name)}</div>`).join(''); }
    if (data.vouchers.length) { html += '<div class="cmd-group">Vouchers</div>' + data.vouchers.map(x => `<div class="cmd-item" onclick="app.paletteGo('voucher',${x.id})"><span class="ci-icon"><svg class="icon" aria-hidden="true"><use href="#i-scroll"></use></svg></span>${esc(x.voucher_number)}<small>${esc(x.date)}</small></div>`).join(''); }
    if (data.companies.length) { html += '<div class="cmd-group">Companies</div>' + data.companies.map(x => `<div class="cmd-item" onclick="app.paletteGo('company',${x.id})"><span class="ci-icon"><svg class="icon" aria-hidden="true"><use href="#i-bank"></use></svg></span>${esc(x.name)}</div>`).join(''); }
    $('#cmdResults').innerHTML = html || '<div class="empty">No results.</div>';
  },
  paletteGo(type, id) {
    this.closePalette();
    if (type === 'page') this.goto(id);
    else if (type === 'company') this.selectCompany(id);
    else if (type === 'ledger') { this.goto('ledger-report'); setTimeout(() => { const s = $('#lr-ledger'); if (s) { s.value = id; $('#lrFormEl').requestSubmit(); } }, 400); }
    else if (type === 'voucher') { this.goto('voucher-list'); setTimeout(() => this.viewVoucher(id), 400); }
  },

  saveCurrentAsTemplate() { toast('Fill a voucher in Create Voucher, then use "Save as Template" there', 'info'); this.goto('voucher-entry'); },
  async useTemplate(id) { toast('Template loaded — fill amounts and post', 'info'); this.goto('voucher-entry'); },
  async delTemplate(id) {
    if (!(await this.ask({ title: 'Delete template', message: 'Delete this voucher template? Vouchers already created from it are not affected.', confirmLabel: 'Delete', danger: true }))) return;
    try { await api('DELETE', '/templates/' + id); toast('Template deleted', 'success'); this.render('pro-features'); }
    catch (e) { toast(e.message, 'error'); }
  },
  async runRecurring() { const r = await api('POST', '/recurring/run', {}); toast(r.created ? `Created ${r.created} voucher(s)` : 'No vouchers due', r.created ? 'success' : 'info'); },
  async addRecurringPrompt() {
    const templates = await api('GET', '/templates');
    if (!templates.length) return toast('Create a voucher template first', 'error');
    const r = await this.ask({
      title: 'New recurring voucher',
      message: 'Creates a voucher from a saved template on a repeating schedule.',
      confirmLabel: 'Create schedule',
      fields: [
        { id: 'name', label: 'Schedule name', placeholder: 'e.g. Monthly rent', required: true },
        { id: 'template', label: 'Template', type: 'select', options: templates.map(t => ({ value: t.id, label: `${t.name} (${t.voucher_type_name || 'voucher'})` })) },
        { id: 'frequency', label: 'Frequency', type: 'select', value: 'monthly', options: [
          { value: 'weekly', label: 'Weekly' }, { value: 'monthly', label: 'Monthly' },
          { value: 'quarterly', label: 'Quarterly' }, { value: 'yearly', label: 'Yearly' },
        ] },
        { id: 'date', label: 'Next run date', type: 'date', value: new Date().toISOString().slice(0, 10), required: true },
      ],
    });
    if (!r) return;
    try { await api('POST', '/recurring', { name: r.name.trim(), template_id: Number(r.template), frequency: r.frequency, next_date: r.date }); toast('Recurring voucher added', 'success'); this.render('pro-features'); } catch (e) { toast(e.message, 'error'); }
  },
  async toggleRecurring(id, active) { await api('PUT', '/recurring/' + id, { active }); this.render('pro-features'); },
  async delRecurring(id) {
    if (!(await this.ask({ title: 'Delete recurring voucher', message: 'Delete this schedule? Vouchers it already created are kept.', confirmLabel: 'Delete', danger: true }))) return;
    try { await api('DELETE', '/recurring/' + id); toast('Schedule deleted', 'success'); this.render('pro-features'); }
    catch (e) { toast(e.message, 'error'); }
  },
  async lockPeriodPrompt() {
    const r = await this.ask({
      title: 'Lock a period',
      message: 'Vouchers dated inside a locked period cannot be added, edited or cancelled until it is unlocked.',
      confirmLabel: 'Lock period',
      fields: [
        { id: 'from', label: 'From date', type: 'date', required: true },
        { id: 'to', label: 'To date', type: 'date', required: true },
        { id: 'note', label: 'Reason (optional)', placeholder: 'e.g. Filed GST return' },
      ],
    });
    if (!r) return;
    try { await api('POST', '/period-locks', { from_date: r.from, to_date: r.to, note: r.note }); toast('Period locked', 'success'); this.render('pro-features'); }
    catch (e) { toast(e.message, 'error'); }
  },
  async unlockPeriod(id) {
    if (!(await this.ask({ title: 'Unlock period', message: 'Unlock this period so vouchers can be edited again?', confirmLabel: 'Unlock' }))) return;
    try { await api('DELETE', '/period-locks/' + id); toast('Period unlocked', 'success'); this.render('pro-features'); }
    catch (e) { toast(e.message, 'error'); }
  },
  async addCustomFieldPrompt() {
    const r = await this.ask({
      title: 'Add custom field',
      message: 'Custom fields add your own attributes to ledgers or vouchers.',
      confirmLabel: 'Add field',
      fields: [
        { id: 'entity', label: 'Applies to', type: 'select', value: 'ledger', options: [{ value: 'ledger', label: 'Ledger' }, { value: 'voucher', label: 'Voucher' }] },
        { id: 'name', label: 'Field name', placeholder: 'e.g. GSTIN, Cost code', required: true },
      ],
    });
    if (!r) return;
    try { await api('POST', '/custom-fields', { entity: r.entity, name: r.name.trim(), type: 'text' }); toast('Custom field added', 'success'); this.render('pro-features'); }
    catch (e) { toast(e.message, 'error'); }
  },
  async delField(id) {
    if (!(await this.ask({ title: 'Delete custom field', message: 'Values already stored for this field are removed from the records. This cannot be undone.', confirmLabel: 'Delete field', danger: true }))) return;
    try { await api('DELETE', '/custom-fields/' + id); toast('Custom field deleted', 'success'); this.render('pro-features'); }
    catch (e) { toast(e.message, 'error'); }
  },
  async addNotePrompt() {
    const r = await this.ask({
      title: 'New note',
      confirmLabel: 'Save note',
      fields: [
        { id: 'title', label: 'Title', required: true },
        { id: 'body', label: 'Note', type: 'textarea', rows: 4 },
      ],
    });
    if (!r) return;
    try { await api('POST', '/notes', { title: r.title.trim(), body: r.body }); toast('Note added', 'success'); this.render('pro-features'); }
    catch (e) { toast(e.message, 'error'); }
  },
  async delNote(id) {
    if (!(await this.ask({ title: 'Delete note', message: 'Delete this note? This cannot be undone.', confirmLabel: 'Delete', danger: true }))) return;
    try { await api('DELETE', '/notes/' + id); toast('Note deleted', 'success'); this.render('pro-features'); }
    catch (e) { toast(e.message, 'error'); }
  },
  exportCSV(type) { window.location.href = `/api/export/${type}`; },
  async downloadBackup() {
    try { const b = await api('GET', '/backup'); const blob = new Blob([b.data], { type: 'application/octet-stream' }); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `nexhigh-backup-${new Date().toISOString().slice(0,10)}.enc`; a.click(); toast('Backup downloaded', 'success'); }
    catch (e) { toast(e.message, 'error'); }
  },
  async saveVoucherAsTemplate() {
    const r = await this.ask({
      title: 'Save as template',
      message: 'Saves the current voucher lines as a reusable template.',
      confirmLabel: 'Save template',
      fields: [{ id: 'name', label: 'Template name', placeholder: 'e.g. Monthly rent', required: true }],
    });
    if (!r) return;
    const vtId = $('#ve-vtype') ? $('#ve-vtype').value : null;
    const narration = $('#ve-narration') ? $('#ve-narration').value : '';
    const entries = state.entries.filter(e => e.ledger_id).map(e => ({ ledger_id: e.ledger_id, particulars: e.particulars, debit_amount: e.debit, credit_amount: e.credit }));
    try { await api('POST', '/templates', { name: r.name.trim(), voucher_type_id: vtId, narration, entries }); toast('Template saved', 'success'); } catch (e) { toast(e.message, 'error'); }
  },

  async pageSecurityAlerts() {
    const [data, pause] = await Promise.all([api('GET', '/security/alerts'), api('GET', '/security/paused-accounts')]);
    const typeIcons = { failed_login: '<svg class="icon" aria-hidden="true"><use href="#i-ban"></use></svg>', failed_data_access: '<svg class="icon" aria-hidden="true"><use href="#i-key"></use></svg>', disabled_user: '<svg class="icon" aria-hidden="true"><use href="#i-ban"></use></svg>', locked_user: '<svg class="icon" aria-hidden="true"><use href="#i-lock"></use></svg>', rate_limit: '<svg class="icon" aria-hidden="true"><use href="#i-alert"></use></svg>', auto_pause: '<svg class="icon" aria-hidden="true"><use href="#i-pause"></use></svg>', admin_unlock: '<svg class="icon" aria-hidden="true"><use href="#i-unlock"></use></svg>', pause_policy: '<svg class="icon" aria-hidden="true"><use href="#i-settings"></use></svg>' };
    const typeLabels = { failed_login: 'Failed Sign-in', failed_data_access: 'Failed Data Access', disabled_user: 'Disabled Account Access', locked_user: 'Locked Account Access', rate_limit: 'Rate Limit', auto_pause: 'Auto-Paused', admin_unlock: 'Admin Unlock', pause_policy: 'Pause Policy Changed' };
    let rows = data.alerts.map(a => `
      <tr>
        <td>${fmtDate(a.created_at)}</td>
        <td><span class="badge ${a.acknowledged ? 'badge-off' : 'badge-danger'}">${typeIcons[a.type] || '<svg class="icon" aria-hidden="true"><use href="#i-alert"></use></svg>'} ${esc(typeLabels[a.type] || a.type)}</span></td>
        <td>${esc(a.username || '—')}</td>
        <td>${esc(a.detail || '—')}</td>
        <td style="font-size:10.5px;color:var(--muted)">${esc(a.ip || '—')}</td>
        <td>${a.acknowledged ? '<span class="badge badge-off">Acknowledged</span>' : `<button class="btn btn-ghost btn-sm" onclick="app.ackAlert(${a.id})">Acknowledge</button>`}</td>
      </tr>`).join('');
    if (!rows) rows = '<tr><td colspan="6" class="empty">No security events recorded.</td></tr>';
    const pausedRows = (pause.accounts || []).map(a => `<tr><td><b>${esc(a.username)}</b></td>
      <td class="num">${a.failed_attempts}</td>
      <td>${a.paused ? `<span class="badge badge-warn">Paused · ${Math.ceil(a.retry_after / 60)} min left</span>` : '<span class="badge badge-ok">Active</span>'}</td>
      <td><button class="btn ghost sm" onclick="app.unlockAccount(${a.id})">Unlock Now</button></td></tr>`).join('') || '<tr><td colspan="4" class="empty">No accounts with failed attempts.</td></tr>';
    const p = pause.policy || {};
    $('#pageBody').innerHTML = `
      <div class="card">
        <div class="card-header"><div class="card-title">Automatic Sign-in Pause</div>
          <span class="badge ${p.enabled ? 'badge-ok' : 'badge-off'}">${p.enabled ? 'ENABLED' : 'DISABLED'}</span></div>
        <div class="card-body">
          <p class="hint">After repeated failed sign-ins, an account is paused automatically. Pauses expire by themselves — an admin can also unlock immediately.</p>
          <div class="form-grid">
            <div class="form-group"><label class="form-label">Pause after (attempts)</label><input type="number" class="form-control" id="pause-max" value="${p.max_attempts || 5}"></div>
            <div class="form-group"><label class="form-label">Pause duration (minutes)</label><input type="number" class="form-control" id="pause-min" value="${p.lockout_minutes || 15}"></div>
            <div class="form-group"><label class="form-label">Enabled</label><select class="form-control" id="pause-enabled"><option value="1" ${p.enabled ? 'selected' : ''}>Yes</option><option value="0" ${!p.enabled ? 'selected' : ''}>No</option></select></div>
          </div>
          <div class="form-actions"><button class="btn ghost sm" onclick="app.savePausePolicy()">Save Policy</button></div>
          <div class="table-wrap" style="margin-top:12px"><table class="data"><thead><tr><th>User</th><th class="num">Failed Attempts</th><th>Status</th><th>Action</th></tr></thead><tbody>${pausedRows}</tbody></table></div>
        </div>
      </div>
      <div class="card" style="margin-top:12px">
        <div class="card-header">
          <div class="card-title">Security Alerts <span class="badge badge-danger" style="margin-left:6px">${data.unread} unread</span></div>
          <button class="btn btn-ghost btn-sm" onclick="app.ackAllAlerts()">Acknowledge All</button>
        </div>
        <div class="card-body">
          <div class="table-wrap"><table class="data">
            <thead><tr><th>When</th><th>Event</th><th>User</th><th>Detail</th><th>IP</th><th style="width:110px">Action</th></tr></thead>
            <tbody>${rows}</tbody>
          </table></div>
        </div>
      </div>`;
    $('#pageActions').innerHTML = `<button class="btn btn-ghost" onclick="app.ackAllAlerts()">Acknowledge All</button>`;
  },

  async savePausePolicy() {
    try {
      const r = await api('PUT', '/security/pause-policy', { enabled: $('#pause-enabled').value === '1',
        max_attempts: $('#pause-max').value, lockout_minutes: $('#pause-min').value });
      toast(`Pause policy saved — after ${r.max_attempts} attempts for ${r.lockout_minutes} min`, 'success');
      this.render('security-alerts');
    } catch (e) { toast(e.message, 'error'); }
  },
  async unlockAccount(id) {
    if (!(await this.ask({ title: 'Unlock account', message: 'Unlock this account now and clear its failed sign-in attempts?', confirmLabel: 'Unlock' }))) return;
    try { const r = await api('POST', `/security/paused-accounts/${id}/unlock`, {}); toast(`${r.username} unlocked`, 'success'); this.render('security-alerts'); }
    catch (e) { toast(e.message, 'error'); }
  },

  async ackAlert(id) {
    await api('POST', `/security/alerts/${id}/ack`, {});
    toast('Alert acknowledged', 'success');
    this.render('security-alerts');
  },

  async ackAllAlerts() {
    await api('POST', '/security/alerts/ack-all', {});
    toast('All alerts acknowledged', 'success');
    this.render('security-alerts');
    this.updateAlertBadge();
  },

  async updateAlertBadge() {
    try {
      const data = await api('GET', '/security/alerts');
      const btn = $('#btnAlerts');
      const badge = $('#alertBadge');
      if (state.userRole !== 'admin') { if (btn) btn.style.display = 'none'; return; }
      if (btn) btn.style.display = 'flex';
      if (badge) {
        badge.textContent = data.unread;
        badge.style.display = data.unread > 0 ? 'flex' : 'none';
      }
    } catch (_) {}
  },

  // ========================================================================
  // MASTERS
  // ========================================================================
  async pageMasters() {
    let html = `<div class="card" style="max-width:640px;margin:0 auto">
      <div class="card-header"><div class="card-title">Quick Masters</div></div>
      <div class="card-body" style="display:flex;flex-direction:column;gap:7px">
        <button class="btn btn-ghost" style="text-align:left" onclick="app.goto('groups')"><svg class="icon" aria-hidden="true"><use href="#i-folder"></use></svg> Account Groups</button>
        <button class="btn btn-ghost" style="text-align:left" onclick="app.goto('ledgers')"><svg class="icon" aria-hidden="true"><use href="#i-calendar"></use></svg> Ledgers</button>
        <button class="btn btn-ghost" style="text-align:left" onclick="app.goto('parties')"><svg class="icon" aria-hidden="true"><use href="#i-users"></use></svg> Customers &amp; Suppliers</button>
        <button class="btn btn-ghost" style="text-align:left" onclick="app.goto('vouchertypes')"><svg class="icon" aria-hidden="true"><use href="#i-trend"></use></svg> Voucher Types</button>
      </div>
    </div>`;
    $('#pageBody').innerHTML = html;
  },

  // ---------- Groups ----------
  async pageGroups() {
    state.groups = await api('GET', `/companies/${state.companyId}/groups`);
    let html = `
      <div class="card">
        <div class="card-header"><div class="card-title">Account Groups</div>
          <button class="btn btn-primary btn-sm" onclick="app.groupForm()">+ Create Group</button>
        </div>
        <div class="card-body">
          <div class="table-wrap"><table class="data">
            <thead><tr><th style="width:40px">#</th><th>Group Name</th><th>Parent</th><th>Nature</th><th style="width:210px">Actions</th></tr></thead>
            <tbody>
              ${state.groups.map((g, i) => `
                <tr>
                  <td>${i + 1}</td>
                  <td>${esc(g.name)}</td>
                  <td>${esc(g.parent_name) || '—'}</td>
                  <td><span class="badge badge-info">${esc(g.nature) || '—'}</span></td>
                  <td><div class="row-actions"><button class="btn btn-ghost btn-sm" onclick="app.groupForm(${g.id})">Edit</button><button class="btn btn-ghost btn-sm btn-danger-ghost" onclick="app.deleteGroup(${g.id})">Del</button></div></td>
                </tr>`).join('') || '<tr><td colspan="5" class="empty">No groups.</td></tr>'}
            </tbody>
          </table></div>
        </div>
      </div>`;
    $('#pageBody').innerHTML = html;
  },

  async groupForm(gId = null) {
    const g = gId ? state.groups.find(x => x.id === gId) || null : null;
    const isEdit = !!g;
    const natureOpts = ['Asset', 'Liability', 'Income', 'Expense', 'Capital', 'Revenue'];
    let html = `
      <div class="card" style="max-width:540px">
        <div class="card-header"><div class="card-title">${isEdit ? 'Edit' : 'Create'} Group</div></div>
        <div class="card-body">
          <form id="groupFormEl">
            <div class="form-group">
              <label class="form-label">Group Name</label>
              <input class="form-control" id="gf-name" value="${esc(g ? g.name : '')}" required>
            </div>
            <div class="form-group">
              <label class="form-label">Parent Group</label>
              <select class="form-control" id="gf-parent">
                <option value="">-- None (Primary) --</option>
                ${state.groups.filter(x => x.parent_id == null).map(p => `<option value="${p.id}" ${g && g.parent_id === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
              </select>
            </div>
            <div class="form-group">
              <label class="form-label">Nature</label>
              <select class="form-control" id="gf-nature">
                <option value="">-- None --</option>
                ${natureOpts.map(n => `<option value="${n}" ${g && g.nature === n ? 'selected' : ''}>${n}</option>`).join('')}
              </select>
            </div>
            <div class="form-group">
              <label class="form-label">Is Primary</label>
              <select class="form-control" id="gf-primary">
                <option value="">-- No --</option>
                <option value="Capital" ${g && g.is_primary === 'Capital' ? 'selected' : ''}>Capital</option>
              </select>
            </div>
            <div class="form-actions">
              <button type="button" class="btn btn-ghost" onclick="app.goto('groups')">Cancel</button>
              <button type="submit" class="btn btn-primary">${isEdit ? 'Save' : 'Create'}</button>
            </div>
          </form>
        </div>
      </div>`;
    $('#pageBody').innerHTML = html;
    $('#groupFormEl').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = $('#gf-name').value.trim();
      if (!name) return toast('Name required', 'error');
      const body = {
        company_id: state.companyId, name,
        parent_id: $('#gf-parent').value || null,
        nature: $('#gf-nature').value || null,
        is_primary: $('#gf-primary').value || null,
      };
      try {
        if (isEdit) await api('PUT', `/groups/${g.id}`, body);
        else await api('POST', '/groups', body);
        toast(`${isEdit ? 'Updated' : 'Created'} group`, 'success');
        this.goto('groups');
      } catch (err) { toast(err.message, 'error'); }
    });
  },

  async deleteGroup(id) {
    if (!(await this.ask({ title: 'Delete account group', message: 'Delete this group? Groups that still have ledgers or sub-groups cannot be deleted.', confirmLabel: 'Delete group', danger: true }))) return;
    try {
      await api('DELETE', `/groups/${id}`);
      toast('Group deleted', 'success');
      this.goto('groups');
    } catch (err) { toast(err.message, 'error'); }
  },

  // ---------- Ledgers ----------
  async pageLedgers() {
    state.ledgers = await api('GET', `/companies/${state.companyId}/ledgers`);
    let html = `
      <div class="card">
        <div class="card-header"><div class="card-title">Ledgers</div>
          <div style="display:flex;gap:6px"><button class="btn btn-ghost btn-sm" onclick="app.importLedgersCSV()"><svg class="icon" aria-hidden="true"><use href="#i-arrow-down"></use></svg> Import CSV</button>
          <button class="btn btn-primary btn-sm" onclick="app.ledgerForm()">+ Create Ledger</button></div>
        </div>
        <div class="card-body">
          <div class="table-wrap"><table class="data">
            <thead><tr><th style="width:40px">#</th><th style="width:40px">Fav</th><th>Ledger Name</th><th>Group</th><th>Party code</th><th class="num">Credit limit</th><th class="num">Opening</th><th style="width:100px">Type</th><th style="width:210px">Actions</th></tr></thead>
            <tbody>
              ${state.ledgers.map((l, i) => `
                <tr>
                  <td>${i + 1}</td>
                  <td><button class="btn btn-ghost btn-sm" title="Add to favourites" onclick="app.toggleFavourite(${l.id})"><svg class="icon" aria-hidden="true"><use href="#i-star"></use></svg></button></td>
                  <td><b>${esc(l.name)}</b></td>
                  <td>${esc(l.group_name)}</td>
                  <td>${esc(l.customer_code || l.supplier_code || '')}</td>
                  <td class="num">${l.party_type ? (Number(l.credit_limit) > 0 ? money(l.credit_limit) : 'No limit') : '—'}</td>
                  <td class="num">${money(l.opening_balance)}</td>
                  <td>${esc(l.opening_type) || '—'}</td>
                  <td><div class="row-actions"><button class="btn btn-ghost btn-sm" onclick="app.ledgerForm(${l.id})">Edit</button><button class="btn btn-ghost btn-sm btn-danger-ghost" onclick="app.deleteLedger(${l.id})">Del</button></div></td>
                </tr>`).join('') || '<tr><td colspan="9" class="empty">No ledgers.</td></tr>'}
            </tbody>
          </table></div>
        </div>
      </div>`;
    $('#pageBody').innerHTML = html;
  },

  async pageParties() {
    const [parties, ledgers] = await Promise.all([
      api('GET', `/companies/${state.companyId}/parties`),
      api('GET', `/companies/${state.companyId}/ledgers`),
    ]);
    state.parties = parties;
    state.ledgers = ledgers;
    const rows = parties.map((p, i) => `<tr><td>${i + 1}</td><td><span class="badge ${p.party_type === 'customer' ? 'badge-info' : 'badge-ok'}">${esc(p.party_type)}</span></td>
      <td><b>${esc(p.name)}</b></td><td>${esc(p.customer_code || p.supplier_code || '—')}</td><td>${esc(p.mobile || '')}</td><td>${esc(p.gstin || '')}</td>
      <td class="num">${money(p.current_balance)}</td><td class="num">${money(p.wholesale_overdue)}</td><td class="num">${Number(p.credit_limit) > 0 ? money(p.credit_limit) : '—'}</td>
      <td class="num">${p.credit_available == null ? '—' : money(p.credit_available)}</td>
      <td>${Number(p.credit_limit) > 0 ? (p.over_credit_limit ? '<span class="badge badge-danger">Over limit</span>' : '<span class="badge badge-ok">Within limit</span>') : '<span class="muted">No limit set</span>'}</td>
      <td><div class="row-actions"><button class="btn btn-ghost btn-sm" onclick="app.ledgerForm(${p.id})">Edit</button><button class="btn btn-ghost btn-sm" onclick="app.openPartyStatement(${p.id})">Statement</button></div></td></tr>`).join('');
    $('#pageActions').innerHTML = `<button class="btn btn-primary" onclick="app.ledgerForm()">+ Create party</button>`;
    $('#pageBody').innerHTML = `<div class="card"><div class="card-header"><div class="card-title">Customers &amp; Suppliers</div><span class="muted">Balances come from opening balances and non-cancelled vouchers</span></div>
      <div class="card-body"><div class="table-wrap"><table class="data"><thead><tr><th>#</th><th>Type</th><th>Name</th><th>Code</th><th>Mobile</th><th>Tax ID</th><th class="num">Balance</th><th class="num">Overdue orders</th><th class="num">Credit limit</th><th class="num">Available</th><th>Credit status</th><th>Actions</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="12" class="empty">No customer or supplier ledgers yet. Create a ledger under Sundry Debtors or Sundry Creditors to add a party profile.</td></tr>'}</tbody></table></div></div></div>`;
  },

  async ledgerForm(lId = null) {
    const returnRoute = state.route === 'parties' ? 'parties' : 'ledgers';
    const l = lId ? state.ledgers.find(x => x.id === lId) || null : null;
    const isEdit = !!l;
    if (!state.groups.length) state.groups = await api('GET', `/companies/${state.companyId}/groups`);
    const typeForGroup = g => {
      const parent = state.groups.find(x => Number(x.id) === Number(g.parent_id));
      const names = `${g.name || ''} ${parent?.name || ''}`.toLowerCase();
      return /debtor|customer/.test(names) ? 'customer' : /creditor|supplier/.test(names) ? 'supplier' : '';
    };
    const selectedType = l?.party_type || typeForGroup(state.groups.find(g => Number(g.id) === Number(l?.group_id)) || {});
    let html = `
      <div class="card" style="max-width:640px">
        <div class="card-header"><div class="card-title">${isEdit ? 'Edit' : 'Create'} Ledger</div></div>
        <div class="card-body">
          <form id="ledgerFormEl">
            <div class="form-group">
              <label class="form-label">Ledger Name</label>
              <input class="form-control" id="lf-name" value="${esc(l ? l.name : '')}" required>
            </div>
            <div class="form-group">
              <label class="form-label">Group</label>
              <select class="form-control" id="lf-group" required>
                ${state.groups.map(g => `<option value="${g.id}" data-party="${typeForGroup(g)}" ${l && l.group_id === g.id ? 'selected' : ''}>${esc(g.name)}</option>`).join('')}
              </select>
            </div>
            <div class="form-group">
              <label class="form-label">Opening Balance</label>
              <input type="number" class="form-control sm" id="lf-opening" value="${l ? l.opening_balance : ''}" step="0.01">
            </div>
            <div class="form-group">
              <label class="form-label">Opening Type</label>
              <select class="form-control sm" id="lf-opening-type">
                <option value="Dr" ${!l || l.opening_type === 'Dr' ? 'selected' : ''}>Debit (Dr)</option>
                <option value="Cr" ${l && l.opening_type === 'Cr' ? 'selected' : ''}>Credit (Cr)</option>
              </select>
            </div>
            <div class="form-group full">
              <label class="form-label">Address / GSTIN / PAN / Mobile / Email</label>
              <input class="form-control" id="lf-meta" placeholder="Comma-separated" value="${esc((l && (l.address || l.gstin || l.pan || l.mobile || l.email)) || '')}">
            </div>
            <div id="lf-party-profile" class="form-grid" style="${selectedType ? '' : 'display:none'}">
              <div class="form-group" id="lf-customer-code-wrap" style="${selectedType === 'customer' ? '' : 'display:none'}"><label class="form-label">Customer code</label><input class="form-control" id="lf-customer-code" maxlength="100" value="${esc(l?.customer_code || '')}"></div>
              <div class="form-group" id="lf-supplier-code-wrap" style="${selectedType === 'supplier' ? '' : 'display:none'}"><label class="form-label">Supplier code</label><input class="form-control" id="lf-supplier-code" maxlength="100" value="${esc(l?.supplier_code || '')}"></div>
              <div class="form-group"><label class="form-label">Credit limit (0 = no limit)</label><input type="number" min="0" step="0.01" class="form-control" id="lf-credit-limit" value="${Number(l?.credit_limit) || 0}"></div>
              <div class="form-group"><label class="form-label">Credit period (days)</label><input type="number" min="0" max="3650" step="1" class="form-control" id="lf-credit-days" value="${Number(l?.credit_period_days) || 0}"></div>
            </div>
            <div class="form-actions">
              <button type="button" class="btn btn-ghost" onclick="app.goto('${returnRoute}')">Cancel</button>
              <button type="submit" class="btn btn-primary">${isEdit ? 'Save' : 'Create'}</button>
            </div>
          </form>
        </div>
      </div>`;
    $('#pageBody').innerHTML = html;
    $('#lf-group').addEventListener('change', () => {
      const type = $('#lf-group').selectedOptions[0]?.dataset.party || '';
      $('#lf-party-profile').style.display = type ? 'grid' : 'none';
      $('#lf-customer-code-wrap').style.display = type === 'customer' ? '' : 'none';
      $('#lf-supplier-code-wrap').style.display = type === 'supplier' ? '' : 'none';
      if (type !== 'customer') $('#lf-customer-code').value = '';
      if (type !== 'supplier') $('#lf-supplier-code').value = '';
    });
    $('#ledgerFormEl').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = $('#lf-name').value.trim();
      if (!name) return toast('Name required', 'error');
      const meta = $('#lf-meta').value.split(',').map(s => s.trim()).filter(Boolean);
      const body = {
        company_id: state.companyId, group_id: $('#lf-group').value, name,
        opening_balance: $('#lf-opening').value || 0,
        opening_type: $('#lf-opening-type').value,
        address: meta[0], gstin: meta[1], pan: meta[2], mobile: meta[3], email: meta[4],
        customer_code: $('#lf-customer-code').value.trim() || null,
        supplier_code: $('#lf-supplier-code').value.trim() || null,
        credit_limit: $('#lf-credit-limit').value || 0,
        credit_period_days: $('#lf-credit-days').value || 0,
      };
      try {
        if (isEdit) await api('PUT', `/ledgers/${l.id}`, body);
        else await api('POST', '/ledgers', body);
        toast(`${isEdit ? 'Updated' : 'Created'} ledger`, 'success');
        this.goto(returnRoute);
      } catch (err) { toast(err.message, 'error'); }
    });
  },

  async deleteLedger(id) {
    if (!(await this.ask({ title: 'Delete ledger', message: 'Delete this ledger? Ledgers with posted vouchers cannot be deleted.', confirmLabel: 'Delete ledger', danger: true }))) return;
    try {
      await api('DELETE', `/ledgers/${id}`);
      toast('Ledger deleted', 'success');
      this.goto('ledgers');
    } catch (err) { toast(err.message, 'error'); }
  },

  // ---------- Voucher Types ----------
  async pageVoucherTypes() {
    state.voucherTypes = await api('GET', `/companies/${state.companyId}/voucher-types`);
    let html = `
      <div class="card">
        <div class="card-header"><div class="card-title">Voucher Types</div>
          <button class="btn btn-primary btn-sm" onclick="app.voucherTypeForm()">+ Create Type</button>
        </div>
        <div class="card-body">
          <div class="table-wrap"><table class="data">
            <thead><tr><th style="width:40px">#</th><th>Name</th><th>Alias</th><th>Prefix</th><th style="width:100px">Affects Stock</th><th style="width:210px">Actions</th></tr></thead>
            <tbody>
              ${state.voucherTypes.map((v, i) => `
                <tr>
                  <td>${i + 1}</td>
                  <td>${esc(v.name)}</td>
                  <td>${esc(v.alias) || '—'}</td>
                  <td>${esc(v.prefix)}</td>
                  <td>${v.affects_stock ? 'Yes' : 'No'}</td>
                  <td><div class="row-actions"><button class="btn btn-ghost btn-sm" onclick="app.voucherTypeForm(${v.id})">Edit</button></div></td>
                </tr>`).join('') || '<tr><td colspan="6" class="empty">No voucher types.</td></tr>'}
            </tbody>
          </table></div>
        </div>
      </div>`;
    $('#pageBody').innerHTML = html;
  },

  async voucherTypeForm(vId = null) {
    const v = vId ? state.voucherTypes.find(x => x.id === vId) || null : null;
    const isEdit = !!v;
    let html = `
      <div class="card" style="max-width:540px">
        <div class="card-header"><div class="card-title">${isEdit ? 'Edit' : 'Create'} Voucher Type</div></div>
        <div class="card-body">
          <form id="vtFormEl">
            <div class="form-group">
              <label class="form-label">Name</label>
              <input class="form-control" id="vt-name" value="${esc(v ? v.name : '')}" required>
            </div>
            <div class="form-group">
              <label class="form-label">Alias</label>
              <input class="form-control" id="vt-alias" value="${esc(v ? v.alias : '')}">
            </div>
            <div class="form-group">
              <label class="form-label">Prefix</label>
              <input class="form-control" id="vt-prefix" value="${esc(v ? v.prefix : '')}" required>
            </div>
            <div class="form-group">
              <label class="form-label">Affects Stock</label>
              <select class="form-control" id="vt-stock">
                <option value="0" ${!v || v.affects_stock === 0 ? 'selected' : ''}>No</option>
                <option value="1" ${v && v.affects_stock === 1 ? 'selected' : ''}>Yes</option>
              </select>
            </div>
            <div class="form-actions">
              <button type="button" class="btn btn-ghost" onclick="app.goto('vouchertypes')">Cancel</button>
              <button type="submit" class="btn btn-primary">${isEdit ? 'Save' : 'Create'}</button>
            </div>
          </form>
        </div>
      </div>`;
    $('#pageBody').innerHTML = html;
    $('#vtFormEl').addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = {
        company_id: state.companyId,
        name: $('#vt-name').value.trim(),
        alias: $('#vt-alias').value.trim() || null,
        prefix: $('#vt-prefix').value.trim(),
        affects_stock: $('#vt-stock').value === '1' ? 1 : 0,
      };
      if (!body.name || !body.prefix) return toast('Name and prefix required', 'error');
      try {
        if (isEdit) await api('PUT', `/voucher-types/${v.id}`, body);
        else await api('POST', '/voucher-types', body);
        toast(`${isEdit ? 'Updated' : 'Created'} voucher type`, 'success');
        this.goto('vouchertypes');
      } catch (err) { toast(err.message, 'error'); }
    });
  },

  // ========================================================================
  // WHOLESALE ORDERS
  // ========================================================================
  async pageWholesaleOrders() {
    const [orders, ledgers, items] = await Promise.all([
      api('GET', '/orders'),
      api('GET', `/companies/${state.companyId}/ledgers`),
      api('GET', `/companies/${state.companyId}/stock-items`),
    ]);
    state.ledgers = ledgers;
    state.stockItems = items;
    const rows = orders.map((o, i) => `<tr>
      <td>${i + 1}</td><td><button class="link" onclick="app.viewWholesaleOrder(${o.id})">${esc(o.order_number)}</button></td>
      <td>${esc(o.customer_name)}</td><td>${esc(fmtDate(o.order_date))}</td><td><span class="badge ${['paid','dispatched','invoiced'].includes(o.status) ? 'badge-ok' : 'badge-warn'}">${esc(o.status.replace(/_/g, ' '))}</span></td>
      <td class="num">${money(o.total)}</td><td class="num">${money(o.amount_due)}</td></tr>`).join('');
    $('#pageActions').innerHTML = `<button class="btn btn-primary" onclick="app.newWholesaleOrder()">+ New order</button>`;
    $('#pageBody').innerHTML = `<div class="card"><div class="card-header"><div class="card-title">Wholesale Orders</div><span class="muted">Quotes, reservations, fulfillment and invoice tracking</span></div>
      <div class="card-body"><div class="table-wrap"><table class="data"><thead><tr><th>#</th><th>Order</th><th>Customer</th><th>Date</th><th>Status</th><th class="num">Total</th><th class="num">Due</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="7" class="empty">No wholesale orders yet. Create a draft to begin.</td></tr>'}</tbody></table></div></div></div>`;
  },

  async newWholesaleOrder() {
    if (!state.ledgers.length) state.ledgers = await api('GET', `/companies/${state.companyId}/ledgers`);
    if (!state.stockItems.length) state.stockItems = await api('GET', `/companies/${state.companyId}/stock-items`);
    const customers = state.ledgers.filter(l => /debtor|customer/i.test(`${l.name} ${l.group_name || ''}`));
    const customerOptions = (customers.length ? customers : state.ledgers).map(l => `<option value="${l.id}">${esc(l.name)}${l.group_name ? ` — ${esc(l.group_name)}` : ''}</option>`).join('');
    const productOptions = state.stockItems.map(s => `<option value="${s.id}" data-rate="${Number(s.opening_rate) || 0}" data-gst="${Number(s.gst_rate) || 0}">${esc(s.name)}${s.sku ? ` · ${esc(s.sku)}` : ''}</option>`).join('');
    $('#pageBody').innerHTML = `<div class="card"><div class="card-header"><div class="card-title">New wholesale order</div></div><div class="card-body">
      <form id="wholesaleOrderForm"><div class="form-grid">
        <div class="form-group"><label class="form-label">Customer ledger</label><select class="form-control" id="wo-customer" required>${customerOptions}</select></div>
        <div class="form-group"><label class="form-label">Order date</label><input class="form-control" type="date" id="wo-date" value="${new Date().toISOString().slice(0,10)}" required></div>
        <div class="form-group"><label class="form-label">Expected date</label><input class="form-control" type="date" id="wo-expected"></div>
        <div class="form-group"><label class="form-label">Reference</label><input class="form-control" id="wo-reference" maxlength="120"></div>
      </div>
      <div class="card" style="margin-top:16px"><div class="card-header"><div class="card-title">Items</div><button type="button" class="btn btn-ghost btn-sm" onclick="app.addWholesaleOrderLine()">+ Add item</button></div>
        <div class="card-body"><div class="table-wrap"><table class="data"><thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">GST %</th><th></th></tr></thead><tbody id="wo-lines"></tbody></table></div>
        <div class="form-group" style="margin-top:12px"><label class="form-label">Notes</label><textarea class="form-control" id="wo-notes" rows="2" maxlength="1000"></textarea></div>
        <div id="wo-total" class="num" style="font-weight:700">Total: 0.00</div>
      </div></div>
      <div class="form-actions"><button type="button" class="btn btn-ghost" onclick="app.goto('sales-orders')">Cancel</button><button class="btn btn-primary" type="submit">Save draft</button></div></form>
      </div></div>`;
    this.addWholesaleOrderLine();
    $('#wholesaleOrderForm').addEventListener('submit', async e => {
      e.preventDefault();
      const lines = $$('#wo-lines tr').map(row => ({ stock_item_id: Number($('.wo-item', row).value), qty: Number($('.wo-qty', row).value),
        unit_rate: Number($('.wo-rate', row).value), gst_rate: Number($('.wo-gst', row).value) }));
      const body = { customer_ledger_id: Number($('#wo-customer').value), order_date: $('#wo-date').value,
        expected_date: $('#wo-expected').value || null, reference: $('#wo-reference').value.trim(), notes: $('#wo-notes').value.trim(), lines };
      try { const order = await api('POST', '/orders', body); toast(`Draft ${order.order_number} saved`, 'success'); await this.viewWholesaleOrder(order.id); }
      catch (err) { toast(err.message, 'error'); }
    });
  },

  addWholesaleOrderLine() {
    const opts = state.stockItems.map(s => `<option value="${s.id}" data-rate="${Number(s.opening_rate) || 0}" data-gst="${Number(s.gst_rate) || 0}">${esc(s.name)}${s.sku ? ` · ${esc(s.sku)}` : ''}</option>`).join('');
    const row = document.createElement('tr');
    row.innerHTML = `<td><select class="form-control wo-item" required><option value="">Choose item</option>${opts}</select></td>
      <td><input class="form-control wo-qty" type="number" min="0.01" step="0.01" value="1" required style="max-width:100px"></td>
      <td><input class="form-control wo-rate" type="number" min="0" step="0.01" value="0" required style="max-width:130px"></td>
      <td><input class="form-control wo-gst" type="number" min="0" max="100" step="0.01" value="0" required style="max-width:90px"></td>
      <td><button type="button" class="btn btn-ghost btn-sm" aria-label="Remove item" onclick="this.closest('tr').remove();app.updateWholesaleOrderTotal()">Remove</button></td>`;
    $('#wo-lines').appendChild(row);
    $('.wo-item', row).addEventListener('change', e => {
      const opt = e.target.selectedOptions[0]; $('.wo-rate', row).value = opt?.dataset.rate || '0'; $('.wo-gst', row).value = opt?.dataset.gst || '0'; this.updateWholesaleOrderTotal();
    });
    $$('.wo-qty,.wo-rate,.wo-gst', row).forEach(x => x.addEventListener('input', () => this.updateWholesaleOrderTotal()));
    this.updateWholesaleOrderTotal();
  },

  updateWholesaleOrderTotal() {
    const total = $$('#wo-lines tr').reduce((sum, row) => {
      const subtotal = (Number($('.wo-qty', row).value) || 0) * (Number($('.wo-rate', row).value) || 0);
      return sum + subtotal * (1 + (Number($('.wo-gst', row).value) || 0) / 100);
    }, 0);
    const e = $('#wo-total'); if (e) e.textContent = `Total: ${money(total)}`;
  },

  async viewWholesaleOrder(id) {
    const o = await api('GET', `/orders/${id}`);
    const godowns = o.status === 'packed' ? await api('GET', `/companies/${state.companyId}/godowns`).catch(() => []) : [];
    const actions = [];
    const action = (name, label) => actions.push(`<button class="btn btn-primary btn-sm" onclick="app.runWholesaleOrderAction(${o.id},'${name}')">${label}</button>`);
    if (o.status === 'draft') { action('quote', 'Issue quotation'); action('cancel', 'Cancel order'); }
    if (o.status === 'quoted') { action('confirm', 'Confirm order'); action('cancel', 'Cancel order'); }
    if (['confirmed','partially_fulfilled'].includes(o.status)) { action('reserve', 'Reserve stock'); if (o.status === 'confirmed') action('cancel', 'Cancel order'); }
    if (o.status === 'reserved') action('pick', 'Mark picked');
    if (o.status === 'picked') action('pack', 'Mark packed');
    if (o.status === 'packed') action('dispatch', 'Dispatch');
    if (o.status === 'dispatched') action('invoice', 'Create sales invoice');
    if (o.invoice_voucher_id && o.amount_due > 0.005) action('payment', 'Record payment');
    if (o.invoice_voucher_id && !['returned'].includes(o.status)) action('return', 'Record return');
    const lines = o.lines.map(x => `<tr><td>${esc(x.stock_item_name)}</td><td>${esc(x.description)}</td><td class="num">${money(x.qty)}</td><td class="num">${money(x.qty_dispatched)}</td><td class="num">${money(x.qty_returned)}</td><td class="num">${money(x.unit_rate)}</td><td class="num">${money(x.line_subtotal + x.line_tax)}</td></tr>`).join('');
    const events = o.events.map(x => `<tr><td>${esc(fmtDate(x.created_at))}</td><td>${esc(x.action.replace(/_/g,' '))}</td><td>${esc(x.from_status || '—')} → ${esc(x.to_status || '—')}</td><td>${esc(x.details || '')}</td><td>${esc(x.actor || '')}</td></tr>`).join('');
    $('#pageActions').innerHTML = `<button class="btn btn-ghost" onclick="app.goto('sales-orders')">Back to orders</button> ${actions.join(' ')}`;
    $('#pageBody').innerHTML = `<div class="card"><div class="card-header"><div><div class="card-title">${esc(o.order_number)} · ${esc(o.customer_name || '')}</div><div class="muted">${esc(fmtDate(o.order_date))}${o.expected_date ? ` · Expected ${esc(fmtDate(o.expected_date))}` : ''} · ${esc(o.reference || '')}</div></div><span class="badge badge-warn">${esc(o.status.replace(/_/g,' '))}</span></div>
      <div class="card-body"><div class="kpi-strip"><div class="kpi"><div class="kpi-label">Subtotal</div><div class="kpi-value">${money(o.subtotal)}</div></div><div class="kpi"><div class="kpi-label">Tax</div><div class="kpi-value">${money(o.tax_total)}</div></div><div class="kpi"><div class="kpi-label">Total</div><div class="kpi-value">${money(o.total)}</div></div><div class="kpi"><div class="kpi-label">Due</div><div class="kpi-value">${money(o.amount_due)}</div></div></div>
      ${o.status === 'packed' ? `<div class="card" style="margin-bottom:14px"><div class="card-header"><div class="card-title">Dispatch details</div><span class="muted">Optional warehouse attribution is written to the stock movement</span></div><div class="card-body"><div class="form-grid">
        <div class="form-group"><label class="form-label">Godown</label><select class="form-control" id="dispatch-godown"><option value="">-- Unattributed --</option>${godowns.map(g => `<option value="${g.id}">${esc(g.name)}</option>`).join('')}</select></div>
        <div class="form-group"><label class="form-label">Dispatch date</label><input type="date" class="form-control" id="dispatch-date" value="${new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10)}"></div>
      </div></div></div>` : ''}
      <h3>Items</h3><div class="table-wrap"><table class="data"><thead><tr><th>Item</th><th>Description</th><th class="num">Ordered</th><th class="num">Dispatched</th><th class="num">Returned</th><th class="num">Rate</th><th class="num">Total</th></tr></thead><tbody>${lines}</tbody></table></div>
      <h3 style="margin-top:22px">Activity</h3><div class="table-wrap"><table class="data"><thead><tr><th>When</th><th>Action</th><th>Status</th><th>Details</th><th>By</th></tr></thead><tbody>${events}</tbody></table></div>
      ${o.invoice_voucher_id ? `<p class="muted">Invoice voucher ID: ${o.invoice_voucher_id}</p>` : ''}</div></div>`;
  },

  async runWholesaleOrderAction(id, action) {
    try {
      let path = `/orders/${id}/${action}`, body = {};
      if (action === 'payment') {
        const ledgers = state.ledgers.length ? state.ledgers : await api('GET', `/companies/${state.companyId}/ledgers`);
        const cash = ledgers.filter(l => /cash|bank/i.test(`${l.name} ${l.group_name || ''}`));
        const r = await this.ask({
          title: 'Record payment',
          message: 'Posts a receipt against this order invoice.',
          confirmLabel: 'Post receipt',
          fields: [
            { id: 'amount', label: 'Payment amount', type: 'number', min: 0, step: '0.01', required: true },
            { id: 'ledger', label: 'Received in', type: 'select', options: cash.map(x => ({ value: x.id, label: x.name })), help: cash.length ? '' : 'No cash or bank ledgers found — create one first.' },
          ],
        });
        if (!r) return;
        body = { amount: Number(r.amount), payment_ledger_id: Number(r.ledger), idempotency_key: crypto.randomUUID() };
        path = `/orders/${id}/payments`;
      }
      if (action === 'return') {
        const order = await api('GET', `/orders/${id}`);
        const line = order.lines.find(x => x.qty_dispatched > x.qty_returned); if (!line) return toast('No dispatched quantity is available to return', 'error');
        const available = line.qty_dispatched - line.qty_returned;
        const r = await this.ask({
          title: 'Record return',
          message: `Credit note for ${line.stock_item_name}. ${available} unit(s) are available to return.`,
          confirmLabel: 'Post credit note',
          fields: [{ id: 'qty', label: 'Return quantity', type: 'number', min: 0, step: '0.01', required: true }],
        });
        if (!r) return;
        body = { order_line_id: line.id, qty: Number(r.qty), idempotency_key: crypto.randomUUID() };
      }
      if (action === 'dispatch') {
        const order = await api('GET', `/orders/${id}`);
        body = { lines: order.lines.filter(x => x.qty_reserved > 0).map(x => ({ order_line_id: x.id, qty: x.qty_reserved })),
          godown_id: $('#dispatch-godown')?.value || null };
        const dispatchDate = $('#dispatch-date')?.value;
        if (dispatchDate) body.date = dispatchDate;
      }
      const result = await api('POST', path, body);
      if (action === 'invoice') toast(`Invoice ${result.voucher_number} posted`, 'success');
      else if (action === 'payment') toast(`Receipt ${result.voucher_number} posted`, 'success');
      else if (action === 'return') toast(`Credit note ${result.voucher_number} posted`, 'success');
      else if (action === 'dispatch') toast(`Dispatch ${result.journal_number} recorded`, 'success');
      else toast(`Order ${action.replace(/_/g,' ')} complete`, 'success');
      await this.viewWholesaleOrder(id);
    } catch (err) { toast(err.message, 'error'); }
  },

  // ========================================================================
  // INVENTORY
  // ========================================================================
  async pageStockItems() {
    state.stockItems = await api('GET', `/companies/${state.companyId}/stock-items`);
    let html = `
      <div class="card">
        <div class="card-header"><div class="card-title">Stock Items</div>
          <button class="btn btn-primary btn-sm" onclick="app.stockItemForm()">+ Create Item</button>
        </div>
        <div class="card-body">
          <div class="table-wrap"><table class="data">
            <thead><tr><th style="width:40px">#</th><th>Item Name</th><th>Stock Group</th><th>Unit</th><th>SKU</th><th>Batch-wise</th><th class="num">Opening Qty</th><th class="num">Opening Rate</th><th style="width:210px">Actions</th></tr></thead>
            <tbody>
              ${state.stockItems.map((s, i) => `
                <tr>
                  <td>${i + 1}</td>
                  <td>${esc(s.name)}${s.material || s.color ? `<div class="muted" style="font-size:10.5px">${esc([s.material, s.color, s.design].filter(Boolean).join(' · '))}</div>` : ''}</td>
                  <td>${esc(s.stock_group_name) || '—'}</td>
                  <td>${esc(s.unit_symbol) || esc(s.unit_name) || '—'}</td>
                  <td>${esc(s.sku) || '—'}</td>
                  <td>${s.is_batch_wise ? 'Yes' : 'No'}</td>
                  <td class="num">${money(s.opening_quantity)}</td>
                  <td class="num">${money(s.opening_rate)}</td>
                  <td><div class="row-actions"><button class="btn btn-ghost btn-sm" onclick="app.openBatchesFor(${s.id})">Batches</button><button class="btn btn-ghost btn-sm" onclick="app.stockItemForm(${s.id})">Edit</button></div></td>
                </tr>`).join('') || '<tr><td colspan="9" class="empty">No stock items.</td></tr>'}
            </tbody>
          </table></div>
        </div>
      </div>`;
    $('#pageBody').innerHTML = html;
  },

  openBatchesFor(itemId) {
    state.batchFilterItem = itemId;
    this.goto('stock-batches');
  },

  async stockItemForm(sId = null) {
    const s = sId ? state.stockItems.find(x => x.id === sId) || null : null;
    const isEdit = !!s;
    if (!state.units?.length) state.units = await api('GET', `/companies/${state.companyId}/units`);
    if (!state.stockGroups?.length) state.stockGroups = await api('GET', `/companies/${state.companyId}/stock-groups`);
    const units = state.units || [];
    const sgroups = state.stockGroups || [];
    const val = (key) => s && s[key] !== null && s[key] !== undefined ? s[key] : '';
    const sel = (list, id) => list.map(x => `<option value="${x.id}" ${Number(id) === Number(x.id) ? 'selected' : ''}>${esc(x.name)}${x.symbol ? ` (${esc(x.symbol)})` : ''}</option>`).join('');
    let html = `
      <div class="card" style="max-width:860px">
        <div class="card-header"><div class="card-title">${isEdit ? 'Edit' : 'Create'} Stock Item</div><span class="muted">Textile fields are optional and stored with the item master</span></div>
        <div class="card-body">
          <form id="siFormEl">
            <div class="form-grid">
              <div class="form-group full">
                <label class="form-label">Item Name</label>
                <input class="form-control" id="si-name" value="${esc(val('name'))}" maxlength="150" required>
              </div>
              <div class="form-group">
                <label class="form-label">Stock Group</label>
                <select class="form-control" id="si-sgroup">
                  <option value="">-- None --</option>
                  ${sel(sgroups, val('stock_group_id'))}
                </select>
              </div>
              <div class="form-group">
                <label class="form-label">Unit</label>
                <select class="form-control" id="si-unit" required>
                  <option value="">-- Choose unit --</option>
                  ${sel(units, val('unit_id'))}
                </select>
              </div>
              <div class="form-group"><label class="form-label">SKU</label><input class="form-control" id="si-sku" value="${esc(val('sku'))}" maxlength="100"></div>
              <div class="form-group"><label class="form-label">Barcode</label><input class="form-control" id="si-barcode" value="${esc(val('barcode'))}" maxlength="100"></div>
              <div class="form-group"><label class="form-label">Style Code</label><input class="form-control" id="si-style" value="${esc(val('style_code'))}" maxlength="100"></div>
              <div class="form-group"><label class="form-label">Product Category</label><input class="form-control" id="si-category" value="${esc(val('product_category'))}" maxlength="100"></div>
              <div class="form-group"><label class="form-label">Material</label><input class="form-control" id="si-material" value="${esc(val('material'))}" maxlength="100"></div>
              <div class="form-group"><label class="form-label">Colour</label><input class="form-control" id="si-color" value="${esc(val('color'))}" maxlength="80"></div>
              <div class="form-group"><label class="form-label">Design</label><input class="form-control" id="si-design" value="${esc(val('design'))}" maxlength="120"></div>
              <div class="form-group"><label class="form-label">HSN Code</label><input class="form-control" id="si-hsn" value="${esc(val('hsn_code'))}" inputmode="numeric" maxlength="8" placeholder="4 to 8 digits"></div>
              <div class="form-group"><label class="form-label">GST Rate %</label><input type="number" class="form-control" id="si-gst" value="${esc(val('gst_rate'))}" min="0" max="100" step="0.01"></div>
              <div class="form-group"><label class="form-label">Selling Unit</label><input class="form-control" id="si-selling-unit" value="${esc(val('selling_unit'))}" maxlength="40" placeholder="piece / metre / kg / roll"></div>
              <div class="form-group"><label class="form-label">Unit Factor</label><input type="number" class="form-control" id="si-factor" value="${s && val('unit_factor') !== '' ? val('unit_factor') : 1}" min="0.0001" step="0.0001"><span class="hint">Selling units per base unit</span></div>
              <div class="form-group"><label class="form-label">Warehouse</label><input class="form-control" id="si-warehouse" value="${esc(val('warehouse'))}" maxlength="120"></div>
              <div class="form-group"><label class="form-label">Rack</label><input class="form-control" id="si-rack" value="${esc(val('rack'))}" maxlength="80"></div>
              <div class="form-group"><label class="form-label">Reorder Level</label><input type="number" class="form-control" id="si-reorder" value="${esc(val('reorder_level'))}" min="0" step="0.01"></div>
              <div class="form-group"><label class="form-label">Opening Quantity</label><input type="number" class="form-control" id="si-qty" value="${esc(val('opening_quantity'))}" step="0.01"></div>
              <div class="form-group"><label class="form-label">Opening Rate</label><input type="number" class="form-control" id="si-rate" value="${esc(val('opening_rate'))}" step="0.01"></div>
              <div class="form-group"><label class="form-label">Batch-wise Inventory</label><label class="hint" style="display:flex;align-items:center;gap:8px;min-height:32px"><input type="checkbox" id="si-batchwise" ${s && s.is_batch_wise ? 'checked' : ''}> Track this item in batches</label></div>
            </div>
            <div class="form-actions">
              <button type="button" class="btn btn-ghost" onclick="app.goto('stock-items')">Cancel</button>
              <button type="submit" class="btn btn-primary">${isEdit ? 'Save' : 'Create'}</button>
            </div>
          </form>
        </div>
      </div>`;
    $('#pageBody').innerHTML = html;
    $('#siFormEl').addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = (id) => $(id).value.trim();
      const num = (id) => $(id).value === '' ? undefined : Number($(id).value);
      const hsn = text('#si-hsn');
      if (hsn && !/^\d{4,8}$/.test(hsn)) return toast('HSN code must be 4 to 8 digits', 'error');
      const gst = num('#si-gst'), factor = num('#si-factor'), reorder = num('#si-reorder');
      if (gst !== undefined && !(gst >= 0 && gst <= 100)) return toast('GST rate must be between 0 and 100', 'error');
      if (factor !== undefined && !(factor > 0)) return toast('Unit factor must be greater than zero', 'error');
      if (reorder !== undefined && reorder < 0) return toast('Reorder level cannot be negative', 'error');
      const body = {
        company_id: state.companyId,
        stock_group_id: $('#si-sgroup').value || null,
        unit_id: $('#si-unit').value || null,
        name: text('#si-name'),
        sku: text('#si-sku'), barcode: text('#si-barcode'), style_code: text('#si-style'),
        product_category: text('#si-category'), material: text('#si-material'), color: text('#si-color'),
        design: text('#si-design'), hsn_code: hsn, gst_rate: gst === undefined ? 0 : gst, selling_unit: text('#si-selling-unit'),
        unit_factor: factor === undefined ? 1 : factor, warehouse: text('#si-warehouse'), rack: text('#si-rack'),
        reorder_level: reorder, opening_quantity: num('#si-qty'), opening_rate: num('#si-rate'),
        is_batch_wise: $('#si-batchwise').checked ? 1 : 0,
      };
      if (!body.name || !body.unit_id) return toast('Name and unit required', 'error');
      try {
        if (isEdit) await api('PUT', `/stock-items/${s.id}`, body);
        else await api('POST', '/stock-items', body);
        toast(`${isEdit ? 'Updated' : 'Created'} stock item`, 'success');
        this.goto('stock-items');
      } catch (err) { toast(err.message, 'error'); }
    });
  },

  // ========================================================================
  // BATCHES
  // ========================================================================
  async pageStockBatches(itemId = undefined) {
    const [batches, items, godowns] = await Promise.all([
      api('GET', `/companies/${state.companyId}/batches`),
      api('GET', `/companies/${state.companyId}/stock-items`),
      api('GET', `/companies/${state.companyId}/godowns`),
    ]);
    state.batches = batches; state.stockItems = items; state.godowns = godowns;
    // Keep the chosen filter across create/edit/delete so the user returns to
    // the same slice; an explicit null (All items) clears it. A filter for an
    // item that no longer exists (deleted item or another company's books) is
    // dropped instead of silently showing an empty list.
    if (itemId !== undefined) state.batchFilterItem = itemId ? Number(itemId) : null;
    if (state.batchFilterItem && !items.some(i => Number(i.id) === Number(state.batchFilterItem))) state.batchFilterItem = null;
    const filter = state.batchFilterItem || '';
    const visible = filter ? batches.filter(b => Number(b.stock_item_id) === Number(filter)) : batches;
    const totalQty = visible.reduce((sum, b) => sum + (Number(b.qty) || 0), 0);
    const totalValue = visible.reduce((sum, b) => sum + (Number(b.value) || 0), 0);
    const filterOptions = items.map(i => `<option value="${i.id}" ${Number(filter) === Number(i.id) ? 'selected' : ''}>${esc(i.name)}</option>`).join('');
    const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const soon = new Date(Date.parse(`${today}T00:00:00Z`) + 30 * 86400000).toISOString().slice(0, 10);
    const expiryCell = (d) => {
      if (!d) return '—';
      const badge = d < today ? ' <span class="badge badge-danger">Expired</span>'
        : d <= soon ? ' <span class="badge badge-warn">Expiring</span>' : '';
      return esc(fmtDate(d)) + badge;
    };
    const rows = visible.map(b => `<tr>
        <td>${esc(b.stock_item_name) || '—'}</td>
        <td>${esc(b.batch_no) || '—'}${b.color || b.design ? `<div class="muted" style="font-size:10.5px">${esc([b.color, b.design].filter(Boolean).join(' · '))}</div>` : ''}</td>
        <td>${esc(b.lot_no) || '—'}</td>
        <td>${esc(b.godown_name) || 'Unassigned'}</td>
        <td class="num">${money(b.qty)}</td>
        <td class="num">${money(b.rate)}</td>
        <td class="num">${money(b.value)}</td>
        <td>${b.mfg_date ? esc(fmtDate(b.mfg_date)) : '—'}</td>
        <td>${expiryCell(b.expiry_date)}</td>
        <td><div class="row-actions"><button class="btn btn-ghost btn-sm" onclick="app.batchForm(${b.id})">Edit</button><button class="btn btn-ghost btn-sm" onclick="app.deleteBatch(${b.id})">Delete</button></div></td>
      </tr>`).join('') || `<tr><td colspan="10" class="empty">${filter ? 'No batches recorded for this item.' : 'No batches recorded yet. Use “New batch” to add one.'}</td></tr>`;
    $('#pageActions').innerHTML = `<button class="btn btn-primary" onclick="app.batchForm()">+ New batch</button>`;
    $('#pageBody').innerHTML = `
      <div class="card">
        <div class="card-header"><div class="card-title">Batch-wise Inventory</div><span class="muted">${visible.length} batch${visible.length === 1 ? '' : 'es'} · ${money(totalQty)} qty · ${money(totalValue)} value</span></div>
        <div class="card-body">
          <div class="form-grid" style="margin-bottom:12px">
            <div class="form-group"><label class="form-label">Filter by item</label><select class="form-control" id="batch-item-filter"><option value="">All items</option>${filterOptions}</select></div>
          </div>
          <div class="table-wrap"><table class="data">
            <thead><tr><th>Item</th><th>Batch</th><th>Lot</th><th>Godown</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">Value</th><th>Mfg</th><th>Expiry</th><th style="width:150px">Actions</th></tr></thead>
            <tbody>${rows}</tbody>
          </table></div>
          <p class="hint" style="margin-top:10px">Batches record godown, quantity, rate and optional manufacturing/expiry dates. Stock valuation in reports still comes from stock journal movements.</p>
        </div>
      </div>`;
    $('#batch-item-filter').addEventListener('change', e => this.pageStockBatches(Number(e.target.value) || null));
  },

  async batchForm(batchId = null) {
    const b = batchId ? (state.batches || []).find(x => x.id === batchId) || null : null;
    if (!state.stockItems?.length) state.stockItems = await api('GET', `/companies/${state.companyId}/stock-items`);
    if (!state.godowns?.length) state.godowns = await api('GET', `/companies/${state.companyId}/godowns`);
    const val = (key) => b && b[key] !== null && b[key] !== undefined ? b[key] : '';
    const itemOptions = state.stockItems.map(i => `<option value="${i.id}" ${Number(val('stock_item_id')) === Number(i.id) ? 'selected' : ''}>${esc(i.name)}${i.sku ? ` · ${esc(i.sku)}` : ''}</option>`).join('');
    const godownOptions = state.godowns.map(g => `<option value="${g.id}" ${Number(val('godown_id')) === Number(g.id) ? 'selected' : ''}>${esc(g.name)}</option>`).join('');
    $('#pageBody').innerHTML = `
      <div class="card" style="max-width:760px">
        <div class="card-header"><div class="card-title">${b ? 'Edit' : 'New'} Batch</div></div>
        <div class="card-body"><form id="batchFormEl"><div class="form-grid">
          <div class="form-group full"><label class="form-label">Stock Item</label><select class="form-control" id="ba-item" required><option value="">-- Choose item --</option>${itemOptions}</select></div>
          <div class="form-group"><label class="form-label">Batch Number</label><input class="form-control" id="ba-no" value="${esc(val('batch_no'))}" maxlength="100" required></div>
          <div class="form-group"><label class="form-label">Lot Number</label><input class="form-control" id="ba-lot" value="${esc(val('lot_no'))}" maxlength="100"></div>
          <div class="form-group"><label class="form-label">Godown</label><select class="form-control" id="ba-godown"><option value="">-- Unassigned --</option>${godownOptions}</select></div>
          <div class="form-group"><label class="form-label">Quantity</label><input type="number" class="form-control" id="ba-qty" value="${esc(val('qty'))}" min="0" step="0.01"></div>
          <div class="form-group"><label class="form-label">Rate</label><input type="number" class="form-control" id="ba-rate" value="${esc(val('rate'))}" min="0" step="0.01"></div>
          <div class="form-group"><label class="form-label">Manufacturing Date</label><input type="date" class="form-control" id="ba-mfg" value="${esc(val('mfg_date'))}"></div>
          <div class="form-group"><label class="form-label">Expiry Date</label><input type="date" class="form-control" id="ba-expiry" value="${esc(val('expiry_date'))}"></div>
          <div class="form-group"><label class="form-label">Colour</label><input class="form-control" id="ba-color" value="${esc(val('color'))}" maxlength="80"></div>
          <div class="form-group"><label class="form-label">Design</label><input class="form-control" id="ba-design" value="${esc(val('design'))}" maxlength="120"></div>
        </div>
        <div class="form-actions"><button type="button" class="btn btn-ghost" onclick="app.goto('stock-batches')">Cancel</button><button type="submit" class="btn btn-primary">${b ? 'Save' : 'Create'}</button></div>
        </form></div>
      </div>`;
    $('#batchFormEl').addEventListener('submit', async e => {
      e.preventDefault();
      const body = {
        stock_item_id: $('#ba-item').value,
        batch_no: $('#ba-no').value.trim(),
        lot_no: $('#ba-lot').value.trim(),
        godown_id: $('#ba-godown').value || null,
        qty: $('#ba-qty').value === '' ? 0 : Number($('#ba-qty').value),
        rate: $('#ba-rate').value === '' ? 0 : Number($('#ba-rate').value),
        mfg_date: $('#ba-mfg').value || null,
        expiry_date: $('#ba-expiry').value || null,
        color: $('#ba-color').value.trim(),
        design: $('#ba-design').value.trim(),
      };
      if (!body.stock_item_id || !body.batch_no) return toast('Stock item and batch number required', 'error');
      if (!(body.qty >= 0) || !(body.rate >= 0)) return toast('Quantity and rate cannot be negative', 'error');
      if (body.mfg_date && body.expiry_date && body.expiry_date < body.mfg_date) return toast('Expiry date cannot be before the manufacturing date', 'error');
      try {
        if (b) await api('PUT', `/batches/${b.id}`, body);
        else await api('POST', '/batches', body);
        toast(`${b ? 'Updated' : 'Created'} batch`, 'success');
        this.goto('stock-batches');
      } catch (err) { toast(err.message, 'error'); }
    });
  },

  async deleteBatch(id) {
    if (!(await this.ask({ title: 'Delete batch', message: 'Delete this batch record? Stock quantities in this batch are removed with it.', confirmLabel: 'Delete batch', danger: true }))) return;
    try { await api('DELETE', `/batches/${id}`); toast('Batch deleted', 'success'); this.goto('stock-batches'); }
    catch (err) { toast(err.message, 'error'); }
  },

  async pageUnits() {
    state.units = await api('GET', `/companies/${state.companyId}/units`);
    let html = `
      <div class="card">
        <div class="card-header"><div class="card-title">Units of Measure</div>
          <button class="btn btn-primary btn-sm" onclick="app.createUnit()">+ Create Unit</button>
        </div>
        <div class="card-body">
          <div class="table-wrap"><table class="data">
            <thead><tr><th style="width:40px">#</th><th>Unit Name</th><th>Symbol</th><th>Decimals</th></tr></thead>
            <tbody>
              ${state.units.map((u, i) => `
                <tr><td>${i + 1}</td><td>${esc(u.name)}</td><td>${esc(u.symbol) || '—'}</td><td class="num">${u.decimal_places}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">No units.</td></tr>'}
            </tbody>
          </table></div>
        </div>
      </div>`;
    $('#pageBody').innerHTML = html;
  },
  async createUnit() {
    const r = await this.ask({
      title: 'Create unit',
      message: 'A unit of measure, such as Nos, Kg or Metres.',
      confirmLabel: 'Create unit',
      fields: [
        { id: 'name', label: 'Unit name', placeholder: 'e.g. Numbers', required: true },
        { id: 'symbol', label: 'Symbol', placeholder: 'e.g. Nos' },
      ],
    });
    if (!r) return;
    try {
      await api('POST', '/units', { company_id: state.companyId, name: r.name.trim(), symbol: r.symbol.trim() || r.name.trim() });
      toast('Unit created', 'success');
      this.goto('stock-units');
    } catch (e) { toast(e.message, 'error'); }
  },
  async pageGodowns() {
    state.godowns = await api('GET', `/companies/${state.companyId}/godowns`);
    let html = `
      <div class="card">
        <div class="card-header"><div class="card-title">Godowns</div>
          <button class="btn btn-primary btn-sm" onclick="app.createGodown()">+ Create Godown</button>
        </div>
        <div class="card-body">
          <div class="table-wrap"><table class="data">
            <thead><tr><th style="width:40px">#</th><th>Name</th><th>Address</th></tr></thead>
            <tbody>
              ${state.godowns.map((g, i) => `
                <tr><td>${i + 1}</td><td>${esc(g.name)}</td><td>${esc(g.address) || '—'}</td></tr>`).join('') || '<tr><td colspan="3" class="empty">No godowns.</td></tr>'}
            </tbody>
          </table></div>
        </div>
      </div>`;
    $('#pageBody').innerHTML = html;
  },
  async createGodown() {
    const r = await this.ask({
      title: 'Create godown',
      message: 'A storage location for stock batches.',
      confirmLabel: 'Create godown',
      fields: [
        { id: 'name', label: 'Godown name', placeholder: 'e.g. Main warehouse', required: true },
        { id: 'address', label: 'Address (optional)' },
      ],
    });
    if (!r) return;
    try {
      await api('POST', '/godowns', { company_id: state.companyId, name: r.name.trim(), address: r.address.trim() });
      toast('Godown created', 'success');
      this.goto('stock-godowns');
    } catch (e) { toast(e.message, 'error'); }
  },
  async pageStockGroups() {
    state.stockGroups = await api('GET', `/companies/${state.companyId}/stock-groups`);
    let html = `
      <div class="card">
        <div class="card-header"><div class="card-title">Stock Groups</div>
          <button class="btn btn-primary btn-sm" onclick="app.createStockGroup()">+ Create Group</button>
        </div>
        <div class="card-body">
          <div class="table-wrap"><table class="data">
            <thead><tr><th style="width:40px">#</th><th>Group Name</th><th>Parent</th></tr></thead>
            <tbody>
              ${state.stockGroups.map((g, i) => `
                <tr><td>${i + 1}</td><td>${esc(g.name)}</td><td>${esc(g.parent_id ? (state.stockGroups.find(x => x.id === g.parent_id) || {}).name : '') || '—'}</td></tr>`).join('') || '<tr><td colspan="3" class="empty">No stock groups.</td></tr>'}
            </tbody>
          </table></div>
        </div>
      </div>`;
    $('#pageBody').innerHTML = html;
  },
  async createStockGroup() {
    const r = await this.ask({
      title: 'Create stock group',
      message: 'Group related stock items, such as Fabrics or Accessories.',
      confirmLabel: 'Create group',
      fields: [{ id: 'name', label: 'Group name', required: true }],
    });
    if (!r) return;
    try {
      await api('POST', '/stock-groups', { company_id: state.companyId, name: r.name.trim() });
      toast('Stock group created', 'success');
      this.goto('stock-groups');
    } catch (e) { toast(e.message, 'error'); }
  },
  async pageCostCenters() {
    state.costCenters = await api('GET', `/companies/${state.companyId}/cost-centers`);
    let html = `
      <div class="card">
        <div class="card-header"><div class="card-title">Cost Centers</div>
          <button class="btn btn-primary btn-sm" onclick="app.createCostCenter()">+ Create</button>
        </div>
        <div class="card-body">
          <div class="table-wrap"><table class="data">
            <thead><tr><th style="width:40px">#</th><th>Name</th><th>Parent</th></tr></thead>
            <tbody>
              ${state.costCenters.map((c, i) => `
                <tr><td>${i + 1}</td><td>${esc(c.name)}</td><td>${esc(c.parent_id ? (state.costCenters.find(x => x.id === c.parent_id) || {}).name : '') || '—'}</td></tr>`).join('') || '<tr><td colspan="3" class="empty">No cost centers.</td></tr>'}
            </tbody>
          </table></div>
        </div>
      </div>`;
    $('#pageBody').innerHTML = html;
  },
  async createCostCenter() {
    const r = await this.ask({
      title: 'Create cost center',
      message: 'Track income and expenses for a department, project or location.',
      confirmLabel: 'Create cost center',
      fields: [{ id: 'name', label: 'Cost center name', required: true }],
    });
    if (!r) return;
    try {
      await api('POST', '/cost-centers', { company_id: state.companyId, name: r.name.trim() });
      toast('Cost center created', 'success');
      this.goto('cost-centers');
    } catch (e) { toast(e.message, 'error'); }
  },
  async pageCostCategories() {
    const cats = await api('GET', `/companies/${state.companyId}/cost-categories`);
    let rows = cats.map((c, i) => `
      <tr>
        <td>${i + 1}</td>
        <td>${esc(c.name)}</td>
        <td><div class="row-actions"><button class="btn btn-ghost btn-sm btn-danger-ghost" onclick="app.costCategoryDelete(${c.id})">Delete</button></div></td>
      </tr>`).join('');
    if (!rows) rows = '<tr><td colspan="3" class="empty">No cost categories yet.</td></tr>';
    $('#pageBody').innerHTML = `
      <div class="card">
        <div class="card-header"><div class="card-title">Cost Categories</div></div>
        <div class="card-body">
          <div class="table-wrap"><table class="data">
            <thead><tr><th style="width:40px">#</th><th>Category Name</th><th style="width:210px">Actions</th></tr></thead>
            <tbody>${rows}</tbody>
          </table></div>
          <div class="form-actions">
            <input class="form-control sm" id="cc-name" placeholder="New category name" style="max-width:260px">
            <button class="btn btn-primary btn-sm" onclick="app.costCategoryAdd()">+ Add Category</button>
          </div>
        </div>
      </div>`;
  },

  async costCategoryAdd() {
    const name = $('#cc-name').value.trim();
    if (!name) return toast('Enter a category name', 'error');
    try {
      await api('POST', '/cost-categories', { company_id: state.companyId, name });
      toast('Cost category added', 'success');
      this.goto('cost-categories');
    } catch (e) { toast(e.message, 'error'); }
  },

  async costCategoryDelete(id) {
    if (!(await this.ask({ title: 'Delete cost category', message: 'Delete this cost category? Cost centers using it keep their names.', confirmLabel: 'Delete category', danger: true }))) return;
    try {
      await api('DELETE', `/cost-categories/${id}`);
      toast('Cost category deleted', 'success');
      this.goto('cost-categories');
    } catch (e) { toast(e.message, 'error'); }
  },

  // ========================================================================
  // VOUCHER ENTRY
  // ========================================================================
  async pageVoucherEntry() {
    await Promise.all([
      api('GET', `/companies/${state.companyId}/ledgers`).then(r => state.ledgers = r),
      api('GET', `/companies/${state.companyId}/voucher-types`).then(r => state.voucherTypes = r),
      api('GET', `/companies/${state.companyId}/cost-centers`).then(r => state.costCenters = r),
    ]);
    state.entries = [
      { ledger_id: null, ledger_name: '', particulars: '', debit: 0, credit: 0, cost_center_id: null, cost_center_name: '' },
      { ledger_id: null, ledger_name: '', particulars: '', debit: 0, credit: 0, cost_center_id: null, cost_center_name: '' },
    ];
    state.voucherEntryMode = 'tally'; // 'tally' for keyboard-driven, 'classic' for mouse-driven
    this.renderVoucherEntryForm();
  },

  renderVoucherEntryForm() {
    // Build ledger search index for type-ahead
    const ledgerOpts = state.ledgers.map(l => `<option value="${l.id}">${esc(l.name)} (${esc(l.group_name)})</option>`).join('');
    const desired = state.defaultVoucherType || '';
    const vtOpts = state.voucherTypes.map(v => {
      const sel = desired && v.name.toLowerCase() === desired.toLowerCase() ? ' selected' : '';
      return `<option value="${v.id}"${sel}>${esc(v.name)} (${esc(v.prefix)})</option>`;
    }).join('');

    const totalDr = state.entries.reduce((s, e) => s + moneyPlain(e.debit), 0);
    const totalCr = state.entries.reduce((s, e) => s + moneyPlain(e.credit), 0);
    const balanced = Math.abs(totalDr - totalCr) < 0.005;
    const balanceDiff = moneyPlain(totalDr - totalCr);

    let html = `
      <div class="card">
        <div class="card-header">
          <div class="card-title">Create Voucher (Double Entry)</div>
          <div style="display:flex;gap:8px;align-items:center">
            <label class="toggle" style="margin:0">
              <input type="checkbox" id="ve-mode-toggle" ${state.voucherEntryMode === 'tally' ? 'checked' : ''} onchange="app.toggleVoucherMode()">
              <span class="toggle-slider"></span>
            </label>
            <span style="font-size:11px;color:var(--muted)">Tally Mode</span>
            <span class="badge ${balanced ? 'badge-ok' : 'badge-danger'}">${balanced ? 'Balanced' : 'OUT OF BALANCE ' + money(balanceDiff)}</span>
          </div>
        </div>
        <div class="card-body">
          <form id="voucherFormEl">
            <div class="form-grid" style="margin-bottom:16px">
              <div class="form-group">
                <label class="form-label">Voucher Type <span class="shortcut-hint">F9</span></label>
                <select class="form-control" id="ve-vtype" required>${vtOpts}</select>
              </div>
              <div class="form-group">
                <label class="form-label">Date <span class="shortcut-hint">F2</span></label>
                <input type="date" class="form-control" id="ve-date" value="${new Date().toISOString().slice(0, 10)}" required>
              </div>
              <div class="form-group">
                <label class="form-label">Reference <span class="shortcut-hint">Alt+R</span></label>
                <input class="form-control" id="ve-ref" placeholder="Invoice / Ref No.">
              </div>
              <div class="form-group full">
                <label class="form-label">Narration <span class="shortcut-hint">Alt+N</span></label>
                <input class="form-control" id="ve-narration" placeholder="Memo / narration" list="narration-suggestions">
                <datalist id="narration-suggestions">
                  <option value="Being cash received">
                  <option value="Being cash paid">
                  <option value="Being payment made by cheque">
                  <option value="Being cheque received">
                  <option value="Being goods sold">
                  <option value="Being goods purchased">
                  <option value="Being expenses paid">
                  <option value="Being salary paid">
                  <option value="Being rent paid">
                  <option value="Being GST paid">
                  <option value="Being TDS deducted">
                </datalist>
              </div>
            </div>

            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
              <div class="section-title" style="margin:0">Ledger Entries <span style="font-weight:400;font-size:12px;color:var(--muted)">(Debit &amp; Credit must be equal)</span></div>
              <div style="display:flex;gap:4px">
                <button type="button" class="btn btn-ghost btn-sm" onclick="app.entryAdd()" title="Add row (Alt+A)">+ Add</button>
                <button type="button" class="btn btn-ghost btn-sm" onclick="app.autoBalance()" title="Auto-balance (Alt+B)" ${balanced ? 'disabled' : ''}><svg class="icon" aria-hidden="true"><use href="#i-scale"></use></svg> Balance</button>
                <button type="button" class="btn btn-ghost btn-sm" onclick="app.copyLastVoucher()" title="Copy last voucher (Alt+C)"><svg class="icon" aria-hidden="true"><use href="#i-clipboard"></use></svg> Copy Last</button>
              </div>
            </div>
            
            <div class="entry-scroll">
              <div class="entry-grid entry-head-row">
                <span class="entry-header">#</span>
                <span class="entry-header">Ledger <span class="shortcut-hint">Alt+L</span></span>
                <span class="entry-header">Particulars</span>
                <span class="entry-header num">Debit (Dr)</span>
                <span class="entry-header num">Credit (Cr)</span>
                <span class="entry-header num">Net</span>
                <span class="entry-header">Cost Center</span>
                <span class="entry-header">Action</span>
              </div>
              <div id="entryRows" class="entry-grid">${this.renderVoucherEntryRows()}</div>
            </div>

            <div class="table-wrap" style="margin-top:8px">
              <table class="data" style="font-size:12px">
                <thead><tr><th colspan="4"></th><th class="num">Total Debit</th><th class="num">Total Credit</th><th></th></tr></thead>
                <tbody>
                  <tr>
                    <td colspan="4" style="font-weight:700">Totals</td>
                    <td class="num">${money(totalDr)}</td>
                    <td class="num">${money(totalCr)}</td>
                    <td><span class="badge ${balanced ? 'badge-ok' : 'badge-danger'}">${balanced ? 'Balanced <svg class="icon" aria-hidden="true"><use href="#i-check"></use></svg>' : 'OUT OF BALANCE ' + money(balanceDiff)}</span></td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div class="form-actions" style="margin-top:14px">
              <button type="button" class="btn btn-ghost" onclick="app.goto('voucher-list')">Cancel (Esc)</button>
              <button type="button" class="btn btn-ghost" onclick="app.saveVoucherAsTemplate()"><svg class="icon" aria-hidden="true"><use href="#i-save"></use></svg> Save as Template</button>
              <button type="submit" class="btn btn-primary" id="ve-submit" ${!balanced ? 'disabled' : ''}>Post Voucher (Ctrl+A)</button>
            </div>
          </form>
        </div>
      </div>`;
    $('#pageBody').innerHTML = html;

    // Initialize keyboard handlers for Tally mode
    if (state.voucherEntryMode === 'tally') {
      this.initVoucherKeyboard();
    }

    $('#voucherFormEl').addEventListener('submit', async (e) => {
      e.preventDefault();
      const entries = state.entries.filter(e => e.ledger_id);
      if (entries.length < 2) return toast('At least two ledger entries required', 'error');
      if (Math.abs(totalDr - totalCr) > 0.005) return toast('Voucher is out of balance', 'error');
      const body = {
        company_id: state.companyId,
        voucher_type_id: $('#ve-vtype').value,
        date: $('#ve-date').value,
        reference: $('#ve-ref').value || null,
        narration: $('#ve-narration').value || null,
        entries: entries.map(e => ({ ledger_id: e.ledger_id, particulars: e.particulars || null, debit_amount: moneyPlain(e.debit), credit_amount: moneyPlain(e.credit), cost_center_id: e.cost_center_id })),
      };
      try {
        const btn = $('#ve-submit');
        btn.disabled = true; btn.textContent = 'Posting...';
        const res = await api('POST', '/vouchers', body);
        toast(`Voucher ${res.voucher_number} posted — everything looks tidy!`, 'success');
        this.goto('voucher-list');
      } catch (err) {
        toast(err.message, 'error');
        $('#ve-submit').disabled = false; $('#ve-submit').textContent = 'Post Voucher';
      }
    });
  },

  renderVoucherEntryRows() {
    const costCenterOpts = (state.costCenters || []).map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
    return state.entries.map((e, i) => `
      <div class="entry-row" data-idx="${i}">
        <div style="display:flex;align-items:center;justify-content:center;font-weight:600;color:var(--muted)">${i + 1}</div>
        <div style="position:relative">
          <input type="text" class="form-control sm ledger-search" placeholder="Type to search ledger..." value="${esc(e.ledger_name)}" data-idx="${i}" autocomplete="off" list="ledger-list-${i}">
          <datalist id="ledger-list-${i}">${state.ledgers.map(l => `<option value="${esc(l.name)} (${esc(l.group_name)})" data-id="${l.id}">${esc(l.name)} (${esc(l.group_name)})</option>`).join('')}</datalist>
          <input type="hidden" class="ledger-id" value="${e.ledger_id || ''}" data-idx="${i}">
        </div>
        <div><input class="form-control sm" placeholder="Particulars" value="${esc(e.particulars)}" onchange="app.entryChange(${i},'particulars',this.value)"></div>
        <div><input type="number" class="form-control sm num" value="${e.debit || ''}" step="0.01" onchange="app.entryChange(${i},'debit',this.value)" onkeydown="app.handleEntryKeydown(event, ${i}, 'debit')"></div>
        <div><input type="number" class="form-control sm num" value="${e.credit || ''}" step="0.01" onchange="app.entryChange(${i},'credit',this.value)" onkeydown="app.handleEntryKeydown(event, ${i}, 'credit')"></div>
        <div class="num" style="font-weight:700;color:${moneyPlain(e.debit - e.credit) < 0 ? 'var(--cr)' : 'var(--dr)'}">${money(e.debit - e.credit)}</div>
        <div style="min-width:140px">
          <select class="form-control sm" onchange="app.entryChange(${i},'cost_center_id',this.value)" style="height:28px;padding:0 6px">
            <option value="">— Cost Center —</option>
            ${costCenterOpts}
          </select>
        </div>
        <div><button class="btn btn-ghost btn-sm" style="padding:0 6px;font-size:15px;color:var(--rose)" onclick="app.entryRemove(${i})" title="Remove (Del)">&times;</button></div>
      </div>`).join('');
  },

  toggleVoucherMode() {
    state.voucherEntryMode = state.voucherEntryMode === 'tally' ? 'classic' : 'tally';
    this.renderVoucherEntryForm();
  },

  initVoucherKeyboard() {
    // Focus first ledger search on load
    setTimeout(() => {
      const firstSearch = $('.ledger-search');
      if (firstSearch) firstSearch.focus();
    }, 100);
  },

  handleEntryKeydown(e, idx, field) {
    if (state.voucherEntryMode !== 'tally') return;
    if (e.key === 'Enter') {
      e.preventDefault();
      this.moveToNextField(idx, field);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      this.moveToNextRow(idx, field);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      this.moveToPrevRow(idx, field);
    }
  },

  moveToNextField(idx, field) {
    const entries = state.entries;
    if (field === 'debit') {
      // Move to credit of same row
      const creditInput = $$('.entry-row')[idx]?.querySelector('input[num]');
      if (creditInput) creditInput.focus();
    } else if (field === 'credit') {
      // Move to ledger of next row
      const nextIdx = idx + 1;
      if (nextIdx < entries.length) {
        const nextLedger = $$('.ledger-search')[nextIdx];
        if (nextLedger) nextLedger.focus();
      } else {
        // Add new row and focus
        this.entryAdd();
      }
    }
  },

  moveToNextRow(idx, field) {
    const nextIdx = idx + 1;
    if (nextIdx < state.entries.length) {
      const nextLedger = $$('.ledger-search')[nextIdx];
      if (nextLedger) nextLedger.focus();
    } else {
      this.entryAdd();
    }
  },

  moveToPrevRow(idx, field) {
    const prevIdx = idx - 1;
    if (prevIdx >= 0) {
      const prevCredit = $$('.entry-row')[prevIdx]?.querySelectorAll('input[num]')[1];
      if (prevCredit) prevCredit.focus();
    }
  },

  // Listen for ledger search input changes
  setupLedgerSearch() {
    $$('.ledger-search').forEach(input => {
      input.addEventListener('input', (e) => {
        const idx = parseInt(e.target.dataset.idx, 10);
        const val = e.target.value;
        const hidden = e.target.parentElement.querySelector('.ledger-id');
        // Find matching ledger
        const match = state.ledgers.find(l => l.name.toLowerCase() === val.toLowerCase());
        if (match) {
          hidden.value = match.id;
          state.entries[idx].ledger_id = match.id;
          state.entries[idx].ledger_name = match.name;
        } else {
          hidden.value = '';
          state.entries[idx].ledger_id = null;
        }
      });
    });
  },

  entryChange(idx, field, val) {
    state.entries[idx][field] = field === 'ledger_id' ? (val ? parseInt(val, 10) : null) : 
      (field === 'cost_center_id' ? (val ? parseInt(val, 10) : null) : 
      (field === 'particulars' ? val : (parseFloat(val) || 0)));
    if (field === 'ledger_id') {
      const l = state.ledgers.find(x => x.id == val);
      state.entries[idx].ledger_name = l ? l.name : '';
    }
    if (field === 'cost_center_id') {
      const cc = state.costCenters.find(x => x.id == val);
      state.entries[idx].cost_center_name = cc ? cc.name : '';
    }
    this.renderVoucherEntryForm();
  },

  // Tally-mode helpers
  autoBalance() {
    const entries = state.entries.filter(e => e.ledger_id);
    let totalDr = entries.reduce((s, e) => s + moneyPlain(e.debit), 0);
    let totalCr = entries.reduce((s, e) => s + moneyPlain(e.credit), 0);
    const diff = moneyPlain(totalDr - totalCr);
    if (Math.abs(diff) < 0.005) return toast('Already balanced', 'info');
    
    // Find first entry with no amount on the side that needs balancing
    if (diff > 0) {
      // Need more credit - add to first credit entry that's empty or add new
      const emptyCredit = entries.findIndex(e => e.credit === 0 && e.debit > 0);
      if (emptyCredit >= 0) {
        state.entries[emptyCredit].credit = diff;
      } else {
        state.entries.push({ ledger_id: null, ledger_name: '', particulars: 'Auto-balance', debit: 0, credit: diff });
      }
    } else {
      // Need more debit
      const emptyDebit = entries.findIndex(e => e.debit === 0 && e.credit > 0);
      if (emptyDebit >= 0) {
        state.entries[emptyDebit].debit = -diff;
      } else {
        state.entries.push({ ledger_id: null, ledger_name: '', particulars: 'Auto-balance', debit: -diff, credit: 0 });
      }
    }
    this.renderVoucherEntryForm();
    toast('Auto-balanced', 'success');
  },

  copyLastVoucher() {
    api('GET', `/vouchers?company_id=${state.companyId}&limit=1`).then(res => {
      if (res.length === 0) return toast('No previous vouchers', 'info');
      const v = res[0];
      api('GET', `/vouchers/${v.id}`).then(detail => {
        state.entries = detail.entries.map(e => ({
          ledger_id: e.ledger_id,
          ledger_name: e.ledger_name,
          particulars: e.particulars || '',
          debit: moneyPlain(e.debit_amount),
          credit: moneyPlain(e.credit_amount)
        }));
        // Set voucher type
        state.defaultVoucherType = detail.voucher_type_name;
        this.renderVoucherEntryForm();
        toast('Copied last voucher', 'success');
      });
    }).catch(() => toast('Could not load last voucher', 'error'));
  },

  entryAdd() {
    state.entries.push({ ledger_id: null, ledger_name: '', particulars: '', debit: 0, credit: 0, cost_center_id: null, cost_center_name: '' });
    this.renderVoucherEntryForm();
  },
  entryRemove(idx) {
    if (state.entries.length <= 2) return toast('Keep at least two entries', 'error');
    state.entries.splice(idx, 1);
    this.renderVoucherEntryForm();
  },

  // ========================================================================
  // VOUCHER LIST
  // ========================================================================
  async pageVoucherList() {
    const rows = await api('GET', `/vouchers?company_id=${state.companyId}`);
    let html = `
      <div class="card">
        <div class="card-header"><div class="card-title">Voucher Register</div></div>
        <div class="card-body">
          <div class="table-wrap"><table class="data">
            <thead><tr><th style="width:40px">#</th><th>Voucher No.</th><th>Type</th><th>Date</th><th>Reference</th><th class="num">Debit</th><th class="num">Credit</th><th style="width:210px">Actions</th></tr></thead>
            <tbody>
              ${rows.map((v, i) => `
                <tr>
                  <td>${i + 1}</td>
                  <td><b>${esc(v.voucher_number)}</b></td>
                  <td>${esc(v.voucher_type_name)}</td>
                  <td>${fmtDate(v.date)}</td>
                  <td>${esc(v.reference) || '—'}</td>
                  <td class="num">${money(v.total_debit)}</td>
                  <td class="num">${money(v.total_credit)}</td>
                  <td><div class="row-actions"><button class="btn btn-ghost btn-sm" onclick="app.viewVoucher(${v.id})">View</button><button class="btn btn-ghost btn-sm" onclick="app.printVoucher(${v.id})"><svg class="icon" aria-hidden="true"><use href="#i-printer"></use></svg></button><button class="btn btn-ghost btn-sm btn-danger-ghost" onclick="app.cancelVoucher(${v.id})">Cancel</button></div></td>
                </tr>`).join('') || '<tr><td colspan="8" class="empty">No vouchers.</td></tr>'}
            </tbody>
          </table></div>
        </div>
      </div>`;
    $('#pageBody').innerHTML = html;
  },

  async viewVoucher(id) {
    const v = await api('GET', `/vouchers/${id}`);
    let html = `
      <div class="card">
        <div class="card-header"><div class="card-title">Voucher — ${esc(v.voucher_number)}</div>
          <button class="btn btn-ghost btn-sm" onclick="app.goto('voucher-list')">Back</button>
        </div>
        <div class="card-body">
          <div class="form-grid" style="max-width:640px">
            <div class="form-group"><label class="form-label">Type</label><div class="form-control" style="height:auto;padding:0">${esc(v.voucher_type_name)}</div></div>
            <div class="form-group"><label class="form-label">Date</label><div class="form-control" style="height:auto;padding:0">${fmtDate(v.date)}</div></div>
            <div class="form-group"><label class="form-label">Reference</label><div class="form-control" style="height:auto;padding:0">${esc(v.reference) || '—'}</div></div>
            <div class="form-group full"><label class="form-label">Narration</label><div class="form-control" style="height:auto;padding:0">${esc(v.narration) || '—'}</div></div>
          </div>
          <div class="table-wrap" style="margin-top:14px"><table class="data">
            <thead><tr><th>#</th><th>Ledger</th><th>Group</th><th>Cost Center</th><th class="num">Debit</th><th class="num">Credit</th><th>Particulars</th></tr></thead>
            <tbody>
              ${v.entries.map((e, i) => `
                <tr>
                  <td>${i + 1}</td>
                  <td>${esc(e.ledger_name)}</td>
                  <td>${esc(e.group_name)}</td>
                  <td>${esc(e.cost_center_name) || '—'}</td>
                  <td class="num ${e.debit_amount ? 'dr' : ''}">${money(e.debit_amount)}</td>
                  <td class="num ${e.credit_amount ? 'cr' : ''}">${money(e.credit_amount)}</td>
                  <td>${esc(e.particulars) || '—'}</td>
                </tr>`).join('')}
              <tr class="tfoot-row"><td colspan="4" style="font-weight:700">Total</td><td class="num">${money(v.total_debit)}</td><td class="num">${money(v.total_credit)}</td><td></td></tr>
            </tbody>
          </table></div>
        </div>
      </div>`;
    $('#pageBody').innerHTML = html;
  },

  async cancelVoucher(id) {
    if (!(await this.ask({ title: 'Cancel voucher', message: 'Cancel this voucher? It will be removed from the books and will no longer appear in reports.', confirmLabel: 'Cancel voucher', danger: true }))) return;
    try {
      await api('DELETE', `/vouchers/${id}`);
      toast('Voucher cancelled', 'success');
      this.goto('voucher-list');
    } catch (err) { toast(err.message, 'error'); }
  },

  // ========================================================================
  // REPORTS
  // ========================================================================
  rangeFrom() { const c = state.fyRange || {}; return c.from || new Date(Date.now() - 365 * 24 * 3600 * 1000).toISOString().slice(0, 10); },
  rangeTo() { return new Date().toISOString().slice(0, 10); },

  // ========================================================================
  // BUSINESS MODULES — assets, payroll, loans, cheques, statements, import
  // ========================================================================
  async pageAssets() {
    const [list, summary] = await Promise.all([api('GET', '/assets'), api('GET', '/reports/assets')]);
    const rows = list.map(a => `<tr><td>${esc(a.asset_name)}</td><td>${esc(a.asset_code || '—')}</td>
      <td>${fmtDate(a.purchase_date)}</td><td class="num">${money(a.purchase_value)}</td>
      <td>${esc(a.method)}</td><td class="num">${money(a.annual_depreciation)}</td>
      <td class="num">${money(a.accumulated_depreciation)}</td><td class="num">${money(a.net_value)}</td>
      <td><div class="row-actions">${a.disposed_on ? '<span class="badge badge-warn">Disposed</span>' : `<button class="btn ghost sm" onclick="app.depreciateAsset(${a.id})">Depreciate</button>`}
      <button class="btn ghost sm btn-danger-ghost" onclick="app.delAsset(${a.id})">Del</button></div></td></tr>`).join('') || '<tr><td colspan="9" class="empty">No assets yet.</td></tr>';
    $('#pageBody').innerHTML = `
      <div class="feature-cards">
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-bank"></use></svg></div><h3>Asset Cost</h3><p style="font-family:var(--mono);font-size:18px">${money(summary.total_cost)}</p></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-trend"></use></svg></div><h3>Depreciation</h3><p style="font-family:var(--mono);font-size:18px">${money(summary.total_depreciation)}</p></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-chart"></use></svg></div><h3>Net Block</h3><p style="font-family:var(--mono);font-size:18px">${money(summary.net_block)}</p></div>
      </div>
      <div class="card" style="margin-top:12px"><div class="card-header"><div class="card-title">Fixed Asset Register</div>
        <button class="btn btn-primary btn-sm" onclick="app.assetForm()">+ Add Asset</button></div>
        <div class="card-body"><div class="table-wrap"><table class="data"><thead><tr><th>Asset</th><th>Code</th><th>Purchased</th><th class="num">Cost</th><th>Method</th><th class="num">Annual Dep.</th><th class="num">Accumulated</th><th class="num">Net</th><th>Actions</th></tr></thead><tbody>${rows}</tbody></table></div></div></div>`;
  },
  async assetForm() {
    const groups = await api('GET', `/companies/${state.companyId}/groups`);
    $('#modalTitle').textContent = 'Add Fixed Asset';
    $('#modalBody').innerHTML = `<div class="form-grid">
      <div class="form-group"><label class="form-label">Asset Name</label><input class="form-control" id="as-name"></div>
      <div class="form-group"><label class="form-label">Code</label><input class="form-control" id="as-code"></div>
      <div class="form-group"><label class="form-label">Purchase Date</label><input type="date" class="form-control" id="as-date" value="${new Date().toISOString().slice(0,10)}"></div>
      <div class="form-group"><label class="form-label">Cost</label><input type="number" class="form-control" id="as-cost" value="0"></div>
      <div class="form-group"><label class="form-label">Salvage Value</label><input type="number" class="form-control" id="as-salvage" value="0"></div>
      <div class="form-group"><label class="form-label">Group</label><select class="form-control" id="as-group"><option value="">-- None --</option>${groups.map(g=>`<option value="${g.id}">${esc(g.name)}</option>`).join('')}</select></div>
      <div class="form-group"><label class="form-label">Method</label><select class="form-control" id="as-method" onchange="$('#as-life').parentElement.style.display=this.value==='WDV'?'none':'';$('#as-rate').parentElement.style.display=this.value==='WDV'?'':'none'"><option value="SLM">Straight Line</option><option value="WDV">Written Down Value</option></select></div>
      <div class="form-group"><label class="form-label">Life (years)</label><input type="number" class="form-control" id="as-life" value="5"></div>
      <div class="form-group"><label class="form-label">WDV Rate %</label><input type="number" class="form-control" id="as-rate" value="20" style="display:none"></div>
    </div><div class="form-actions"><button class="btn solid" onclick="app.saveAsset()">Save Asset</button></div>`;
    $('#modal').style.display = 'flex';
  },
  async saveAsset() {
    try {
      const body = { asset_name: $('#as-name').value, asset_code: $('#as-code').value, purchase_date: $('#as-date').value,
        purchase_value: $('#as-cost').value, salvage_value: $('#as-salvage').value, group_id: $('#as-group').value || null,
        method: $('#as-method').value, useful_life_years: $('#as-life').value, rate: $('#as-rate').value };
      if (!body.asset_name) return toast('Asset name required', 'error');
      const r = await api('POST', '/assets', body);
      toast(`Asset added — annual depreciation ${money(r.annual_depreciation)}`, 'success');
      $('#modal').style.display = 'none'; this.render('assets');
    } catch (e) { toast(e.message, 'error'); }
  },
  async depreciateAsset(id) {
    const r = await this.ask({
      title: 'Post depreciation',
      message: 'Depreciation for the chosen month is posted to the asset register and as a voucher.',
      confirmLabel: 'Post depreciation',
      fields: [{ id: 'period', label: 'Period', type: 'month', value: new Date().toISOString().slice(0, 7), required: true }],
    });
    if (!r) return;
    try { const res = await api('POST', `/assets/${id}/depreciate`, { period: r.period }); toast(`Depreciation ${money(res.amount)} posted${res.voucher ? ' — ' + res.voucher.voucher_number : ''}`, 'success'); this.render('assets'); }
    catch (e) { toast(e.message, 'error'); }
  },
  async delAsset(id) {
    if (!(await this.ask({ title: 'Delete asset', message: 'Delete this asset and its depreciation history? This cannot be undone.', confirmLabel: 'Delete asset', danger: true }))) return;
    try { await api('DELETE', '/assets/' + id); toast('Asset deleted', 'success'); this.render('assets'); } catch (e) { toast(e.message, 'error'); }
  },

  async pagePayroll() {
    const period = new Date().toISOString().slice(0, 7);
    const [runs, employees, compliance] = await Promise.all([
      api('GET', '/payroll?period=' + period),
      api('GET', '/employees'),
      api('GET', '/payroll/compliance/' + period).catch(() => null)
    ]);
    
    const rows = runs.map(r => `<tr><td>${esc(r.employee_name || '—')}</td><td>${esc(r.period)}</td>
      <td class="num">${money(r.gross)}</td><td class="num">${money(r.pf)}</td><td class="num">${money(r.esi)}</td>
      <td class="num">${money(r.tax)}</td><td class="num"><b>${money(r.net)}</b></td>
      <td>${r.posted_voucher_id ? '<span class="badge badge-ok">Posted</span>' : `<button class="btn ghost sm" onclick="app.postPayroll(${r.id})">Post</button>`}
      <button class="btn ghost sm" onclick="app.printPayslip(${r.id})">Slip</button></td></tr>`).join('') || '<tr><td colspan="8" class="empty">No payroll for this period. Run payroll to create payslips.</td></tr>';
    
    const emp = employees.map(e => `<tr><td>${esc(e.name)}</td><td>${esc(e.code || '—')}</td><td>${esc(e.department || '—')}</td><td class="num">${money(e.monthly_salary)}</td><td><button class="btn ghost sm btn-danger-ghost" onclick="app.delEmployee(${e.id})">Del</button></td></tr>`).join('') || '<tr><td colspan="5" class="empty">No employees yet.</td></tr>';
    
    // Compliance summary cards
    let complianceHtml = '';
    if (compliance) {
      complianceHtml = `
        <div class="feature-cards" style="grid-template-columns:repeat(auto-fit,minmax(180px,1fr))">
          <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-card"></use></svg></div><h3>PF Employee</h3><p style="font-family:var(--mono);font-size:18px">${money(compliance.pf.employee)}</p></div>
          <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-currency"></use></svg></div><h3>PF Employer</h3><p style="font-family:var(--mono);font-size:18px">${money(compliance.pf.employer)}</p></div>
          <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-scale"></use></svg></div><h3>PF Total</h3><p style="font-family:var(--mono);font-size:18px">${money(compliance.pf.total)}</p></div>
          <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-card"></use></svg></div><h3>ESI Employee</h3><p style="font-family:var(--mono);font-size:18px">${money(compliance.esi.employee)}</p></div>
          <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-currency"></use></svg></div><h3>ESI Employer</h3><p style="font-family:var(--mono);font-size:18px">${money(compliance.esi.employer)}</p></div>
          <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-scale"></use></svg></div><h3>ESI Total</h3><p style="font-family:var(--mono);font-size:18px">${money(compliance.esi.total)}</p></div>
          <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-wallet"></use></svg></div><h3>PT Total</h3><p style="font-family:var(--mono);font-size:18px">${money(compliance.total_pt)}</p></div>
        </div>
        <div style="display:flex;gap:8px;margin-top:8px">
          <button class="btn btn-primary" onclick="app.viewComplianceDetail('${period}')">View Compliance Detail</button>
          <button class="btn btn-ghost" onclick="app.downloadChallan('${period}')">Download Challan</button>
        </div>`;
    }
    
    $('#pageBody').innerHTML = `
      <div class="card"><div class="card-header"><div class="card-title">Payroll — ${period}</div>
        <div style="display:flex;gap:6px"><button class="btn ghost sm" onclick="app.employeeForm()">+ Employee</button>
        <button class="btn btn-primary btn-sm" onclick="app.runPayroll('${period}')">Run Payroll</button></div></div>
        <div class="card-body">
          ${complianceHtml}
          <div class="table-wrap"><table class="data"><thead><tr><th>Employee</th><th>Period</th><th class="num">Gross</th><th class="num">PF</th><th class="num">ESI</th><th class="num">Tax</th><th class="num">Net</th><th>Actions</th></tr></thead><tbody>${rows}</tbody></table></div>
        </div></div>
      <div class="card" style="margin-top:12px"><div class="card-header"><div class="card-title">Employees (${employees.length})</div></div>
        <div class="card-body"><div class="table-wrap"><table class="data"><thead><tr><th>Name</th><th>Code</th><th>Department</th><th class="num">Salary</th><th>Actions</th></tr></thead><tbody>${emp}</tbody></table></div></div></div>`;
  },
  employeeForm(employee = null) {
    const isEdit = !!employee;
    $('#modalTitle').textContent = isEdit ? 'Edit Employee' : 'Add Employee';
    $('#modalBody').innerHTML = `<div class="form-grid">
      <div class="form-group"><label class="form-label">Name</label><input class="form-control" id="em-name" value="${esc(employee?.name || '')}" ${isEdit ? 'readonly' : ''}></div>
      <div class="form-group"><label class="form-label">Code</label><input class="form-control" id="em-code" value="${esc(employee?.code || '')}"></div>
      <div class="form-group"><label class="form-label">Department</label><input class="form-control" id="em-dept" value="${esc(employee?.department || '')}"></div>
      <div class="form-group"><label class="form-label">Designation</label><input class="form-control" id="em-desig" value="${esc(employee?.designation || '')}"></div>
      <div class="form-group"><label class="form-label">Monthly Salary</label><input type="number" class="form-control" id="em-salary" value="${employee?.monthly_salary || 0}"></div>
      <div class="form-group"><label class="form-label">Tax ID (PAN)</label><input class="form-control" id="em-tax" value="${esc(employee?.tax_id || '')}"></div>
      <hr style="grid-column:1/-1;margin:8px 0">
      <div class="form-group"><label class="form-label">UAN</label><input class="form-control" id="em-uan" value="${esc(employee?.uan || '')}" placeholder="Universal Account Number"></div>
      <div class="form-group"><label class="form-label">PF Number</label><input class="form-control" id="em-pf" value="${esc(employee?.pf_number || '')}"></div>
      <div class="form-group"><label class="form-label">ESI Number</label><input class="form-control" id="em-esi" value="${esc(employee?.esi_number || '')}"></div>
      <div class="form-group"><label class="form-label">PT Number</label><input class="form-control" id="em-pt" value="${esc(employee?.pt_number || '')}"></div>
      <div class="form-group"><label class="form-label">PF Rate %</label><input type="number" class="form-control" id="em-pf-rate" value="${employee?.pf_rate ?? 12}" step="0.01"></div>
      <div class="form-group"><label class="form-label">ESI Rate %</label><input type="number" class="form-control" id="em-esi-rate" value="${employee?.esi_rate ?? 1.75}" step="0.01"></div>
      <div class="form-group"><label class="form-label">PT State</label><input class="form-control" id="em-pt-state" value="${esc(employee?.pt_state || '')}" placeholder="e.g. Karnataka, Maharashtra"></div>
      <div class="form-group"><label class="form-label">Bank Account</label><input class="form-control" id="em-bank" value="${esc(employee?.bank_account || '')}"></div>
    </div><div class="form-actions"><button class="btn solid" onclick="app.saveEmployee(${isEdit ? employee.id : 'null'})">${isEdit ? 'Update' : 'Save'}</button></div>`;
    $('#modal').style.display = 'flex';
  },
  async saveEmployee(id) {
    try { await api(id ? 'PUT' : 'POST', id ? '/employees/' + id : '/employees', { 
      name: $('#em-name').value, code: $('#em-code').value,
      department: $('#em-dept').value, designation: $('#em-desig').value, 
      monthly_salary: $('#em-salary').value, tax_id: $('#em-tax').value,
      uan: $('#em-uan').value, pf_number: $('#em-pf').value, esi_number: $('#em-esi').value,
      pt_number: $('#em-pt').value, pf_rate: $('#em-pf-rate').value, 
      esi_rate: $('#em-esi-rate').value, pt_state: $('#em-pt-state').value,
      bank_account: $('#em-bank').value
    });
      $('#modal').style.display = 'none'; toast(id ? 'Employee updated' : 'Employee added', 'success'); this.render('payroll'); }
    catch (e) { toast(e.message, 'error'); }
  },
  async delEmployee(id) {
    if (!(await this.ask({ title: 'Delete employee', message: 'Delete this employee? Their payslips are kept in the register.', confirmLabel: 'Delete employee', danger: true }))) return;
    try { await api('DELETE', '/employees/' + id); toast('Employee deleted', 'success'); this.render('payroll'); }
    catch (e) { toast(e.message, 'error'); }
  },
  async runPayroll(period) {
    const r = await this.ask({
      title: `Run payroll — ${period}`,
      message: 'Creates a payslip for every employee for this period. Rates default to Indian statutory values; adjust them if your policy differs.',
      confirmLabel: 'Run payroll',
      fields: [
        { id: 'pf', label: 'PF %', type: 'number', value: 12, min: 0, step: '0.01' },
        { id: 'esi', label: 'ESI %', type: 'number', value: 1.75, min: 0, step: '0.01' },
        { id: 'tax', label: 'TDS / Tax %', type: 'number', value: 0, min: 0, step: '0.01' },
        { id: 'allow', label: 'Allowances %', type: 'number', value: 0, min: 0, step: '0.01' },
      ],
    });
    if (!r) return;
    try {
      const res = await api('POST', '/payroll/run', { period, pf_rate: r.pf, esi_rate: r.esi, tax_rate: r.tax, allowance_rate: r.allow });
      toast(`${res.created} payslip(s) created`, 'success');
      this.render('payroll');
    } catch (e) { toast(e.message, 'error'); }
  },
  async postPayroll(id) { try { const r = await api('POST', `/payroll/${id}/post`); toast('Posted ' + r.voucher.voucher_number, 'success'); this.render('payroll'); } catch (e) { toast(e.message, 'error'); } },
  async printPayslip(id) {
    const p = await api('GET', `/payroll/${id}/slip`);
    const w = window.open('', '_blank');
    w.document.write(`<!DOCTYPE html><html><head><title>Payslip ${esc(p.employee_name)}</title><style>
      body{font-family:Arial,sans-serif;padding:36px;color:#111}h1{font-size:20px}table{width:100%;border-collapse:collapse;margin-top:18px}
      td,th{border:1px solid #bbb;padding:8px;text-align:left}.r{text-align:right}.b{font-weight:bold}</style></head><body>
      <h1>${esc(p.company_name || 'NexHigh Accounts')}</h1><h3>Payslip — ${esc(p.period)}</h3>
      <p><b>${esc(p.employee_name)}</b> (${esc(p.employee_code || '—')})</p>
      <table><tr><th>Earnings</th><th class="r">Amount</th></tr>
      <tr><td>Basic</td><td class="r">${money(p.basic)}</td></tr><tr><td>Allowances</td><td class="r">${money(p.allowances)}</td></tr>
      <tr class="b"><td>Gross</td><td class="r">${money(p.gross)}</td></tr></table>
      <table><tr><th>Deductions</th><th class="r">Amount</th></tr>
      <tr><td>PF</td><td class="r">${money(p.pf)}</td></tr><tr><td>ESI</td><td class="r">${money(p.esi)}</td></tr>
      <tr><td>Tax</td><td class="r">${money(p.tax)}</td></tr><tr class="b"><td>Net Pay</td><td class="r">${money(p.net)}</td></tr></table>
      <script>window.onload=()=>window.print()<\/script></body></html>`);
    w.document.close();
  },

  async viewComplianceDetail(period) {
    const d = await api('GET', '/payroll/compliance/' + period);
    if (!d) return toast('No compliance data', 'error');
    
    const ptRows = (d.pt.by_state || []).map(s => 
      `<tr><td>${esc(s.state)}</td><td>${s.count}</td><td class="num">${money(s.total)}</td></tr>`).join('');
    
    const empRows = d.employees.map(e => 
      `<tr><td>${esc(e.name)}</td><td>${esc(e.code || '—')}</td>
        <td class="num">${money(e.gross)}</td><td class="num">${money(e.basic)}</td>
        <td class="num">${money(e.pf)}</td><td class="num">${money(e.esi)}</td>
        <td class="num">${money(e.tax)}</td><td class="num">${money(e.pt || 0)}</td>
        <td class="num"><b>${money(e.net)}</b></td></tr>`).join('');
    
    const html = `
      <div class="card">
        <div class="card-header"><div class="card-title">Compliance Detail — ${period}</div>
          <button class="btn btn-ghost btn-sm" onclick="app.goto('payroll')">Back</button>
        </div>
        <div class="card-body">
          <div class="feature-cards" style="grid-template-columns:repeat(auto-fit,minmax(180px,1fr))">
            <div class="feature-card"><h3>PF Employee</h3><p style="font-family:var(--mono);font-size:18px">${money(d.pf.employee)}</p></div>
            <div class="feature-card"><h3>PF Employer</h3><p style="font-family:var(--mono);font-size:18px">${money(d.pf.employer)}</p></div>
            <div class="feature-card"><h3>PF Total</h3><p style="font-family:var(--mono);font-size:18px">${money(d.pf.total)}</p></div>
            <div class="feature-card"><h3>ESI Employee</h3><p style="font-family:var(--mono);font-size:18px">${money(d.esi.employee)}</p></div>
            <div class="feature-card"><h3>ESI Employer</h3><p style="font-family:var(--mono);font-size:18px">${money(d.esi.employer)}</p></div>
            <div class="feature-card"><h3>ESI Total</h3><p style="font-family:var(--mono);font-size:18px">${money(d.esi.total)}</p></div>
            <div class="feature-card"><h3>PT Total</h3><p style="font-family:var(--mono);font-size:18px">${money(d.total_pt)}</p></div>
          </div>
          
          <h4 style="margin:16px 0 8px">PT by State</h4>
          ${d.pt.by_state.length ? `<div class="table-wrap"><table class="data"><thead><tr><th>State</th><th>Employees</th><th class="num">Total PT</th></tr></thead><tbody>${ptRows}</tbody></table></div>` : '<div class="empty">No PT data</div>'}
          
          <h4 style="margin:16px 0 8px">Employee Breakdown</h4>
          ${d.employees.length ? `<div class="table-wrap"><table class="data"><thead><tr><th>Name</th><th>Code</th><th class="num">Gross</th><th class="num">Basic</th><th class="num">PF</th><th class="num">ESI</th><th class="num">Tax</th><th class="num">PT</th><th class="num">Net</th></tr></thead><tbody>${empRows}</tbody></table></div>` : ''}
          
          <div style="display:flex;gap:8px;margin-top:16px">
            <button class="btn btn-primary" onclick="app.downloadChallan('${period}')">Download Challan</button>
            <button class="btn btn-ghost" onclick="app.exportComplianceCSV('${period}')">Export CSV</button>
          </div>
        </div>
      </div>`;
    $('#pageBody').innerHTML = html;
  },

  async downloadChallan(period) {
    const d = await api('GET', '/payroll/challan/' + period);
    if (!d) return toast('No challan data', 'error');
    
    // Create a formatted challan document
    const w = window.open('', '_blank');
    w.document.write(`<!DOCTYPE html><html><head><title>Statutory Challan ${period}</title><style>
      body{font-family:Arial,sans-serif;padding:36px;color:#111}table{width:100%;border-collapse:collapse;margin:12px 0}
      td,th{border:1px solid #bbb;padding:8px}.r{text-align:right}.b{font-weight:bold}.small{font-size:11px;color:#666}
      .section{margin:24px 0;padding:12px;border:2px solid #333;border-radius:4px}
    </style></head><body>
      <h1>${esc(d.company)}</h1>
      <p class="small">PAN: ${esc(d.company_pan)} | GSTIN: ${esc(d.company_gst)}</p>
      <h2>Statutory Challan — ${esc(period)}</h2>
      
      <div class="section"><h3>PF Challan (ECR)</h3>
        <table><tr><td>Employee Contribution (12%)</td><td class="r">${money(d.pf.employee_contribution)}</td></tr>
        <tr><td>Employer Contribution (12% up to ₹15,000)</td><td class="r">${money(d.pf.employer_contribution)}</td></tr>
        <tr><td>Admin Charges (0.5%)</td><td class="r">${money(d.pf.admin_charges)}</td></tr>
        <tr><td>Inspection Charges (0.01%)</td><td class="r">${money(d.pf.inspection_charges)}</td></tr>
        <tr class="b"><td>Total PF</td><td class="r">${money(d.pf.total + d.pf.admin_charges + d.pf.inspection_charges)}</td></tr></table>
        <p class="small">Due: ${esc(d.due_dates.pf)}</p>
      </div>
      
      <div class="section"><h3>ESI Challan</h3>
        <table><tr><td>Employee Contribution (0.75%)</td><td class="r">${money(d.esi.employee_contribution)}</td></tr>
        <tr><td>Employer Contribution (3.25%)</td><td class="r">${money(d.esi.employer_contribution)}</td></tr>
        <tr class="b"><td>Total ESI</td><td class="r">${money(d.esi.total)}</td></tr></table>
        <p class="small">Due: ${esc(d.due_dates.esi)}</p>
      </div>
      
      <div class="section"><h3>Professional Tax</h3>
        <table><tr><td>Total PT</td><td class="r">${money(d.pt.total)}</td></tr></table>
        <p class="small">Due: ${esc(d.due_dates.pt)}</p>
      </div>
      
      <script>window.onload=()=>window.print()<\/script></body></html>`);
    w.document.close();
  },

  exportComplianceCSV(period) {
    const d = api('GET', '/payroll/compliance/' + period).then(data => {
      let csv = 'Name,Code,Gross,Basic,PF,ESI,Tax,PT,Net\n';
      for (const e of data.employees) {
        csv += `${esc(e.name)},${esc(e.code || '')},${e.gross},${e.basic},${e.pf},${e.esi},${e.tax},${e.pt || 0},${e.net}\n`;
      }
      const blob = new Blob([csv], { type: 'text/csv' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = `Compliance_${period}.csv`;
      a.click();
      toast('Compliance CSV downloaded', 'success');
    });
  },

  async pageLoans() {
    const loans = await api('GET', '/loans');
    const cards = loans.map(l => `<div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-wallet"></use></svg></div><h3>${esc(l.loan_name)}</h3>
      <p style="font-family:var(--mono);font-size:16px">${money(l.emi)} / month</p>
      <p>${money(l.principal)} @ ${l.rate}% for ${l.months} months</p>
      <div style="display:flex;gap:6px;margin-top:8px"><button class="btn ghost sm" onclick="app.loanSchedule(${l.id})">Schedule</button>
      <button class="btn ghost sm" onclick="app.payEMI(${l.id})">Pay EMI</button>
      <button class="btn ghost sm btn-danger-ghost" onclick="app.delLoan(${l.id})">Del</button></div></div>`).join('');
    $('#pageBody').innerHTML = `
      <div class="card"><div class="card-header"><div class="card-title">Loans &amp; EMI Schedules</div>
        <button class="btn btn-primary btn-sm" onclick="app.loanForm()">+ Add Loan</button></div>
        <div class="card-body">${cards ? `<div class="feature-cards">${cards}</div>` : '<div class="empty">No loans yet.</div>'}</div></div>`;
  },
  loanForm() {
    $('#modalTitle').textContent = 'Add Loan';
    $('#modalBody').innerHTML = `<div class="form-grid">
      <div class="form-group"><label class="form-label">Loan Name</label><input class="form-control" id="ln-name" value="Term Loan"></div>
      <div class="form-group"><label class="form-label">Lender</label><input class="form-control" id="ln-lender"></div>
      <div class="form-group"><label class="form-label">Principal</label><input type="number" class="form-control" id="ln-principal" value="100000"></div>
      <div class="form-group"><label class="form-label">Rate % p.a.</label><input type="number" class="form-control" id="ln-rate" value="10"></div>
      <div class="form-group"><label class="form-label">Months</label><input type="number" class="form-control" id="ln-months" value="12"></div>
      <div class="form-group"><label class="form-label">Start Date</label><input type="date" class="form-control" id="ln-date" value="${new Date().toISOString().slice(0,10)}"></div>
    </div><div class="form-actions"><button class="btn solid" onclick="app.saveLoan()">Create Schedule</button></div>`;
    $('#modal').style.display = 'flex';
  },
  async saveLoan() {
    try { const r = await api('POST', '/loans', { loan_name: $('#ln-name').value, lender: $('#ln-lender').value,
      principal: $('#ln-principal').value, rate: $('#ln-rate').value, months: $('#ln-months').value, start_date: $('#ln-date').value });
      $('#modal').style.display = 'none'; toast(`Loan created — EMI ${money(r.emi)}`, 'success'); this.render('loans'); }
    catch (e) { toast(e.message, 'error'); }
  },
  async loanSchedule(id) {
    const d = await api('GET', `/loans/${id}/schedule`);
    const rows = d.schedule.map(s => `<tr><td>${s.installment}</td><td>${fmtDate(s.due_date)}</td>
      <td class="num">${money(s.opening)}</td><td class="num">${money(s.principal_component)}</td>
      <td class="num">${money(s.interest_component)}</td><td class="num">${money(s.emi)}</td>
      <td class="num">${money(s.closing)}</td><td>${s.paid ? '<span class="badge badge-ok">Paid</span>' : '<span class="badge badge-warn">Due</span>'}</td></tr>`).join('');
    $('#modalTitle').textContent = `EMI Schedule — ${esc(d.loan.loan_name)}`;
    $('#modalBody').innerHTML = `<div class="table-wrap"><table class="data"><thead><tr><th>#</th><th>Due</th><th class="num">Opening</th><th class="num">Principal</th><th class="num">Interest</th><th class="num">EMI</th><th class="num">Closing</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    $('#modal').style.display = 'flex';
  },
  async payEMI(id) { try { const r = await api('POST', `/loans/${id}/pay`); toast(`EMI #${r.installment} paid${r.voucher ? ' — ' + r.voucher.voucher_number : ''}`, 'success'); this.render('loans'); } catch (e) { toast(e.message, 'error'); } },
  async delLoan(id) {
    if (!(await this.ask({ title: 'Delete loan', message: 'Delete this loan and its EMI schedule? Posted repayment vouchers are not affected.', confirmLabel: 'Delete loan', danger: true }))) return;
    try { await api('DELETE', '/loans/' + id); toast('Loan deleted', 'success'); this.render('loans'); }
    catch (e) { toast(e.message, 'error'); }
  },

  async pageCheques() {
    const list = await api('GET', '/cheques');
    const rows = list.map(c => `<tr><td>${esc(c.cheque_no)}</td><td>${esc(c.party || '—')}</td>
      <td>${fmtDate(c.cheque_date)}</td><td>${esc(c.direction)}</td><td class="num">${money(c.amount)}</td>
      <td><select class="form-control sm" onchange="app.setChequeStatus(${c.id},this.value)">
        ${['pending','cleared','bounced'].map(s=>`<option value="${s}" ${c.status===s?'selected':''}>${s}</option>`).join('')}</select></td>
      <td><button class="btn ghost sm btn-danger-ghost" onclick="app.delCheque(${c.id})">Del</button></td></tr>`).join('') || '<tr><td colspan="7" class="empty">No cheques registered.</td></tr>';
    $('#pageBody').innerHTML = `
      <div class="card"><div class="card-header"><div class="card-title">Cheque / PDC Register</div>
        <button class="btn btn-primary btn-sm" onclick="app.chequeForm()">+ Add Cheque</button></div>
        <div class="card-body"><div class="table-wrap"><table class="data"><thead><tr><th>Cheque No.</th><th>Party</th><th>Date</th><th>Direction</th><th class="num">Amount</th><th>Status</th><th>Actions</th></tr></thead><tbody>${rows}</tbody></table></div></div></div>`;
  },
  chequeForm() {
    $('#modalTitle').textContent = 'Register Cheque';
    $('#modalBody').innerHTML = `<div class="form-grid">
      <div class="form-group"><label class="form-label">Cheque No.</label><input class="form-control" id="cq-no"></div>
      <div class="form-group"><label class="form-label">Party</label><input class="form-control" id="cq-party"></div>
      <div class="form-group"><label class="form-label">Cheque Date</label><input type="date" class="form-control" id="cq-date" value="${new Date().toISOString().slice(0,10)}"></div>
      <div class="form-group"><label class="form-label">Amount</label><input type="number" class="form-control" id="cq-amount" value="0"></div>
      <div class="form-group"><label class="form-label">Direction</label><select class="form-control" id="cq-dir"><option value="issued">Issued</option><option value="received">Received</option></select></div>
    </div><div class="form-actions"><button class="btn solid" onclick="app.saveCheque()">Save</button></div>`;
    $('#modal').style.display = 'flex';
  },
  async saveCheque() {
    try { await api('POST', '/cheques', { cheque_no: $('#cq-no').value, party: $('#cq-party').value,
      cheque_date: $('#cq-date').value, amount: $('#cq-amount').value, direction: $('#cq-dir').value });
      $('#modal').style.display = 'none'; toast('Cheque registered', 'success'); this.render('cheques'); }
    catch (e) { toast(e.message, 'error'); }
  },
  async setChequeStatus(id, status) { try { await api('PUT', '/cheques/' + id, { status }); toast('Status updated', 'success'); } catch (e) { toast(e.message, 'error'); } },
  async delCheque(id) {
    if (!(await this.ask({ title: 'Delete cheque', message: 'Delete this cheque from the register? This cannot be undone.', confirmLabel: 'Delete cheque', danger: true }))) return;
    try { await api('DELETE', '/cheques/' + id); toast('Cheque deleted', 'success'); this.render('cheques'); }
    catch (e) { toast(e.message, 'error'); }
  },

  async pagePartyStatement() {
    const ledgers = state.ledgers.length ? state.ledgers : await api('GET', `/companies/${state.companyId}/ledgers`);
    const to = new Date().toISOString().slice(0, 10), from = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
    const opts = ledgers.map(l => `<option value="${l.id}">${esc(l.name)}</option>`).join('');
    $('#pageBody').innerHTML = `<div class="card"><div class="card-header"><div class="card-title">Party Statement of Account</div></div>
      <div class="card-body"><div class="form-grid">
        <div class="form-group"><label class="form-label">Ledger</label><select class="form-control" id="ps-ledger">${opts}</select></div>
        <div class="form-group"><label class="form-label">From</label><input type="date" class="form-control" id="ps-from" value="${from}"></div>
        <div class="form-group"><label class="form-label">To</label><input type="date" class="form-control" id="ps-to" value="${to}"></div>
      </div><div class="form-actions"><button class="btn solid" onclick="app.showPartyStatement()">Generate Statement</button>
      <button class="btn ghost" onclick="app.printPartyStatement()"><svg class="icon" aria-hidden="true"><use href="#i-printer"></use></svg> Print</button></div>
      <div id="ps-result" style="margin-top:14px"></div></div></div>`;
    state.statementLedgers = ledgers;
    if (state.partyLedgerToSelect) {
      $('#ps-ledger').value = String(state.partyLedgerToSelect);
      state.partyLedgerToSelect = null;
      await this.showPartyStatement();
    }
  },
  openPartyStatement(id) {
    state.partyLedgerToSelect = id;
    this.goto('party-statement');
  },
  async showPartyStatement() {
    try {
      const d = await api('GET', '/reports/party-statement', null, { query: { ledger_id: $('#ps-ledger').value, from: $('#ps-from').value, to: $('#ps-to').value } });
      state.statementData = d;
      const rows = d.rows.map(r => `<tr><td>${fmtDate(r.date)}</td><td>${esc(r.voucher_number)}</td><td>${esc(r.voucher_type)}</td>
        <td>${esc(r.particulars || '')}</td><td class="num">${money(r.debit_amount)}</td><td class="num">${money(r.credit_amount)}</td>
        <td class="num">${money(r.balance)}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">No transactions in this period.</td></tr>';
      $('#ps-result').innerHTML = `<div class="table-wrap"><table class="data"><thead><tr><th>Date</th><th>Voucher</th><th>Type</th><th>Particulars</th><th class="num">Debit</th><th class="num">Credit</th><th class="num">Balance</th></tr></thead><tbody>
        <tr class="tfoot-row"><td colspan="6"><b>Opening</b></td><td class="num">${money(d.opening)}</td></tr>${rows}
        <tr class="tfoot-row"><td colspan="6"><b>Closing</b></td><td class="num">${money(d.closing)}</td></tr></tbody></table></div>`;
    } catch (e) { toast(e.message, 'error'); }
  },
  printPartyStatement() {
    const d = state.statementData; if (!d) return toast('Generate a statement first', 'error');
    const w = window.open('', '_blank');
    const rows = d.rows.map(r => `<tr><td>${fmtDate(r.date)}</td><td>${esc(r.voucher_number)}</td><td>${esc(r.particulars||'')}</td><td class="r">${money(r.debit_amount)}</td><td class="r">${money(r.credit_amount)}</td><td class="r">${money(r.balance)}</td></tr>`).join('');
    w.document.write(`<!DOCTYPE html><html><head><title>Statement — ${esc(d.ledger.name)}</title><style>
      body{font-family:Arial,sans-serif;padding:36px;color:#111}h1{font-size:20px}table{width:100%;border-collapse:collapse;margin-top:16px;font-size:11px}
      td,th{border:1px solid #bbb;padding:6px}.r{text-align:right}</style></head><body>
      <h1>Statement of Account — ${esc(d.ledger.name)}</h1><p>${fmtDate(d.from)} to ${fmtDate(d.to)} · Opening ${money(d.opening)} · Closing ${money(d.closing)}</p>
      <table><thead><tr><th>Date</th><th>Voucher</th><th>Particulars</th><th class="r">Debit</th><th class="r">Credit</th><th class="r">Balance</th></tr></thead><tbody>${rows}</tbody></table>
      <script>window.onload=()=>window.print()<\/script></body></html>`);
    w.document.close();
  },

  pageVoucherImport() {
    $('#pageBody').innerHTML = `<div class="card"><div class="card-header"><div class="card-title">Import Vouchers from CSV</div></div>
      <div class="card-body"><p class="hint">Format: <code>date,voucher_type,ledger_name,debit,credit,narration</code>. Rows sharing the same date, type and narration form one voucher. Vouchers must balance.</p>
      <textarea class="form-control" id="vi-csv" rows="12" placeholder="2026-11-01,Journal,Cash,1000,0,Opening\n2026-11-01,Journal,Capital,0,1000,Opening"></textarea>
      <div class="form-actions"><button class="btn solid" onclick="app.importVouchers()">Import Vouchers</button></div>
      <div id="vi-result" style="margin-top:12px"></div></div></div>`;
  },
  async importVouchers() {
    try { const r = await api('POST', '/vouchers/import', { csv: $('#vi-csv').value });
      $('#vi-result').innerHTML = `<div class="preset"><div class="pp-item"><span class="pp-label">Imported</span><span class="pp-value">${r.imported}</span></div>
        <div class="pp-item"><span class="pp-label">Skipped / errors</span><span class="pp-value">${r.errors.length}</span></div>
        ${r.errors.slice(0, 8).map(e => `<div class="pp-item"><span class="pp-label" style="color:var(--rose)">${esc(e)}</span></div>`).join('')}</div>`;
      toast(`${r.imported} voucher(s) imported`, 'success');
    } catch (e) { toast(e.message, 'error'); }
  },

  async pageStockTransfer() {
    const [godowns, items, transfers] = await Promise.all([
      api('GET', `/companies/${state.companyId}/godowns`),
      api('GET', `/companies/${state.companyId}/stock-items`),
      api('GET', '/stock/transfers'),
    ]);
    const opts = a => a.map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join('');
    const rows = transfers.map(t => `<tr><td>${esc(t.journal_number)}</td><td>${fmtDate(t.date)}</td>
      <td>${(t.lines || []).length} movement(s)</td><td>${esc(t.narration || '—')}</td>
      <td>${t.is_cancelled ? '<span class="badge badge-off">Cancelled</span>' : '<span class="badge badge-ok">Active</span>'}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">No transfers recorded.</td></tr>';
    $('#pageBody').innerHTML = `
      <div class="card"><div class="card-header"><div class="card-title">Inter-Godown Stock Transfer</div></div>
        <div class="card-body"><div class="form-grid">
          <div class="form-group"><label class="form-label">From Godown</label><select class="form-control" id="st-from">${opts(godowns)}</select></div>
          <div class="form-group"><label class="form-label">To Godown</label><select class="form-control" id="st-to">${opts(godowns)}</select></div>
          <div class="form-group"><label class="form-label">Date</label><input type="date" class="form-control" id="st-date" value="${new Date().toISOString().slice(0,10)}"></div>
          <div class="form-group"><label class="form-label">Item</label><select class="form-control" id="st-item">${opts(items)}</select></div>
          <div class="form-group"><label class="form-label">Quantity</label><input type="number" class="form-control" id="st-qty" value="1"></div>
          <div class="form-group"><label class="form-label">Rate</label><input type="number" class="form-control" id="st-rate" value="0"></div>
          <div class="form-group full"><label class="form-label">Narration</label><input class="form-control" id="st-note"></div>
        </div><div class="form-actions"><button class="btn solid" onclick="app.saveStockTransfer()">Transfer Stock</button></div></div></div>
      <div class="card" style="margin-top:12px"><div class="card-header"><div class="card-title">Transfer Register</div></div>
        <div class="card-body"><div class="table-wrap"><table class="data"><thead><tr><th>Reference</th><th>Date</th><th>Lines</th><th>Narration</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></div></div></div>`;
  },
  async saveStockTransfer() {
    try {
      const r = await api('POST', '/stock/transfers', { from_godown: $('#st-from').value, to_godown: $('#st-to').value,
        date: $('#st-date').value, narration: $('#st-note').value,
        items: [{ stock_item_id: $('#st-item').value, qty: $('#st-qty').value, rate: $('#st-rate').value }] });
      toast(`Transfer ${r.journal_number} recorded (${r.lines} movements)`, 'success');
      this.render('stock-transfer');
    } catch (e) { toast(e.message, 'error'); }
  },

  async pageFiscal() {
    const d = await api('GET', '/fiscal/preview');
    const rows = (d.ledgers || []).filter(l => Math.abs(l.closing) > 0.005)
      .map(l => `<tr><td>${esc(l.name)}</td><td class="num">${money(l.closing)}</td><td>${l.closing < 0 ? 'Cr' : 'Dr'}</td></tr>`).join('') || '<tr><td colspan="3" class="empty">No opening balances to carry forward.</td></tr>';
    $('#pageBody').innerHTML = `
      <div class="feature-cards">
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-calendar"></use></svg></div><h3>Current Books</h3><p>${esc(d.company.name)}</p><p class="hint">From ${fmtDate(d.company.books_beginning_from)}</p></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-refresh"></use></svg></div><h3>Next Year</h3><p style="font-family:var(--mono)">${fmtDate(d.next_start)} → ${fmtDate(d.next_end)}</p></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-chart"></use></svg></div><h3>Ledgers to Carry</h3><p style="font-family:var(--mono);font-size:18px">${d.ledgers.filter(l => Math.abs(l.closing) > 0.005).length}</p></div>
      </div>
      <div class="card" style="margin-top:12px"><div class="card-header"><div class="card-title">Carry Forward to a New Company</div></div>
        <div class="card-body"><p class="hint">Creates a fresh company for the next financial year with groups, ledgers, opening balances, stock, units, godowns and voucher types copied over. No vouchers are copied — the new year starts clean.</p>
          <div class="form-grid"><div class="form-group"><label class="form-label">New Company Name</label><input class="form-control" id="fis-name" value="${esc(d.suggested_name)}"></div></div>
          <div class="form-actions"><button class="btn solid" onclick="app.carryForward()">Create Next Year Books</button></div></div></div>
      <div class="card" style="margin-top:12px"><div class="card-header"><div class="card-title">Balances Being Carried Forward</div></div>
        <div class="card-body"><div class="table-wrap"><table class="data"><thead><tr><th>Ledger</th><th class="num">Closing</th><th>Side</th></tr></thead><tbody>${rows}</tbody></table></div></div></div>`;
  },
  async carryForward() {
    const name = $('#fis-name').value.trim();
    if (!name) return toast('Enter a company name', 'error');
    if (!(await this.ask({
      title: 'Create next year books',
      message: `Create "${name}" as a new company with carried-forward opening balances? The current company is left untouched.`,
      confirmLabel: 'Create company',
    }))) return;
    try {
      const r = await api('POST', '/fiscal/carry-forward', { name });
      toast(`Next year books created: ${r.name}`, 'success');
      await this.loadCompanies();
      this.selectCompany(r.id);
    } catch (e) { toast(e.message, 'error'); }
  },

  closeModal() { const m = $('#modal'); if (m) m.style.display = 'none'; },

  /**
   * Shared modal dialog for confirmations and small data-entry prompts.
   * Resolves with an object of field values on confirm, or null on cancel.
   * Replaces window.confirm()/prompt(), which are unstyled, blocking, and
   * give no context about the record being changed.
   *
   * ask({ title, message, confirmLabel, cancelLabel, danger, icon, fields })
   * field: { id, label, type, value, placeholder, help, options, required, rows }
   */
  ask(opts = {}) {
    const o = { title: 'Confirm', message: '', confirmLabel: 'Confirm', cancelLabel: 'Cancel', danger: false, icon: '', fields: [], ...opts };
    const overlay = $('#askModal');
    const head = $('#askHead');
    const msg = $('#askMessage');
    const fieldsBox = $('#askFields');
    const err = $('#askError');
    const okBtn = $('#askConfirm');
    const cancelBtn = $('#askCancel');
    const bg = $('#askBg');

    $('#askTitle').innerHTML = (o.icon ? `<svg class="icon" aria-hidden="true"><use href="#${o.icon}"></use></svg>` : '') + esc(o.title);
    head.classList.toggle('dialog-head-danger', !!o.danger);
    msg.textContent = o.message || '';
    msg.style.display = o.message ? '' : 'none';
    msg.classList.toggle('lead-danger', !!o.danger);
    err.style.display = 'none'; err.textContent = '';
    okBtn.textContent = o.confirmLabel;
    okBtn.className = 'btn ' + (o.danger ? 'danger' : 'solid');
    cancelBtn.textContent = o.cancelLabel;

    fieldsBox.innerHTML = o.fields.map((f, i) => {
      const id = `askf-${i}`;
      const attrs = `id="${id}" data-field="${i}" class="input"${f.placeholder ? ` placeholder="${esc(f.placeholder)}"` : ''}`;
      let control;
      if (f.type === 'select') {
        control = `<select ${attrs}>${(f.options || []).map(op => `<option value="${esc(op.value)}"${String(op.value) === String(f.value ?? '') ? ' selected' : ''}>${esc(op.label)}</option>`).join('')}</select>`;
      } else if (f.type === 'textarea') {
        control = `<textarea ${attrs} rows="${f.rows || 4}">${esc(f.value ?? '')}</textarea>`;
      } else {
        control = `<input ${attrs} type="${f.type || 'text'}" value="${esc(f.value ?? '')}"${f.min != null ? ` min="${f.min}"` : ''}${f.step ? ` step="${f.step}"` : ''}>`;
      }
      return `<div class="field"><label for="${id}">${esc(f.label)}</label>${control}${f.help ? `<small class="hint">${esc(f.help)}</small>` : ''}</div>`;
    }).join('');

    const prevFocus = document.activeElement;
    overlay.style.display = 'flex';

    return new Promise((resolve) => {
      let done = false;
      const finish = (result) => {
        if (done) return;
        done = true;
        overlay.style.display = 'none';
        document.removeEventListener('keydown', onKey, true);
        okBtn.onclick = null;
        cancelBtn.onclick = null;
        bg.onclick = null;
        if (prevFocus && prevFocus.focus) { try { prevFocus.focus(); } catch (_) {} }
        resolve(result);
      };
      const submit = () => {
        const values = {};
        const inputs = Array.from(fieldsBox.querySelectorAll('[data-field]'));
        for (let i = 0; i < inputs.length; i++) {
          const input = inputs[i];
          const spec = o.fields[i];
          const raw = input.value;
          if (spec.required && !String(raw).trim()) {
            err.textContent = `${spec.label} is required.`;
            err.style.display = 'block';
            input.focus();
            return;
          }
          values[spec.id] = spec.type === 'number' && raw !== '' ? Number(raw) : raw;
        }
        finish(values);
      };
      const onKey = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(null); return; }
        if (e.key === 'Enter' && !e.shiftKey && e.target.matches && e.target.matches('input, select')) {
          e.preventDefault(); e.stopPropagation(); submit(); return;
        }
        if (e.key !== 'Tab') return;
        // Keep focus inside the dialog.
        const focusables = Array.from(overlay.querySelectorAll('button, input, select, textarea')).filter(x => !x.disabled);
        if (!focusables.length) return;
        const first = focusables[0], last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      };
      document.addEventListener('keydown', onKey, true);
      okBtn.onclick = submit;
      cancelBtn.onclick = () => finish(null);
      bg.onclick = () => finish(null);
      const firstField = fieldsBox.querySelector('input, select, textarea');
      setTimeout(() => {
        if (firstField) { firstField.focus(); if (firstField.tagName === 'INPUT' && firstField.type === 'text') firstField.select(); }
        else if (o.danger) cancelBtn.focus();
        else okBtn.focus();
      }, 0);
    });
  },

  // Convenience wrapper for destructive confirmations.
  confirmAction(message, opts = {}) {
    return this.ask({ title: 'Confirm', message, confirmLabel: 'Confirm', danger: true, ...opts });
  },

  showHint(text) { toast(text || 'Country-specific task', 'info'); },

  async pagePersonalized() {
    if (!state.personalization) await this.loadPersonalization();
    const p = state.personalization || {};
    const [checklist, anomalies] = await Promise.all([
      api('GET', '/reports/close-checklist'),
      api('GET', '/reports/anomalies').catch(() => ({ anomalies: [] })),
    ]);
    const checks = checklist.items.map(i => `
      <div style="display:flex;align-items:flex-start;gap:9px;padding:7px 0;border-bottom:1px solid var(--line)">
        <span style="font-size:15px;color:${i.done ? 'var(--green)' : 'var(--muted)'}">${i.done ? '<svg class="icon" aria-hidden="true"><use href="#i-check"></use></svg>' : '<svg class="icon" aria-hidden="true"><use href="#i-square"></use></svg>'}</span>
        <div style="flex:1"><div style="font-weight:600;font-size:12px">${esc(i.label)}</div>
          <div style="font-size:10.5px;color:var(--muted)">${esc(i.detail || '')}</div></div>
        ${i.done ? '' : `<button class="btn ghost sm" onclick="app.showHint('${escJs(i.hint || '')}')">?</button>`}
      </div>`).join('');
    const flags = anomalies.anomalies.map(a => `
      <div class="notif-item ${a.severity === 'high' ? 'unread' : ''}">
        <div class="nt">${a.severity === 'high' ? '<svg class="icon" aria-hidden="true"><use href="#i-flag"></use></svg>' : '<svg class="icon" aria-hidden="true"><use href="#i-alert"></use></svg>'} ${esc(a.message)}</div>
      </div>`).join('') || '<div class="empty">No anomalies found in the last 90 days. Clean books!</div>';
    const holidays = (p.holidays || []).map(h => `<div style="display:flex;justify-content:space-between;font-size:11.5px;padding:5px 0"><span>${esc(h.name)}</span><b>${fmtDate(h.date)}</b></div>`).join('');
    const filings = (p.filings || []).map(f => `<div style="display:flex;justify-content:space-between;font-size:11.5px;padding:5px 0;border-bottom:1px solid var(--line)"><span>${esc(f.name)}</span><span style="color:var(--muted)">${esc(f.due)}</span></div>`).join('');
    $('#pageBody').innerHTML = `
      <div class="welcome-banner"><div class="welcome-icon"><svg class="icon" aria-hidden="true"><use href="#i-globe"></use></svg></div><div class="welcome-text">
        <span class="welcome-title">${esc(p.greeting || 'Welcome')}! ${esc(p.name || '')}</span>
        <span class="welcome-sub">${esc(p.currency || '')} · ${esc(p.accounting || '')} · ${esc(p.regulator || '')} · ${p.retentionYears || '—'}-year retention</span>
      </div></div>
      <div class="feature-cards">
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-calendar"></use></svg></div><h3>Upcoming Holidays</h3>${holidays || '<div class="empty">None</div>'}</div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-receipt"></use></svg></div><h3>Statutory Filings</h3>${filings || '<div class="empty">None</div>'}</div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-calendar"></use></svg></div><h3>Date &amp; Number Format</h3>
          <p style="font-family:var(--mono)">${esc(p.dateFormat || 'YYYY-MM-DD')}</p>
          <p style="font-family:var(--mono)">${esc(p.currencyCode || '')} · ${esc(p.locale || '')}</p>
          <p class="hint">Numbers and dates across the app follow your country.</p></div>
      </div>
      <div class="card" style="margin-top:12px"><div class="card-header"><div class="card-title">Month-End Close — ${checklist.done}/${checklist.items.length} done</div></div>
        <div class="card-body">${checks}</div></div>
      <div class="card" style="margin-top:12px"><div class="card-header"><div class="card-title">Smart Anomalies</div>
        <div style="font-size:11px;color:var(--muted)">${anomalies.checked || 0} vouchers scanned</div></div>
        <div class="card-body">${flags}</div></div>
      <div class="card" style="margin-top:12px"><div class="card-body" style="font-size:12px;color:var(--muted)">${esc(p.notes || '')}</div></div>`;
  },

  // ---------- Ratio Analysis ----------
  async pageRatios() {
    const asOf = new Date().toISOString().slice(0, 10);
    const d = await api('GET', '/reports/ratios', null, { query: { company_id: state.companyId, as_of: asOf } });
    
    const ratioCards = (section, data) => `
      <div class="card" style="margin-top:12px">
        <div class="card-header"><div class="card-title">${section}</div></div>
        <div class="card-body"><div class="table-wrap"><table class="data">
          <thead><tr><th>Ratio</th><th class="num">Value</th></tr></thead>
          <tbody>${Object.entries(data).map(([k, v]) => `<tr><td>${k.replace(/_/g, ' ')}</td><td class="num">${typeof v === 'number' ? money(v) : v}</td></tr>`).join('')}</tbody>
        </table></div></div>
      </div>`;
    
    $('#pageBody').innerHTML = `
      <div class="card"><div class="card-header"><div class="card-title">Financial Ratio Analysis</div>
        <div style="font-size:12px;color:var(--muted)">As on ${fmtDate(asOf)}</div></div>
        <div class="card-body">
          ${ratioCards('Liquidity Ratios', d.liquidity)}
          ${ratioCards('Leverage Ratios', d.leverage)}
          ${ratioCards('Profitability Ratios', d.profitability)}
          ${ratioCards('Efficiency Ratios', d.efficiency)}
          <div class="card" style="margin-top:12px"><div class="card-header"><div class="card-title">Working Capital</div></div>
            <div class="card-body"><div class="table-wrap"><table class="data">
              <thead><tr><th>Metric</th><th class="num">Amount</th></tr></thead>
              <tbody>
                <tr><td>Current Assets</td><td class="num">${money(d.working_capital.current_assets)}</td></tr>
                <tr><td>Current Liabilities</td><td class="num">${money(d.working_capital.current_liabilities)}</td></tr>
                <tr><td><b>Net Working Capital</b></td><td class="num"><b>${money(d.working_capital.net_wc)}</b></td></tr>
              </tbody>
            </table></div></div>
          </div>
        </div>
      </div>`;
  },

  // ---------- Ageing Analysis ----------
  async pageAgeing() {
    const asOf = state.ageingAsOf || new Date().toISOString().slice(0, 10);
    const d = await api('GET', '/reports/ageing', null, { query: { company_id: state.companyId, as_of: asOf } });
    const buckets = ['0-30', '31-60', '61-90', '91-180', '180+'];
    const ageingRows = list => list.map(r =>
      `<tr><td>${esc(r.name)}</td>${buckets.map(b => `<td class="num">${money(r.buckets[b])}</td>`).join('')}
        <td class="num">${r.advance ? money(r.advance) : '—'}</td>
        <td class="num"><b>${money(r.balance)}</b></td></tr>`).join('');

    $('#pageBody').innerHTML = `
      <div class="feature-cards">
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-card"></use></svg></div><h3>Total Receivables</h3><p style="font-family:var(--mono);font-size:18px">${money(d.summary.total_receivables)}</p></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-currency"></use></svg></div><h3>Total Payables</h3><p style="font-family:var(--mono);font-size:18px">${money(d.summary.total_payables)}</p></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-scale"></use></svg></div><h3>Net Position</h3><p style="font-family:var(--mono);font-size:18px;color:${d.summary.net_position >= 0 ? 'var(--cr)' : 'var(--rose)'}">${money(d.summary.net_position)}</p></div>
      </div>
      <div class="card" style="margin-top:12px"><div class="card-header"><div class="card-title">Ageing date</div>
        <div style="display:flex;gap:8px;align-items:center"><input type="date" class="form-control sm" id="ageing-date" value="${asOf}" onchange="app.setAgeingDate(this.value)" style="width:170px"><button class="btn ghost sm" onclick="app.setAgeingDate(document.getElementById('ageing-date').value)">Refresh</button></div></div>
        <div class="card-body"><span class="muted">Open bills are aged from their voucher date. Payments are applied to the oldest bills first; unapplied payments appear as advances.</span></div></div>

      <div class="card" style="margin-top:12px"><div class="card-header"><div class="card-title">Receivables Ageing (Sundry Debtors)</div>
        <div style="font-size:12px;color:var(--muted)">As on ${fmtDate(asOf)}</div></div>
        <div class="card-body">${d.receivables.length ? `<div class="table-wrap"><table class="data">
          <thead><tr><th>Customer</th>${buckets.map(b => `<th class="num">${b}</th>`).join('')}<th class="num">Advance</th><th class="num">Total</th></tr></thead>
          <tbody>${ageingRows(d.receivables)}</tbody>
        </table></div>` : '<div class="empty">No outstanding receivables.</div>'}</div></div>

      <div class="card" style="margin-top:12px"><div class="card-header"><div class="card-title">Payables Ageing (Sundry Creditors)</div>
        <div style="font-size:12px;color:var(--muted)">As on ${fmtDate(asOf)}</div></div>
        <div class="card-body">${d.payables.length ? `<div class="table-wrap"><table class="data">
          <thead><tr><th>Supplier</th>${buckets.map(b => `<th class="num">${b}</th>`).join('')}<th class="num">Advance</th><th class="num">Total</th></tr></thead>
          <tbody>${ageingRows(d.payables)}</tbody>
        </table></div>` : '<div class="empty">No outstanding payables.</div>'}</div></div>`;
  },
  setAgeingDate(value) {
    state.ageingAsOf = value || new Date().toISOString().slice(0, 10);
    this.render('ageing');
  },

  async pageCompare() {
    const from = this.rangeFrom(), to = this.rangeTo();
    const msDay = 86400000;
    const start = Date.parse(`${from}T00:00:00Z`), end = Date.parse(`${to}T00:00:00Z`);
    const days = Number.isFinite(start) && Number.isFinite(end) ? Math.max(1, Math.round((end - start) / msDay) + 1) : 30;
    const prevTo = new Date(start - msDay).toISOString().slice(0, 10);
    const prevFrom = new Date(start - days * msDay).toISOString().slice(0, 10);
    const d = await api('GET', '/reports/compare', null, { query: {
      company_id: state.companyId, from, to, prev_from: prevFrom, prev_to: prevTo,
    } });
    const changeText = (v) => v === null || v === undefined ? '—' : `${v > 0 ? '+' : ''}${v}%`;
    const changeClass = (v) => v === null || v === undefined ? 'badge-off' : v >= 0 ? 'badge-ok' : 'badge-danger';
    const row = (label, key) => `<tr>
      <td>${esc(label)}</td><td class="num">${money(d.previous[key])}</td>
      <td class="num">${money(d.current[key])}</td>
      <td class="num"><span class="badge ${changeClass(d.change[key])}">${changeText(d.change[key])}</span></td>
    </tr>`;
    $('#pageBody').innerHTML = `
      <div class="card">
        <div class="card-header"><div class="card-title">Compare Periods</div>
          <div style="font-size:12px;color:var(--muted)">${fmtDate(prevFrom)} – ${fmtDate(prevTo)} vs ${fmtDate(from)} – ${fmtDate(to)}</div>
        </div>
        <div class="card-body">
          <div class="table-wrap"><table class="data">
            <thead><tr><th>Metric</th><th class="num">Previous period</th><th class="num">Current period</th><th class="num">Change</th></tr></thead>
            <tbody>${row('Income', 'income')}${row('Expense', 'expense')}${row('Net Profit', 'profit')}</tbody>
          </table></div>
        </div>
      </div>`;
  },

  async pageCashFlow() {
    const from = this.rangeFrom(), to = this.rangeTo();
    const d = await api('GET', '/reports/cash-flow', null, { query: { company_id: state.companyId, from, to } });
    const sec = (title, key) => `
      <div class="card" style="margin-top:12px">
        <div class="card-header"><div class="card-title">${title}</div>
          <div style="font-family:var(--mono);font-weight:700;color:${d.totals[key] >= 0 ? 'var(--cr)' : 'var(--rose)'}">${money(d.totals[key])}</div></div>
        <div class="card-body">${d.sections[key].length ? `
          <div class="table-wrap"><table class="data"><thead><tr><th>Ledger</th><th>Group</th><th class="num">Cash Flow</th></tr></thead><tbody>
            ${d.sections[key].map(x => `<tr><td>${esc(x.ledger)}</td><td>${esc(x.group)}</td><td class="num ${x.flow >= 0 ? 'pos' : 'neg'}">${money(x.flow)}</td></tr>`).join('')}
          </tbody></table></div>` : '<div class="empty">No movements in this section.</div>'}</div>
      </div>`;
    $('#pageBody').innerHTML = `
      <div class="feature-cards">
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-wallet"></use></svg></div><h3>Opening Cash</h3><p style="font-family:var(--mono);font-size:18px">${money(d.opening)}</p></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-trend"></use></svg></div><h3>Net Cash Flow</h3><p style="font-family:var(--mono);font-size:18px;color:${d.totals.net >= 0 ? 'var(--cr)' : 'var(--rose)'}">${money(d.totals.net)}</p></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-bank"></use></svg></div><h3>Closing Cash</h3><p style="font-family:var(--mono);font-size:18px">${money(d.closing)}</p></div>
      </div>
      ${sec('Operating Activities', 'operating')}
      ${sec('Investing Activities', 'investing')}
      ${sec('Financing Activities', 'financing')}
      <div class="card" style="margin-top:12px"><div class="card-body" style="display:flex;justify-content:space-between;font-weight:700">
        <span>Net change in cash</span><span style="font-family:var(--mono)">${money(d.totals.net)}</span></div></div>`;
  },

  async pageTaxSummary() {
    const from = this.rangeFrom(), to = this.rangeTo();
    const d = await api('GET', '/reports/tax-summary', null, { query: { company_id: state.companyId, from, to } });
    const rows = d.rows.map(r => `<tr><td><b>${esc(r.name)}</b></td><td>${esc(r.group_name)}</td>
      <td class="num">${money(r.output_tax)}</td><td class="num">${money(r.input_tax)}</td>
      <td class="num"><b>${money(r.net)}</b></td></tr>`).join('');
    $('#pageBody').innerHTML = `
      <div class="feature-cards">
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-clipboard"></use></svg></div><h3>Output Tax</h3><p style="font-family:var(--mono);font-size:18px">${money(d.total_output)}</p><p>Collected on sales</p></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-note"></use></svg></div><h3>Input Tax</h3><p style="font-family:var(--mono);font-size:18px">${money(d.total_input)}</p><p>Paid on purchases</p></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-scale"></use></svg></div><h3>Net Payable</h3><p style="font-family:var(--mono);font-size:18px;color:${d.net_payable >= 0 ? 'var(--rose)' : 'var(--cr)'}">${money(d.net_payable)}</p></div>
      </div>
      <div class="card" style="margin-top:12px"><div class="card-header"><div class="card-title">Tax Ledgers</div>
        <div style="font-size:12px;color:var(--muted)">${fmtDate(from)} — ${fmtDate(to)}</div></div>
        <div class="card-body">${rows ? `<div class="table-wrap"><table class="data"><thead><tr><th>Ledger</th><th>Group</th><th class="num">Output</th><th class="num">Input</th><th class="num">Net</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<div class="empty">No tax ledgers with activity in this period.</div>'}</div>
      </div>`;
  },

  // ---------- GSTR-1: Outward Supplies ----------
  async pageGSTR1() {
    const from = this.rangeFrom(), to = this.rangeTo();
    const d = await api('GET', '/reports/gstr1', null, { query: { company_id: state.companyId, from, to } });
    
    const b2bRows = d.b2b.map(p => {
      const invoices = p.invoices.map(inv => 
        `<tr><td>${esc(inv.invoice_no)}</td><td>${fmtDate(inv.date)}</td>
          <td class="num">${money(inv.taxable_value)}</td><td class="num">${money(inv.tax_amount)}</td></tr>`).join('');
      return `<tr><td colspan="4"><b>${esc(p.party_name)}</b> <span class="badge badge-info">${esc(p.gstin)}</span></td></tr>${invoices}`;
    }).join('');
    
    const hsnRows = d.hsn_summary.map(h => 
      `<tr><td>${esc(h.ledger)}</td><td class="num">${money(h.taxable_value)}</td><td class="num">${money(h.tax_amount)}</td></tr>`).join('');
    
    $('#pageBody').innerHTML = `
      <div class="card" style="margin-bottom:12px">
        <div class="card-header">
          <div class="card-title">GSTR-1 — Outward Supplies</div>
          <div style="display:flex;gap:12px;align-items:center">
            <span class="badge badge-ok">${esc(d.gstin || 'No GSTIN')}</span>
            <span style="font-size:12px;color:var(--muted)">${fmtDate(from)} — ${fmtDate(to)}</span>
          </div>
        </div>
        <div class="card-body">
          <h4 style="margin-bottom:8px">B2B Invoices (Registered Customers)</h4>
          ${d.b2b.length ? `<div class="table-wrap"><table class="data"><thead><tr><th>Invoice No.</th><th>Date</th><th class="num">Taxable Value</th><th class="num">Tax Amount</th></tr></thead><tbody>${b2bRows}</tbody></table></div>` : '<div class="empty">No B2B invoices in this period.</div>'}
          
          <h4 style="margin:16px 0 8px">B2C Invoices (Unregistered Customers)</h4>
          <div class="feature-cards" style="grid-template-columns:repeat(3,1fr)">
            <div class="feature-card"><h3>Invoices</h3><p style="font-family:var(--mono);font-size:18px">${d.b2c.invoice_count}</p></div>
            <div class="feature-card"><h3>Taxable Value</h3><p style="font-family:var(--mono);font-size:18px">${money(d.b2c.total_taxable)}</p></div>
            <div class="feature-card"><h3>Tax Amount</h3><p style="font-family:var(--mono);font-size:18px">${money(d.b2c.total_tax)}</p></div>
          </div>
          
          <h4 style="margin:16px 0 8px">HSN Summary</h4>
          ${d.hsn_summary.length ? `<div class="table-wrap"><table class="data"><thead><tr><th>Ledger</th><th class="num">Taxable Value</th><th class="num">Tax Amount</th></tr></thead><tbody>${hsnRows}</tbody></table></div>` : '<div class="empty">No HSN data in this period.</div>'}
        </div>
      </div>
      <div style="display:flex;gap:8px;margin-top:12px">
        <button class="btn btn-primary" onclick="app.exportGSTR1JSON()">Export GSTR-1 JSON</button>
        <button class="btn btn-ghost" onclick="app.exportGSTR1CSV()">Export GSTR-1 CSV</button>
      </div>`;
    state._gstr1Data = d;
  },

  exportGSTR1JSON() {
    const d = state._gstr1Data;
    if (!d) return;
    const blob = new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `GSTR1_${d.from}_${d.to}.json`;
    a.click();
    toast('GSTR-1 JSON downloaded', 'success');
  },

  exportGSTR1CSV() {
    const d = state._gstr1Data;
    if (!d) return;
    let csv = 'Type,Party Name,GSTIN,Invoice No.,Date,Taxable Value,Tax Amount\n';
    for (const p of d.b2b) {
      for (const inv of p.invoices) {
        csv += `B2B,${p.party_name},${p.gstin},${inv.invoice_no},${inv.date},${inv.taxable_value},${inv.tax_amount}\n`;
      }
    }
    csv += `B2C,Unregistered,,N/A,N/A,${d.b2c.total_taxable},${d.b2c.total_tax}\n`;
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `GSTR1_${d.from}_${d.to}.csv`;
    a.click();
    toast('GSTR-1 CSV downloaded', 'success');
  },

  // ---------- GSTR-3B: Tax Payment ----------
  async pageGSTR3B() {
    const from = this.rangeFrom(), to = this.rangeTo();
    const d = await api('GET', '/reports/gstr3b', null, { query: { company_id: state.companyId, from, to } });
    
    const itcRows = d.itc_breakup.map(r => 
      `<tr><td>${esc(r.ledger)}</td><td class="num">${money(r.amount)}</td></tr>`).join('');
    
    $('#pageBody').innerHTML = `
      <div class="card">
        <div class="card-header">
          <div class="card-title">GSTR-3B — Tax Payment Summary</div>
          <div style="display:flex;gap:12px;align-items:center">
            <span class="badge badge-ok">${esc(d.gstin || 'No GSTIN')}</span>
            <span style="font-size:12px;color:var(--muted)">${fmtDate(from)} — ${fmtDate(to)}</span>
          </div>
        </div>
        <div class="card-body">
          <div class="feature-cards" style="grid-template-columns:repeat(3,1fr)">
            <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-clipboard"></use></svg></div><h3>Output Tax</h3><p style="font-family:var(--mono);font-size:18px">${money(d.output_tax)}</p><p>Tax on sales</p></div>
            <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-note"></use></svg></div><h3>Input Tax Credit</h3><p style="font-family:var(--mono);font-size:18px">${money(d.input_tax_credit)}</p><p>ITC available</p></div>
            <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-scale"></use></svg></div><h3>Net Tax Payable</h3><p style="font-family:var(--mono);font-size:18px;color:${d.net_tax_payable >= 0 ? 'var(--rose)' : 'var(--cr)'}">${money(d.net_tax_payable)}</p></div>
          </div>
          
          <h4 style="margin:16px 0 8px">ITC Breakup</h4>
          ${d.itc_breakup.length ? `<div class="table-wrap"><table class="data"><thead><tr><th>Ledger</th><th class="num">Amount</th></tr></thead><tbody>${itcRows}</tbody></table></div>` : '<div class="empty">No ITC data in this period.</div>'}
          
          <div style="margin-top:16px;padding:12px;background:var(--cream);border-radius:8px;font-size:12px">
            <b>How to file:</b> This summary matches the GSTR-3B form fields. File on the GST portal (gst.gov.in) or use this data for your CA/tax consultant.
          </div>
        </div>
      </div>
      <div style="display:flex;gap:8px;margin-top:12px">
        <button class="btn btn-primary" onclick="app.exportGSTR3BJSON()">Export GSTR-3B JSON</button>
      </div>`;
    state._gstr3bData = d;
  },

  exportGSTR3BJSON() {
    const d = state._gstr3bData;
    if (!d) return;
    const blob = new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `GSTR3B_${d.from}_${d.to}.json`;
    a.click();
    toast('GSTR-3B JSON downloaded', 'success');
  },

  // ---------- TDS Summary ----------
  async pageTDSSummary() {
    const from = this.rangeFrom(), to = this.rangeTo();
    const d = await api('GET', '/reports/tds-summary', null, { query: { company_id: state.companyId, from, to } });
    
    const rows = d.rows.map(r => 
      `<tr><td><b>${esc(r.name)}</b></td><td class="num">${money(r.total_credit)}</td><td class="num">${money(r.total_debit)}</td></tr>`).join('');
    
    $('#pageBody').innerHTML = `
      <div class="feature-cards" style="grid-template-columns:repeat(3,1fr)">
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-card"></use></svg></div><h3>TDS Deducted</h3><p style="font-family:var(--mono);font-size:18px">${money(d.tds_deducted)}</p><p>Liability created</p></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-currency"></use></svg></div><h3>TDS Paid</h3><p style="font-family:var(--mono);font-size:18px">${money(d.tds_paid)}</p><p>Deposited to govt</p></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-scale"></use></svg></div><h3>TDS Payable</h3><p style="font-family:var(--mono);font-size:18px;color:${d.tds_payable > 0 ? 'var(--rose)' : 'var(--cr)'}">${money(d.tds_payable)}</p><p>Outstanding</p></div>
      </div>
      <div class="card" style="margin-top:12px">
        <div class="card-header"><div class="card-title">TDS Ledgers</div>
          <div style="font-size:12px;color:var(--muted)">${fmtDate(from)} — ${fmtDate(to)}</div></div>
        <div class="card-body">${rows ? `<div class="table-wrap"><table class="data"><thead><tr><th>Ledger</th><th class="num">Credit (Deducted)</th><th class="num">Debit (Paid)</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<div class="empty">No TDS activity in this period.</div>'}</div>
      </div>
      <div style="margin-top:12px;padding:12px;background:var(--cream);border-radius:8px;font-size:12px">
        <b>Compliance:</b> TDS returns (26Q/27Q) must be filed by the 31st of the month following the end of the quarter. Payment is due on the last day of the month in which it was deducted.
      </div>`;
  },

  // ---------- TCS Summary ----------
  async pageTCSSummary() {
    const from = this.rangeFrom(), to = this.rangeTo();
    const d = await api('GET', '/reports/tcs-summary', null, { query: { company_id: state.companyId, from, to } });
    
    const rows = d.rows.map(r => 
      `<tr><td><b>${esc(r.name)}</b></td><td class="num">${money(r.total_credit)}</td><td class="num">${money(r.total_debit)}</td></tr>`).join('');
    
    $('#pageBody').innerHTML = `
      <div class="feature-cards" style="grid-template-columns:repeat(3,1fr)">
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-card"></use></svg></div><h3>TCS Collected</h3><p style="font-family:var(--mono);font-size:18px">${money(d.tcs_collected)}</p><p>From customers</p></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-currency"></use></svg></div><h3>TCS Paid</h3><p style="font-family:var(--mono);font-size:18px">${money(d.tcs_paid)}</p><p>Deposited to govt</p></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-scale"></use></svg></div><h3>TCS Payable</h3><p style="font-family:var(--mono);font-size:18px;color:${d.tcs_payable > 0 ? 'var(--rose)' : 'var(--cr)'}">${money(d.tcs_payable)}</p><p>Outstanding</p></div>
      </div>
      <div class="card" style="margin-top:12px">
        <div class="card-header"><div class="card-title">TCS Ledgers</div>
          <div style="font-size:12px;color:var(--muted)">${fmtDate(from)} — ${fmtDate(to)}</div></div>
        <div class="card-body">${rows ? `<div class="table-wrap"><table class="data"><thead><tr><th>Ledger</th><th class="num">Credit (Collected)</th><th class="num">Debit (Paid)</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<div class="empty">No TCS activity in this period.</div>'}</div>
      </div>`;
  },

  async pageFavourites() {
    const items = await api('GET', '/favourites');
    const cards = items.map(l => `
      <div class="feature-card">
        <div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-star"></use></svg></div><h3>${esc(l.name)}</h3><p>${esc(l.group_name || '')}</p>
        <div style="display:flex;gap:6px;margin-top:8px">
          <button class="btn ghost sm" onclick="app.openLedgerReport(${l.id})">Open Ledger</button>
          <button class="btn ghost sm btn-danger-ghost" onclick="app.removeFavourite(${l.id})">Remove</button>
        </div>
      </div>`).join('');
    $('#pageBody').innerHTML = `
      <div class="card"><div class="card-header"><div class="card-title">Favourite Ledgers</div>
        <div style="font-size:12px;color:var(--muted)">Star a ledger from the Ledgers page to pin it here</div></div>
        <div class="card-body">${cards ? `<div class="feature-cards">${cards}</div>` : '<div class="empty">No favourites yet. Open Ledgers and click the star next to any ledger.</div>'}</div>
      </div>`;
  },
  async toggleFavourite(id) {
    try { await api('POST', '/favourites/' + id); toast('Added to favourites', 'success'); }
    catch (e) { toast(e.message, 'error'); }
  },
  async removeFavourite(id) {
    try { await api('DELETE', '/favourites/' + id); toast('Removed from favourites', 'info'); this.render('favourites'); }
    catch (e) { toast(e.message, 'error'); }
  },
  openLedgerReport(id) { state.ledgerReportId = id; this.goto('ledger-report'); },
  async importLedgersCSV() {
    const groups = await api('GET', `/companies/${state.companyId}/groups`);
    if (!groups.length) return toast('Create an account group first', 'error');
    const r = await this.ask({
      title: 'Import ledgers from CSV',
      message: 'One ledger per line. The header row is optional.',
      confirmLabel: 'Import ledgers',
      fields: [
        { id: 'group', label: 'Add imported ledgers to group', type: 'select', options: groups.map(g => ({ value: g.id, label: g.name })) },
        { id: 'csv', label: 'CSV data', type: 'textarea', rows: 8, placeholder: 'name,opening_balance,opening_type\nOffice Rent,12000,Dr', required: true, help: 'opening_type is Dr or Cr. Leave opening_balance empty for zero.' },
      ],
    });
    if (!r) return;
    try {
      const res = await api('POST', '/ledgers/import', { csv: r.csv, group_id: Number(r.group) });
      toast(`Imported ${res.imported} ledger(s)${res.errors.length ? ' — ' + res.errors.length + ' skipped' : ''}`, 'success');
      this.render('ledgers');
    } catch (e) { toast(e.message, 'error'); }
  },

  async pageTrialBalance() {
    const asOf = new Date().toISOString().slice(0, 10);
    const data = await api('GET', '/reports/trial-balance', null, { query: { company_id: state.companyId, as_of: asOf } });
    let html = `
      <div class="card">
        <div class="card-header"><div class="card-title">Trial Balance</div>
          <div style="font-size:12px;color:var(--muted)">As on ${fmtDate(data.as_of)}</div>
        </div>
        <div class="card-body">
          <div class="table-wrap"><table class="data">
            <thead><tr><th>#</th><th>Ledger</th><th>Group</th><th class="num">Debit</th><th class="num">Credit</th></tr></thead>
            <tbody>
              ${data.rows.map((r, i) => `
                <tr>
                  <td>${i + 1}</td>
                  <td>${esc(r.ledger_name)}</td>
                  <td>${esc(r.group_name)}</td>
                  <td class="num ${r.dr ? 'dr' : ''}">${money(r.dr)}</td>
                  <td class="num ${r.cr ? 'cr' : ''}">${money(r.cr)}</td>
                </tr>`).join('')}
              <tr class="tfoot-row"><td colspan="3" style="font-weight:700">Total</td><td class="num">${money(data.totalDebit)}</td><td class="num">${money(data.totalCredit)}</td></tr>
            </tbody>
          </table></div>
          <div style="margin-top:10px;display:flex;gap:16px;font-size:12.5px">
            <div><b>Total Debit:</b> ${money(data.totalDebit)}</div>
            <div><b>Total Credit:</b> ${money(data.totalCredit)}</div>
            <div><b>Difference:</b> ${money(data.totalDebit - data.totalCredit)}</div>
          </div>
        </div>
      </div>`;
    $('#pageBody').innerHTML = html;
  },

  async pageProfitLoss() {
    const today = new Date().toISOString().slice(0, 10);
    const from = new Date(Date.now() - 365 * 24 * 3600 * 1000).toISOString().slice(0, 10);
    const data = await api('GET', '/reports/profit-loss', null, { query: { company_id: state.companyId, from, to: today } });
    let html = `
      <div class="card">
        <div class="card-header"><div class="card-title">Profit &amp; Loss</div>
          <div style="font-size:12px;color:var(--muted)">From ${fmtDate(data.from)} to ${fmtDate(data.to)}</div>
        </div>
        <div class="card-body">
          ${Object.entries(data.groups).map(([gname, g]) => `
            <div class="card" style="margin:10px 0;border:none;box-shadow:none;border-top:2px solid var(--line)">
              <div class="card-body" style="padding:10px 14px">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
                  <div><b>${esc(gname)}</b> <span style="font-weight:400;font-size:12px;color:var(--muted)">(${esc(g.nature)})</span></div>
                  <div class="num" style="font-weight:700">${money(g.total)}</div>
                </div>
                <div class="table-wrap" style="font-size:12px"><table class="data" style="width:100%;font-size:12px">
                  <thead><tr><th style="text-align:left">Ledger</th><th class="num">Debit</th><th class="num">Credit</th><th class="num">Movement</th></tr></thead>
                  <tbody>
                    ${g.ledgers.map(led => `
                      <tr><td>${esc(led.name)}</td><td class="num">${money(led.debit)}</td><td class="num">${money(led.credit)}</td><td class="num">${money(led.movement)}</td></tr>`).join('')}
                  </tbody>
                </table></div>
              </div>
            </div>`).join('')}
          <div class="card" style="margin-top:14px;border-top:2px solid var(--green)">
            <div class="card-body" style="padding:12px 16px">
              <div style="display:flex;justify-content:space-between;font-size:13px">
                <div><b>Total Income</b></div><div class="num">${money(data.income)}</div>
              </div>
              <div style="display:flex;justify-content:space-between;font-size:13px;margin-top:4px">
                <div><b>Total Expense</b></div><div class="num">${money(data.expense)}</div>
              </div>
              <div style="display:flex;justify-content:space-between;font-size:15px;font-weight:700;margin-top:8px;border-top:1px solid var(--line);padding-top:8px">
                <div>Net Profit / (Loss)</div><div class="num ${data.net_profit >= 0 ? 'pos' : 'neg'}">${money(data.net_profit)}</div>
              </div>
            </div>
          </div>
        </div>
      </div>`;
    $('#pageBody').innerHTML = html;
  },

  async pageBalanceSheet() {
    const asOf = new Date().toISOString().slice(0, 10);
    const data = await api('GET', '/reports/balance-sheet', null, { query: { company_id: state.companyId, as_of: asOf } });
    const bal = data.total_liabilities - data.assets_total;
    let html = `
      <div class="card">
        <div class="card-header"><div class="card-title">Balance Sheet</div>
          <div style="font-size:12px;color:var(--muted)">As on ${fmtDate(data.as_of)} &nbsp;|&nbsp; FY from ${fmtDate(data.fy_start)}</div>
        </div>
        <div class="card-body">
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:20px">
            <div>
              <div class="section-title">Liabilities</div>
              <div class="table-wrap"><table class="data" style="font-size:12.5px">
                <thead><tr><th style="text-align:left">Particulars</th><th class="num">Amount</th></tr></thead>
                <tbody>
                  <tr><td>Capital Accounts</td><td class="num">${money(data.capital)}</td></tr>
                  ${data.capital_ledgers.map(c => `<tr><td>&nbsp;&nbsp;${esc(c.name)}</td><td class="num">${money(c.amount)}</td></tr>`).join('')}
                  <tr><td>Net Profit (FY)</td><td class="num">${money(data.net_profit)}</td></tr>
                  ${data.liabilities.map(l => `<tr><td>${esc(l.name)} <span style="font-weight:400;font-size:11px;color:var(--muted)">(${esc(l.group)})</span></td><td class="num">${money(l.amount)}</td></tr>`).join('')}
                  <tr class="tfoot-row"><td>Total Liabilities</td><td class="num">${money(data.total_liabilities)}</td></tr>
                </tbody>
              </table></div>
            </div>
            <div>
              <div class="section-title">Assets</div>
              <div class="table-wrap"><table class="data" style="font-size:12.5px">
                <thead><tr><th style="text-align:left">Particulars</th><th class="num">Amount</th></tr></thead>
                <tbody>
                  ${data.assets.map(a => `<tr><td>${esc(a.name)} <span style="font-weight:400;font-size:11px;color:var(--muted)">(${esc(a.group)})</span></td><td class="num">${money(a.amount)}</td></tr>`).join('') || '<tr><td colspan="2" class="empty">No asset ledgers.</td></tr>'}
                  <tr class="tfoot-row"><td>Total Assets</td><td class="num">${money(data.assets_total)}</td></tr>
                </tbody>
              </table></div>
            </div>
          </div>
          <div style="margin-top:14px;display:flex;justify-content:space-between;font-size:13px;font-weight:700;border-top:1px solid var(--line);padding-top:8px">
            <div>Difference</div><div class="num ${Math.abs(bal) < 0.005 ? 'badge-ok' : 'neg'}">${money(bal)}</div>
          </div>
        </div>
      </div>`;
    $('#pageBody').innerHTML = html;
  },

  async pageDayBook() {
    const today = new Date().toISOString().slice(0, 10);
    const from = new Date(Date.now() - 90 * 24 * 3600 * 1000).toISOString().slice(0, 10);
    const data = await api('GET', '/reports/day-book', null, { query: { company_id: state.companyId, from, to: today } });
    let html = `
      <div class="card">
        <div class="card-header"><div class="card-title">Day Book</div>
          <div style="font-size:12px;color:var(--muted)">From ${fmtDate(data.from)} to ${fmtDate(data.to)}</div>
        </div>
        <div class="card-body">
          <div class="table-wrap"><table class="data">
            <thead><tr><th style="width:40px">#</th><th>Voucher No.</th><th>Type</th><th>Date</th><th>Reference</th><th class="num">Debit</th><th class="num">Credit</th></tr></thead>
            <tbody>
              ${data.vouchers.map((v, i) => `
                <tr>
                  <td>${i + 1}</td>
                  <td><b>${esc(v.voucher_number)}</b></td>
                  <td>${esc(v.voucher_type)}</td>
                  <td>${fmtDate(v.date)}</td>
                  <td>${esc(v.reference) || '—'}</td>
                  <td class="num">${money(v.total_debit)}</td>
                  <td class="num">${money(v.total_credit)}</td>
                </tr>`).join('') || '<tr><td colspan="7" class="empty">No vouchers.</td></tr>'}
            </tbody>
          </table></div>
        </div>
      </div>`;
    $('#pageBody').innerHTML = html;
  },

  async pageLedgerReport() {
    state.ledgers = await api('GET', `/companies/${state.companyId}/ledgers`);
    const today = new Date().toISOString().slice(0, 10);
    const from = new Date(Date.now() - 90 * 24 * 3600 * 1000).toISOString().slice(0, 10);
    let html = `
      <div class="card" style="max-width:680px">
        <div class="card-header"><div class="card-title">Ledger Report</div></div>
        <div class="card-body">
          <form id="lrFormEl">
            <div class="form-grid">
              <div class="form-group">
                <label class="form-label">Ledger</label>
                <select class="form-control" id="lr-ledger" required>
                  ${state.ledgers.map(l => `<option value="${l.id}" ${state.ledgerReportId === l.id ? 'selected' : ''}>${esc(l.name)} (${esc(l.group_name)})</option>`).join('')}
                </select>
              </div>
              <div class="form-group">
                <label class="form-label">From</label>
                <input type="date" class="form-control" id="lr-from" value="${from}" required>
              </div>
              <div class="form-group">
                <label class="form-label">To</label>
                <input type="date" class="form-control" id="lr-to" value="${today}" required>
              </div>
            </div>
            <div class="form-actions" style="margin-top:14px">
              <button type="submit" class="btn btn-primary">Show Ledger</button>
            </div>
          </form>
          <div id="lrResult" style="margin-top:16px"></div>
        </div>
      </div>`;
    $('#pageBody').innerHTML = html;
    $('#lrFormEl').addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = {
        company_id: state.companyId,
        ledger_id: $('#lr-ledger').value,
        from: $('#lr-from').value,
        to: $('#lr-to').value,
      };
      try {
        const data = await api('GET', '/reports/ledger', null, { query: body });
        this.renderLedgerReportResult(data);
      } catch (err) { toast(err.message, 'error'); }
    });
  },

  renderLedgerReportResult(data) {
    const rows = data.entries;
    let html = `
      <div class="card">
        <div class="card-header"><div class="card-title">Ledger — ${esc(data.ledger.name)}</div>
          <div style="font-size:12px;color:var(--muted)">Group: ${esc(data.ledger.group_name)}</div>
        </div>
        <div class="card-body">
          <div style="display:flex;gap:24px;margin-bottom:12px;font-size:13px">
            <div><b>Opening:</b> <span class="num ${data.opening >= 0 ? 'pos' : 'neg'}">${money(data.opening)}</span></div>
            <div><b>Closing:</b> <span class="num pos">${money(data.closing)}</span></div>
          </div>
          <div class="table-wrap"><table class="data">
            <thead><tr><th style="width:40px">#</th><th>Date</th><th>Voucher</th><th>Type</th><th>Particulars</th><th class="num">Debit</th><th class="num">Credit</th><th class="num">Balance</th></tr></thead>
            <tbody>
              ${rows.map((r, i) => `
                <tr>
                  <td>${i + 1}</td>
                  <td>${fmtDate(r.date)}</td>
                  <td>${esc(r.voucher_number)}</td>
                  <td>${esc(r.voucher_type)}</td>
                  <td>${esc(r.particulars) || '—'}</td>
                  <td class="num ${r.debit_amount ? 'dr' : ''}">${money(r.debit_amount)}</td>
                  <td class="num ${r.credit_amount ? 'cr' : ''}">${money(r.credit_amount)}</td>
                  <td class="num">${money(r.running_balance)}</td>
                </tr>`).join('') || '<tr><td colspan="8" class="empty">No entries in period.</td></tr>'}
            </tbody>
          </table></div>
        </div>
      </div>`;
    $('#lrResult').innerHTML = html;
  },

  async pageGroupSummary() {
    const asOf = new Date().toISOString().slice(0, 10);
    const data = await api('GET', '/reports/group-summary', null, { query: { company_id: state.companyId, as_of: asOf } });
    let html = `
      <div class="card">
        <div class="card-header"><div class="card-title">Group Summary</div>
          <div style="font-size:12px;color:var(--muted)">As on ${fmtDate(data.as_of)}</div>
        </div>
        <div class="card-body">
          <div class="table-wrap"><table class="data">
            <thead><tr><th>#</th><th>Group</th><th>Nature</th><th>Primary</th><th class="num">Balance</th><th class="num">Dr</th><th class="num">Cr</th></tr></thead>
            <tbody>
              ${Object.entries(data.groups).map(([gname, g], i) => `
                <tr>
                  <td>${i + 1}</td>
                  <td>${esc(gname)}</td>
                  <td>${esc(g.nature) || '—'}</td>
                  <td>${esc(g.is_primary) || '—'}</td>
                  <td class="num ${g.total >= 0 ? 'pos' : 'neg'}">${money(g.total)}</td>
                  <td class="num">${money(g.ledgers.reduce((s, l) => s + l.dr, 0))}</td>
                  <td class="num">${money(g.ledgers.reduce((s, l) => s + l.cr, 0))}</td>
                </tr>`).join('')}
            </tbody>
          </table></div>
        </div>
      </div>`;
    $('#pageBody').innerHTML = html;
  },

  async pageWholesaleIntelligence(from = '', to = '') {
    const localToday = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const end = to || localToday;
    const start = from || new Date(Date.now() - 90 * 86400000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const d = await api('GET', '/reports/wholesale-intelligence', null, { query: { from: start, to: end } });
    const trend = d.sales_trend.map(x => `<tr><td>${esc(x.month)}</td><td class="num">${money(x.net_sales)}</td></tr>`).join('') || '<tr><td colspan="2" class="empty">No Sales or Credit Note vouchers for this period.</td></tr>';
    const customers = d.top_customers.map((x,i) => `<tr><td>${i+1}</td><td>${esc(x.name)}</td><td>${esc(x.customer_code || '—')}</td><td class="num">${money(x.net_sales)}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">No customer sales vouchers for this period.</td></tr>';
    const reorder = d.reorder_items.map(x => `<tr><td>${esc(x.name)}</td><td>${esc(x.sku || '—')}</td><td class="num">${money(x.on_hand)}</td><td class="num">${money(x.reserved)}</td><td class="num">${money(x.available)}</td><td class="num">${money(x.reorder_level)}</td><td class="num">${money(x.suggested_reorder_quantity)}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">No items are at or below their reorder level.</td></tr>';
    const slow = d.slow_moving.map(x => `<tr><td>${esc(x.name)}</td><td>${esc(x.sku || '—')}</td><td class="num">${money(x.available)}</td><td class="num">${money(x.order_dispatch_qty)}</td><td>${x.last_order_dispatch ? esc(fmtDate(x.last_order_dispatch)) : 'No recorded order dispatch'}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">No unreserved stock without a recent linked order dispatch.</td></tr>';
    const warehouses = d.warehouse_activity.map(x => `<tr><td>${esc(x.name)}</td><td class="num">${money(x.inward_qty)}</td><td class="num">${money(x.outward_qty)}</td><td class="num">${money(x.dispatch_qty)}</td><td class="num">${x.movement_count}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">No godowns configured.</td></tr>';
    const pipeline = d.order_pipeline.map(x => `<tr><td>${esc(x.status.replace(/_/g,' '))}</td><td class="num">${x.order_count}</td><td class="num">${money(x.order_total)}</td></tr>`).join('') || '<tr><td colspan="3" class="empty">No orders for this period.</td></tr>';
    const turnover = d.stock_turnover || { summary: {}, items: [] };
    const ts = turnover.summary || {};
    const turnoverRows = (turnover.items || []).map(x => `<tr><td>${esc(x.name)}</td><td>${esc(x.sku || '—')}</td><td class="num">${money(x.opening_qty)}</td><td class="num">${money(x.opening_value)}</td><td class="num">${money(x.inward_qty)}</td><td class="num">${money(x.outward_qty)}</td><td class="num">${money(x.dispatch_qty)}</td><td class="num">${money(x.closing_qty)}</td><td class="num">${money(x.closing_value)}</td><td class="num">${x.turnover_ratio == null ? '—' : x.turnover_ratio}</td><td class="num">${x.turnover_days == null ? '—' : x.turnover_days}</td></tr>`).join('') || '<tr><td colspan="11" class="empty">No stock history for this period.</td></tr>';
    $('#pageBody').innerHTML = `<div class="card"><div class="card-header"><div class="card-title">Wholesale Reports</div><span class="muted">All figures are derived from vouchers, orders and stock movements</span></div><div class="card-body">
      <form id="wi-range" class="form-grid"><div class="form-group"><label class="form-label">From</label><input class="form-control" type="date" id="wi-from" value="${start}" required></div><div class="form-group"><label class="form-label">To</label><input class="form-control" type="date" id="wi-to" value="${end}" required></div><div class="form-actions"><button class="btn btn-primary" type="submit">Update report</button></div></form>
      <div class="feature-cards" style="margin-top:18px">
        <div class="feature-card"><h3>Sales trend</h3><div class="table-wrap"><table class="data"><thead><tr><th>Month</th><th class="num">Net sales</th></tr></thead><tbody>${trend}</tbody></table></div></div>
        <div class="feature-card"><h3>Order pipeline</h3><div class="table-wrap"><table class="data"><thead><tr><th>Status</th><th class="num">Orders</th><th class="num">Value</th></tr></thead><tbody>${pipeline}</tbody></table></div></div>
      </div>
      <h3>Top customers</h3><div class="table-wrap"><table class="data"><thead><tr><th>#</th><th>Customer</th><th>Code</th><th class="num">Net sales</th></tr></thead><tbody>${customers}</tbody></table></div>
      <h3>Reorder requirements</h3><div class="table-wrap"><table class="data"><thead><tr><th>Item</th><th>SKU</th><th class="num">On hand</th><th class="num">Reserved</th><th class="num">Available</th><th class="num">Reorder at</th><th class="num">Suggested qty</th></tr></thead><tbody>${reorder}</tbody></table></div>
      <h3>Slow moving stock</h3><p class="muted">Positive available stock with no linked order dispatch since ${esc(start)}. This is a warning list, not a demand forecast.</p><div class="table-wrap"><table class="data"><thead><tr><th>Item</th><th>SKU</th><th class="num">Available</th><th class="num">Order dispatch qty in range</th><th>Last linked dispatch</th></tr></thead><tbody>${slow}</tbody></table></div>
      <h3>Warehouse movement activity</h3><p class="muted">Counts only movements assigned to a godown. Order dispatches appear here when a godown is chosen at dispatch time.</p><div class="table-wrap"><table class="data"><thead><tr><th>Godown</th><th class="num">Inward qty</th><th class="num">Outward qty</th><th class="num">Order dispatch qty</th><th class="num">Movements</th></tr></thead><tbody>${warehouses}</tbody></table></div>
      <h3>Stock turnover</h3><p class="muted">Weighted-average valuation over ${turnover.period_days || 0} days. Cost of goods sold uses the average cost of opening stock plus inward movements; dispatch qty counts outward movements linked to wholesale orders.</p>
      <div class="kpi-strip">
        <div class="kpi"><div class="kpi-label">COGS</div><div class="kpi-value">${money(ts.cogs)}</div></div>
        <div class="kpi"><div class="kpi-label">Average inventory</div><div class="kpi-value">${money(ts.average_inventory)}</div></div>
        <div class="kpi"><div class="kpi-label">Turnover ratio</div><div class="kpi-value">${ts.turnover_ratio == null ? '—' : ts.turnover_ratio}×</div></div>
        <div class="kpi"><div class="kpi-label">Days to sell</div><div class="kpi-value">${ts.turnover_days == null ? '—' : ts.turnover_days}</div></div>
        <div class="kpi"><div class="kpi-label">Order dispatch qty</div><div class="kpi-value">${money(ts.dispatch_qty)}</div></div>
      </div>
      <div class="table-wrap"><table class="data"><thead><tr><th>Item</th><th>SKU</th><th class="num">Opening qty</th><th class="num">Opening value</th><th class="num">Inward qty</th><th class="num">Outward qty</th><th class="num">Dispatch qty</th><th class="num">Closing qty</th><th class="num">Closing value</th><th class="num">Turnover</th><th class="num">Days</th></tr></thead><tbody>${turnoverRows}</tbody></table></div>
      <ul class="muted">${d.data_notes.map(x => `<li>${esc(x)}</li>`).join('')}</ul>
    </div></div>`;
    $('#wi-range').addEventListener('submit', e => { e.preventDefault(); this.pageWholesaleIntelligence($('#wi-from').value, $('#wi-to').value); });
  },

  async pageOperations() {
    const overview = await api('GET', '/operations/overview');
    const boardData = await api('GET', '/operations/fulfillment-board');
    const k = overview.kpis || {};
    const pipeline = overview.pipeline || [];
    const statusOrder = ['draft', 'quoted', 'confirmed', 'reserved', 'picked', 'packed', 'partially_fulfilled', 'dispatched', 'invoiced', 'partially_paid', 'paid'];
    const statuses = statusOrder.filter(s => boardData.board?.[s]).concat((boardData.statuses || []).filter(s => !statusOrder.includes(s)));
    const tone = status => ['paid', 'dispatched', 'invoiced'].includes(status) ? 'ok' : ['confirmed', 'reserved', 'picked', 'packed'].includes(status) ? 'warn' : 'info';
    const renderOrder = o => `<article class="ops-order-card ${o.overdue ? 'is-overdue' : ''}">
      <div class="ops-order-top"><button class="link" onclick="app.viewWholesaleOrder(${o.id})">${esc(o.order_number)}</button><span class="badge badge-${tone(o.status)}">${o.overdue ? 'Overdue' : esc(o.status.replace(/_/g, ' '))}</span></div>
      <div class="ops-customer">${esc(o.customer_name)}</div>
      <div class="ops-order-meta"><span>${o.line_count} line${o.line_count === 1 ? '' : 's'}</span><strong>${money(o.total)}</strong></div>
      <div class="ops-progress"><span style="width:${Math.min(100, o.ordered_qty > 0 ? (o.dispatched_qty / o.ordered_qty) * 100 : 0)}%"></span></div>
      <div class="ops-order-foot"><span>${o.dispatched_qty}/${o.ordered_qty} dispatched</span><span>${o.expected_date ? `Due ${esc(fmtDate(o.expected_date))}` : `${o.days_open}d open`}</span></div>
    </article>`;
    const cards = statuses.map(status => {
      const items = boardData.board[status] || [];
      return `<section class="ops-column"><div class="ops-column-head"><span>${esc(status.replace(/_/g, ' '))}</span><b>${items.length}</b></div><div class="ops-column-body">${items.map(renderOrder).join('') || '<div class="ops-empty">Nothing here</div>'}</div></section>`;
    }).join('');
    const pipe = pipeline.map(row => `<div class="ops-pipeline-row"><span>${esc(row.status.replace(/_/g, ' '))}</span><b>${row.order_count}</b><strong>${money(row.order_total)}</strong></div>`).join('') || '<div class="ops-empty">No open orders</div>';
    $('#pageActions').innerHTML = `<button class="btn btn-ghost" id="opsExport">Download order CSV</button><button class="btn btn-primary" id="opsRefresh">Refresh board</button>`;
    $('#pageBody').innerHTML = `<div class="ops-hero"><div><div class="eyebrow">Operations / control tower</div><h2>Run the day with confidence.</h2><p>One operational view built from posted vouchers, stock movements and wholesale orders. No duplicate ledger, no hidden forecast.</p></div><div class="ops-hero-mark">NEX<br><span>OPS</span></div></div>
      <div class="ops-kpis"><div class="ops-kpi"><span>Open order value</span><strong>${money(k.open_order_value)}</strong><small>${k.open_orders} active order${k.open_orders === 1 ? '' : 's'}</small></div><div class="ops-kpi ${k.overdue_orders ? 'risk' : ''}"><span>Overdue fulfilment</span><strong>${k.overdue_orders}</strong><small>${money(k.overdue_order_value)} exposed</small></div><div class="ops-kpi ${k.stock_risk_items ? 'risk' : ''}"><span>Stock risk</span><strong>${k.stock_risk_items}</strong><small>${k.negative_stock_items} below zero</small></div><div class="ops-kpi"><span>Receivables</span><strong>${money(k.receivables)}</strong><small>Posted customer ledger balance</small></div><div class="ops-kpi"><span>Today\'s posting load</span><strong>${k.vouchers_today}</strong><small>${money(k.posted_today)} posted debit</small></div></div>
      <div class="ops-layout"><div class="card ops-board-card"><div class="card-header"><div><div class="card-title">Fulfillment board</div><span class="muted">Prioritised by expected date, with overdue work first</span></div><input class="form-control sm ops-search" id="opsSearch" placeholder="Search order, customer or reference"></div><div class="ops-board">${cards || '<div class="ops-empty">No active wholesale work.</div>'}</div></div><aside class="ops-side"><div class="card"><div class="card-header"><div class="card-title">Pipeline value</div></div><div class="card-body">${pipe}</div></div><div class="card ops-notes"><div class="card-header"><div class="card-title">How to use this view</div></div><div class="card-body"><p>Use the board to identify late commitments, open a source order, then complete the existing reserve → pick → pack → dispatch flow.</p><p>Stock risk is based on configured reorder levels and active reservations. It is an attention signal, not a demand forecast.</p></div></div></aside></div>`;
    $('#opsRefresh').onclick = () => this.pageOperations();
    $('#opsSearch').addEventListener('input', async e => {
      const q = e.target.value.trim();
      if (!q) return this.pageOperations();
      const next = await api('GET', '/operations/fulfillment-board', null, { query: { q } });
      const board = next.board || {};
      $$('.ops-column').forEach(column => {
        const status = $('.ops-column-head span', column)?.textContent.replace(/ /g, '_');
        const body = $('.ops-column-body', column);
        body.innerHTML = (board[status] || []).map(renderOrder).join('') || '<div class="ops-empty">Nothing here</div>';
      });
    });
    $('#opsExport').onclick = async () => {
      const response = await fetch(API + '/operations/orders.csv', { headers: { Authorization: state.token, 'X-Google-Token': state.googleToken || '' } });
      if (!response.ok) return toast('Could not export orders', 'error');
      const blob = await response.blob(); const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = 'nexhigh-orders.csv'; link.click(); URL.revokeObjectURL(link.href);
    };
  },

  async pageStockSummary() {
    const asOf = new Date().toISOString().slice(0, 10);
    const data = await api('GET', '/reports/stock-summary', null, { query: { company_id: state.companyId, as_of: asOf } });
    let html = `
      <div class="card">
        <div class="card-header"><div class="card-title">Stock Summary</div>
          <div style="font-size:12px;color:var(--muted)">As on ${fmtDate(data.as_of)}</div>
        </div>
        <div class="card-body">
          <div class="table-wrap"><table class="data">
            <thead><tr><th>#</th><th>Item</th><th>Stock Group</th><th>Unit</th><th class="num">Closing Qty</th><th class="num">Rate</th><th class="num">Value</th></tr></thead>
            <tbody>
              ${data.items.map((s, i) => `
                <tr>
                  <td>${i + 1}</td>
                  <td>${esc(s.name)}</td>
                  <td>${esc(s.stock_group_name) || '—'}</td>
                  <td>${esc(s.unit_symbol) || esc(s.unit_name) || '—'}</td>
                  <td class="num">${money(s.closing_quantity)}</td>
                  <td class="num">${money(s.opening_rate)}</td>
                  <td class="num">${money(s.closing_value)}</td>
                </tr>`).join('') || '<tr><td colspan="7" class="empty">No stock items.</td></tr>'}
            </tbody>
          </table></div>
        </div>
      </div>`;
    $('#pageBody').innerHTML = html;
  },

  // ==================== MANUFACTURING PAGES ====================
  
  // BOM (Bill of Materials)
  async pageBOM() {
    const [boms, items, units] = await Promise.all([
      api('GET', `/companies/${state.companyId}/bom`),
      api('GET', `/companies/${state.companyId}/stock-items`),
      api('GET', `/companies/${state.companyId}/units`),
    ]);
    const itemOpts = items.map(i => `<option value="${i.id}">${esc(i.name)}</option>`).join('');
    const unitOpts = units.map(u => `<option value="${u.id}">${esc(u.name)}</option>`).join('');
    
    const rows = boms.map(b => `
      <tr>
        <td>${esc(b.name || '—')}</td>
        <td>${esc(b.product_name)}</td>
        <td class="num">${money(b.product_qty)}</td>
        <td><span class="badge ${b.is_active ? 'badge-ok' : 'badge-off'}">${b.is_active ? 'Active' : 'Inactive'}</span></td>
        <td><div class="row-actions">
          <button class="btn ghost sm" onclick="app.editBOM(${b.id})">Edit</button>
          <button class="btn ghost sm btn-danger-ghost" onclick="app.deleteBOM(${b.id})">Delete</button>
        </div></td>
      </tr>`).join('') || '<tr><td colspan="5" class="empty">No BOMs defined.</td></tr>';
    
    $('#pageBody').innerHTML = `
      <div class="card"><div class="card-header"><div class="card-title">Bill of Materials (BOM)</div>
        <button class="btn btn-primary btn-sm" onclick="app.bomForm()">+ New BOM</button></div>
        <div class="card-body"><div class="table-wrap"><table class="data">
          <thead><tr><th>Name</th><th>Product</th><th class="num">Product Qty</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div></div></div>`;
  },
  
  bomForm(bom = null) {
    const isEdit = !!bom;
    $('#modalTitle').textContent = isEdit ? 'Edit BOM' : 'New BOM';
    $('#modalBody').innerHTML = `<div class="form-grid">
      <div class="form-group"><label class="form-label">BOM Name</label><input class="form-control" id="bm-name" value="${esc(bom?.name || '')}"></div>
      <div class="form-group"><label class="form-label">Product</label><select class="form-control" id="bm-product" required>${state.stockItems.map(i => `<option value="${i.id}" ${bom?.product_id == i.id ? 'selected' : ''}>${esc(i.name)}</option>`).join('')}</select></div>
      <div class="form-group"><label class="form-label">Product Qty</label><input type="number" class="form-control" id="bm-product-qty" value="${bom?.product_qty || 1}" step="0.01" min="0.01"></div>
      <div class="form-group full"><label class="form-label">Components (one per line: Item,Qty,Unit,Scrap%,Seq)</label>
        <textarea class="form-control" id="bm-items" rows="8" style="font-family:var(--mono);font-size:11px">${(bom?.items || []).map(i => `${i.item_name},${i.quantity},${i.unit_name || ''},${i.scrap_pct || 0},${i.sequence || 0}`).join('\n')}</textarea>
        <p class="hint">Format: Raw Material,Qty,Unit,Scrap%,Sequence. Example: Steel,10,kg,2,1</p>
      </div>
    </div><div class="form-actions"><button class="btn solid" onclick="app.saveBOM(${isEdit ? bom.id : 'null'})">${isEdit ? 'Update' : 'Create'}</button></div>`;
    $('#modal').style.display = 'flex';
  },
  
  async saveBOM(id) {
    const items = $('#bm-items').value.trim().split('\n').filter(Boolean).map(line => {
      const [item_name, qty, unit, scrap, seq] = line.split(',').map(s => s.trim());
      const item = state.stockItems.find(i => i.name === item_name);
      if (!item) throw new Error(`Item not found: ${item_name}`);
      return { stock_item_id: item.id, quantity: parseFloat(qty) || 0, unit_id: unit ? state.units.find(u => u.name === unit)?.id : null, scrap_pct: parseFloat(scrap) || 0, sequence: parseInt(seq) || 0 };
    });
    try {
      const body = { product_id: parseInt($('#bm-product').value), product_qty: parseFloat($('#bm-product-qty').value), name: $('#bm-name').value, items };
      if (id) await api('PUT', '/bom/' + id, body);
      else await api('POST', '/bom', body);
      $('#modal').style.display = 'none'; toast('BOM saved', 'success'); this.render('bom');
    } catch (e) { toast(e.message, 'error'); }
  },
  
  async deleteBOM(id) {
    if (!(await this.ask({ title: 'Delete bill of materials', message: 'Delete this BOM? Production orders already created from it are kept.', confirmLabel: 'Delete BOM', danger: true }))) return;
    try { await api('DELETE', '/bom/' + id); toast('BOM deleted', 'success'); this.render('bom'); }
    catch (e) { toast(e.message, 'error'); }
  },
  
  // Production Orders
  async pageProductionOrders() {
    const [orders, items] = await Promise.all([
      api('GET', `/companies/${state.companyId}/production-orders`),
      api('GET', `/companies/${state.companyId}/stock-items`),
    ]);
    
    const rows = orders.map(o => `
      <tr>
        <td>${esc(o.order_number)}</td>
        <td>${fmtDate(o.date)}</td>
        <td>${esc(o.product_name)}</td>
        <td class="num">${money(o.planned_qty)}</td>
        <td class="num">${money(o.produced_qty || 0)}</td>
        <td><span class="badge ${o.status === 'completed' ? 'badge-ok' : o.status === 'in_progress' ? 'badge-info' : o.status === 'cancelled' ? 'badge-danger' : 'badge-off'}">${o.status}</span></td>
        <td><div class="row-actions">
          <button class="btn ghost sm" onclick="app.viewProductionOrder(${o.id})">View</button>
          <button class="btn ghost sm" onclick="app.editProductionOrder(${o.id})">Edit</button>
        </div></td>
      </tr>`).join('') || '<tr><td colspan="7" class="empty">No production orders.</td></tr>';
    
    $('#pageBody').innerHTML = `
      <div class="card"><div class="card-header"><div class="card-title">Production Orders</div>
        <button class="btn btn-primary btn-sm" onclick="app.productionOrderForm()">+ New Order</button></div>
        <div class="card-body"><div class="table-wrap"><table class="data">
          <thead><tr><th>Order No.</th><th>Date</th><th>Product</th><th class="num">Planned</th><th class="num">Produced</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div></div></div>`;
  },
  
  async productionOrderForm(po = null) {
    const isEdit = !!po;
    $('#modalTitle').textContent = isEdit ? 'Edit Production Order' : 'New Production Order';
    $('#modalBody').innerHTML = `<div class="form-grid">
      <div class="form-group"><label class="form-label">Product</label><select class="form-control" id="po-product" required>${state.stockItems.map(i => `<option value="${i.id}" ${po?.product_id == i.id ? 'selected' : ''}>${esc(i.name)}</option>`).join('')}</select></div>
      <div class="form-group"><label class="form-label">Date</label><input type="date" class="form-control" id="po-date" value="${po?.date || new Date().toISOString().slice(0,10)}" required></div>
      <div class="form-group"><label class="form-label">Planned Qty</label><input type="number" class="form-control" id="po-qty" value="${po?.planned_qty || 0}" step="0.01" min="0.01" required></div>
      <div class="form-group"><label class="form-label">BOM (optional)</label><select class="form-control" id="po-bom"><option value="">— Select BOM —</option>${(await api('GET', `/companies/${state.companyId}/bom`)).map(b => `<option value="${b.id}" ${po?.bom_id == b.id ? 'selected' : ''}>${esc(b.name)} (${esc(b.product_name)})</option>`).join('')}</select></div>
      <div class="form-group"><label class="form-label">Target Date</label><input type="date" class="form-control" id="po-target" value="${po?.target_date || ''}"></div>
      <div class="form-group"><label class="form-label">Priority</label><input type="number" class="form-control" id="po-priority" value="${po?.priority || 0}"></div>
      <div class="form-group full"><label class="form-label">Notes</label><textarea class="form-control" id="po-notes" rows="3">${esc(po?.notes || '')}</textarea></div>
      <div class="form-group full"><label class="form-label">Reference</label><input class="form-control" id="po-ref" value="${esc(po?.reference || '')}"></div>
    </div><div class="form-actions"><button class="btn solid" onclick="app.saveProductionOrder(${isEdit ? po.id : 'null'})">${isEdit ? 'Update' : 'Create'}</button></div>`;
    $('#modal').style.display = 'flex';
  },
  
  async saveProductionOrder(id) {
    try {
      const body = { product_id: parseInt($('#po-product').value), planned_qty: parseFloat($('#po-qty').value), date: $('#po-date').value, bom_id: $('#po-bom').value || null, target_date: $('#po-target').value || null, priority: parseInt($('#po-priority').value) || 0, notes: $('#po-notes').value, reference: $('#po-ref').value };
      if (id) await api('PUT', '/production-orders/' + id, body);
      else await api('POST', '/production-orders', body);
      $('#modal').style.display = 'none'; toast('Production order saved', 'success'); this.render('production-orders');
    } catch (e) { toast(e.message, 'error'); }
  },
  
  async viewProductionOrder(id) {
    const po = await api('GET', `/production-orders/${id}`);
    let itemsHtml = '';
    if (po.bom_items) {
      itemsHtml = po.bom_items.map(b => `<tr><td>${esc(b.item_name)}</td><td class="num">${money(b.required_qty)}</td><td>${esc(b.unit_name || '')}</td></tr>`).join('');
    }
    
    const woHtml = (po.work_orders || []).map(wo => `
      <tr>
        <td>${esc(wo.wo_number)}</td>
        <td>${fmtDate(wo.date)}</td>
        <td>${esc(wo.operation)}</td>
        <td>${esc(wo.work_center || '')}</td>
        <td class="num">${money(wo.planned_qty || 0)}</td>
        <td class="num">${money(wo.completed_qty || 0)}</td>
        <td><span class="badge ${wo.status === 'completed' ? 'badge-ok' : wo.status === 'in_progress' ? 'badge-info' : 'badge-off'}">${wo.status}</span></td>
      </tr>`).join('');
    
    const movHtml = (po.movements || []).map(m => `
      <tr>
        <td>${fmtDate(m.date)}</td>
        <td>${m.movement_type}</td>
        <td>${esc(m.item_name)}</td>
        <td class="num">${money(m.qty)}</td>
        <td class="num">${money(m.rate)}</td>
        <td>${esc(m.reference || '')}</td>
      </tr>`).join('');
    
    $('#pageBody').innerHTML = `
      <div class="card"><div class="card-header"><div class="card-title">Production Order — ${esc(po.order_number)}</div>
        <button class="btn btn-ghost btn-sm" onclick="app.goto('production-orders')">Back</button>
        ${po.status === 'planned' ? `<button class="btn btn-primary btn-sm" onclick="app.startProductionOrder(${po.id})">Start Production</button>` : ''}
      </div>
      <div class="card-body">
        <div class="form-grid" style="margin-bottom:16px">
          <div class="form-group"><label class="form-label">Product</label><div class="form-control" style="height:auto">${esc(po.product_name)}</div></div>
          <div class="form-group"><label class="form-label">Date</label><div class="form-control" style="height:auto">${fmtDate(po.date)}</div></div>
          <div class="form-group"><label class="form-label">Planned Qty</label><div class="form-control" style="height:auto">${money(po.planned_qty)}</div></div>
          <div class="form-group"><label class="form-label">Produced Qty</label><div class="form-control" style="height:auto">${money(po.produced_qty || 0)}</div></div>
          <div class="form-group"><label class="form-label">Status</label><div class="form-control" style="height:auto"><span class="badge ${po.status === 'completed' ? 'badge-ok' : po.status === 'in_progress' ? 'badge-info' : 'badge-off'}">${po.status}</span></div></div>
          <div class="form-group"><label class="form-label">Target Date</label><div class="form-control" style="height:auto">${fmtDate(po.target_date) || '—'}</div></div>
        </div>
        
        ${po.bom ? `<h4 style="margin:16px 0 8px">BOM: ${esc(po.bom.name)}</h4>` : ''}
        ${po.bom_items ? `<div class="table-wrap"><table class="data"><thead><tr><th>Component</th><th class="num">Required Qty</th><th>Unit</th></tr></thead><tbody>${itemsHtml}</tbody></table></div>` : ''}
        
        <h4 style="margin:16px 0 8px">Work Orders</h4>
        ${woHtml ? `<div class="table-wrap"><table class="data"><thead><tr><th>WO Number</th><th>Date</th><th>Operation</th><th>Work Center</th><th class="num">Planned</th><th class="num">Completed</th><th>Status</th></tr></thead><tbody>${woHtml}</tbody></table></div>` : '<div class="empty">No work orders yet.</div>'}
        
        <h4 style="margin:16px 0 8px">Material Movements</h4>
        ${movHtml ? `<div class="table-wrap"><table class="data"><thead><tr><th>Date</th><th>Type</th><th>Item</th><th class="num">Qty</th><th class="num">Rate</th><th>Reference</th></tr></thead><tbody>${movHtml}</tbody></table></div>` : '<div class="empty">No movements recorded.</div>'}
      </div></div>`;
  },
  
  async startProductionOrder(id) {
    try { await api('POST', `/production-orders/${id}/start`); toast('Production started', 'success'); this.render('production-orders'); }
    catch (e) { toast(e.message, 'error'); }
  },
  
  // Work Orders
  async pageWorkOrders() {
    const orders = await api('GET', `/companies/${state.companyId}/work-orders`);
    const rows = orders.map(wo => `
      <tr>
        <td>${esc(wo.wo_number)}</td>
        <td>${fmtDate(wo.date)}</td>
        <td>${esc(wo.po_number || '')}</td>
        <td>${esc(wo.operation)}</td>
        <td>${esc(wo.work_center || '')}</td>
        <td class="num">${money(wo.planned_qty)}</td>
        <td class="num">${money(wo.completed_qty || 0)}</td>
        <td><span class="badge ${wo.status === 'completed' ? 'badge-ok' : wo.status === 'in_progress' ? 'badge-info' : 'badge-off'}">${wo.status}</span></td>
        <td><div class="row-actions"><button class="btn ghost sm" onclick="app.editWorkOrder(${wo.id})">Edit</button></div></td>
      </tr>`).join('') || '<tr><td colspan="9" class="empty">No work orders.</td></tr>';
    
    $('#pageBody').innerHTML = `
      <div class="card"><div class="card-header"><div class="card-title">Work Orders</div>
        <button class="btn btn-primary btn-sm" onclick="app.workOrderForm()">+ New Work Order</button></div>
        <div class="card-body"><div class="table-wrap"><table class="data">
          <thead><tr><th>WO Number</th><th>Date</th><th>PO Number</th><th>Operation</th><th>Work Center</th><th class="num">Planned</th><th class="num">Completed</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div></div></div>`;
  },
  
  workOrderForm(wo = null) {
    const isEdit = !!wo;
    $('#modalTitle').textContent = isEdit ? 'Edit Work Order' : 'New Work Order';
    $('#modalBody').innerHTML = `<div class="form-grid">
      <div class="form-group"><label class="form-label">Date</label><input type="date" class="form-control" id="wo-date" value="${wo?.date || new Date().toISOString().slice(0,10)}" required></div>
      <div class="form-group"><label class="form-label">Operation</label><input class="form-control" id="wo-op" value="${esc(wo?.operation || '')}"></div>
      <div class="form-group"><label class="form-label">Work Center</label><input class="form-control" id="wo-wc" value="${esc(wo?.work_center || '')}"></div>
      <div class="form-group"><label class="form-label">Assigned To</label><input class="form-control" id="wo-assigned" value="${esc(wo?.assigned_to || '')}"></div>
      <div class="form-group"><label class="form-label">Planned Qty</label><input type="number" class="form-control" id="wo-qty" value="${wo?.planned_qty || 0}" step="0.01"></div>
      <div class="form-group"><label class="form-label">Completed Qty</label><input type="number" class="form-control" id="wo-completed" value="${wo?.completed_qty || 0}" step="0.01"></div>
      <div class="form-group"><label class="form-label">Status</label><select class="form-control" id="wo-status"><option value="pending" ${wo?.status === 'pending' ? 'selected' : ''}>Pending</option><option value="in_progress" ${wo?.status === 'in_progress' ? 'selected' : ''}>In Progress</option><option value="completed" ${wo?.status === 'completed' ? 'selected' : ''}>Completed</option><option value="cancelled" ${wo?.status === 'cancelled' ? 'selected' : ''}>Cancelled</option></select></div>
      <div class="form-group full"><label class="form-label">Notes</label><textarea class="form-control" id="wo-notes" rows="3">${esc(wo?.notes || '')}</textarea></div>
    </div><div class="form-actions"><button class="btn solid" onclick="app.saveWorkOrder(${isEdit ? wo.id : 'null'})">${isEdit ? 'Update' : 'Create'}</button></div>`;
    $('#modal').style.display = 'flex';
  },
  
  async saveWorkOrder(id) {
    try {
      const body = { date: $('#wo-date').value, operation: $('#wo-op').value, work_center: $('#wo-wc').value, assigned_to: $('#wo-assigned').value, planned_qty: parseFloat($('#wo-qty').value) || 0, completed_qty: parseFloat($('#wo-completed').value) || 0, status: $('#wo-status').value, notes: $('#wo-notes').value };
      if (id) await api('PUT', '/work-orders/' + id, body);
      else await api('POST', '/work-orders', body);
      $('#modal').style.display = 'none'; toast('Work order saved', 'success'); this.render('work-orders');
    } catch (e) { toast(e.message, 'error'); }
  },
  
  // Job Work
  async pageJobWork() {
    const [jwos, suppliers, items] = await Promise.all([
      api('GET', `/companies/${state.companyId}/job-work`),
      api('GET', `/companies/${state.companyId}/parties`).then(r => r.filter(p => p.party_type === 'supplier')),
      api('GET', `/companies/${state.companyId}/stock-items`),
    ]);
    
    const rows = jwos.map(j => `
      <tr>
        <td>${esc(j.jwo_number)}</td>
        <td>${fmtDate(j.date)}</td>
        <td>${esc(j.party_name)}</td>
        <td>${esc(j.item_name)}</td>
        <td>${esc(j.process_name || '')}</td>
        <td class="num">${money(j.qty_sent)}</td>
        <td class="num">${money(j.qty_received || 0)}</td>
        <td class="num">${money(j.amount || 0)}</td>
        <td><span class="badge ${j.status === 'completed' ? 'badge-ok' : j.status === 'received' ? 'badge-info' : j.status === 'sent' ? 'badge-warn' : 'badge-off'}">${j.status}</span></td>
        <td><div class="row-actions"><button class="btn ghost sm" onclick="app.editJobWork(${j.id})">Edit</button></div></td>
      </tr>`).join('') || '<tr><td colspan="10" class="empty">No job work orders.</td></tr>';
    
    $('#pageBody').innerHTML = `
      <div class="card"><div class="card-header"><div class="card-title">Job Work Orders</div>
        <button class="btn btn-primary btn-sm" onclick="app.jobWorkForm()">+ New Job Work</button></div>
        <div class="card-body"><div class="table-wrap"><table class="data">
          <thead><tr><th>JWO Number</th><th>Date</th><th>Job Worker</th><th>Item</th><th>Process</th><th class="num">Sent</th><th class="num">Received</th><th class="num">Amount</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div></div></div>`;
  },
  
  jobWorkForm(jwo = null) {
    const isEdit = !!jwo;
    $('#modalTitle').textContent = isEdit ? 'Edit Job Work' : 'New Job Work Order';
    $('#modalBody').innerHTML = `<div class="form-grid">
      <div class="form-group"><label class="form-label">Date</label><input type="date" class="form-control" id="jwo-date" value="${jwo?.date || new Date().toISOString().slice(0,10)}" required></div>
      <div class="form-group"><label class="form-label">Job Worker (Supplier)</label><select class="form-control" id="jwo-party" required>${state.parties.filter(p => p.party_type === 'supplier').map(s => `<option value="${s.id}" ${jwo?.party_ledger_id == s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></div>
      <div class="form-group"><label class="form-label">Item</label><select class="form-control" id="jwo-item" required>${state.stockItems.map(i => `<option value="${i.id}" ${jwo?.stock_item_id == i.id ? 'selected' : ''}>${esc(i.name)}</option>`).join('')}</select></div>
      <div class="form-group"><label class="form-label">Process</label><input class="form-control" id="jwo-process" value="${esc(jwo?.process_name || '')}" placeholder="e.g. Plating, Heat Treatment, Machining"></div>
      <div class="form-group"><label class="form-label">Qty Sent</label><input type="number" class="form-control" id="jwo-qty" value="${jwo?.qty_sent || 0}" step="0.01" min="0.01" required></div>
      <div class="form-group"><label class="form-label">Rate</label><input type="number" class="form-control" id="jwo-rate" value="${jwo?.rate || 0}" step="0.01"></div>
      <div class="form-group"><label class="form-label">Expected Date</label><input type="date" class="form-control" id="jwo-expected" value="${jwo?.expected_date || ''}"></div>
      <div class="form-group full"><label class="form-label">Reference</label><input class="form-control" id="jwo-ref" value="${esc(jwo?.reference || '')}"></div>
    </div><div class="form-actions"><button class="btn solid" onclick="app.saveJobWork(${isEdit ? jwo.id : 'null'})">${isEdit ? 'Update' : 'Create'}</button></div>`;
    $('#modal').style.display = 'flex';
  },
  
  async saveJobWork(id) {
    try {
      const body = { party_ledger_id: parseInt($('#jwo-party').value), stock_item_id: parseInt($('#jwo-item').value), process_name: $('#jwo-process').value, qty_sent: parseFloat($('#jwo-qty').value), rate: parseFloat($('#jwo-rate').value), date: $('#jwo-date').value, expected_date: $('#jwo-expected').value || null, reference: $('#jwo-ref').value };
      if (id) await api('PUT', '/job-work/' + id, body);
      else await api('POST', '/job-work', body);
      $('#modal').style.display = 'none'; toast('Job work order saved', 'success'); this.render('job-work');
    } catch (e) { toast(e.message, 'error'); }
  },
  
  // Production Cost Analysis
  async pageProductionCost() {
    const from = this.rangeFrom(), to = this.rangeTo();
    const d = await api('GET', '/reports/production-cost', null, { query: { company_id: state.companyId, from, to } });
    
    const rows = d.details.map(o => `
      <tr>
        <td>${esc(o.order_number)}</td>
        <td>${esc(o.product)}</td>
        <td class="num">${money(o.planned_qty)}</td>
        <td class="num">${money(o.produced_qty)}</td>
        <td class="num">${money(o.material_cost)}</td>
        <td class="num">${money(o.labour_cost)}</td>
        <td class="num">${money(o.overhead_cost)}</td>
        <td class="num"><b>${money(o.total_cost)}</b></td>
        <td class="num">${money(o.unit_cost)}</td>
      </tr>`).join('') || '<tr><td colspan="10" class="empty">No production orders in this period.</td></tr>';
    
    $('#pageBody').innerHTML = `
      <div class="feature-cards">
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-card"></use></svg></div><h3>Material Cost</h3><p style="font-family:var(--mono);font-size:18px">${money(d.total_material)}</p></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-currency"></use></svg></div><h3>Labour Cost</h3><p style="font-family:var(--mono);font-size:18px">${money(d.total_labour)}</p></div>
        <div class="feature-card"><div class="fc-icon"><svg class="icon" aria-hidden="true"><use href="#i-trend"></use></svg></div><h3>Overhead Cost</h3><p style="font-family:var(--mono);font-size:18px">${money(d.total_overhead)}</p></div>
      </div>
      <div class="card" style="margin-top:12px"><div class="card-header"><div class="card-title">Production Cost by Order</div>
        <div style="font-size:12px;color:var(--muted)">${fmtDate(from)} — ${fmtDate(to)}</div></div>
        <div class="card-body"><div class="table-wrap"><table class="data">
          <thead><tr><th>Order</th><th>Product</th><th class="num">Planned</th><th class="num">Produced</th><th class="num">Material</th><th class="num">Labour</th><th class="num">Overhead</th><th class="num">Total Cost</th><th class="num">Unit Cost</th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div></div></div>`;
  },
};

// ---------- boot ----------
app.init();
