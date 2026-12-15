/* ==========================================================================
   NexHigh Accounts — Sign-In JS
   ========================================================================== */

(function () {
const API = '/api';
const $ = (s, root = document) => root.querySelector(s);

if (!sessionStorage.getItem('nh_google_token')) { window.location.replace('/'); return; }

const signinForm = $('#signinForm');
const usernameInput = $('#username');
const passwordInput = $('#password');
const signinBtn = $('#signinBtn');
const authError = $('#authError');

function showError(msg) {
  authError.textContent = msg;
  authError.style.display = 'block';
}
function hideError() {
  authError.style.display = 'none';
}

// Visually pause sign-in with a live countdown after repeated failures.
function startPauseCountdown(seconds) {
  let left = Math.max(1, Math.ceil(Number(seconds) || 60));
  signinBtn.disabled = true;
  const tick = () => {
    const m = Math.floor(left / 60), s = left % 60;
    signinBtn.textContent = `Paused — ${m}:${String(s).padStart(2, '0')}`;
    if (left <= 0) {
      signinBtn.disabled = false;
      signinBtn.textContent = 'Sign In';
      hideError();
      return;
    }
    left--;
    setTimeout(tick, 1000);
  };
  tick();
}

async function checkPauseStatus(username) {
  if (!username) return;
  try {
    const res = await fetch(`${API}/security/pause-status?username=${encodeURIComponent(username)}`, {
      headers: { 'X-Google-Token': sessionStorage.getItem('nh_google_token') || '' },
    });
    const d = await res.json().catch(() => ({}));
    if (d.paused) {
      showError(`Sign-in paused after repeated failures. Try again in ${Math.ceil(d.retry_after / 60)} minute(s).`);
      startPauseCountdown(d.retry_after);
    } else if (d.failed_attempts > 0 && d.policy) {
      showError(`${d.failed_attempts} of ${d.policy.max_attempts} attempts used. ${d.policy.max_attempts - d.failed_attempts} remaining before a ${d.policy.lockout_minutes}-minute pause.`);
    }
  } catch (_) {}
}

usernameInput.addEventListener('blur', () => checkPauseStatus(usernameInput.value.trim()));

signinForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  hideError();
  const username = usernameInput.value.trim();
  const password = passwordInput.value;
  if (!username || !password) return showError('Please enter username and password');

  signinBtn.disabled = true;
  signinBtn.textContent = 'Signing in...';
  let pausedNow = false;

  try {
    const res = await fetch(`${API}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Google-Token': sessionStorage.getItem('nh_google_token') || '',
        'X-CSRF-Token': sessionStorage.getItem('nh_csrf') || '' },
      body: JSON.stringify({ username, password, website: document.getElementById('website')?.value || '' }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && data.code === 'GOOGLE_REQUIRED') { window.location.replace('/'); return; }
    if (res.status === 423 || res.status === 429) {
      try { await window.nhFirebaseLog?.('auto_pause_triggered', { username, retry_after: data.retry_after || 0 }); } catch (_) {}
      showError(`${data.error || 'Sign-in paused'}. Please wait before trying again.`);
      pausedNow = true;
      startPauseCountdown(data.retry_after || 60);
      return;
    }
    if (!res.ok) {
      if (data.remaining_attempts != null) showError(`${data.error} — ${data.remaining_attempts} attempt(s) left before a pause.`);
      throw new Error(data.error || 'Sign in failed');
    }

    try { await window.nhFirebaseLog?.('local_signin_success', { username: data.username, role: data.role, email: sessionStorage.getItem('nh_google_email') || '' }); } catch (_) {}
    sessionStorage.setItem('nh_token', data.token);
    sessionStorage.setItem('nh_user', data.username);
    sessionStorage.setItem('nh_role', data.role || 'user');
    sessionStorage.removeItem('nh_unlocked');
    window.location.href = '/app';
  } catch (err) {
    try { await window.nhFirebaseLog?.('local_signin_failure', { username, reason: String(err.message || 'invalid credentials') }); } catch (_) {}
    showError(err.message);
  } finally {
    if (!pausedNow) {
      signinBtn.disabled = false;
      signinBtn.textContent = 'Sign In';
    }
  }
});

// On load: if already signed in, go to app
async function bootCheck() {
  const token = sessionStorage.getItem('nh_token');
  if (!token) return; // stay on sign-in page
  const res = await fetch(`${API}/auth/session`, { headers: { Authorization: token } });
  if (res.ok) {
    const d = await res.json();
    if (d.authenticated) { if (d.role) sessionStorage.setItem('nh_role', d.role); if (d.user) sessionStorage.setItem('nh_user', d.user); window.location.href = '/app'; }
  }
}
bootCheck();
})();
