/* ==========================================================================
   NexHigh Accounts — Auth JS (with CSRF railguards)
   ========================================================================== */

(function () {
const API = '/api';
const $ = (s, root = document) => root.querySelector(s);

// Hard gate: never show the unlock form unless Google sign-in was verified by the server.
const googleGateToken = sessionStorage.getItem('nh_google_token');
if (!googleGateToken) { window.location.replace('/'); return; }

const unlockForm = $('#unlockForm');
const passwordInput = $('#password');
const unlockBtn = $('#unlockBtn');
const authError = $('#authError');
const csrfInput = $('#csrf');

function showError(msg) {
  authError.textContent = msg;
  authError.style.display = 'block';
}
function hideError() {
  authError.style.display = 'none';
}

// Use the CSRF token bound to the verified Google session.
async function fetchCsrf() {
  const bound = sessionStorage.getItem('nh_csrf');
  if (bound) { csrfInput.value = bound; return; }
  try {
    const res = await fetch(`${API}/auth/csrf-token`);
    if (res.ok) {
      const d = await res.json();
      csrfInput.value = d.token;
    }
  } catch (_) {}
}

unlockForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  hideError();
  const password = passwordInput.value; // never alter a secret; leading/trailing spaces are significant
  if (!password) return showError('Please enter your master password');

  unlockBtn.disabled = true;
  unlockBtn.textContent = 'Unlocking...';

  try {
    const res = await fetch(`${API}/auth/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfInput.value, 'X-Google-Token': googleGateToken || '' },
      body: JSON.stringify({ password, csrf: csrfInput.value, website: document.getElementById('website')?.value || '' }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && data.code === 'GOOGLE_REQUIRED') { window.location.replace('/'); return; }
    if (!res.ok) throw new Error(data.error || 'Unlock failed');
    // First-install: no administrator exists yet — require explicit setup.
    if (data.needs_setup) { window.location.href = '/setup'; return; }

    try { await window.nhFirebaseLog?.('master_unlock_success', { email: sessionStorage.getItem('nh_google_email') || '' }); } catch (_) {}
    // Store master password key for reference (not used after this point)
    sessionStorage.setItem('nh_unlocked', '1');
    // Go to sign-in page — user signs in with their account password
    window.location.href = '/signin';
  } catch (err) {
    try { await window.nhFirebaseLog?.('master_unlock_failure', { reason: String(err.message || 'incorrect password') }); } catch (_) {}
    showError(err.message);
  } finally {
    unlockBtn.disabled = false;
    unlockBtn.textContent = 'Unlock & Open';
    fetchCsrf(); // rotate CSRF on next load
  }
});

// On load: if already signed in, go straight to app
async function bootCheck() {
  const token = sessionStorage.getItem('nh_token');
  if (!token) { fetchCsrf(); return; }
  const res = await fetch(`${API}/auth/session`, { headers: { Authorization: token } });
  if (res.ok) {
    const d = await res.json();
    if (d.authenticated) {
      sessionStorage.setItem('nh_token', token);
      sessionStorage.removeItem('nh_unlocked');
      window.location.href = '/app';
    }
  }
}
bootCheck();
})();
