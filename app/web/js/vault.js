/**
 * NexHigh Secure Vault — client-side AES-256-GCM encryption.
 * Password never leaves the browser. Anyone with the .nexhigh-vault file
 * and the password can open it, on any device.
 */

const vault = {
  source: 'app',
  payload: null,
  decrypted: null,

  switchTab(tab) {
    // Derive the active button from the tab name (not the global `event`,
    // which is Chromium-only and breaks in Firefox / programmatic calls).
    const tabs = [...document.querySelectorAll('.vtab')];
    const activeIndex = tab === 'open' ? 1 : 0;
    tabs.forEach((t, i) => t.classList.toggle('active', i === activeIndex));
    document.getElementById('tabCreate').style.display = tab === 'create' ? '' : 'none';
    document.getElementById('tabOpen').style.display = tab === 'open' ? '' : 'none';
  },

  setSource(src) {
    this.source = src;
    ['App','File','Paste'].forEach(s => {
      const b = document.getElementById('src' + s);
      if (b) b.classList.toggle('active', s.toLowerCase() === src);
    });
    document.getElementById('sourceApp').style.display = src === 'app' ? '' : 'none';
    document.getElementById('sourceFile').style.display = src === 'file' ? '' : 'none';
    document.getElementById('sourcePaste').style.display = src === 'paste' ? '' : 'none';
  },

  async fetchData() {
    const st = document.getElementById('fetchStatus');
    st.className = 'status-line'; st.textContent = 'Fetching data…';
    try {
      const token = sessionStorage.getItem('nh_token');
      const companyId = sessionStorage.getItem('nh_company') || (JSON.parse(sessionStorage.getItem('nh_companies') || '[]')[0] || {}).id;
      if (!token) { st.className='status-line err'; st.textContent='Sign in to the app first, then come back here.'; return; }
      const res = await fetch(`/api/vault/export${companyId ? '?company_id=' + companyId : ''}`, { headers: { Authorization: token, 'X-Google-Token': sessionStorage.getItem('nh_google_token') || '', 'X-Company-Id': companyId || '' } });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Fetch failed');
      this.payload = data;
      st.className = 'status-line ok';
      st.textContent = `✓ Loaded ${Object.values(data.data || {}).reduce((s,a)=>s + (a.length||0), 0)} records from ${data.company.name}.`;
      document.getElementById('vname').value = 'nexhigh-' + (data.company.name || 'vault').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
    } catch (e) { st.className='status-line err'; st.textContent = e.message; }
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
    document.getElementById('strengthText').textContent = label;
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
    const st = document.getElementById('createStatus');
    st.className='status-line'; st.textContent='Preparing…';
    try {
      const payload = await this.getPayload();
      if (!payload) throw new Error('No data selected');
      const pw = document.getElementById('vpass').value;
      const pw2 = document.getElementById('vpass2').value;
      if (!pw) throw new Error('Enter a password');
      if (pw.length < 6) throw new Error('Password must be at least 6 characters');
      if (pw !== pw2) throw new Error('Passwords do not match');

      st.textContent='Encrypting with AES-256-GCM…';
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
          records: Object.values(payload.data || {}).reduce((s,a)=>s + (a.length||0), 0),
        },
      };
      const blob = new Blob([JSON.stringify(vaultFile, null, 2)], { type: 'application/octet-stream' });
      const name = (document.getElementById('vname').value || 'nexhigh-vault') + '.nexhigh-vault';
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = name; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      st.className='status-line ok';
      st.textContent = `✓ Vault created: ${name} (${(blob.size/1024).toFixed(1)} KB). Share the file and password separately.`;
    } catch (e) { st.className='status-line err'; st.textContent = e.message; }
  },

  async openVault() {
    const st = document.getElementById('openStatus');
    st.className='status-line'; st.textContent='Reading vault file…';
    try {
      const f = document.getElementById('vaultFileInput').files[0];
      if (!f) throw new Error('Choose a vault file first');
      const vf = JSON.parse(await f.text());
      if (vf.format !== 'nexhigh-secure-vault') throw new Error('Not a valid NexHigh vault file');
      const pw = document.getElementById('vopenPass').value;
      if (!pw) throw new Error('Enter the vault password');

      const meta = document.getElementById('vaultMeta');
      meta.style.display='block';
      meta.innerHTML = `<b>${vf.meta?.company || 'Unknown company'}</b> · ${vf.meta?.records || 0} records · created ${new Date(vf.createdAt).toLocaleDateString()}`;

      st.textContent='Decrypting…';
      const salt = Uint8Array.from(atob(vf.salt), c => c.charCodeAt(0));
      const iv = Uint8Array.from(atob(vf.iv), c => c.charCodeAt(0));
      const ciphertext = Uint8Array.from(atob(vf.ciphertext), c => c.charCodeAt(0));
      const key = await this.deriveKey(pw, salt, vf.iterations || 210000);
      let plaintext;
      try {
        plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
      } catch (e) {
        st.className='status-line err'; st.textContent='Wrong password or corrupted file.';
        return;
      }
      const payload = JSON.parse(new TextDecoder().decode(plaintext));
      this.decrypted = payload;
      st.className='status-line ok'; st.textContent='✓ Vault unlocked successfully.';
      this.renderVault(payload);
    } catch (e) { st.className='status-line err'; st.textContent = e.message; }
  },

  renderVault(payload) {
    const c = document.getElementById('vaultContent');
    c.style.display = 'block';
    const data = payload.data || {};
    const total = Object.values(data).reduce((s,a)=>s + (a.length||0), 0);
    document.getElementById('vaultSummary').innerHTML = `
      <div class="pp"><div class="l">Company</div><div class="v" style="font-family:var(--serif);font-size:14px">${this.esc(payload.company?.name || '—')}</div></div>
      <div class="pp"><div class="l">Currency</div><div class="v">${this.esc(payload.company?.currency_symbol || '—')}</div></div>
      <div class="pp"><div class="l">Country</div><div class="v">${this.esc(payload.company?.country_code || '—')}</div></div>
      <div class="pp"><div class="l">Total Records</div><div class="v">${total}</div></div>
      <div class="pp"><div class="l">Tax System</div><div class="v" style="font-family:var(--serif);font-size:14px">${this.esc(payload.company?.tax_name || '—')}</div></div>`;
    let html = '';
    for (const [table, rows] of Object.entries(data)) {
      if (!Array.isArray(rows) || !rows.length) continue;
      const keys = Object.keys(rows[0]).slice(0, 6);
      html += `<div class="vtable"><h3>${this.esc(table.replace(/_/g,' '))} (${rows.length})</h3><table><thead><tr>${keys.map(k=>`<th>${this.esc(k)}</th>`).join('')}</tr></thead><tbody>
        ${rows.slice(0,20).map(r=>`<tr>${keys.map(k=>`<td>${this.esc(r[k])}</td>`).join('')}</tr>`).join('')}
        ${rows.length>20?`<tr><td colspan="${keys.length}">… ${rows.length-20} more rows</td></tr>`:''}
      </tbody></table></div>`;
    }
    document.getElementById('vaultTables').innerHTML = html || '<p class="hint">No data tables in this vault.</p>';
    document.getElementById('importBtn').style.display = sessionStorage.getItem('nh_token') ? '' : 'none';
  },

  downloadPlain() {
    if (!this.decrypted) return;
    const blob = new Blob([JSON.stringify(this.decrypted, null, 2)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'nexhigh-vault-data.json'; a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  },

  async importIntoApp() {
    const st = document.getElementById('openStatus');
    if (!confirm('Import this vault into the currently selected company? Existing data may be replaced.')) return;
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
      st.className='status-line ok'; st.textContent = `✓ Imported ${data.imported} records into the app.`;
    } catch (e) { st.className='status-line err'; st.textContent = e.message; }
  },

  esc(v) { return String(v == null ? '' : v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
};

// Password strength listener
document.getElementById('vpass').addEventListener('input', e => vault.passwordStrength(e.target.value));
