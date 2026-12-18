/**
 * NexHigh Secure Vault — client-side AES-256-GCM encryption.
 * Password never leaves the browser. Anyone with the .nexhigh-vault file
 * and the password can open it, on any device.
 */

const vault = {
  source: 'app',
  payload: null,
  decrypted: null,
  importing: false,

  switchTab(tab) {
    // Derive the active button from the tab name (not the global `event`,
    // which is Chromium-only and breaks in Firefox / programmatic calls).
    const tabs = [...document.querySelectorAll('.vtab')];
    const activeIndex = tab === 'open' ? 1 : 0;
    tabs.forEach((t, i) => {
      const active = i === activeIndex;
      t.classList.toggle('active', active);
      t.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    document.getElementById('tabCreate').style.display = tab === 'create' ? '' : 'none';
    document.getElementById('tabOpen').style.display = tab === 'open' ? '' : 'none';
  },

  setSource(src) {
    this.source = src;
    ['App', 'File', 'Paste'].forEach(s => {
      const b = document.getElementById('src' + s);
      if (b) b.classList.toggle('active', s.toLowerCase() === src);
    });
    document.getElementById('sourceApp').style.display = src === 'app' ? '' : 'none';
    document.getElementById('sourceFile').style.display = src === 'file' ? '' : 'none';
    document.getElementById('sourcePaste').style.display = src === 'paste' ? '' : 'none';
  },

  /** Write a status line with a consistent tone: 'ok', 'err' or neutral. */
  setStatus(id, tone, text) {
    const box = document.getElementById(id);
    if (!box) return;
    box.className = 'status-line' + (tone === 'ok' ? ' ok' : tone === 'err' ? ' err' : '');
    box.textContent = text || '';
  },

  async fetchData() {
    const btn = document.getElementById('fetchBtn');
    this.setStatus('fetchStatus', '', 'Fetching data…');
    btn.disabled = true;
    try {
      const token = sessionStorage.getItem('nh_token');
      const companyId = sessionStorage.getItem('nh_company') || (JSON.parse(sessionStorage.getItem('nh_companies') || '[]')[0] || {}).id;
      if (!token) { this.setStatus('fetchStatus', 'err', 'Sign in to the app first, then come back here.'); return; }
      const res = await fetch(`/api/vault/export${companyId ? '?company_id=' + companyId : ''}`, { headers: { Authorization: token, 'X-Google-Token': sessionStorage.getItem('nh_google_token') || '', 'X-Company-Id': companyId || '' } });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Fetch failed');
      this.payload = data;
      const records = Object.values(data.data || {}).reduce((s, a) => s + (a.length || 0), 0);
      const company = (data.company && data.company.name) || 'the selected company';
      this.setStatus('fetchStatus', 'ok', `Loaded ${records} records from ${company}.`);
      document.getElementById('vname').value = 'nexhigh-' + String(company).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    } catch (e) {
      this.setStatus('fetchStatus', 'err', e.message);
    } finally {
      btn.disabled = false;
    }
  },

  async getPayload() {
    if (this.source === 'app') return this.payload;
    if (this.source === 'paste') {
      try { return JSON.parse(document.getElementById('sourcePasteInput').value); }
      catch (e) { throw new Error('Invalid JSON in paste box'); }
    }
    if (this.source === 'file') {
      const f = document.getElementById('sourceFileInput').files[0];
      if (!f) throw new Error('Choose a JSON file first');
      return JSON.parse(await f.text());
    }
    return null;
  },

  passwordStrength(pw) {
    const row = document.getElementById('strengthRow');
    if (row) row.hidden = !pw;
    let score = 0;
    if (pw.length >= 8) score += 1;
    if (pw.length >= 12) score += 1;
    if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) score += 1;
    if (/\d/.test(pw)) score += 1;
    if (/[^A-Za-z0-9]/.test(pw)) score += 1;
    const pct = Math.min(100, score * 20);
    const color = pct < 40 ? '#ef4444' : pct < 70 ? '#f59e0b' : '#10b981';
    const label = score <= 1 ? 'Weak' : score <= 2 ? 'Fair' : score <= 3 ? 'Good' : score <= 4 ? 'Strong' : 'Excellent';
    const bar = document.getElementById('strengthBar');
    bar.innerHTML = `<div style="width:${pct}%;background:${color}"></div>`;
    document.getElementById('strengthText').textContent = pw ? label : '';
  },

  async deriveKey(password, salt, iterations = 210000) {
    const enc = new TextEncoder();
    const baseKey = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  },

  async createVault() {
    const btn = document.getElementById('createBtn');
    this.setStatus('createStatus', '', 'Preparing…');
    btn.disabled = true;
    try {
      const payload = await this.getPayload();
      if (!payload) throw new Error('No data selected');
      const pw = document.getElementById('vpass').value;
      const pw2 = document.getElementById('vpass2').value;
      if (!pw) throw new Error('Enter a password');
      if (pw.length < 6) throw new Error('Password must be at least 6 characters');
      if (pw !== pw2) throw new Error('Passwords do not match');

      this.setStatus('createStatus', '', 'Encrypting with AES-256-GCM…');
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const key = await this.deriveKey(pw, salt);
      const enc = new TextEncoder();
      const plaintext = enc.encode(JSON.stringify(payload));
      const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);

      const vaultFile = {
        format: 'nexhigh-secure-vault',
        version: 1,
        createdAt: new Date().toISOString(),
        iterations: 210000,
        salt: btoa(String.fromCharCode(...salt)),
        iv: btoa(String.fromCharCode(...iv)),
        ciphertext: btoa(String.fromCharCode(...new Uint8Array(ciphertext))),
        meta: {
          company: payload.company ? payload.company.name : 'Unknown',
          currency: payload.company ? payload.company.currency_symbol : '',
          records: Object.values(payload.data || {}).reduce((s, a) => s + (a.length || 0), 0),
        },
      };
      const blob = new Blob([JSON.stringify(vaultFile, null, 2)], { type: 'application/octet-stream' });
      const name = (document.getElementById('vname').value || 'nexhigh-vault') + '.nexhigh-vault';
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = name; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      this.setStatus('createStatus', 'ok', `Vault created: ${name} (${(blob.size / 1024).toFixed(1)} KB). Share the file and password separately.`);
    } catch (e) {
      this.setStatus('createStatus', 'err', e.message);
    } finally {
      btn.disabled = false;
    }
  },

  async openVault() {
    const btn = document.getElementById('openBtn');
    this.setStatus('openStatus', '', 'Reading vault file…');
    btn.disabled = true;
    try {
      const f = document.getElementById('vaultFileInput').files[0];
      if (!f) throw new Error('Choose a vault file first');
      const vf = JSON.parse(await f.text());
      if (vf.format !== 'nexhigh-secure-vault') throw new Error('Not a valid NexHigh vault file');
      const pw = document.getElementById('vopenPass').value;
      if (!pw) throw new Error('Enter the vault password');

      const meta = document.getElementById('vaultMeta');
      meta.style.display = 'block';
      const company = (vf.meta && vf.meta.company) || 'Unknown company';
      const records = (vf.meta && vf.meta.records) || 0;
      meta.innerHTML = `<b>${this.esc(company)}</b> · ${records} records · created ${new Date(vf.createdAt).toLocaleDateString()}`;

      this.setStatus('openStatus', '', 'Decrypting…');
      const salt = Uint8Array.from(atob(vf.salt), c => c.charCodeAt(0));
      const iv = Uint8Array.from(atob(vf.iv), c => c.charCodeAt(0));
      const ciphertext = Uint8Array.from(atob(vf.ciphertext), c => c.charCodeAt(0));
      const key = await this.deriveKey(pw, salt, vf.iterations || 210000);
      let plaintext;
      try {
        plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
      } catch (e) {
        this.setStatus('openStatus', 'err', 'Wrong password or corrupted file.');
        return;
      }
      const payload = JSON.parse(new TextDecoder().decode(plaintext));
      this.decrypted = payload;
      this.setStatus('openStatus', 'ok', 'Vault unlocked successfully.');
      this.renderVault(payload);
    } catch (e) {
      this.setStatus('openStatus', 'err', e.message);
    } finally {
      btn.disabled = false;
    }
  },

  renderVault(payload) {
    const c = document.getElementById('vaultContent');
    c.style.display = 'block';
    const data = payload.data || {};
    const total = Object.values(data).reduce((s, a) => s + (a.length || 0), 0);
    const company = payload.company || {};
    document.getElementById('vaultSummary').innerHTML = `
      <div class="pp"><div class="l">Company</div><div class="v" style="font-family:var(--sans);font-size:13px">${this.esc(company.name || '—')}</div></div>
      <div class="pp"><div class="l">Currency</div><div class="v">${this.esc(company.currency_symbol || '—')}</div></div>
      <div class="pp"><div class="l">Country</div><div class="v">${this.esc(company.country_code || '—')}</div></div>
      <div class="pp"><div class="l">Total records</div><div class="v">${total}</div></div>
      <div class="pp"><div class="l">Tax system</div><div class="v" style="font-family:var(--sans);font-size:13px">${this.esc(company.tax_name || '—')}</div></div>`;
    let html = '';
    for (const [table, rows] of Object.entries(data)) {
      if (!Array.isArray(rows) || !rows.length) continue;
      const keys = Object.keys(rows[0]).slice(0, 6);
      html += `<div class="vtable"><h3>${this.esc(table.replace(/_/g, ' '))} (${rows.length})</h3><table><thead><tr>${keys.map(k => `<th>${this.esc(String(k).replace(/_/g, ' '))}</th>`).join('')}</tr></thead><tbody>
        ${rows.slice(0, 20).map(r => `<tr>${keys.map(k => `<td>${this.esc(r[k])}</td>`).join('')}</tr>`).join('')}
        ${rows.length > 20 ? `<tr><td colspan="${keys.length}">… ${rows.length - 20} more rows</td></tr>` : ''}
      </tbody></table></div>`;
    }
    document.getElementById('vaultTables').innerHTML = html || '<p class="hint">No data tables in this vault.</p>';
    const zone = document.getElementById('importZone');
    zone.style.display = sessionStorage.getItem('nh_token') ? '' : 'none';
    document.getElementById('importConfirm').style.display = 'none';
  },

  downloadPlain() {
    if (!this.decrypted) return;
    const blob = new Blob([JSON.stringify(this.decrypted, null, 2)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'nexhigh-vault-data.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  },

  // Import replaces the open company's accounting data, so it takes an
  // explicit second step with the consequence spelled out.
  importIntoApp() {
    document.getElementById('importConfirm').style.display = 'block';
    const btn = document.getElementById('importConfirmBtn');
    if (btn) btn.focus();
  },

  cancelImport() {
    document.getElementById('importConfirm').style.display = 'none';
    const btn = document.getElementById('importBtn');
    if (btn) btn.focus();
  },

  async confirmImport() {
    if (this.importing) return;
    this.importing = true;
    const btn = document.getElementById('importConfirmBtn');
    btn.disabled = true;
    try {
      const token = sessionStorage.getItem('nh_token');
      const cid = sessionStorage.getItem('nh_company');
      if (!token || !cid) throw new Error('Sign in and select a company in the app first');
      const res = await fetch('/api/vault/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: token, 'X-Google-Token': sessionStorage.getItem('nh_google_token') || '', 'X-CSRF-Token': sessionStorage.getItem('nh_csrf') || '', 'X-Company-Id': cid },
        body: JSON.stringify({ payload: this.decrypted, mode: 'replace' }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Import failed');
      this.setStatus('openStatus', 'ok', `Imported ${data.imported} records into the app.`);
      this.cancelImport();
    } catch (e) {
      this.setStatus('openStatus', 'err', e.message);
    } finally {
      this.importing = false;
      btn.disabled = false;
    }
  },

  esc(v) { return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
};

// Password strength listener
document.getElementById('vpass').addEventListener('input', e => vault.passwordStrength(e.target.value));

// Be upfront when the "from this app" source cannot work: fetching needs a session.
(function () {
  if (sessionStorage.getItem('nh_token')) return;
  const btn = document.getElementById('fetchBtn');
  if (btn) btn.disabled = true;
  vault.setStatus('fetchStatus', '', 'You are not signed in. Use a JSON file or paste JSON instead, or sign in to the app and reload this page.');
})();
