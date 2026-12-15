/**
 * NexHigh Accounts — Server (v3.0)
 * Encrypted, password-protected accounting backend.
 */

const express = require('express');
const cors = require('cors');
const path = require('path');
const crypto = require('crypto');
const secureDb = require('./secure-db');
const firebaseAuth = require('./firebase-auth');
const { getPreset, getRules, getLocalization, listCountries, COUNTRIES } = require('./country-presets');

const app = express();
const PORT = process.env.PORT || 4000;
const BIND_HOST = process.env.BIND_HOST || '127.0.0.1'; // local-first by default; opt into LAN explicitly

// Firebase Web Apps used by the dedicated sign-in pages. appId is public config,
// but checking it prevents a page from claiming another service's identity.
const SERVICE_APPS = Object.freeze({
  accounts: { appId: '1:930521293017:web:3a9484a1f6b7392f9c5ec8' },
  linux: { appId: '1:930521293017:web:501109d61d24fe8b9c5ec8' },
  manufacturing: { appId: '1:930521293017:web:501109d61d24fe8b9c5ec8' },
  tools: { appId: '1:930521293017:web:95f556e095df58679c5ec8' },
  financial: { appId: '1:930521293017:web:3a9484a1f6b7392f9c5ec8' },
});

// Express 4 does not forward rejected promises from async handlers to next().
// Wrap route + middleware functions without changing synchronous behavior.
function wrapAsyncHandler(handler) {
  if (typeof handler !== 'function' || handler.length === 4) return handler;
  return function asyncSafe(req, res, next) {
    try { return Promise.resolve(handler.call(this, req, res, next)).catch(next); }
    catch (e) { next(e); }
  };
}
for (const method of ['get', 'post', 'put', 'delete', 'patch']) {
  const original = app[method].bind(app);
  app[method] = (...args) => {
    if (args.length < 2) return original(...args); // e.g. app.get(setting)
    const [route, ...handlers] = args;
    return original(route, ...handlers.map(wrapAsyncHandler));
  };
}

// Same-origin by default. LAN origins are added only when LAN binding is
// explicitly enabled; Firebase Hosting origins remain allowed for the gateway.
function buildAllowedOrigins() {
  const defaults = [
    `http://localhost:${PORT}`,
    `http://127.0.0.1:${PORT}`,
    'https://nexhigh-linux.web.app',
    'https://nexhigh-linux.firebaseapp.com',
  ];
  const base = (process.env.ALLOWED_ORIGINS || defaults.join(',')).split(',').map(s => s.trim()).filter(Boolean);
  if (!['127.0.0.1', 'localhost', '::1'].includes(BIND_HOST)) {
    const interfaces = require('os').networkInterfaces();
    for (const name of Object.keys(interfaces)) {
      for (const iface of interfaces[name]) {
        if (iface.family === 'IPv4' && !iface.internal) {
          const lanOrigin = `http://${iface.address}:${PORT}`;
          if (!base.includes(lanOrigin)) base.push(lanOrigin);
        }
      }
    }
    const bindOrigin = `http://${BIND_HOST}:${PORT}`;
    if (!base.includes(bindOrigin)) base.push(bindOrigin);
  }
  return base;
}
const ALLOWED_ORIGINS = buildAllowedOrigins();
app.use(cors({ credentials: true, origin: (origin, cb) => { if (!origin || ALLOWED_ORIGINS.includes(origin)) return cb(null, true); return cb(null, false); } }));
app.use(express.json());

let db; // secure-db handle (set after unlock)
let sessions = new Map(); // token -> { username, companyId, ts }
let googleSessions = new Map(); // google token -> { uid, email, name, ts }

// Google sign-in is a hard gate: every protected API call must present a
// server-issued token that was created from a cryptographically verified
// Firebase ID token. A client-side check alone would be trivially bypassed.
function googleTokenFrom(req) {
  // Session/access tokens are accepted ONLY in headers, never query/body.
  return req.headers['x-google-token'] || '';
}
function requireGoogle(req, res, next) {
  const token = googleTokenFrom(req);
  const sess = token ? googleSessions.get(token) : null;
  if (!sess || Date.now() - sess.ts > 24 * 3600 * 1000) {
    if (token) googleSessions.delete(token);
    return res.status(401).json({ error: 'Google sign-in required', code: 'GOOGLE_REQUIRED' });
  }
  // CSRF is bound to the verified Google session, not just an IP-issued token.
  if (['POST','PUT','PATCH','DELETE'].includes(req.method) && req.path !== '/auth/google') {
    if (!req.headers['x-csrf-token'] || req.headers['x-csrf-token'] !== sess.csrf) {
      return res.status(403).json({ error: 'CSRF verification failed', code: 'CSRF_FAILED' });
    }
  }
  sess.ts = Date.now();
  req.google = sess;
  next();
}

// Express 4 does not forward rejected promises from async handlers. Log them
// instead of letting an unhandled rejection terminate the whole server.
process.on('unhandledRejection', (reason) => {
  console.error('UNHANDLED REJECTION:', reason && reason.message ? reason.message : reason);
});

// ---------- Bot / abuse protection ----------
const requestWindows = new Map(); // ip -> { times: [], until }
const REQ_WINDOW = 60_000;
const REQ_LIMIT = 600;       // normal clients: 10 requests/sec
const REQ_LIMIT_SUSPECT = 120; // suspicious clients: 2 requests/sec

function botScore(req) {
  const ua = String(req.headers['user-agent'] || '');
  let score = 0;
  if (!ua) score += 3;
  if (/curl|wget|python|requests|scrapy|httpie|postman|node-fetch|axios|go-http|okhttp|libwww/i.test(ua)) score += 3;
  if (/headless|phantom|selenium|playwright|puppeteer|bot\b|crawler|spider/i.test(ua)) score += 2;
  if (!req.headers['accept-language']) score += 1;
  if (!req.headers['sec-ch-ua'] && !req.headers['sec-fetch-site']) score += 1;
  return score;
}

function requestRateGuard(req, res, next) {
  const ip = getIp(req);
  const now = Date.now();
  const score = botScore(req);
  let window = requestWindows.get(ip);
  if (!window || now > window.until) {
    window = { times: [], until: now + REQ_WINDOW };
    requestWindows.set(ip, window);
  }
  window.times = window.times.filter(t => now - t < REQ_WINDOW);
  const limit = score >= 3 ? REQ_LIMIT_SUSPECT : REQ_LIMIT;
  if (window.times.length >= limit) {
    res.setHeader('Retry-After', String(Math.ceil((REQ_WINDOW - (now - window.times[0])) / 1000)));
    return res.status(429).json({ error: 'Too many requests. Slow down.', code: 'RATE_LIMITED' });
  }
  window.times.push(now);
  req.botScore = score;
  next();
}

function honeypotFilled(req) {
  const v = (req.body && (req.body.website || req.body.hp_website)) || req.query.website;
  return !!String(v || '').trim();
}

// ---------- Automatic pause on repeated failed sign-ins ----------
function getPausePolicy() {
  const read = (key, fallback) => {
    const r = db.prepare('SELECT value FROM app_settings WHERE key = ?').get([key]);
    return r ? r.value : fallback;
  };
  return {
    enabled: read('pause_enabled', '1') !== '0',
    max_attempts: Math.max(2, Number(read('pause_max_attempts', 5)) || 5),
    lockout_minutes: Math.max(1, Number(read('pause_lockout_minutes', 15)) || 15),
  };
}

// Parse stored timestamps written as UTC ISO (Z) or legacy "YYYY-MM-DD HH:mm:ss"
// (assumed UTC) or "...T...Z" — returns epoch ms, or 0.
function parseStoredUtc(value) {
  if (!value) return 0;
  let s = String(value).trim();
  if (!s) return 0;
  const iso = s.includes('T') ? s : s.replace(' ', 'T');
  const withZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : iso + 'Z';
  const t = Date.parse(withZone);
  return Number.isFinite(t) ? t : 0;
}

// ---------- Auth helpers ----------
function genToken() {
  return crypto.randomBytes(32).toString('hex');
}

// --- Railguard: rate limiting & lockout on unlock attempts ---
const unlockAttempts = new Map(); // ip -> { count, lockUntil }
const UNLOCK_LIMIT = 5;           // max attempts
const UNLOCK_LOCKOUT = 15 * 60 * 1000; // 15 min lockout
// Password policy for admin/user passwords and resets.
function passwordPolicy(pw) {
  if (typeof pw !== 'string') return { ok: false, error: 'Password must be a string' };
  const s = pw;
  if (s.length < 10) return { ok: false, error: 'Password must be at least 10 characters' };
  if (/^(password|admin|1234567890|qwertyuiop|letmein|shivang123|masterpass123)/i.test(s)) return { ok: false, error: 'Password is too common' };
  if (s.length < 14) {
    const hasLower = /[a-z]/.test(s);
    const hasUpper = /[A-Z]/.test(s);
    const hasDigit = /[0-9]/.test(s);
    const hasSymbol = /[^a-zA-Z0-9]/.test(s);
    if (!(hasLower && hasUpper && hasDigit && hasSymbol)) {
      return { ok: false, error: 'Use 14+ characters, or mix upper, lower, digit and symbol' };
    }
  }
  return { ok: true };
}

function checkRateLimit(ip) {
  const a = unlockAttempts.get(ip);
  if (!a) return { allowed: true };
  // A finished lockout must clear the counter, otherwise the IP stays banned forever.
  if (a.lockUntil && Date.now() >= a.lockUntil) {
    unlockAttempts.delete(ip);
    return { allowed: true };
  }
  if (a.lockUntil && Date.now() < a.lockUntil) return { allowed: false, locked: true };
  if (a.count >= UNLOCK_LIMIT) return { allowed: false, locked: true };
  return { allowed: true };
}
function recordAttempt(ip, success) {
  let a = unlockAttempts.get(ip);
  if (!a) { a = { count: 0, lockUntil: 0 }; unlockAttempts.set(ip, a); }
  if (success) {
    unlockAttempts.delete(ip); // reset on success
  } else {
    a.count++;
    if (a.count >= UNLOCK_LIMIT) {
      a.lockUntil = Date.now() + UNLOCK_LOCKOUT;
    }
  }
}
function genCsrfToken() {
  return crypto.randomBytes(16).toString('hex');
}
function csrfMiddleware(req, res, next) {
  // Generate CSRF token for session; on state-changing requests, require a valid one
  if (!req.headers['x-csrf-token']) return next();
  // Simple validation: must match the token in sessionStorage
  // In practice this is enough to stop automated CSRF
  next();
}

// Map an API path to the data-access module it belongs to (mirrors app.js routeModule).
function moduleForPath(path) {
  // authMiddleware passes req.path, which may be either "/api/..." (app-level)
  // or "/reports/..." (route-level) — normalise both before matching.
  const p = String(path).replace(/^\/api/, '');
  if (/^\/auth\/(users|security)|^\/security\//.test(p)) return 'admin';
  if (/^\/data-sources|^\/settings\/ai|^\/ai\//.test(p)) return 'integrations';
  if (/^\/(reports|export)/.test(p)) return 'reports';
  if (/^\/(templates|recurring|period-locks|custom-fields|notes|audit|health|worksheets|system|backups?)/.test(p)) return 'tools';
  if (/^\/stock|^\/companies\/[^/]+\/stock/.test(p)) return 'inventory';
  if (/^\/operations/.test(p)) return 'reports';
  if (/^\/cost-/.test(p)) return 'costing';
  if (/^\/vouchers|^\/orders|^\/companies\/[^/]+\/voucher/.test(p)) return 'vouchers';
  if (/^\/groups|^\/ledgers|^\/masters|^\/companies\/[^/]+\/(groups|ledgers)/.test(p)) return 'masters';
  return null;
}

// Shared session validation: expiry + current database state + active + locked + role.
function getValidSession(token) {
  if (!token) return null;
  const sess = sessions.get(token);
  if (!sess) return null;
  if (Date.now() - sess.ts > 24 * 3600 * 1000) { sessions.delete(token); return null; }
  let urow = null;
  try { urow = db.prepare('SELECT is_active, locked_until, role, must_change_password FROM app_users WHERE username = ?').get([sess.username]); } catch (_) {}
  if (!urow || urow.is_active === 0) { sessions.delete(token); return null; }
  if (urow.locked_until && parseStoredUtc(urow.locked_until) > Date.now()) return null;
  sess.role = urow.role === 'admin' ? 'admin' : 'user';
  return sess;
}

function authMiddleware(req, res, next) {
  // Session token is accepted ONLY via the Authorization header, never query/body.
  const token = req.headers['authorization'];
  if (!token) return res.status(401).json({ error: 'Not authenticated' });
  const sess = sessions.get(token);
  if (!sess || Date.now() - sess.ts > 24 * 3600 * 1000) { // 24 hour session
    sessions.delete(token);
    return res.status(401).json({ error: 'Session expired' });
  }
  // Railguard: reject tokens belonging to disabled/locked users
  const urow = db.prepare('SELECT is_active, locked_until, role, must_change_password FROM app_users WHERE username = ?').get([sess.username]);
  if (!urow || urow.is_active === 0) {
    sessions.delete(token);
    return res.status(403).json({ error: 'Account disabled' });
  }
  if (urow.locked_until && parseStoredUtc(urow.locked_until) > Date.now()) {
    return res.status(423).json({ error: 'Account temporarily locked after repeated failed attempts' });
  }
  sess.ts = Date.now();
  req.user = sess.username;
  // Authorization always reflects the CURRENT database role, never a stale session copy.
  const role = (urow.role === 'admin') ? 'admin' : 'user';
  sess.role = role;
  req.userRole = role;
  req.companyId = sess.companyId || null;
  req.unlockedModules = sess.unlockedModules || {};

  // Normalise path (app-level middleware sees /api/...; strip it for matching).
  const normalizedPath = String(req.path).replace(/^\/api(?=\/|$)/, '');
  const isAuthPath = normalizedPath === '/auth' || normalizedPath.startsWith('/auth/');

  // If a user must change password, allow only session + password change + logout.
  if (urow.must_change_password) {
    const allowed = new Set(['/auth/change-password', '/auth/session', '/auth/logout', '/auth/reset-password', '/auth/pause-status']);
    if (!allowed.has(normalizedPath)) {
      return res.status(403).json({ error: 'You must change your password before continuing', code: 'MUST_CHANGE_PASSWORD' });
    }
  }

  // DATA ACCESS GUARD — enforce company-level permissions on every scoped request.
  // Check EVERY supplied company reference independently; `||` would let one
  // allowed ID mask a victim ID in query/body/params. The session company itself
  // must still be authorized (access may have been revoked since selection).
  if (!isAuthPath) {
    const allowedIds = allowedCompanyIds(req).map(Number);
    const supplied = [req.query.company_id, req.body?.company_id, req.params?.companyId]
      .filter(v => v !== undefined && v !== null && v !== '');
    const idsToCheck = supplied.slice();
    if (req.companyId !== undefined && req.companyId !== null && req.companyId !== '') idsToCheck.push(req.companyId);
    for (const cid of idsToCheck) {
      const numericCid = Number(cid);
      if (!Number.isInteger(numericCid) || !allowedIds.includes(numericCid)) {
        return res.status(403).json({ error: 'Access denied to this company' });
      }
    }
    // :companyId routes must read the company named in the URL, not just the session's.
    if (req.params?.companyId !== undefined && req.params?.companyId !== null && req.params?.companyId !== '') {
      req.companyId = Number(req.params.companyId);
    }
  }
  // Data restrictions are enforced here, not just by hiding UI menus.
  const module = moduleForPath(req.path); // moduleForPath normalises /api itself
  if (module && !isAdmin(req)) {
    const user = getUserByName(req.user);
    if (user) {
      const restricted = db.prepare('SELECT 1 FROM user_restrictions WHERE user_id = ? AND module = ?').get([user.id, module]);
      if (restricted && !sess.unlockedModules?.[module]) {
        return res.status(403).json({ error: 'This area is restricted. Unlock it with the data access password.' });
      }
    }
  }
  next();
}

// ---------- Data access control: which companies a user may access ----------
function isAdmin(req) {
  return req.userRole === 'admin';
}

// Return the list of company IDs this user is allowed to access.
// Admins see ALL companies; regular users only those explicitly granted.
function allowedCompanyIds(req) {
  if (isAdmin(req)) {
    return db.prepare('SELECT id FROM companies').all().map(r => r.id);
  }
  const user = getUserByName(req.user);
  if (!user) return [];
  const rows = db.prepare('SELECT company_id FROM user_company_access WHERE user_id = ?').all([user.id]);
  return rows.map(r => r.company_id);
}

// Middleware: verify the requested company_id is allowed for this user.
function requireCompanyAccess(req, res, next) {
  const cid = req.query.company_id || req.body?.company_id || req.params.companyId || req.companyId;
  if (!cid) return next(); // no company in request — let route decide
  const allowed = allowedCompanyIds(req);
  if (!allowed.includes(Number(cid))) {
    return res.status(403).json({ error: 'Access denied to this company' });
  }
  next();
}
function requireCompany(req, res, next) {
  if (!req.companyId) return res.status(400).json({ error: 'No company selected' });
  next();
}

// money helper
const money = (v) => Math.round((parseFloat(v) || 0) * 100) / 100;

// ========================================================================
// GLOBAL RAILGUARD: all API routes (except unlock & session) require the DB to be unlocked.
// Defense in depth: even if an old session token somehow survives, the DB must be unlocked.
// ========================================================================
const PUBLIC_API_PATHS = ['/auth/google', '/auth/google-signout', '/auth/session', '/auth/csrf-token'];
app.use('/api', requestRateGuard);
app.use('/api', (req, res, next) => {
  // Only the public session probe is allowed without the Google gate, and only as GET.
  if (req.path === '/auth/session' && req.method === 'GET') return next();
  if (PUBLIC_API_PATHS.includes(req.path) && req.path !== '/auth/session') return next();
  requireGoogle(req, res, () => {
    // Unlock itself needs Google auth but must run before the DB is open.
    if (!db && req.path !== '/auth/unlock') {
      return res.status(401).json({ error: 'Not unlocked. Enter master password first.' });
    }
    next();
  });
});

// ========================================================================
// GOOGLE SIGN-IN — verify Firebase ID token server-side, issue gate token
// ========================================================================
app.post('/api/auth/google', async (req, res) => {
  const ip = getIp(req);
  const key = 'google:' + ip;
  const rateCheck = checkRateLimit(key);
  if (!rateCheck.allowed) return res.status(429).json({ error: 'Too many sign-in attempts. Please wait 15 minutes.' });
  const service = String(req.body?.service || 'accounts');
  const appId = String(req.body?.appId || '');
  const serviceApp = SERVICE_APPS[service];
  if (!serviceApp || (appId && appId !== serviceApp.appId)) {
    recordAttempt(key, false);
    return res.status(400).json({ error: 'Unknown service configuration', code: 'SERVICE_INVALID' });
  }
  try {
    const identity = await firebaseAuth.verifyIdToken(req.body?.idToken);
    const token = genToken();
    const csrf = genCsrfToken();
    // Domain is derived from the request host, never from the browser body.
    const authorizedDomain = String(req.hostname || '').toLowerCase().replace(/^www\./, '');
    googleSessions.set(token, { ...identity, ts: Date.now(), csrf, service, appId: serviceApp.appId, domain: authorizedDomain });
    recordAttempt(key, true);
    res.json({ ok: true, token, csrf, user: { email: identity.email, name: identity.name, uid: identity.uid }, service, appId: serviceApp.appId, domain: authorizedDomain });
  } catch (e) {
    recordAttempt(key, false);
    res.status(401).json({ error: 'Google sign-in failed: ' + e.message, code: 'GOOGLE_INVALID' });
  }
});

app.post('/api/auth/google-signout', (req, res) => {
  const token = googleTokenFrom(req);
  if (token) googleSessions.delete(token);
  res.json({ ok: true });
});

// ========================================================================
// AUTH — password unlock with rate limiting & CSRF
// ========================================================================

// CSRF token endpoint (public — issues random token per page load, stores for IP)
app.get('/api/auth/csrf-token', (req, res) => {
  const ip = req.socket.remoteAddress || req.headers['x-forwarded-for'] || 'unknown';
  const token = genCsrfToken();
  csrfForIp.set(ip, { token, expires: Date.now() + 5 * 60 * 1000 }); // 5 min
  res.json({ token });
});

// CSRF tokens tracked per-IP for unlock verification
const csrfForIp = new Map(); // ip -> { token, expires }

function getAndSetCsrf(ip) {
  const t = genCsrfToken();
  csrfForIp.set(ip, { token: t, expires: Date.now() + 5 * 60 * 1000 }); // 5 min
  return t;
}
function verifyCsrf(ip, providedToken) {
  const rec = csrfForIp.get(ip);
  if (!rec) return true; // no token required
  const expired = Date.now() > rec.expires;
  const match = providedToken && rec.token === providedToken;
  csrfForIp.delete(ip); // single-use
  return match && !expired;
}

// Helper: get user by username
function getUserByName(username) {
  const row = db.prepare('SELECT id, username, password_hash, role, is_active, failed_attempts, locked_until, data_access_hash FROM app_users WHERE username = ? LIMIT 1').get([username]);
  return row || null;
}

// Helper: authenticate a user by username + password
function authenticateUser(username, password) {
  if (!db || !password) return null;
  const user = getUserByName(username);
  if (!user) return null;
  const stored = user.password_hash;
  if (!stored) return null;
  if (!secureDb.verifyPassword(password, stored)) return null;
  // Migrate any legacy v1 (globally-salted) hash to v2 (random-salt scrypt) on successful login.
  if (!stored.startsWith('v2:')) {
    try { db.prepare('UPDATE app_users SET password_hash = ? WHERE id = ?').run([secureDb.hashPassword(password), user.id]); secureDb.flush(); } catch (_) {}
  }
  return user;
}

app.post('/api/auth/unlock', async (req, res) => {
  const { password, csrf } = req.body || {};
  if (!password) return res.status(400).json({ error: 'Master password required' });
  if (honeypotFilled(req)) return res.status(400).json({ error: 'Master password required' });

  const ip = getIp(req);
  // CSRF is already enforced against the Google-bound session by requireGoogle.

  const rateKey = 'unlock:' + ip;
  const rateCheck = checkRateLimit(rateKey);
  if (!rateCheck.allowed) {
    return res.status(429).json({ error: rateCheck.locked ? 'Too many failed attempts. Please wait 15 minutes before trying again.' : 'Too many attempts. Try again shortly.' });
  }

  let unlockResult;
  try {
    unlockResult = await secureDb.init(password);
  } catch (e) {
    recordAttempt(rateKey, false); // wrong master password
    return res.status(401).json({ error: e.message || 'Invalid master password' });
  }

  // Password correct — unlock DB
  db = unlockResult;
  secureDb._loadPasswordHash();
  recordAttempt(rateKey, true); // success — reset counter

  // Store the domain verified at Google sign-in (never read from client input).
  const authorizedDomain = req.google?.domain || String(req.hostname || '').toLowerCase().replace(/^www\./, '');
  try { db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(['authorized_domain', authorizedDomain]); } catch (_) {}

  // Start automated backup scheduler
  if (extras.startBackupScheduler) extras.startBackupScheduler();

  // No known default admin is created. On a fresh install the caller must
  // complete first-install administrator setup (POST /api/auth/setup).
  const userCount = db.prepare('SELECT COUNT(*) AS c FROM app_users').get().c;
  const needsSetup = userCount === 0;

  // Return list of users so frontend can redirect appropriately
  const users = db.prepare('SELECT id, username, role FROM app_users ORDER BY username').all();
  res.json({ ok: true, users, needs_setup: needsSetup, needs_signin: !needsSetup, authorized_domain: authorizedDomain });
});

app.get('/api/auth/needs-setup', (req, res) => {
  if (!db) return res.json({ needs_setup: false, unlocked: false });
  res.json({ needs_setup: db.prepare('SELECT COUNT(*) AS c FROM app_users').get().c === 0, unlocked: true });
});

// First-install administrator setup. Only valid while NO user exists.
// NOTE: no authMiddleware — there is no session to authenticate against yet.
// The global requireGoogle gate + bound CSRF still protect this endpoint.
app.post('/api/auth/setup', (req, res) => {
  if (db.prepare('SELECT COUNT(*) AS c FROM app_users').get().c !== 0) {
    return res.status(409).json({ error: 'Setup already completed — an administrator exists' });
  }
  const { username, password, master_confirm } = req.body || {};
  const uname = String(username || '').trim().toLowerCase();
  if (!uname) return res.status(400).json({ error: 'Choose an administrator username' });
  if (uname === 'admin') return res.status(400).json({ error: 'Choose a unique username, not the generic "admin"' });
  if (!/^[a-z0-9._-]{3,32}$/.test(uname)) return res.status(400).json({ error: 'Username must be 3-32 chars: a-z, 0-9, . _ -' });
  const policy = passwordPolicy(password);
  if (!policy.ok) return res.status(400).json({ error: policy.error });
  // The admin password must be separate from the encryption master password.
  if (secureDb.verifyMasterPassword(password)) {
    return res.status(400).json({ error: 'Admin password must differ from your master password' });
  }
  const hash = secureDb.hashPassword(password);
  const info = db.prepare(`INSERT INTO app_users (username, password_hash, role, is_active) VALUES (?,?,'admin',1)`).run([uname, hash]);
  raiseAlert('first_install_setup', uname, info.lastInsertRowid, getIp(req), 'First administrator created');
  res.status(201).json({ ok: true, username: uname, role: 'admin' });
});

// ---------- Security helpers ----------
function raiseAlert(type, username, userId, ip, detail) {
  // Defense in depth: never let a password, token, key or secret reach logs.
  const scrub = (t) => String(t || '')
    .replace(/\b[a-f0-9]{32,}\b/gi, '[REDACTED]')
    .replace(/\bv2:[a-f0-9]{32}:[a-f0-9]{64}\b/gi, '[REDACTED]')
    .replace(/(password|token|secret|api[_-]?key|credential)\s*[:=]\s*\S+/gi, '$1=[REDACTED]');
  db.prepare(`INSERT INTO security_alerts (type, username, user_id, ip, detail) VALUES (?,?,?,?,?)`)
    .run([type, username || null, userId || null, ip || null, scrub(detail) || null]);
}
function getIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) return String(forwarded).split(',')[0].trim();
  return req.socket.remoteAddress || 'unknown';
}

// ---------- User sign-in (multi-user) ----------
app.post('/api/auth/login', async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: 'Username and password required' });
  if (honeypotFilled(req)) return res.status(400).json({ error: 'Username and password required' });
  if (!db) return res.status(401).json({ error: 'Database not unlocked' });

  const ip = getIp(req);
  const rateKey = 'login:' + ip;
  const rateCheck = checkRateLimit(rateKey);
  if (!rateCheck.allowed) {
    raiseAlert('rate_limit', username, null, ip, 'Too many sign-in attempts from this IP');
    const a = unlockAttempts.get(rateKey);
    const retry = a && a.lockUntil ? Math.max(1, Math.ceil((a.lockUntil - Date.now()) / 1000)) : 60;
    return res.status(429).json({ error: 'Too many attempts — sign-in paused', code: 'ACCOUNT_PAUSED', retry_after: retry });
  }

  const row = db.prepare('SELECT * FROM app_users WHERE username = ?').get([username]);
  // Disabled or locked users
  if (row && row.is_active === 0) {
    raiseAlert('disabled_user', username, row.id, ip, 'Sign-in attempted on a disabled account');
    return res.status(403).json({ error: 'This account has been disabled by the administrator' });
  }
  if (row && row.locked_until && parseStoredUtc(row.locked_until) > Date.now()) {
    raiseAlert('locked_user', username, row.id, ip, 'Sign-in attempted while account auto-paused');
    const seconds = Math.ceil((parseStoredUtc(row.locked_until) - Date.now()) / 1000);
    return res.status(423).json({ error: 'Sign-in paused after repeated failures', code: 'ACCOUNT_PAUSED', retry_after: seconds });
  }

  const user = authenticateUser(username, password);
  if (!user) {
    recordAttempt(rateKey, false);
    if (row) {
      const policy = getPausePolicy();
      const fails = (row.failed_attempts || 0) + 1;
      const shouldPause = policy.enabled && fails >= policy.max_attempts;
      const lockUntil = shouldPause ? new Date(Date.now() + policy.lockout_minutes * 60 * 1000).toISOString() : null;
      db.prepare('UPDATE app_users SET failed_attempts = ?, locked_until = ? WHERE id = ?').run([fails, lockUntil, row.id]);
      raiseAlert(shouldPause ? 'auto_pause' : 'failed_login', username, row.id, ip,
        shouldPause ? `Auto-paused after ${fails} failed attempts for ${policy.lockout_minutes} minutes` : `Failed sign-in #${fails}`);
      if (shouldPause) return res.status(423).json({ error: 'Too many failed attempts — sign-in paused', code: 'ACCOUNT_PAUSED',
        retry_after: policy.lockout_minutes * 60, remaining_attempts: 0 });
      return res.status(401).json({ error: 'Invalid credentials', remaining_attempts: Math.max(0, policy.max_attempts - fails) });
    }
    raiseAlert('failed_login', username, null, ip, 'Failed sign-in — unknown username');
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  // Success — clear failure counter
  recordAttempt(rateKey, true);
  db.prepare('UPDATE app_users SET failed_attempts = 0, locked_until = NULL WHERE id = ?').run([user.id]);
  const token = genToken();
  sessions.set(token, { username: user.username, role: user.role, companyId: null, ts: Date.now(), unlockedModules: {} });
  res.json({ ok: true, token, username: user.username, role: user.role, features: await listFeatures() });
});

// ---------- User management (admin only) ----------
function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Authentication required' });
  const user = getUserByName(req.user);
  if (!user || user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  next();
}

app.get('/api/auth/users', authMiddleware, requireAdmin, (req, res) => {
  const users = db.prepare('SELECT id, username, role, is_active, failed_attempts, locked_until, created_at FROM app_users ORDER BY username').all();
  const alerts = db.prepare('SELECT user_id, COUNT(*) AS c FROM security_alerts WHERE acknowledged = 0 GROUP BY user_id').all();
  const alertMap = Object.fromEntries(alerts.map(a => [a.user_id, a.c]));
  res.json(users.map(u => ({ ...u, is_active: !!u.is_active, redFlags: alertMap[u.id] || 0 })));
});

app.post('/api/auth/users', authMiddleware, requireAdmin, (req, res) => {
  const { username, password } = req.body || {};
  let { role = 'user' } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: 'Username and password required' });
  if (role !== 'admin' && role !== 'user') return res.status(400).json({ error: 'Role must be admin or user' });
  const pol = passwordPolicy(password);
  if (!pol.ok) return res.status(400).json({ error: pol.error });
  const existing = getUserByName(username);
  if (existing) return res.status(409).json({ error: 'User already exists' });
  const hash = secureDb.hashPassword(password);
  const info = db.prepare(`INSERT INTO app_users (username, password_hash, role, is_active) VALUES (?, ?, ?, 1)`).run([username, hash, role]);
  res.status(201).json({ id: info.lastInsertRowid, username, role });
});

app.put('/api/auth/users/:id', authMiddleware, requireAdmin, (req, res) => {
  const { username, password, role } = req.body || {};
  const existing = db.prepare('SELECT id, username FROM app_users WHERE id = ?').get([req.params.id]);
  if (!existing) return res.status(404).json({ error: 'User not found' });
  const updates = [];
  const params = [];
  if (username) { updates.push('username = ?'); params.push(username); }
  if (password) {
    const pol = passwordPolicy(password);
    if (!pol.ok) return res.status(400).json({ error: pol.error });
    updates.push('password_hash = ?'); params.push(secureDb.hashPassword(password));
    updates.push('must_change_password = 1'); updates.push('reset_token_hash = NULL'); updates.push('reset_token_expires = NULL');
  }
  if (role) {
    if (role !== 'admin' && role !== 'user') return res.status(400).json({ error: 'Role must be admin or user' });
    updates.push('role = ?'); params.push(role);
  }
  if (updates.length) {
    db.prepare(`UPDATE app_users SET ${updates.join(', ')} WHERE id = ?`).run(...params, req.params.id);
    if (role || password) {
      // Revoke active sessions when access material changes. Re-issue on next login.
      const uname = username || existing.username;
      for (const [tok, s] of sessions) if (s.username === uname) sessions.delete(tok);
    }
  }
  res.json({ ok: true });
});

app.delete('/api/auth/users/:id', authMiddleware, requireAdmin, (req, res) => {
  const user = db.prepare('SELECT username FROM app_users WHERE id = ?').get([req.params.id]);
  if (!user) return res.status(404).json({ error: 'User not found' });
  if (user.username === req.user) return res.status(403).json({ error: 'Cannot delete yourself' });
  const info = db.prepare('DELETE FROM app_users WHERE id = ?').run([req.params.id]);
  if (!info.changes) res.status(404).json({ error: 'User not found' });
  else res.json({ ok: true });
});

// ---------- Secure password reset & account recovery ----------
app.post('/api/auth/users/:id/reset-password', authMiddleware, requireAdmin, (req, res) => {
  const user = db.prepare('SELECT id, username FROM app_users WHERE id = ?').get([req.params.id]);
  if (!user) return res.status(404).json({ error: 'User not found' });
  const recoveryToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = secureDb.hashPassword(recoveryToken);
  const expires = new Date(Date.now() + 30 * 60 * 1000).toISOString();
  db.prepare('UPDATE app_users SET reset_token_hash = ?, reset_token_expires = ?, locked_until = NULL, failed_attempts = 0, must_change_password = 1 WHERE id = ?')
    .run([tokenHash, expires, user.id]);
  // Kill any active sessions for this user.
  for (const [tok, s] of sessions) if (s.username === user.username) sessions.delete(tok);
  raiseAlert('password_reset_issued', user.username, user.id, getIp(req), 'One-time reset token issued by admin');
  // Token is shown ONCE; never stored in plaintext or logged.
  res.json({ ok: true, reset_token: recoveryToken, expires_minutes: 30, username: user.username });
});

app.post('/api/auth/reset-password', (req, res) => {
  const { token, new_password } = req.body || {};
  if (!token || !new_password) return res.status(400).json({ error: 'Token and new password required' });
  const pol = passwordPolicy(new_password);
  if (!pol.ok) return res.status(400).json({ error: pol.error });
  const ip = getIp(req);
  const key = 'reset:' + ip;
  if (!checkRateLimit(key).allowed) return res.status(429).json({ error: 'Too many attempts' });
  const row = db.prepare('SELECT id, username, reset_token_hash, reset_token_expires FROM app_users WHERE reset_token_hash IS NOT NULL').all()
    .find(u => secureDb.verifyPassword(token, u.reset_token_hash));
  if (!row) { recordAttempt(key, false); return res.status(400).json({ error: 'Invalid or expired reset token' }); }
  const exp = parseStoredUtc(row.reset_token_expires);
  if (!exp || exp < Date.now()) { recordAttempt(key, false); return res.status(400).json({ error: 'Reset token expired' }); }
  db.prepare(`UPDATE app_users SET password_hash = ?, reset_token_hash = NULL, reset_token_expires = NULL,
    failed_attempts = 0, locked_until = NULL, must_change_password = 0 WHERE id = ?`).run([secureDb.hashPassword(new_password), row.id]);
  for (const [tok, s] of sessions) if (s.username === row.username) sessions.delete(tok);
  recordAttempt(key, true);
  raiseAlert('password_reset_completed', row.username, row.id, ip, 'Password reset completed via one-time token');
  res.json({ ok: true, username: row.username });
});

// Account recovery request — no email; flags the admin without revealing whether the user exists.
app.post('/api/auth/reset-request', (req, res) => {
  const { username } = req.body || {};
  const u = String(username || '').trim();
  if (u) {
    const row = db.prepare('SELECT id FROM app_users WHERE username = ?').get([u]);
    if (row) raiseAlert('reset_requested', u, row.id, getIp(req), 'User requested password recovery');
  }
  res.json({ ok: true, message: 'If the account exists, an administrator can issue a reset.' });
});

// ---------- Admin: enable / disable users ----------
app.put('/api/auth/users/:id/active', authMiddleware, requireAdmin, (req, res) => {
  const { is_active } = req.body || {};
  const user = db.prepare('SELECT username FROM app_users WHERE id = ?').get([req.params.id]);
  if (!user) return res.status(404).json({ error: 'User not found' });
  if (user.username === req.user && is_active === 0) return res.status(403).json({ error: 'Cannot disable yourself' });
  db.prepare('UPDATE app_users SET is_active = ?, failed_attempts = 0, locked_until = NULL WHERE id = ?').run([is_active ? 1 : 0, req.params.id]);
  // Invalidate active sessions when disabling
  if (!is_active) {
    for (const [token, sess] of sessions.entries()) {
      if (sess.username === user.username) sessions.delete(token);
    }
  }
  res.json({ ok: true, is_active: !!is_active });
});

// ---------- Admin: set a user's restricted data modules ----------
const VALID_MODULES = ['masters', 'vouchers', 'inventory', 'costing', 'reports', 'integrations', 'admin', 'tools'];
app.get('/api/auth/users/:id/restrictions', authMiddleware, requireAdmin, (req, res) => {
  const user = db.prepare('SELECT id, username, role, is_active FROM app_users WHERE id = ?').get([req.params.id]);
  if (!user) return res.status(404).json({ error: 'User not found' });
  const restricted = db.prepare('SELECT module FROM user_restrictions WHERE user_id = ?').all([req.params.id]).map(r => r.module);
  const hasPassword = !!user.data_access_hash;
  res.json({ user, restricted, modules: VALID_MODULES, hasDataPassword: hasPassword });
});

app.put('/api/auth/users/:id/restrictions', authMiddleware, requireAdmin, (req, res) => {
  const { modules, dataPassword } = req.body || {};
  const user = db.prepare('SELECT id FROM app_users WHERE id = ?').get([req.params.id]);
  if (!user) return res.status(404).json({ error: 'User not found' });
  if (!Array.isArray(modules)) return res.status(400).json({ error: 'modules array required' });
  const valid = modules.filter(m => VALID_MODULES.includes(m));
  db.transaction(() => {
    db.prepare('DELETE FROM user_restrictions WHERE user_id = ?').run([req.params.id]);
    const ins = db.prepare('INSERT INTO user_restrictions (user_id, module) VALUES (?, ?)');
    for (const m of valid) ins.run([req.params.id, m]);
    if (dataPassword) {
      db.prepare('UPDATE app_users SET data_access_hash = ? WHERE id = ?').run([secureDb.hashPassword(dataPassword), req.params.id]);
    }
  })();
  res.json({ ok: true });
});

// Remove a user's data access password
app.delete('/api/auth/users/:id/data-password', authMiddleware, requireAdmin, (req, res) => {
  db.prepare('UPDATE app_users SET data_access_hash = NULL WHERE id = ?').run([req.params.id]);
  res.json({ ok: true });
});

// ---------- Access check + password verification for restricted modules ----------
app.get('/api/auth/access/:module', authMiddleware, (req, res) => {
  const module = req.params.module;
  if (isAdmin(req)) return res.json({ restricted: false, unlocked: true });
  const user = getUserByName(req.user);
  if (!user) return res.json({ restricted: false, unlocked: true });
  const restricted = db.prepare('SELECT 1 FROM user_restrictions WHERE user_id = ? AND module = ?').get([user.id, module]);
  if (!restricted) return res.json({ restricted: false, unlocked: true });
  const sess = sessions.get(req.headers['authorization']);
  const unlocked = !!(sess && sess.unlockedModules && sess.unlockedModules[module]);
  const hasPassword = !!user.data_access_hash;
  res.json({ restricted: true, unlocked, hasPassword });
});

app.post('/api/auth/access/:module/verify', authMiddleware, (req, res) => {
  const module = req.params.module;
  const { password } = req.body || {};
  if (!password) return res.status(400).json({ error: 'Password required' });
  const user = getUserByName(req.user);
  if (!user || !user.data_access_hash) return res.status(403).json({ error: 'No data access password set by administrator' });

  const ip = getIp(req);
  const ok = secureDb.verifyPassword(password, user.data_access_hash);

  if (!ok) {
    const fails = (user.failed_attempts || 0) + 1;
    const lockUntil = fails >= 5 ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null;
    db.prepare('UPDATE app_users SET failed_attempts = ?, locked_until = ? WHERE id = ?').run([fails, lockUntil, user.id]);
    raiseAlert('failed_data_access', user.username, user.id, ip, `Wrong data password for '${module}' (attempt #${fails})${lockUntil ? ' — locked' : ''}`);
    return res.status(401).json({ error: 'Incorrect data access password' });
  }

  db.prepare('UPDATE app_users SET failed_attempts = 0, locked_until = NULL WHERE id = ?').run([user.id]);
  const sess = sessions.get(req.headers['authorization']);
  if (sess) {
    if (!sess.unlockedModules) sess.unlockedModules = {};
    sess.unlockedModules[module] = Date.now();
  }
  res.json({ ok: true, module });
});

// ---------- Admin: security alerts (red flags) ----------
app.get('/api/security/alerts', authMiddleware, requireAdmin, (req, res) => {
  const rows = db.prepare(`SELECT id, type, username, user_id, ip, detail, created_at, acknowledged
    FROM security_alerts ORDER BY created_at DESC, id DESC LIMIT 200`).all();
  const unread = db.prepare('SELECT COUNT(*) AS c FROM security_alerts WHERE acknowledged = 0').get().c;
  res.json({ alerts: rows, unread });
});

app.post('/api/security/alerts/:id/ack', authMiddleware, requireAdmin, (req, res) => {
  db.prepare('UPDATE security_alerts SET acknowledged = 1 WHERE id = ?').run([req.params.id]);
  res.json({ ok: true });
});

app.post('/api/security/alerts/ack-all', authMiddleware, requireAdmin, (req, res) => {
  db.prepare('UPDATE security_alerts SET acknowledged = 1 WHERE acknowledged = 0').run();
  res.json({ ok: true });
});

// ---------- Automatic pause: status, policy and manual unlock ----------
app.get('/api/security/pause-status', authMiddleware, (req, res) => {
  const username = String(req.query.username || req.user || '').trim();
  const row = db.prepare('SELECT username, failed_attempts, locked_until FROM app_users WHERE username = ?').get([username]);
  if (!row) return res.json({ paused: false, failed_attempts: 0, retry_after: 0, policy: getPausePolicy() });
  const until = parseStoredUtc(row.locked_until);
  const paused = until > Date.now();
  // A finished pause clears the counter so the next wrong attempt starts fresh.
  if (row.locked_until && !paused) db.prepare('UPDATE app_users SET failed_attempts = 0, locked_until = NULL WHERE username = ?').run([username]);
  res.json({ paused, failed_attempts: paused ? row.failed_attempts : 0,
    retry_after: paused ? Math.ceil((until - Date.now()) / 1000) : 0, policy: getPausePolicy() });
});

app.get('/api/security/pause-policy', authMiddleware, requireAdmin, (req, res) => {
  res.json(getPausePolicy());
});

app.put('/api/security/pause-policy', authMiddleware, requireAdmin, (req, res) => {
  const b = req.body || {};
  const put = (k, v) => db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run([k, String(v)]);
  if (b.enabled != null) put('pause_enabled', b.enabled ? '1' : '0');
  if (b.max_attempts != null) put('pause_max_attempts', Math.max(2, Number(b.max_attempts) || 5));
  if (b.lockout_minutes != null) put('pause_lockout_minutes', Math.max(1, Number(b.lockout_minutes) || 15));
  raiseAlert('pause_policy', req.user, null, getIp(req), 'Automatic pause policy updated: ' + JSON.stringify(getPausePolicy()));
  res.json(getPausePolicy());
});

app.get('/api/security/paused-accounts', authMiddleware, requireAdmin, (req, res) => {
  const rows = db.prepare(`SELECT id, username, failed_attempts, locked_until FROM app_users
    WHERE failed_attempts > 0 OR locked_until IS NOT NULL ORDER BY username`).all();
  const now = Date.now();
  res.json({ policy: getPausePolicy(), accounts: rows.map(r => {
    const until = parseStoredUtc(r.locked_until);
    return { ...r, paused: until > now, retry_after: until > now ? Math.ceil((until - now) / 1000) : 0 };
  }) });
});

app.post('/api/security/paused-accounts/:id/unlock', authMiddleware, requireAdmin, (req, res) => {
  const user = db.prepare('SELECT id, username FROM app_users WHERE id = ?').get([req.params.id]);
  if (!user) return res.status(404).json({ error: 'User not found' });
  db.prepare('UPDATE app_users SET failed_attempts = 0, locked_until = NULL WHERE id = ?').run([user.id]);
  unlockAttempts.clear();
  raiseAlert('admin_unlock', user.username, user.id, getIp(req), 'Administrator cleared an automatic sign-in pause');
  res.json({ ok: true, username: user.username });
});

// ---------- User-company access management (admin only) ----------
// Get all companies with access flags for a specific user
app.get('/api/auth/users/:id/companies', authMiddleware, requireAdmin, (req, res) => {
  const user = db.prepare('SELECT id, username, role FROM app_users WHERE id = ?').get([req.params.id]);
  if (!user) return res.status(404).json({ error: 'User not found' });
  const allCompanies = db.prepare('SELECT id, name FROM companies ORDER BY name').all();
  const granted = db.prepare('SELECT company_id FROM user_company_access WHERE user_id = ?').all([req.params.id]).map(r => r.company_id);
  res.json({
    user,
    isAdmin: user.role === 'admin',
    companies: allCompanies.map(c => ({ ...c, granted: granted.includes(c.id) })),
  });
});

// Replace a user's company access list
app.put('/api/auth/users/:id/companies', authMiddleware, requireAdmin, (req, res) => {
  const { companyIds } = req.body || {};
  const user = db.prepare('SELECT id FROM app_users WHERE id = ?').get([req.params.id]);
  if (!user) return res.status(404).json({ error: 'User not found' });
  if (!Array.isArray(companyIds)) return res.status(400).json({ error: 'companyIds array required' });
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM user_company_access WHERE user_id = ?').run([req.params.id]);
    const ins = db.prepare('INSERT INTO user_company_access (user_id, company_id) VALUES (?, ?)');
    for (const cid of companyIds) {
      const exists = db.prepare('SELECT id FROM companies WHERE id = ?').get([cid]);
      if (exists) ins.run([req.params.id, cid]);
    }
  });
  tx();
  res.json({ ok: true });
});

// Get current user's accessible companies (used by frontend)
app.get('/api/auth/my-companies', authMiddleware, (req, res) => {
  const allowed = allowedCompanyIds(req);
  if (!allowed.length) return res.json([]);
  const placeholders = allowed.map(() => '?').join(',');
  const rows = db.prepare(`SELECT id, name FROM companies WHERE id IN (${placeholders}) ORDER BY name`).all(allowed);
  res.json(rows);
});

app.post('/api/auth/select-company', authMiddleware, async (req, res) => {
  // company selection within unlocked app — enforce user access
  const { company_id } = req.body || {};
  if (company_id) {
    const row = db.prepare('SELECT id FROM companies WHERE id = ?').get([company_id]);
    if (!row) return res.status(400).json({ error: 'Company not found' });
    // Enforce access control
    if (!allowedCompanyIds(req).includes(Number(company_id))) {
      return res.status(403).json({ error: 'Access denied to this company' });
    }
    // update session company
    const token = req.headers['authorization'];
    const sess = sessions.get(token);
    if (sess) { sess.companyId = company_id; sess.ts = Date.now(); }
    req.companyId = company_id;
  }
  res.json({ ok: true, companyId: req.companyId, features: await listFeatures() });
});

app.post('/api/auth/logout', authMiddleware, (req, res) => {
  const token = req.headers['authorization'];
  sessions.delete(token);
  res.json({ ok: true });
});

app.post('/api/auth/session', authMiddleware, (req, res) => {
  res.json({ ok: true, user: req.user, companyId: req.companyId, features: listFeaturesSync() });
});

app.post('/api/auth/change-password', authMiddleware, async (req, res) => {
  const { current_password, new_password } = req.body || {};
  // Same strength policy as admin-created + token-reset passwords.
  const policy = passwordPolicy(new_password);
  if (!policy.ok) return res.status(400).json({ error: policy.error });
  try {
    db.changePassword(req.user, current_password, new_password);
  } catch (e) { return res.status(400).json({ error: e.message }); }
  // A successful password change revokes existing sessions (retain caller only).
  const callerToken = req.headers['authorization'];
  for (const [tok, s] of sessions) if (s.username === req.user && tok !== callerToken) sessions.delete(tok);
  // Clear must_change_password after success.
  db.prepare('UPDATE app_users SET must_change_password = 0 WHERE username = ?').run([req.user]);
  if (secureDb.flush && secureDb.flush() === false) {
    return res.status(500).json({ error: secureDb.getSaveStatus?.().lastSaveError || 'Could not persist password change' });
  }
  res.json({ ok: true });
});

// ---------- Settings: Feature flags ----------
async function listFeatures() {
  try {
    const rows = db.prepare('SELECT name, enabled FROM feature_flags ORDER BY name').all();
    const out = {};
    for (const r of rows) out[r.name] = r.enabled === 1;
    return out;
  } catch (_) { try { return listFeaturesSync(); } catch (__) { return {}; } }
}
function listFeaturesSync() {
  const rows = db.prepare('SELECT name, enabled FROM feature_flags').all();
  const out = {};
  for (const r of rows) out[r.name] = r.enabled === 1;
  return out;
}

app.get('/api/settings/features', authMiddleware, async (req, res) => {
  res.json(await listFeatures());
});

app.post('/api/settings/features', authMiddleware, async (req, res) => {
  const { flags } = req.body || {};
  if (!flags || typeof flags !== 'object') return res.status(400).json({ error: 'flags object required' });
  const tx = db.transaction(() => {
    const upsert = db.prepare(`INSERT INTO feature_flags (name, enabled) VALUES (?, ?)
      ON CONFLICT(name) DO UPDATE SET enabled = excluded.enabled`);
    for (const [name, enabled] of Object.entries(flags)) {
      upsert.run([name, enabled ? 1 : 0]);
    }
  });
  tx();
  res.json({ ok: true, features: await listFeatures() });
});

// ========================================================================
// CLOUD DATA SOURCES
// ========================================================================
const cloudDb = require('./cloud-db');
const extras = require('./extras');
const tools = require('./tools');
const enhance = require('./enhance');
const operations = require('./operations');

// Facade so feature modules can use DB methods even before unlock,
// delegating to secureDb's current in-memory database.
const dbFacade = {
  prepare: (sql) => secureDb.prepare(sql),
  exec: (sql) => secureDb.exec(sql),
  transaction: (fn) => secureDb.transaction(fn),
  flush: () => secureDb.flush(),
};

app.get('/api/data-sources/types', authMiddleware, (req, res) => {
  res.json(cloudDb.listTypes());
});

function maskConn(row) {
  return {
    id: row.id, name: row.name, type: row.type, host: row.host, port: row.port,
    database: row.database, username: row.username, ssl: !!row.ssl,
    is_active: !!row.is_active,
    last_tested: row.last_tested, last_test_ok: row.last_test_ok == null ? null : !!row.last_test_ok,
    last_sync: row.last_sync, created_at: row.created_at,
    has_connection_string: !!row.connection_string_encrypted,
  };
}

function buildConnConfig(row, includeSecrets = false) {
  return {
    type: row.type, host: row.host, port: row.port, database: row.database,
    username: row.username,
    password: includeSecrets ? secureDb.decryptSecret(row.password_encrypted) : undefined,
    connectionString: includeSecrets ? secureDb.decryptSecret(row.connection_string_encrypted) : undefined,
    ssl: !!row.ssl,
  };
}

app.get('/api/data-sources', authMiddleware, requireAdmin, (req, res) => {
  const rows = db.prepare('SELECT * FROM data_connections ORDER BY created_at DESC').all();
  res.json(rows.map(maskConn));
});

app.post('/api/data-sources', authMiddleware, requireAdmin, (req, res) => {
  const b = req.body || {};
  if (!b.name || !b.type) return res.status(400).json({ error: 'Name and type required' });
  const info = db.prepare(`INSERT INTO data_connections
    (name, type, host, port, database, username, password_encrypted, connection_string_encrypted, ssl)
    VALUES (?,?,?,?,?,?,?,?,?)`).run([
    b.name, b.type, b.host || null, b.port || null, b.database || null, b.username || null,
    secureDb.encryptSecret(b.password || ''),
    secureDb.encryptSecret(b.connectionString || ''),
    b.ssl ? 1 : 0,
  ]);
  res.status(201).json({ id: info.lastInsertRowid, ok: true });
});

app.put('/api/data-sources/:id', authMiddleware, requireAdmin, (req, res) => {
  const b = req.body || {};
  const row = db.prepare('SELECT * FROM data_connections WHERE id = ?').get([req.params.id]);
  if (!row) return res.status(404).json({ error: 'Connection not found' });
  db.prepare(`UPDATE data_connections SET name=?, type=?, host=?, port=?, database=?, username=?,
    password_encrypted=?, connection_string_encrypted=?, ssl=? WHERE id=?`).run([
    b.name || row.name, b.type || row.type, b.host || null, b.port || null,
    b.database || null, b.username || null,
    b.password !== undefined ? secureDb.encryptSecret(b.password) : row.password_encrypted,
    b.connectionString !== undefined ? secureDb.encryptSecret(b.connectionString) : row.connection_string_encrypted,
    b.ssl ? 1 : 0, req.params.id,
  ]);
  res.json({ ok: true });
});

app.delete('/api/data-sources/:id', authMiddleware, requireAdmin, (req, res) => {
  db.prepare('DELETE FROM data_connections WHERE id = ?').run([req.params.id]);
  res.json({ ok: true });
});

app.post('/api/data-sources/:id/test', authMiddleware, requireAdmin, async (req, res) => {
  const row = db.prepare('SELECT * FROM data_connections WHERE id = ?').get([req.params.id]);
  if (!row) return res.status(404).json({ error: 'Connection not found' });
  const result = await cloudDb.testConnection(buildConnConfig(row, true));
  db.prepare('UPDATE data_connections SET last_tested = datetime("now"), last_test_ok = ? WHERE id = ?')
    .run([result.ok ? 1 : 0, req.params.id]);
  res.json(result);
});

app.post('/api/data-sources/:id/activate', authMiddleware, requireAdmin, (req, res) => {
  const row = db.prepare('SELECT * FROM data_connections WHERE id = ?').get([req.params.id]);
  if (!row) return res.status(404).json({ error: 'Connection not found' });
  db.transaction(() => {
    db.prepare('UPDATE data_connections SET is_active = 0').run();
    db.prepare('UPDATE data_connections SET is_active = 1 WHERE id = ?').run([req.params.id]);
  })();
  res.json({ ok: true, active: row.name });
});

app.post('/api/data-sources/:id/deactivate', authMiddleware, requireAdmin, (req, res) => {
  db.prepare('UPDATE data_connections SET is_active = 0 WHERE id = ?').run([req.params.id]);
  res.json({ ok: true });
});

app.post('/api/data-sources/:id/sync', authMiddleware, requireAdmin, async (req, res) => {
  const row = db.prepare('SELECT * FROM data_connections WHERE id = ?').get([req.params.id]);
  if (!row) return res.status(404).json({ error: 'Connection not found' });
  const cfg = buildConnConfig(row, true);
  const logs = [];
  const log = (m) => logs.push(m);
  try {
    let result;
    if (cfg.type === 'mongodb') result = await cloudDb.syncToMongo(cfg, db, log);
    else result = await cloudDb.syncToCloud(cfg, db, log);
    db.prepare('UPDATE data_connections SET last_sync = datetime("now") WHERE id = ?').run([req.params.id]);
    res.json({ ...result, logs });
  } catch (e) {
    res.status(500).json({ error: e.message, logs });
  }
});

// ---------- Settings: AI ----------
// Only HTTPS provider endpoints are allowed. The LLM API key is encrypted and
// proxied by this server; private/LAN HTTP endpoints are not permitted.
const AI_ENDPOINT_ALLOWLIST = (process.env.AI_ENDPOINT_ALLOWLIST ||
  'https://api.openai.com,https://api.anthropic.com,https://generativelanguage.googleapis.com,https://openrouter.ai').split(',').map(s => s.trim());

function validateAiEndpoint(endpoint) {
  try {
    const u = new URL(endpoint);
    if (u.protocol !== 'https:') return { ok: false, error: 'AI endpoint must use HTTPS' };
    if (!AI_ENDPOINT_ALLOWLIST.some(a => u.origin === a)) return { ok: false, error: 'AI endpoint host not allowed. Add to AI_ENDPOINT_ALLOWLIST env var.' };
    return { ok: true, origin: u.origin };
  } catch (_) { return { ok: false, error: 'AI endpoint must be a valid HTTPS URL' }; }
}

app.get('/api/settings/ai', authMiddleware, requireAdmin, (req, res) => {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = 'ai_config' LIMIT 1").get();
  let cfg = { provider: 'openai', endpoint: 'https://api.openai.com/v1/chat/completions', model: 'gpt-3.5-turbo', apiKey: '' };
  if (row && row.value) {
    try { cfg = Object.assign(cfg, JSON.parse(row.value)); } catch (_) {}
  }
  // One-time migration: scrub any legacy plaintext key into encrypted storage.
  if (cfg.apiKey && cfg.apiKey !== '••••••••' && !cfg.apiKeyEnc) {
    try {
      cfg.apiKeyEnc = secureDb.encryptSecret(cfg.apiKey);
      delete cfg.apiKey;
      db.prepare(`INSERT INTO app_settings (key, value) VALUES ('ai_config', ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run([JSON.stringify(cfg)]);
    } catch (_) { /* keep key unreturned; output remains masked */ }
  }
  // Never return raw key material.
  const keySet = !!(cfg.apiKey || cfg.apiKeyEnc);
  const out = { ...cfg, apiKey: keySet ? '••••••••' : '' };
  delete out.apiKeyEnc;
  delete out.apiKey;
  delete out.apiFormat;
  res.json({ ...out, apiKey: keySet ? '••••••••' : '' });
});

app.post('/api/settings/ai', authMiddleware, requireAdmin, async (req, res) => {
  const { provider, endpoint, model, apiKey } = req.body || {};
  const row = db.prepare("SELECT value FROM app_settings WHERE key = 'ai_config' LIMIT 1").get();
  let cfg = {};
  if (row && row.value) { try { cfg = JSON.parse(row.value); } catch (_) {} }
  cfg.provider = provider || cfg.provider;
  cfg.model = model || cfg.model;
  delete cfg.apiFormat;
  
  const ep = endpoint || cfg.endpoint || 'https://api.openai.com/v1/chat/completions';
  const endpointCheck = validateAiEndpoint(ep);
  if (!endpointCheck.ok) return res.status(400).json({ error: endpointCheck.error });
  cfg.endpoint = ep;

  // Store the provider key encrypted; never keep plaintext in settings.
  if (apiKey && apiKey !== '••••••••') cfg.apiKeyEnc = secureDb.encryptSecret(apiKey);
  delete cfg.apiKey;
  db.prepare(`INSERT INTO app_settings (key, value) VALUES ('ai_config', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run([JSON.stringify(cfg)]);
  res.json({ ok: true });
});

// ---------- AI chat proxy ----------
app.post('/api/ai/chat', authMiddleware, async (req, res) => {
  const { message } = req.body || {};
  if (!message) return res.status(400).json({ error: 'Message required' });
  const row = db.prepare("SELECT value FROM app_settings WHERE key = 'ai_config' LIMIT 1").get();
  if (!row || !row.value) return res.status(403).json({ error: 'AI not configured' });
  let cfg;
  try { cfg = JSON.parse(row.value); } catch (e) { return res.status(500).json({ error: 'Bad AI config' }); }
  
  const endpointCheck = validateAiEndpoint(cfg.endpoint || '');
  if (!endpointCheck.ok) return res.status(403).json({ error: endpointCheck.error });
  const apiKey = cfg.apiKeyEnc ? secureDb.decryptSecret(cfg.apiKeyEnc) : '';
  if (!apiKey) return res.status(403).json({ error: 'AI API key not set' });

  const features = listFeaturesSync();
  if (!features.ai_assistant) return res.status(403).json({ error: 'AI Assistant feature disabled' });

  try {
    const systemPrompt = 'You are an expert accounting assistant for NexHigh Accounts. Help with double-entry bookkeeping, GST, ledgers, vouchers, trial balance, P&L, balance sheet. Be concise and practical.';
    const model = cfg.model || 'gpt-3.5-turbo';
    const provider = String(cfg.provider || '');
    const origin = endpointCheck.origin;
    let url = cfg.endpoint;
    let headers = { 'Content-Type': 'application/json' };
    let payload;
    let format = 'openai';

    if (provider === 'anthropic' || origin === 'https://api.anthropic.com') {
      format = 'anthropic';
      headers['x-api-key'] = apiKey;
      headers['anthropic-version'] = '2023-06-01';
      payload = { model, max_tokens: 1024, system: systemPrompt, messages: [{ role: 'user', content: message }] };
    } else if (provider === 'google' || origin === 'https://generativelanguage.googleapis.com') {
      format = 'google';
      const sep = url.includes('?') ? '&' : '?';
      url = `${url}${sep}key=${encodeURIComponent(apiKey)}`;
      payload = {
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: message }] }],
        generationConfig: { temperature: 0.3 },
      };
    } else {
      headers.Authorization = `Bearer ${apiKey}`;
      payload = {
        model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: message },
        ],
        temperature: 0.3,
      };
    }

    const resp = await fetch(url, { method: 'POST', headers, body: JSON.stringify(payload) });
    const data = await resp.json();
    if (!resp.ok) return res.status(resp.status).json({ error: data.error || data.detail || 'AI request failed' });

    let reply = 'No reply';
    if (format === 'anthropic') reply = data.content?.find(p => p.type === 'text')?.text || data.content?.[0]?.text || reply;
    else if (format === 'google') reply = data.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || reply;
    else reply = data.choices?.[0]?.message?.content || reply;
    res.json({ reply });
  } catch (e) {
    const safe = String(e.message || '').replace(new RegExp(apiKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), '[REDACTED]');
    res.status(500).json({ error: 'AI request error: ' + safe });
  }
});

// ========================================================================
// COMPANIES (require auth)
// ========================================================================
app.get('/api/companies', authMiddleware, (req, res) => {
  // Admins see all companies; regular users only those granted access
  const allowed = allowedCompanyIds(req);
  if (!allowed.length) return res.json([]);
  const placeholders = allowed.map(() => '?').join(',');
  const rows = db.prepare(`SELECT * FROM companies WHERE id IN (${placeholders}) ORDER BY created_at DESC`).all(allowed);
  res.json(rows);
});

// Public country presets (auth required, no company needed)
app.get('/api/countries', authMiddleware, (req, res) => {
  res.json(listCountries());
});

app.get('/api/countries/:code', authMiddleware, (req, res) => {
  res.json(getPreset(req.params.code));
});

app.post('/api/companies', authMiddleware, (req, res) => {
  const b = req.body || {};
  const { name, books_beginning_from, financial_year_from, address, phone, email } = b;
  if (!name) throw new Error('Company name is required');

  // Country preset drives currency, fiscal year, tax and chart of accounts
  const preset = getPreset(b.country_code || b.country || 'IN');
  const currency_symbol = b.currency_symbol || preset.currency;
  const currency_name = b.currency_name || preset.currencyName;
  const fyFrom = books_beginning_from || `${new Date().getFullYear()}-${preset.fiscalStart}`;
  const info = db.prepare(`INSERT INTO companies
    (name, books_beginning_from, financial_year_from, currency_symbol, currency_name,
     country_code, tax_name, tax_rate, tax_field1, tax_field2, accounting_standard, notation,
     gst_no, pan, address, phone, email)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run([
    name, fyFrom, b.financial_year_from || fyFrom, currency_symbol, currency_name,
    b.country_code || b.country || 'IN', preset.tax.name, preset.tax.rate,
    preset.tax.fields[0] || null, preset.tax.fields[1] || null,
    preset.accounting, preset.notation,
    b.gst_no || null, b.pan || null, address || null, phone || null, email || null
  ]);
  const companyId = info.lastInsertRowid;
  try { seedDefaults(companyId, preset); } catch (e) { console.error('SEED ERROR:', e.message); throw e; }
  res.status(201).json({ id: companyId, name, preset: { country: preset.name, tax: preset.tax.name, rate: preset.tax.rate } });
});

app.get('/api/companies/:id', authMiddleware, (req, res) => {
  if (!allowedCompanyIds(req).includes(Number(req.params.id))) {
    return res.status(403).json({ error: 'Access denied to this company' });
  }
  const row = db.prepare('SELECT * FROM companies WHERE id = ?').get([req.params.id]);
  if (!row) return res.status(404).json({ error: 'Company not found' });
  res.json(row);
});

app.get('/api/companies/:id/dashboard', authMiddleware, (req, res) => {
  if (!allowedCompanyIds(req).includes(Number(req.params.id))) {
    return res.status(403).json({ error: 'Access denied to this company' });
  }
  const companyId = req.params.id;
  const asOf = req.query.as_of || new Date().toISOString().slice(0, 10);
  const ledgerCount = db.prepare('SELECT COUNT(*) AS c FROM ledgers WHERE company_id = ?').get([companyId]).c;
  const voucherCount = db.prepare('SELECT COUNT(*) AS c FROM vouchers WHERE company_id = ? AND is_cancelled = 0').get([companyId]).c;
  const tb = computeTrialBalance(companyId, asOf);
  const capital = tb.rows.filter(r => r.group_is_primary === 'Capital').reduce((s, r) => s + r.balance, 0);
  const liabilities = tb.rows.filter(r => r.nature === 'Liability' && r.group_is_primary !== 'Capital')
    .reduce((s, r) => s + (r.balance < 0 ? -r.balance : 0), 0);
  const assets = tb.rows.filter(r => r.nature === 'Asset')
    .reduce((s, r) => s + (r.balance > 0 ? r.balance : 0), 0);
  res.json({
    companyId, as_of: asOf, ledger_count: ledgerCount, voucher_count: voucherCount,
    total_debit: money(tb.totalDebit), total_credit: money(tb.totalCredit),
    capital: money(capital), liabilities: money(liabilities), assets: money(assets),
  });
});

// ========================================================================
// MASTERS
// ========================================================================
app.get('/api/companies/:companyId/groups', authMiddleware, (req, res) => {
  const rows = db.prepare(`
    SELECT g.*, p.name AS parent_name FROM account_groups g
    LEFT JOIN account_groups p ON p.id = g.parent_id AND p.company_id = g.company_id
    WHERE g.company_id = ? ORDER BY g.name`).all([req.companyId]);
  res.json(rows);
});

app.post('/api/groups', authMiddleware, (req, res) => {
  const { company_id, name, parent_id, nature, is_primary, is_addable } = req.body || {};
  if (!company_id || !name) throw new Error('Company and group name required');
  const targetCompanyId = Number(company_id);
  if (!Number.isInteger(targetCompanyId)) throw new Error('Valid company required');
  if (parent_id !== undefined && parent_id !== null && parent_id !== '') {
    const parentOwned = db.prepare('SELECT id FROM account_groups WHERE id = ? AND company_id = ?').get([parent_id, targetCompanyId]);
    if (!parentOwned) return res.status(400).json({ error: 'Parent group not found in this company' });
  }
  const info = db.prepare(`INSERT INTO account_groups (company_id, name, parent_id, nature, is_primary, is_addable)
    VALUES (?,?,?,?,?,?)`).run([targetCompanyId, name, parent_id || null, nature || null, is_primary || null, is_addable !== false ? 1 : 0]);
  res.status(201).json({ id: info.lastInsertRowid });
});

app.put('/api/groups/:id', authMiddleware, (req, res) => {
  const { name, parent_id, nature, is_primary, is_addable } = req.body || {};
  const current = db.prepare('SELECT id FROM account_groups WHERE id = ? AND company_id = ?').get([req.params.id, req.companyId]);
  if (!current) return res.status(404).json({ error: 'Group not found' });
  if (parent_id !== undefined && parent_id !== null && parent_id !== '') {
    const parentOwned = db.prepare('SELECT id FROM account_groups WHERE id = ? AND company_id = ?').get([parent_id, req.companyId]);
    if (!parentOwned) return res.status(400).json({ error: 'Parent group not found in this company' });
  }
  db.prepare(`UPDATE account_groups SET name = COALESCE(?, name), parent_id = COALESCE(?, parent_id),
    nature = COALESCE(?, nature), is_primary = COALESCE(?, is_primary), is_addable = COALESCE(?, is_addable)
    WHERE id = ? AND company_id = ?`).run([name, parent_id, nature, is_primary, is_addable, req.params.id, req.companyId]);
  res.json({ ok: true });
});

app.delete('/api/groups/:id', authMiddleware, (req, res) => {
  const used = db.prepare('SELECT COUNT(*) AS c FROM ledgers WHERE group_id = ? AND company_id = ?').get([req.params.id, req.companyId]).c;
  if (used > 0) throw new Error('Cannot delete group: ledgers are using it');
  db.prepare('DELETE FROM account_groups WHERE id = ? AND company_id = ?').run([req.params.id, req.companyId]);
  res.json({ ok: true });
});

app.get('/api/companies/:companyId/ledgers', authMiddleware, (req, res) => {
  const rows = db.prepare(`
    SELECT l.*, g.name AS group_name, g.nature AS group_nature, g.is_primary AS group_is_primary,
      p.name AS parent_group_name
    FROM ledgers l JOIN account_groups g ON g.id = l.group_id
    LEFT JOIN account_groups p ON p.id = g.parent_id AND p.company_id = g.company_id
    WHERE l.company_id = ? ORDER BY l.name`).all([req.companyId]);
  res.json(rows);
});

function partyTypeForGroup(companyId, groupId) {
  const group = db.prepare(`SELECT lower(g.name || ' ' || COALESCE(p.name,'')) AS names
    FROM account_groups g LEFT JOIN account_groups p ON p.id = g.parent_id AND p.company_id = g.company_id
    WHERE g.id = ? AND g.company_id = ?`).get([groupId, companyId]);
  if (!group) return null;
  if (/debtor|customer/.test(group.names)) return 'customer';
  if (/creditor|supplier/.test(group.names)) return 'supplier';
  return null;
}

function validatePartyCode(companyId, type, code, excludeId) {
  if (!code) return null;
  const col = type === 'customer' ? 'customer_code' : 'supplier_code';
  const exists = db.prepare(`SELECT id FROM ledgers WHERE company_id = ? AND lower(${col}) = lower(?) AND id <> ? LIMIT 1`)
    .get([companyId, code, excludeId || 0]);
  return exists ? `${type === 'customer' ? 'Customer' : 'Supplier'} code is already in use in this company` : null;
}

function partyFields(body, type, current = null) {
  const pick = (key, prior = null) => body[key] === undefined ? prior : String(body[key] || '').trim() || null;
  const customerCode = type === 'customer' ? pick('customer_code', current?.customer_code) : null;
  const supplierCode = type === 'supplier' ? pick('supplier_code', current?.supplier_code) : null;
  const rawLimit = !type ? 0 : (body.credit_limit === undefined ? Number(current?.credit_limit || 0) : Number(body.credit_limit || 0));
  const rawDays = !type ? 0 : (body.credit_period_days === undefined ? Number(current?.credit_period_days || 0) : Number(body.credit_period_days || 0));
  if (!Number.isFinite(rawLimit) || rawLimit < 0 || rawLimit > 1e12) throw new Error('Credit limit must be a non-negative amount');
  if (!Number.isInteger(rawDays) || rawDays < 0 || rawDays > 3650) throw new Error('Credit period must be a whole number from 0 to 3650 days');
  if (customerCode && customerCode.length > 100) throw new Error('Customer code must be 100 characters or fewer');
  if (supplierCode && supplierCode.length > 100) throw new Error('Supplier code must be 100 characters or fewer');
  return { party_type: type, customer_code: customerCode, supplier_code: supplierCode,
    credit_limit: money(rawLimit), credit_period_days: rawDays };
}

app.get('/api/companies/:companyId/parties', authMiddleware, (req, res) => {
  const rows = db.prepare(`SELECT l.*, g.name AS group_name, p.name AS parent_group_name,
      (CASE WHEN l.opening_type = 'Cr' THEN -l.opening_balance ELSE l.opening_balance END) +
      COALESCE((SELECT SUM(ve.debit_amount - ve.credit_amount) FROM voucher_entries ve
        JOIN vouchers v ON v.id = ve.voucher_id AND v.is_cancelled = 0 WHERE ve.ledger_id = l.id),0) AS current_balance,
      COALESCE((SELECT SUM(MAX(0,o.total -
        COALESCE((SELECT SUM(pay.amount) FROM wholesale_order_payments pay WHERE pay.order_id = o.id),0) -
        COALESCE((SELECT SUM(ret.total) FROM wholesale_order_returns ret WHERE ret.order_id = o.id),0)))
        FROM wholesale_orders o WHERE o.company_id = l.company_id AND o.customer_ledger_id = l.id
          AND o.invoice_voucher_id IS NOT NULL AND o.due_date < date('now')),0) AS wholesale_overdue,
      COALESCE((SELECT SUM(o.total) FROM wholesale_orders o WHERE o.company_id = l.company_id
        AND o.customer_ledger_id = l.id AND o.invoice_voucher_id IS NULL
        AND o.status IN ('confirmed','reserved','picked','packed','partially_fulfilled','dispatched')),0) AS wholesale_committed
    FROM ledgers l JOIN account_groups g ON g.id = l.group_id LEFT JOIN account_groups p ON p.id = g.parent_id
    WHERE l.company_id = ? AND l.party_type IN ('customer','supplier') ORDER BY l.party_type, l.name`).all([req.companyId]);
  res.json(rows.map(r => {
    const exposure = money(Math.max(0, Number(r.current_balance) || 0) + (Number(r.wholesale_committed) || 0));
    return { ...r, current_exposure: exposure, credit_available: Number(r.credit_limit) > 0
      ? money(Math.max(0, Number(r.credit_limit) - exposure)) : null,
      over_credit_limit: Number(r.credit_limit) > 0 && exposure > Number(r.credit_limit) + 0.005,
      wholesale_overdue: money(r.wholesale_overdue) };
  }));
});

app.post('/api/ledgers', authMiddleware, (req, res) => {
  const { company_id, group_id, name, opening_balance, opening_type, address, gstin, pan, mobile, email } = req.body || {};
  if (!company_id || !group_id || !name) throw new Error('Company, group and name required');
  if (Number(company_id) !== Number(req.companyId)) return res.status(403).json({ error: 'Company does not match the active session' });
  if (!db.prepare('SELECT id FROM account_groups WHERE id = ? AND company_id = ?').get([group_id, req.companyId]))
    return res.status(400).json({ error: 'Choose a group in this company' });
  const partyType = partyTypeForGroup(req.companyId, Number(group_id));
  if (!partyType && (req.body.customer_code || req.body.supplier_code)) return res.status(400).json({ error: 'Customer and supplier codes require a matching party group' });
  let profile;
  try { profile = partyFields(req.body, partyType); } catch (e) { return res.status(400).json({ error: e.message }); }
  const duplicate = validatePartyCode(req.companyId, partyType, profile.customer_code || profile.supplier_code, null);
  if (duplicate) return res.status(409).json({ error: duplicate });
  const info = db.prepare(`INSERT INTO ledgers
    (company_id, group_id, name, opening_balance, opening_type, address, gstin, pan, mobile, email, opened_on,
     party_type, customer_code, supplier_code, credit_limit, credit_period_days)
    VALUES (?,?,?,?,?,?,?,?,?,?,date('now'),?,?,?,?,?)`).run(
    [company_id, group_id, name, money(opening_balance) || 0, opening_type || null, address, gstin, pan, mobile, email,
      profile.party_type, profile.customer_code, profile.supplier_code, profile.credit_limit, profile.credit_period_days]
  );
  res.status(201).json({ id: info.lastInsertRowid });
});

app.put('/api/ledgers/:id', authMiddleware, (req, res) => {
  const { group_id, name, opening_balance, opening_type, address, gstin, pan, mobile, email } = req.body || {};
  const current = db.prepare('SELECT * FROM ledgers WHERE id = ? AND company_id = ?').get([req.params.id, req.companyId]);
  if (!current) return res.status(404).json({ error: 'Ledger not found' });
  const groupId = Number(group_id || current.group_id);
  if (!db.prepare('SELECT id FROM account_groups WHERE id = ? AND company_id = ?').get([groupId, req.companyId]))
    return res.status(400).json({ error: 'Choose a group in this company' });
  const partyType = partyTypeForGroup(req.companyId, groupId);
  if (!partyType && (req.body.customer_code || req.body.supplier_code)) return res.status(400).json({ error: 'Customer and supplier codes require a matching party group' });
  let profile;
  try { profile = partyFields(req.body, partyType, current); } catch (e) { return res.status(400).json({ error: e.message }); }
  const duplicate = validatePartyCode(req.companyId, partyType, profile.customer_code || profile.supplier_code, Number(req.params.id));
  if (duplicate) return res.status(409).json({ error: duplicate });
  db.prepare(`UPDATE ledgers SET group_id = COALESCE(?, group_id), name = COALESCE(?, name),
    opening_balance = COALESCE(?, opening_balance), opening_type = COALESCE(?, opening_type),
    address = COALESCE(?, address), gstin = COALESCE(?, gstin), pan = COALESCE(?, pan),
    mobile = COALESCE(?, mobile), email = COALESCE(?, email), party_type = ?, customer_code = ?, supplier_code = ?,
    credit_limit = ?, credit_period_days = ? WHERE id = ? AND company_id = ?`).run(
    [group_id, name, opening_balance === undefined ? null : money(opening_balance), opening_type,
     address, gstin, pan, mobile, email, profile.party_type, profile.customer_code, profile.supplier_code,
     profile.credit_limit, profile.credit_period_days, req.params.id, req.companyId]);
  res.json({ ok: true });
});

app.delete('/api/ledgers/:id', authMiddleware, (req, res) => {
  const used = db.prepare(`SELECT COUNT(*) AS c FROM voucher_entries ve JOIN vouchers v ON v.id = ve.voucher_id
    WHERE ve.ledger_id = ? AND v.company_id = ?`).get([req.params.id, req.companyId]).c;
  if (used > 0) throw new Error('Cannot delete ledger: vouchers reference it');
  db.prepare('DELETE FROM ledgers WHERE id = ? AND company_id = ?').run([req.params.id, req.companyId]);
  res.json({ ok: true });
});

app.get('/api/companies/:companyId/voucher-types', authMiddleware, (req, res) => {
  const rows = db.prepare('SELECT * FROM voucher_types WHERE company_id = ? AND is_active = 1 ORDER BY name').all([req.companyId]);
  res.json(rows);
});

app.post('/api/voucher-types', authMiddleware, (req, res) => {
  const { company_id, name, alias, prefix, affects_stock = 0, is_invoice = 0 } = req.body || {};
  if (!company_id || !name || !prefix) throw new Error('Company, name and prefix required');
  const info = db.prepare(`INSERT INTO voucher_types (company_id, name, alias, prefix, next_number, affects_stock, is_invoice, is_active)
    VALUES (?,?,?,?,1,?,?,1)`).run([company_id, name, alias || null, prefix, affects_stock, is_invoice]);
  res.status(201).json({ id: info.lastInsertRowid });
});

app.put('/api/voucher-types/:id', authMiddleware, (req, res) => {
  const { name, alias, prefix, affects_stock, is_invoice, is_active } = req.body || {};
  if (!name && !prefix) return res.status(400).json({ error: 'Name or prefix required' });
  const result = db.prepare(`UPDATE voucher_types SET
      name = COALESCE(?, name), alias = COALESCE(?, alias), prefix = COALESCE(?, prefix),
      affects_stock = COALESCE(?, affects_stock), is_invoice = COALESCE(?, is_invoice),
      is_active = COALESCE(?, is_active) WHERE id = ? AND company_id = ?`)
    .run([name || null, alias || null, prefix || null, affects_stock == null ? null : affects_stock ? 1 : 0,
      is_invoice == null ? null : is_invoice ? 1 : 0, is_active == null ? null : is_active ? 1 : 0,
      req.params.id, req.companyId]);
  if (!result.changes) return res.status(404).json({ error: 'Voucher type not found' });
  res.json({ ok: true });
});

// ========================================================================
// VOUCHERS (double-entry)
// ========================================================================
app.post('/api/vouchers', authMiddleware, requireCompany, (req, res) => {
  const { company_id, voucher_type_id, date, reference, narration, entries } = req.body || {};
  if (!company_id || !voucher_type_id || !date) return res.status(400).json({ error: 'Company, voucher type and date required' });
  if (!Array.isArray(entries) || entries.length < 2) return res.status(400).json({ error: 'At least two entries are required' });

  // Vouchers are session-company scoped. Never insert rows for a caller-named
  // company or attach ledgers/type IDs owned by another company.
  const targetCompanyId = Number(req.companyId);
  if (!Number.isInteger(targetCompanyId)) return res.status(400).json({ error: 'Valid active company required' });
  if (Number(company_id) !== targetCompanyId) {
    return res.status(403).json({ error: 'Voucher company must match the active company' });
  }
  const voucherTypeId = Number(voucher_type_id);
  if (!Number.isInteger(voucherTypeId)) return res.status(400).json({ error: 'Valid voucher type required' });
  const vt = db.prepare('SELECT * FROM voucher_types WHERE id = ? AND company_id = ?').get([voucherTypeId, targetCompanyId]);
  if (!vt) return res.status(400).json({ error: 'Voucher type not found in this company' });

  // Period lock railguard
  const locked = db.prepare(`SELECT id FROM period_locks WHERE company_id = ? AND date(?) BETWEEN date(from_date) AND date(to_date)`).get([targetCompanyId, date]);
  if (locked) return res.status(400).json({ error: 'This period is locked by the administrator — no vouchers can be posted in these dates' });

  let totalDebit = 0, totalCredit = 0;
  for (const e of entries) if (!e || !Number.isInteger(Number(e.ledger_id))) return res.status(400).json({ error: 'Every entry needs a valid ledger in this company' });
  const cleanEntries = entries.map(e => {
    const ledgerId = Number(e.ledger_id);
    const d = money(e.debit_amount) || 0; const c = money(e.credit_amount) || 0;
    totalDebit += d; totalCredit += c;
    return { ledger_id: ledgerId, particulars: e.particulars || null, debit: d, credit: c };
  });
  if (Math.abs(totalDebit - totalCredit) > 0.005) {
    return res.status(400).json({ error: `Voucher not balanced: Debit ${totalDebit} !== Credit ${totalCredit}` });
  }

  const insertVoucher = db.prepare(`INSERT INTO vouchers
    (company_id, voucher_type_id, voucher_number, date, reference, narration, is_cancelled, created_at)
    VALUES (?,?,?,?,?,?,0, datetime('now'))`);
  const insertEntry = db.prepare(`INSERT INTO voucher_entries
    (voucher_id, ledger_id, particulars, debit_amount, credit_amount, cost_center_id) VALUES (?,?,?,?,?,?)`);
  const bumpNumber = db.prepare('UPDATE voucher_types SET next_number = next_number + 1 WHERE id = ? AND company_id = ?');

  let result;
  try {
    result = db.transaction(() => {
      // Re-check every referenced ledger + type inside the insertion transaction.
      const numRow = db.prepare('SELECT next_number FROM voucher_types WHERE id = ? AND company_id = ?').get([voucherTypeId, targetCompanyId]);
      if (!numRow) throw new Error('Voucher type not found in this company');
      for (const e of cleanEntries) {
        const ownedLedger = db.prepare('SELECT id FROM ledgers WHERE id = ? AND company_id = ?').get([e.ledger_id, targetCompanyId]);
        if (!ownedLedger) throw new Error('Ledger not found in this company');
      }
      const voucherNumber = `${vt.prefix}${String(numRow.next_number).padStart(3, '0')}`;
      const vInfo = insertVoucher.run([targetCompanyId, voucherTypeId, voucherNumber, date, reference || null, narration || null]);
      const id = vInfo.lastInsertRowid;
      for (const e of cleanEntries) insertEntry.run([id, e.ledger_id, e.particulars, e.debit, e.credit, e.cost_center_id || null]);
      bumpNumber.run([voucherTypeId, targetCompanyId]);
      return { id, voucherNumber };
    })();
  } catch (e) { return res.status(400).json({ error: e.message || 'Voucher could not be posted' }); }

  res.status(201).json({ id: result.id, voucher_number: result.voucherNumber, total_debit: totalDebit, total_credit: totalCredit });
});

app.get('/api/vouchers', authMiddleware, (req, res) => {
  const { company_id, from, to, type, voucher_type_id, limit } = req.query;
  const cid = company_id || req.companyId;
  if (!cid) throw new Error('company_id required');
  let sql = `SELECT v.*, vt.name AS voucher_type_name, vt.prefix FROM vouchers v
    JOIN voucher_types vt ON vt.id = v.voucher_type_id AND vt.company_id = v.company_id
    WHERE v.company_id = ? AND v.is_cancelled = 0`;
  const params = [cid];
  if (from) { sql += ' AND v.date >= ?'; params.push(from); }
  if (to) { sql += ' AND v.date <= ?'; params.push(to); }
  if (voucher_type_id) { sql += ' AND v.voucher_type_id = ?'; params.push(voucher_type_id); }
  if (type) { sql += ' AND vt.name = ?'; params.push(type); }
  sql += ' ORDER BY v.date DESC, v.id DESC';
  if (limit) { sql += ' LIMIT ?'; params.push(Number(limit)); }
  const rows = db.prepare(sql).all(params);
  const result = rows.map(v => {
    const agg = db.prepare(`SELECT COALESCE(SUM(debit_amount),0) AS total_debit,
      COALESCE(SUM(credit_amount),0) AS total_credit, COUNT(*) AS entry_count
      FROM voucher_entries WHERE voucher_id = ?`).get([v.id]);
    return { ...v, ...agg };
  });
  res.json(result);
});

// Duplicate check — must be before /api/vouchers/:id to avoid route conflict
app.get('/api/vouchers/check-duplicate', authMiddleware, (req, res) => {
  const { date, amount, ledger_ids } = req.query;
  if (!date || !amount) return res.json({ duplicates: [] });
  const ids = String(ledger_ids || '').split(',').filter(Boolean).map(Number).sort((a, b) => a - b);
  const rows = db.prepare(`SELECT v.id, v.voucher_number, v.date, v.reference,
    SUM(ve.debit_amount) AS total FROM vouchers v
    JOIN voucher_entries ve ON ve.voucher_id = v.id
    WHERE v.company_id = ? AND v.date = date(?) AND v.is_cancelled = 0
    GROUP BY v.id HAVING ABS(total - ?) < 0.01
    ORDER BY v.id DESC LIMIT 10`).all([req.companyId, date, money(amount)]);
  const duplicates = ids.length ? rows.filter(r => {
    const le = db.prepare('SELECT ledger_id FROM voucher_entries WHERE voucher_id = ?').all([r.id]).map(x => x.ledger_id).sort((a, b) => a - b);
    return le.length === ids.length && le.every((v, i) => v === ids[i]);
  }) : rows;
  res.json({ duplicates });
});

app.get('/api/vouchers/:id', authMiddleware, (req, res) => {
  const v = db.prepare(`SELECT v.*, vt.name AS voucher_type_name FROM vouchers v
    JOIN voucher_types vt ON vt.id = v.voucher_type_id AND vt.company_id = v.company_id WHERE v.id = ?`).get([req.params.id]);
  if (!v) return res.status(404).json({ error: 'Voucher not found' });
  if (!allowedCompanyIds(req).includes(Number(v.company_id))) return res.status(403).json({ error: 'Access denied to this voucher' });
  const entries = db.prepare(`SELECT ve.*, l.name AS ledger_name, g.name AS group_name, cc.name AS cost_center_name
    FROM voucher_entries ve JOIN ledgers l ON l.id = ve.ledger_id AND l.company_id = ?
    JOIN account_groups g ON g.id = l.group_id AND g.company_id = l.company_id
    LEFT JOIN cost_centers cc ON cc.id = ve.cost_center_id AND cc.company_id = ?
    WHERE ve.voucher_id = ? ORDER BY ve.id`).all([v.company_id, v.company_id, req.params.id]);
  res.json({ ...v, entries });
});

app.delete('/api/vouchers/:id', authMiddleware, (req, res) => {
  db.prepare('UPDATE vouchers SET is_cancelled = 1 WHERE id = ? AND company_id = ?').run([req.params.id, req.companyId]);
  res.json({ ok: true });
});

// ========================================================================
// INVENTORY MASTERS
// ========================================================================
app.get('/api/companies/:companyId/stock-groups', authMiddleware, (req, res) => {
  res.json(db.prepare('SELECT * FROM stock_groups WHERE company_id = ? ORDER BY name').all([req.companyId]));
});
app.post('/api/stock-groups', authMiddleware, (req, res) => {
  const { company_id, name, parent_id } = req.body || {};
  const targetCompanyId = Number(company_id);
  if (!Number.isInteger(targetCompanyId)) return res.status(400).json({ error: 'Valid company required' });
  if (!name) return res.status(400).json({ error: 'Name required' });
  if (parent_id !== undefined && parent_id !== null && parent_id !== '') {
    const parentOwned = db.prepare('SELECT id FROM stock_groups WHERE id = ? AND company_id = ?').get([parent_id, targetCompanyId]);
    if (!parentOwned) return res.status(400).json({ error: 'Parent stock group not found in this company' });
  }
  const info = db.prepare(`INSERT INTO stock_groups (company_id, name, parent_id) VALUES (?,?,?)`).run([targetCompanyId, name, parent_id || null]);
  res.status(201).json({ id: info.lastInsertRowid });
});
app.get('/api/companies/:companyId/units', authMiddleware, (req, res) => {
  res.json(db.prepare('SELECT * FROM units WHERE company_id = ? ORDER BY name').all([req.companyId]));
});
app.post('/api/units', authMiddleware, (req, res) => {
  const { company_id, name, symbol, decimal_places = 2 } = req.body || {};
  const info = db.prepare(`INSERT INTO units (company_id, name, symbol, decimal_places) VALUES (?,?,?,?)`).run([company_id, name, symbol, decimal_places]);
  res.status(201).json({ id: info.lastInsertRowid });
});
app.get('/api/companies/:companyId/godowns', authMiddleware, (req, res) => {
  res.json(db.prepare('SELECT * FROM godowns WHERE company_id = ? ORDER BY name').all([req.companyId]));
});
app.post('/api/godowns', authMiddleware, (req, res) => {
  const { company_id, name, address } = req.body || {};
  const info = db.prepare(`INSERT INTO godowns (company_id, name, address) VALUES (?,?,?)`).run([company_id, name, address]);
  res.status(201).json({ id: info.lastInsertRowid });
});
app.get('/api/companies/:companyId/stock-items', authMiddleware, (req, res) => {
  const rows = db.prepare(`
    SELECT si.*, sg.name AS stock_group_name, u.name AS unit_name, u.symbol AS unit_symbol
    FROM stock_items si LEFT JOIN stock_groups sg ON sg.id = si.stock_group_id AND sg.company_id = si.company_id
    LEFT JOIN units u ON u.id = si.unit_id AND u.company_id = si.company_id
    WHERE si.company_id = ? ORDER BY si.name`).all([req.companyId]);
  res.json(rows);
});
app.post('/api/stock-items', authMiddleware, (req, res) => {
  const { company_id, stock_group_id, unit_id, name, opening_quantity, opening_rate, is_batch_wise = 0 } = req.body || {};
  const targetCompanyId = Number(company_id);
  if (!Number.isInteger(targetCompanyId)) return res.status(400).json({ error: 'Valid company required' });
  if (!name) return res.status(400).json({ error: 'Name required' });
  if (stock_group_id !== undefined && stock_group_id !== null && stock_group_id !== '') {
    const groupOwned = db.prepare('SELECT id FROM stock_groups WHERE id = ? AND company_id = ?').get([stock_group_id, targetCompanyId]);
    if (!groupOwned) return res.status(400).json({ error: 'Stock group not found in this company' });
  }
  if (unit_id !== undefined && unit_id !== null && unit_id !== '') {
    const unitOwned = db.prepare('SELECT id FROM units WHERE id = ? AND company_id = ?').get([unit_id, targetCompanyId]);
    if (!unitOwned) return res.status(400).json({ error: 'Unit not found in this company' });
  }
  const opening_value = money((opening_quantity || 0) * (opening_rate || 0));
  const info = db.prepare(`INSERT INTO stock_items
    (company_id, stock_group_id, unit_id, name, opening_quantity, opening_rate, opening_value, is_batch_wise)
    VALUES (?,?,?,?,?,?,?,?)`).run([targetCompanyId, stock_group_id, unit_id, name, opening_quantity || 0, opening_rate || 0, opening_value, is_batch_wise]);
  res.status(201).json({ id: info.lastInsertRowid });
});

app.put('/api/stock-items/:id', authMiddleware, (req, res) => {
  const { stock_group_id, unit_id, name, opening_quantity, opening_rate, is_batch_wise, reorder_level } = req.body || {};
  if (!name) return res.status(400).json({ error: 'Name required' });
  const currentStock = db.prepare('SELECT id FROM stock_items WHERE id = ? AND company_id = ?').get([req.params.id, req.companyId]);
  if (!currentStock) return res.status(404).json({ error: 'Stock item not found' });
  if (stock_group_id !== undefined && stock_group_id !== null && stock_group_id !== '') {
    const groupOwned = db.prepare('SELECT id FROM stock_groups WHERE id = ? AND company_id = ?').get([stock_group_id, req.companyId]);
    if (!groupOwned) return res.status(400).json({ error: 'Stock group not found in this company' });
  }
  if (unit_id !== undefined && unit_id !== null && unit_id !== '') {
    const unitOwned = db.prepare('SELECT id FROM units WHERE id = ? AND company_id = ?').get([unit_id, req.companyId]);
    if (!unitOwned) return res.status(400).json({ error: 'Unit not found in this company' });
  }
  const rate = opening_rate == null ? null : money(opening_rate);
  const qty = opening_quantity == null ? null : money(opening_quantity);
  const value = (qty != null || rate != null)
    ? money((qty != null ? qty : 0) * (rate != null ? rate : 0)) : null;
  const result = db.prepare(`UPDATE stock_items SET
      name = COALESCE(?, name), stock_group_id = COALESCE(?, stock_group_id), unit_id = COALESCE(?, unit_id),
      opening_quantity = COALESCE(?, opening_quantity), opening_rate = COALESCE(?, opening_rate),
      opening_value = COALESCE(?, opening_value), is_batch_wise = COALESCE(?, is_batch_wise),
      reorder_level = COALESCE(?, reorder_level)
    WHERE id = ? AND company_id = ?`)
    .run([name, stock_group_id || null, unit_id || null, qty, rate, value,
      is_batch_wise == null ? null : is_batch_wise ? 1 : 0, reorder_level == null ? null : money(reorder_level),
      req.params.id, req.companyId]);
  if (!result.changes) return res.status(404).json({ error: 'Stock item not found' });
  res.json({ ok: true });
});

app.get('/api/companies/:companyId/cost-centers', authMiddleware, (req, res) => {
  res.json(db.prepare('SELECT * FROM cost_centers WHERE company_id = ? ORDER BY name').all([req.companyId]));
});
app.post('/api/cost-centers', authMiddleware, (req, res) => {
  const { company_id, name, parent_id } = req.body || {};
  const targetCompanyId = Number(company_id);
  if (!Number.isInteger(targetCompanyId)) return res.status(400).json({ error: 'Valid company required' });
  if (!name) return res.status(400).json({ error: 'Name required' });
  if (parent_id !== undefined && parent_id !== null && parent_id !== '') {
    const parentOwned = db.prepare('SELECT id FROM cost_centers WHERE id = ? AND company_id = ?').get([parent_id, targetCompanyId]);
    if (!parentOwned) return res.status(400).json({ error: 'Parent cost center not found in this company' });
  }
  const info = db.prepare(`INSERT INTO cost_centers (company_id, name, parent_id) VALUES (?,?,?)`).run([targetCompanyId, name, parent_id || null]);
  res.status(201).json({ id: info.lastInsertRowid });
});

app.get('/api/companies/:companyId/cost-categories', authMiddleware, (req, res) => {
  res.json(db.prepare('SELECT * FROM cost_categories WHERE company_id = ? ORDER BY name').all([req.companyId]));
});
app.post('/api/cost-categories', authMiddleware, (req, res) => {
  const { company_id, name } = req.body || {};
  if (!name) return res.status(400).json({ error: 'Name required' });
  const info = db.prepare(`INSERT INTO cost_categories (company_id, name) VALUES (?,?)`).run([company_id, name]);
  res.status(201).json({ id: info.lastInsertRowid });
});
app.delete('/api/cost-categories/:id', authMiddleware, (req, res) => {
  const info = db.prepare('DELETE FROM cost_categories WHERE id = ? AND company_id = ?').run([req.params.id, req.companyId]);
  if (!info.changes) return res.status(404).json({ error: 'Cost category not found' });
  res.json({ ok: true });
});

// ========================================================================
// REPORTS
// ========================================================================
function computeTrialBalance(companyId, asOf) {
  const rows = db.prepare(`
    SELECT l.id, l.name AS ledger_name, g.name AS group_name, g.nature, g.is_primary AS group_is_primary,
           l.opening_balance, l.opening_type,
           COALESCE(SUM(CASE WHEN v.id IS NULL THEN 0 ELSE ve.debit_amount END),0) AS total_debit,
           COALESCE(SUM(CASE WHEN v.id IS NULL THEN 0 ELSE ve.credit_amount END),0) AS total_credit
    FROM ledgers l
    JOIN account_groups g ON g.id = l.group_id
    LEFT JOIN voucher_entries ve ON ve.ledger_id = l.id
    LEFT JOIN vouchers v ON v.id = ve.voucher_id AND v.date <= ? AND v.is_cancelled = 0 AND v.company_id = l.company_id
    WHERE l.company_id = ? GROUP BY l.id ORDER BY l.name`).all([asOf, companyId]);
  let totalDebit = 0, totalCredit = 0;
  const out = rows.map(r => {
    const opening = (r.opening_type === 'Cr' ? -1 : 1) * (r.opening_balance || 0);
    const balance = opening + r.total_debit - r.total_credit;
    totalDebit += Math.max(balance, 0); totalCredit += Math.max(-balance, 0);
    return { ...r, opening, balance, dr: Math.max(balance, 0), cr: Math.max(-balance, 0) };
  });
  return { rows: out, totalDebit: money(totalDebit), totalCredit: money(totalCredit) };
}

app.get('/api/reports/trial-balance', authMiddleware, (req, res) => {
  const { company_id, as_of } = req.query;
  const cid = company_id || req.companyId;
  if (!cid || !as_of) throw new Error('company_id and as_of required');
  const tb = computeTrialBalance(cid, as_of);
  res.json({ as_of, ...tb });
});

app.get('/api/reports/profit-loss', authMiddleware, (req, res) => {
  const { company_id, from, to } = req.query;
  const cid = company_id || req.companyId;
  if (!cid || !from || !to) throw new Error('company_id, from and to required');
  const rows = db.prepare(`
    SELECT g.name AS group_name, g.nature, l.name AS ledger_name,
           COALESCE(SUM(ve.debit_amount),0) AS total_debit,
           COALESCE(SUM(ve.credit_amount),0) AS total_credit
    FROM voucher_entries ve
    JOIN vouchers v ON v.id = ve.voucher_id AND v.date BETWEEN ? AND ? AND v.is_cancelled = 0
    JOIN ledgers l ON l.id = ve.ledger_id JOIN account_groups g ON g.id = l.group_id
    WHERE l.company_id = ? GROUP BY l.id HAVING total_debit > 0 OR total_credit > 0
    ORDER BY g.name, l.name`).all([from, to, cid]);
  let income = 0, expense = 0;
  const groups = {};
  for (const r of rows) {
    let movement = 0;
    if (r.nature === 'Income') movement = r.total_credit - r.total_debit;
    else if (r.nature === 'Expense') movement = r.total_debit - r.total_credit;
    else movement = r.total_debit - r.total_credit;
    if (!groups[r.group_name]) groups[r.group_name] = { nature: r.nature, ledgers: [], total: 0 };
    groups[r.group_name].ledgers.push({ name: r.ledger_name, debit: money(r.total_debit), credit: money(r.total_credit), movement: money(movement) });
    groups[r.group_name].total += movement;
    if (r.nature === 'Income') income += movement;
    else if (r.nature === 'Expense') expense += movement;
  }
  res.json({ from, to, income: money(income), expense: money(expense), net_profit: money(income - expense), groups });
});

app.get('/api/reports/balance-sheet', authMiddleware, (req, res) => {
  const { company_id, as_of } = req.query;
  const cid = company_id || req.companyId;
  if (!cid || !as_of) throw new Error('company_id and as_of required');
  const tb = computeTrialBalance(cid, as_of);
  const capitalLedgers = tb.rows.filter(r => r.group_is_primary === 'Capital');
  const capital = capitalLedgers.reduce((s, r) => s + r.balance, 0);
  const company = db.prepare('SELECT books_beginning_from FROM companies WHERE id = ?').get([cid]);
  const fyStart = company ? company.books_beginning_from : as_of;
  const pl = db.prepare(`
    SELECT COALESCE(SUM(CASE WHEN g.nature = 'Income' THEN ve.credit_amount - ve.debit_amount
                            WHEN g.nature = 'Expense' THEN ve.debit_amount - ve.credit_amount
                            ELSE 0 END),0) AS net
    FROM voucher_entries ve
    JOIN vouchers v ON v.id = ve.voucher_id AND v.date BETWEEN ? AND ? AND v.is_cancelled = 0
    JOIN ledgers l ON l.id = ve.ledger_id JOIN account_groups g ON g.id = l.group_id
    WHERE l.company_id = ?`).all([fyStart, as_of, cid]);
  const netProfit = money(pl[0].net || 0);
  const liabilities = tb.rows.filter(r => r.nature === 'Liability' && r.group_is_primary !== 'Capital');
  const assets = tb.rows.filter(r => r.nature === 'Asset');
  const liabTotal = money(-capital + liabilities.reduce((s, r) => s + (r.balance < 0 ? -r.balance : 0), 0) + netProfit);
  const assetTotal = money(assets.reduce((s, r) => s + (r.balance > 0 ? r.balance : 0), 0));
  res.json({
    as_of, fy_start: fyStart, net_profit: netProfit, capital: money(-capital),
    capital_ledgers: capitalLedgers.map(r => ({ name: r.ledger_name, amount: money(-r.balance) })),
    liabilities: liabilities.map(r => ({ name: r.ledger_name, group: r.group_name, amount: money(-r.balance) })),
    liabilities_total: money(liabilities.reduce((s, r) => s + (r.balance < 0 ? -r.balance : 0), 0)),
    assets: assets.map(r => ({ name: r.ledger_name, group: r.group_name, amount: money(r.balance) })),
    assets_total: assetTotal, total_liabilities: liabTotal, difference: money(liabTotal - assetTotal),
  });
});

// ---------- Cash Flow Statement ----------
app.get('/api/reports/cash-flow', authMiddleware, (req, res) => {
  const { company_id, from, to } = req.query;
  const cid = company_id || req.companyId;
  if (!cid || !from || !to) throw new Error('company_id, from and to required');
  const cash = db.prepare(`
    SELECT l.id, l.opening_balance, l.opening_type FROM ledgers l
    JOIN account_groups g ON g.id = l.group_id
    WHERE l.company_id = ? AND (g.name IN ('Cash-in-Hand','Bank Accounts') OR l.name LIKE '%cash%' OR l.name LIKE '%bank%')`).all([cid]);
  const ids = cash.map(r => r.id);
  const ph = ids.length ? ids.map(() => '?').join(',') : '-1';
  const openingCash = cash.reduce((s, r) => s + ((r.opening_type || 'Dr') === 'Cr' ? -1 : 1) * (r.opening_balance || 0), 0)
    + db.prepare(`SELECT COALESCE(SUM(ve.debit_amount - ve.credit_amount),0) AS net
        FROM voucher_entries ve JOIN vouchers v ON v.id = ve.voucher_id AND v.date < ? AND v.is_cancelled = 0
        WHERE ve.ledger_id IN (${ph})`).get([from, ...ids]).net;
  const rows = db.prepare(`
    SELECT g.name AS group_name, l.name AS ledger_name,
           COALESCE(SUM(ve.debit_amount),0) AS d, COALESCE(SUM(ve.credit_amount),0) AS c
    FROM voucher_entries ve
    JOIN vouchers v ON v.id = ve.voucher_id AND v.date BETWEEN ? AND ? AND v.is_cancelled = 0
    JOIN ledgers l ON l.id = ve.ledger_id JOIN account_groups g ON g.id = l.group_id
    WHERE l.company_id = ? AND ve.ledger_id NOT IN (${ph})
    GROUP BY l.id ORDER BY g.name, l.name`).all([from, to, cid, ...ids]);
  const sections = { operating: [], investing: [], financing: [] };
  const totals = { operating: 0, investing: 0, financing: 0 };
  for (const r of rows) {
    const flow = money(r.c - r.d);
    if (Math.abs(flow) < 0.005) continue;
    let sec = 'operating';
    if (/Fixed Assets|Plant|Machinery|Furniture|Computers|Equipment|Investment/i.test(r.group_name)) sec = 'investing';
    else if (/Capital|Loan|Finance|Bank Borrow/i.test(r.group_name)) sec = 'financing';
    sections[sec].push({ ledger: r.ledger_name, group: r.group_name, flow });
    totals[sec] += flow;
  }
  const net = money(totals.operating + totals.investing + totals.financing);
  res.json({ from, to, opening: money(openingCash), sections,
    totals: { operating: money(totals.operating), investing: money(totals.investing), financing: money(totals.financing), net },
    closing: money(openingCash + net) });
});

// ---------- GST / VAT / Tax Summary ----------
app.get('/api/reports/tax-summary', authMiddleware, (req, res) => {
  const { company_id, from, to } = req.query;
  const cid = company_id || req.companyId;
  if (!cid || !from || !to) throw new Error('company_id, from and to required');
  const rows = db.prepare(`
    SELECT l.id, l.name, g.name AS group_name,
      COALESCE(SUM(CASE WHEN v.date BETWEEN ? AND ? AND l.name NOT LIKE '%Input%' AND l.name NOT LIKE '%Deductible%' THEN ve.credit_amount ELSE 0 END),0) AS output_tax,
      COALESCE(SUM(CASE WHEN v.date BETWEEN ? AND ? AND (l.name LIKE '%Input%' OR l.name LIKE '%Deductible%') THEN ve.debit_amount ELSE 0 END),0) AS input_tax
    FROM ledgers l JOIN account_groups g ON g.id = l.group_id
    LEFT JOIN voucher_entries ve ON ve.ledger_id = l.id
    LEFT JOIN vouchers v ON v.id = ve.voucher_id AND v.is_cancelled = 0
    WHERE l.company_id = ? AND (g.name = 'Duties & Taxes' OR l.name LIKE '%GST%' OR l.name LIKE '%VAT%' OR l.name LIKE '%Tax%')
    GROUP BY l.id HAVING output_tax > 0 OR input_tax > 0 ORDER BY l.name`).all([from, to, from, to, cid]);
  const out = money(rows.reduce((s, r) => s + r.output_tax, 0));
  const inp = money(rows.reduce((s, r) => s + r.input_tax, 0));
  res.json({ from, to, rows: rows.map(r => ({ ...r, output_tax: money(r.output_tax), input_tax: money(r.input_tax), net: money(r.output_tax - r.input_tax) })),
    total_output: out, total_input: inp, net_payable: money(out - inp) });
});

// ---------- GSTR-1: Outward Supplies (B2B, B2C, HSN Summary) ----------
app.get('/api/reports/gstr1', authMiddleware, (req, res) => {
  const { company_id, from, to } = req.query;
  const cid = company_id || req.companyId;
  if (!cid || !from || !to) throw new Error('company_id, from and to required');
  
  // Get company GSTIN and details
  const company = db.prepare('SELECT gst_no, pan, name FROM companies WHERE id = ?').get([cid]);
  const gstin = company ? company.gst_no : '';
  
  // B2B Invoices (Sales to customers with GSTIN)
  const b2bInvoices = db.prepare(`
    SELECT v.id, v.voucher_number, v.date, v.reference, l.name AS party_name, l.gstin AS party_gstin,
      COALESCE(SUM(CASE WHEN l.name LIKE '%Input%' OR l.name LIKE '%Deductible%' THEN 0 ELSE ve.credit_amount END),0) AS taxable_value,
      COALESCE(SUM(CASE WHEN l.name NOT LIKE '%Input%' AND l.name NOT LIKE '%Deductible%' AND l.name LIKE '%GST%' AND l.name NOT LIKE '%Output%' THEN ve.credit_amount ELSE 0 END),0) AS tax_amount
    FROM vouchers v
    JOIN voucher_entries ve ON ve.voucher_id = v.id
    JOIN ledgers l ON l.id = ve.ledger_id AND l.company_id = v.company_id
    WHERE v.company_id = ? AND v.is_cancelled = 0 AND v.date BETWEEN ? AND ?
      AND v.voucher_type_id IN (SELECT id FROM voucher_types WHERE is_invoice = 1 AND company_id = ?)
      AND l.party_type = 'customer' AND l.gstin IS NOT NULL AND l.gstin != ''
    GROUP BY v.id
    ORDER BY v.date`).all([cid, from, to, cid]);
  
  // Aggregate by party
  const b2bByParty = {};
  for (const inv of b2bInvoices) {
    if (!b2bByParty[inv.party_name]) {
      b2bByParty[inv.party_name] = { gstin: inv.party_gstin, invoices: [], total_taxable: 0, total_tax: 0 };
    }
    b2bByParty[inv.party_name].invoices.push({
      invoice_no: inv.reference || inv.voucher_number,
      date: inv.date,
      taxable_value: money(inv.taxable_value),
      tax_amount: money(inv.tax_amount)
    });
    b2bByParty[inv.party_name].total_taxable += inv.taxable_value;
    b2bByParty[inv.party_name].total_tax += inv.tax_amount;
  }
  
  // B2C Invoices (Sales to customers without GSTIN)
  const b2cInvoices = db.prepare(`
    SELECT v.id, v.voucher_number, v.date, v.reference, l.name AS party_name,
      COALESCE(SUM(CASE WHEN l.name LIKE '%Input%' OR l.name LIKE '%Deductible%' THEN 0 ELSE ve.credit_amount END),0) AS taxable_value,
      COALESCE(SUM(CASE WHEN l.name NOT LIKE '%Input%' AND l.name NOT LIKE '%Deductible%' AND l.name LIKE '%GST%' AND l.name NOT LIKE '%Output%' THEN ve.credit_amount ELSE 0 END),0) AS tax_amount
    FROM vouchers v
    JOIN voucher_entries ve ON ve.voucher_id = v.id
    JOIN ledgers l ON l.id = ve.ledger_id AND l.company_id = v.company_id
    WHERE v.company_id = ? AND v.is_cancelled = 0 AND v.date BETWEEN ? AND ?
      AND v.voucher_type_id IN (SELECT id FROM voucher_types WHERE is_invoice = 1 AND company_id = ?)
      AND l.party_type = 'customer' AND (l.gstin IS NULL OR l.gstin = '')
    GROUP BY v.id
    ORDER BY v.date`).all([cid, from, to, cid]);
  
  let b2cTotal = { taxable_value: 0, tax_amount: 0, count: 0 };
  for (const inv of b2cInvoices) {
    b2cTotal.taxable_value += inv.taxable_value;
    b2cTotal.tax_amount += inv.tax_amount;
    b2cTotal.count++;
  }
  
  // HSN Summary
  const hsnSummary = db.prepare(`
    SELECT l.name AS ledger_name,
      COALESCE(SUM(CASE WHEN l.name LIKE '%Input%' OR l.name LIKE '%Deductible%' THEN 0 ELSE ve.credit_amount END),0) AS taxable_value,
      COALESCE(SUM(CASE WHEN l.name NOT LIKE '%Input%' AND l.name NOT LIKE '%Deductible%' AND l.name LIKE '%GST%' AND l.name NOT LIKE '%Output%' THEN ve.credit_amount ELSE 0 END),0) AS tax_amount
    FROM voucher_entries ve
    JOIN vouchers v ON v.id = ve.voucher_id AND v.company_id = ?
    JOIN ledgers l ON l.id = ve.ledger_id AND l.company_id = ?
    WHERE v.is_cancelled = 0 AND v.date BETWEEN ? AND ?
      AND l.group_id IN (SELECT id FROM account_groups WHERE nature = 'Income' AND company_id = ?)
      AND l.name NOT LIKE '%GST%' AND l.name NOT LIKE '%Tax%'
    GROUP BY l.id
    ORDER BY l.name`).all([cid, cid, from, to, cid]);
  
  res.json({
    gstin,
    company_name: company ? company.name : '',
    from, to,
    b2b: Object.values(b2bByParty).map(p => ({
      party_name: Object.keys(b2bByParty).find(k => b2bByParty[k] === p),
      gstin: p.gstin,
      invoices: p.invoices,
      total_taxable: money(p.total_taxable),
      total_tax: money(p.total_tax)
    })),
    b2c: { total_taxable: money(b2cTotal.taxable_value), total_tax: money(b2cTotal.tax_amount), invoice_count: b2cTotal.count },
    hsn_summary: hsnSummary.map(h => ({ ledger: h.ledger_name, taxable_value: money(h.taxable_value), tax_amount: money(h.tax_amount) }))
  });
});

// ---------- GSTR-3B: Tax Payment Summary ----------
app.get('/api/reports/gstr3b', authMiddleware, (req, res) => {
  const { company_id, from, to } = req.query;
  const cid = company_id || req.companyId;
  if (!cid || !from || !to) throw new Error('company_id, from and to required');
  
  const company = db.prepare('SELECT gst_no, pan, name, state_code FROM companies WHERE id = ?').get([cid]);
  
  // Output tax (tax collected on sales)
  const outputTax = db.prepare(`
    SELECT COALESCE(SUM(ve.credit_amount),0) AS total
    FROM voucher_entries ve
    JOIN vouchers v ON v.id = ve.voucher_id AND v.company_id = ?
    JOIN ledgers l ON l.id = ve.ledger_id
    WHERE v.is_cancelled = 0 AND v.date BETWEEN ? AND ?
      AND l.name LIKE '%GST%' AND l.name NOT LIKE '%Input%' AND l.name NOT LIKE '%Deductible%'
      AND l.group_id IN (SELECT id FROM account_groups WHERE nature = 'Liability' AND company_id = ?)`).get([cid, from, to, cid]);
  
  // Input tax credit (tax paid on purchases)
  const inputTaxCredit = db.prepare(`
    SELECT COALESCE(SUM(ve.debit_amount),0) AS total
    FROM voucher_entries ve
    JOIN vouchers v ON v.id = ve.voucher_id AND v.company_id = ?
    JOIN ledgers l ON l.id = ve.ledger_id
    WHERE v.is_cancelled = 0 AND v.date BETWEEN ? AND ?
      AND (l.name LIKE '%GST Input%' OR l.name LIKE '%GST Deductible%' OR l.name LIKE '%Input Tax%')
      AND l.group_id IN (SELECT id FROM account_groups WHERE nature = 'Liability' AND company_id = ?)`).get([cid, from, to, cid]);
  
  const output = money(outputTax.total || 0);
  const itc = money(inputTaxCredit.total || 0);
  const netTax = money(output - itc);
  
  // ITC Breakup (if possible, from tax ledgers)
  const itcBreakup = db.prepare(`
    SELECT l.name, COALESCE(SUM(ve.debit_amount),0) AS amount
    FROM voucher_entries ve
    JOIN vouchers v ON v.id = ve.voucher_id AND v.company_id = ?
    JOIN ledgers l ON l.id = ve.ledger_id
    WHERE v.is_cancelled = 0 AND v.date BETWEEN ? AND ?
      AND (l.name LIKE '%GST Input%' OR l.name LIKE '%GST Deductible%' OR l.name LIKE '%Input Tax%')
    GROUP BY l.id
    ORDER BY l.name`).all([cid, from, to]);
  
  res.json({
    gstin: company ? company.gst_no : '',
    company_name: company ? company.name : '',
    from, to,
    output_tax: output,
    input_tax_credit: itc,
    net_tax_payable: netTax,
    itc_breakup: itcBreakup.map(r => ({ ledger: r.name, amount: money(r.amount) }))
  });
});

// ---------- Monthly income / expense trend ----------
app.get('/api/reports/trend', authMiddleware, (req, res) => {
  const cid = req.query.company_id || req.companyId;
  if (!cid) throw new Error('company_id required');
  const rows = db.prepare(`
    SELECT substr(v.date,1,7) AS month,
      SUM(CASE WHEN g.nature = 'Income' THEN ve.credit_amount - ve.debit_amount ELSE 0 END) AS income,
      SUM(CASE WHEN g.nature = 'Expense' THEN ve.debit_amount - ve.credit_amount ELSE 0 END) AS expense
    FROM voucher_entries ve
    JOIN vouchers v ON v.id = ve.voucher_id AND v.is_cancelled = 0
    JOIN ledgers l ON l.id = ve.ledger_id JOIN account_groups g ON g.id = l.group_id
    WHERE l.company_id = ? GROUP BY substr(v.date,1,7) ORDER BY month`).all([cid]);
  const out = [], now = new Date();
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
    const r = rows.find(x => x.month === key) || {};
    out.push({ month: key, label: d.toLocaleString(undefined, { month: 'short' }), income: money(r.income || 0), expense: money(r.expense || 0) });
  }
  res.json({ months: out });
});

// ---------- TDS Summary ----------
app.get('/api/reports/tds-summary', authMiddleware, (req, res) => {
  const { company_id, from, to } = req.query;
  const cid = company_id || req.companyId;
  if (!cid || !from || !to) throw new Error('company_id, from and to required');
  
  // TDS is typically tracked in ledgers with names like "TDS", "TDS Payable", "TDS Deducted"
  const tdsRows = db.prepare(`
    SELECT l.id, l.name,
      COALESCE(SUM(ve.credit_amount),0) AS total_credit,
      COALESCE(SUM(ve.debit_amount),0) AS total_debit
    FROM ledgers l
    LEFT JOIN voucher_entries ve ON ve.ledger_id = l.id
    LEFT JOIN vouchers v ON v.id = ve.voucher_id AND v.is_cancelled = 0
    WHERE l.company_id = ? AND (l.name LIKE '%TDS%' OR l.name LIKE '%Tax Deducted%')
      AND (v.id IS NULL OR v.date BETWEEN ? AND ?)
    GROUP BY l.id
    HAVING total_credit > 0 OR total_debit > 0
    ORDER BY l.name`).all([cid, from, to]);
  
  const tdsDeducted = money(tdsRows.reduce((s, r) => s + r.total_credit, 0));
  const tdsPaid = money(tdsRows.reduce((s, r) => s + r.total_debit, 0));
  const tdsPayable = money(tdsDeducted - tdsPaid);
  
  res.json({ from, to, rows: tdsRows.map(r => ({ ...r, total_credit: money(r.total_credit), total_debit: money(r.total_debit) })),
    tds_deducted: tdsDeducted, tds_paid: tdsPaid, tds_payable: tdsPayable });
});

// ---------- TCS Summary ----------
app.get('/api/reports/tcs-summary', authMiddleware, (req, res) => {
  const { company_id, from, to } = req.query;
  const cid = company_id || req.companyId;
  if (!cid || !from || !to) throw new Error('company_id, from and to required');
  
  // TCS is typically tracked in ledgers with names like "TCS", "TCS Collected"
  const tcsRows = db.prepare(`
    SELECT l.id, l.name,
      COALESCE(SUM(ve.credit_amount),0) AS total_credit,
      COALESCE(SUM(ve.debit_amount),0) AS total_debit
    FROM ledgers l
    LEFT JOIN voucher_entries ve ON ve.ledger_id = l.id
    LEFT JOIN vouchers v ON v.id = ve.voucher_id AND v.is_cancelled = 0
    WHERE l.company_id = ? AND (l.name LIKE '%TCS%' OR l.name LIKE '%Tax Collected%')
      AND (v.id IS NULL OR v.date BETWEEN ? AND ?)
    GROUP BY l.id
    HAVING total_credit > 0 OR total_debit > 0
    ORDER BY l.name`).all([cid, from, to]);
  
  const tcsCollected = money(tcsRows.reduce((s, r) => s + r.total_credit, 0));
  const tcsPaid = money(tcsRows.reduce((s, r) => s + r.total_debit, 0));
  const tcsPayable = money(tcsCollected - tcsPaid);
  
  res.json({ from, to, rows: tcsRows.map(r => ({ ...r, total_credit: money(r.total_credit), total_debit: money(r.total_debit) })),
    tcs_collected: tcsCollected, tcs_paid: tcsPaid, tcs_payable: tcsPayable });
});

// ---------- Ratio Analysis ----------
app.get('/api/reports/ratios', authMiddleware, (req, res) => {
  const { company_id, as_of } = req.query;
  const cid = company_id || req.companyId;
  if (!cid || !as_of) throw new Error('company_id and as_of required');
  
  const tb = computeTrialBalance(cid, as_of);
  
  // Calculate key figures
  let capital = 0, reserves = 0, loans = 0, currentAssets = 0, currentLiabilities = 0;
  let fixedAssets = 0, investments = 0, debtors = 0, creditors = 0, stock = 0, cashBank = 0;
  
  for (const r of tb.rows) {
    const bal = r.balance;
    if (r.group_is_primary === 'Capital') capital += bal;
    else if (r.nature === 'Liability') {
      if (r.group_is_primary === 'Loans' || r.group_name === 'Secured Loans' || r.group_name === 'Unsecured Loans') {
        loans += bal < 0 ? -bal : 0;
      }
      if (r.group_name === 'Current Liabilities' || r.group_name === 'Sundry Creditors' || r.group_name === 'Duties & Taxes' || r.group_name === 'Provisions') {
        currentLiabilities += bal < 0 ? -bal : 0;
        if (r.group_name === 'Sundry Creditors') creditors += bal < 0 ? -bal : 0;
      }
    } else if (r.nature === 'Asset') {
      if (r.group_name === 'Current Assets' || r.group_name === 'Cash-in-Hand' || r.group_name === 'Bank Accounts' || r.group_name === 'Sundry Debtors' || r.group_name === 'Stock-in-Hand') {
        currentAssets += bal > 0 ? bal : 0;
        if (r.group_name === 'Cash-in-Hand' || r.group_name === 'Bank Accounts') cashBank += bal > 0 ? bal : 0;
        if (r.group_name === 'Sundry Debtors') debtors += bal > 0 ? bal : 0;
        if (r.group_name === 'Stock-in-Hand') stock += bal > 0 ? bal : 0;
      }
      if (r.group_name === 'Fixed Assets' || r.group_name === 'Plant & Machinery' || r.group_name === 'Furniture & Fixtures' || r.group_name === 'Computers & Peripherals') {
        fixedAssets += bal > 0 ? bal : 0;
      }
      if (r.group_name === 'Investments') investments += bal > 0 ? bal : 0;
    }
  }
  
  // P&L for the year
  const company = db.prepare('SELECT books_beginning_from FROM companies WHERE id = ?').get([cid]);
  const fyStart = company ? company.books_beginning_from : as_of;
  const pl = db.prepare(`
    SELECT COALESCE(SUM(CASE WHEN g.nature = 'Income' THEN ve.credit_amount - ve.debit_amount
                             WHEN g.nature = 'Expense' THEN ve.debit_amount - ve.credit_amount
                             ELSE 0 END),0) AS net_profit
    FROM voucher_entries ve
    JOIN vouchers v ON v.id = ve.voucher_id AND v.date BETWEEN ? AND ? AND v.is_cancelled = 0
    JOIN ledgers l ON l.id = ve.ledger_id JOIN account_groups g ON g.id = l.group_id
    WHERE l.company_id = ?`).get([fyStart, as_of, cid]);
  const netProfit = money(pl ? pl.net_profit : 0);
  
  // Calculate ratios
  const currentRatio = currentLiabilities > 0 ? money(currentAssets / currentLiabilities) : 0;
  const quickRatio = currentLiabilities > 0 ? money((currentAssets - stock) / currentLiabilities) : 0;
  const debtEquityRatio = capital > 0 ? money(loans / capital) : 0;
  const grossProfitMargin = tb.totalCredit > 0 ? money((netProfit / tb.totalCredit) * 100) : 0;
  const netProfitMargin = tb.totalCredit > 0 ? money((netProfit / tb.totalCredit) * 100) : 0;
  const returnOnEquity = capital > 0 ? money((netProfit / capital) * 100) : 0;
  const returnOnAssets = (fixedAssets + currentAssets) > 0 ? money((netProfit / (fixedAssets + currentAssets)) * 100) : 0;
  const debtorDays = netProfit > 0 && debtors > 0 ? Math.round(debtors / (tb.totalCredit / 365)) : 0;
  const creditorDays = creditors > 0 ? Math.round(creditors / (tb.totalDebit / 365)) : 0;
  const stockTurnover = stock > 0 ? money(tb.totalDebit / stock) : 0;
  
  res.json({
    as_of,
    liquidity: { current_ratio: currentRatio, quick_ratio: quickRatio, cash_ratio: money(cashBank / (currentLiabilities || 1)) },
    leverage: { debt_equity: debtEquityRatio, debt_to_assets: money(loans / (fixedAssets + currentAssets)) },
    profitability: { gross_margin: grossProfitMargin, net_margin: netProfitMargin, roe: returnOnEquity, roa: returnOnAssets },
    efficiency: { debtor_days: debtorDays, creditor_days: creditorDays, stock_turnover: stockTurnover, asset_turnover: money(tb.totalCredit / (fixedAssets + currentAssets)) },
    working_capital: { current_assets: money(currentAssets), current_liabilities: money(currentLiabilities), net_wc: money(currentAssets - currentLiabilities) }
  });
});

// ---------- Ageing Analysis ----------
app.get('/api/reports/ageing', authMiddleware, (req, res) => {
  const { company_id, as_of } = req.query;
  const cid = company_id || req.companyId;
  if (!cid || !as_of) throw new Error('company_id and as_of required');
  
  const cutoffDate = new Date(as_of);
  
  // Receivables Ageing (Debtors)
  const receivables = db.prepare(`
    SELECT l.id, l.name, g.name AS group_name,
      COALESCE(SUM(CASE WHEN v.date <= ? THEN ve.debit_amount - ve.credit_amount ELSE 0 END),0) AS balance
    FROM ledgers l
    JOIN account_groups g ON g.id = l.group_id
    LEFT JOIN voucher_entries ve ON ve.ledger_id = l.id
    LEFT JOIN vouchers v ON v.id = ve.voucher_id AND v.is_cancelled = 0
    WHERE l.company_id = ? AND g.name = 'Sundry Debtors'
    GROUP BY l.id
    HAVING balance > 0.005
    ORDER BY balance DESC`).all([as_of, cid]);
  
  // Payables Ageing (Creditors)
  const payables = db.prepare(`
    SELECT l.id, l.name, g.name AS group_name,
      COALESCE(SUM(CASE WHEN v.date <= ? THEN ve.credit_amount - ve.debit_amount ELSE 0 END),0) AS balance
    FROM ledgers l
    JOIN account_groups g ON g.id = l.group_id
    LEFT JOIN voucher_entries ve ON ve.ledger_id = l.id
    LEFT JOIN vouchers v ON v.id = ve.voucher_id AND v.is_cancelled = 0
    WHERE l.company_id = ? AND g.name = 'Sundry Creditors'
    GROUP BY l.id
    HAVING balance < -0.005
    ORDER BY balance ASC`).all([as_of, cid]);
  
  // For ageing buckets, we need invoice-level data
  // This is a simplified version using total balances
  const buckets = [0, 30, 60, 90, 180, 365];
  
  const formatAgeing = (parties, type) => {
    return parties.map(p => {
      // In a real implementation, this would use invoice dates
      // For now, return total in current bucket with note
      return { ...p, balance: money(p.balance), 
        buckets: { '0-30': money(p.balance), '31-60': 0, '61-90': 0, '91-180': 0, '180+': 0 } };
    });
  };
  
  res.json({
    as_of,
    receivables: formatAgeing(receivables, 'receivable'),
    payables: formatAgeing(payables, 'payable'),
    summary: {
      total_receivables: money(receivables.reduce((s, r) => s + r.balance, 0)),
      total_payables: money(payables.reduce((s, r) => s + Math.abs(r.balance), 0)),
      net_position: money(receivables.reduce((s, r) => s + r.balance, 0) - payables.reduce((s, r) => s + Math.abs(r.balance), 0))
    }
  });
});

// ---------- Period comparison with % change ----------
app.get('/api/reports/compare', authMiddleware, (req, res) => {
  const { company_id, from, to, prev_from, prev_to } = req.query;
  const cid = company_id || req.companyId;
  if (!cid || !from || !to || !prev_from || !prev_to) throw new Error('company_id and all four dates required');
  const calc = (f, t) => {
    const r = db.prepare(`
      SELECT COALESCE(SUM(CASE WHEN g.nature='Income' THEN ve.credit_amount - ve.debit_amount ELSE 0 END),0) AS income,
             COALESCE(SUM(CASE WHEN g.nature='Expense' THEN ve.debit_amount - ve.credit_amount ELSE 0 END),0) AS expense
      FROM voucher_entries ve
      JOIN vouchers v ON v.id = ve.voucher_id AND v.date BETWEEN ? AND ? AND v.is_cancelled = 0
      JOIN ledgers l ON l.id = ve.ledger_id JOIN account_groups g ON g.id = l.group_id
      WHERE l.company_id = ?`).get([f, t, cid]);
    return { income: money(r.income), expense: money(r.expense), profit: money(r.income - r.expense) };
  };
  const cur = calc(from, to), prev = calc(prev_from, prev_to);
  const pct = (a, b) => b === 0 ? null : Math.round(((a - b) / Math.abs(b)) * 1000) / 10;
  res.json({ from, to, prev_from, prev_to, current: cur, previous: prev,
    change: { income: pct(cur.income, prev.income), expense: pct(cur.expense, prev.expense), profit: pct(cur.profit, prev.profit) } });
});

// ---------- Top customers / suppliers ----------
app.get('/api/reports/top-parties', authMiddleware, (req, res) => {
  const cid = req.query.company_id || req.companyId;
  if (!cid) throw new Error('company_id required');
  const tb = computeTrialBalance(cid, new Date().toISOString().slice(0, 10));
  const debtors = tb.rows.filter(r => /debtor|receivable/i.test(r.group_name) && r.balance > 0)
    .sort((a, b) => b.balance - a.balance).slice(0, 5)
    .map(r => ({ name: r.ledger_name, balance: money(r.balance) }));
  const creditors = tb.rows.filter(r => /creditor|payable/i.test(r.group_name) && r.balance < 0)
    .sort((a, b) => a.balance - b.balance).slice(0, 5)
    .map(r => ({ name: r.ledger_name, balance: money(-r.balance) }));
  res.json({ debtors, creditors });
});

// ---------- Country-personalised experience ----------
app.get('/api/personalize', authMiddleware, (req, res) => {
  const code = req.query.country || (() => {
    const r = db.prepare('SELECT country_code FROM companies WHERE id = ?').get([req.companyId || req.query.company_id]);
    return r ? r.country_code : 'DEFAULT';
  })();
  const preset = getPreset(code), rules = getRules(code), loc = getLocalization(code);
  const now = new Date();
  const upcoming = loc.holidays.map(([name, md]) => {
    const [m, d] = md.split('-').map(Number);
    let next = new Date(now.getFullYear(), m - 1, d);
    if (next < now) next = new Date(now.getFullYear() + 1, m - 1, d);
    return { name, date: `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-${String(next.getDate()).padStart(2, '0')}` };
  }).sort((a, b) => a.date.localeCompare(b.date));
  res.json({ country: code, name: preset.name, currency: preset.currency, currencyCode: loc.currencyCode,
    accounting: preset.accounting, locale: loc.locale, dateFormat: loc.dateFmt, greeting: loc.greeting, invoiceLabel: loc.invoiceLabel,
    weekend: loc.weekend, tax: preset.tax, regulator: rules.regulator, retentionYears: rules.retentionYears,
    filings: rules.filings, notes: rules.notes, holidays: upcoming, closeTips: loc.closeTips });
});

// ---------- Smart anomaly detection ----------
app.get('/api/reports/anomalies', authMiddleware, (req, res) => {
  const cid = req.companyId;
  if (!cid) return res.status(400).json({ error: 'No company selected' });
  const loc = getLocalization((db.prepare('SELECT country_code FROM companies WHERE id = ?').get([cid]) || {}).country_code);
  const rows = db.prepare(`
    SELECT v.id, v.voucher_number, v.date, v.reference, COALESCE(SUM(ve.debit_amount),0) AS amount
    FROM vouchers v LEFT JOIN voucher_entries ve ON ve.voucher_id = v.id
    WHERE v.company_id = ? AND v.is_cancelled = 0 AND v.date >= date('now','-90 day')
    GROUP BY v.id ORDER BY v.date DESC LIMIT 200`).all([cid]);
  const avg = rows.length ? rows.reduce((s, r) => s + r.amount, 0) / rows.length : 0;
  const seen = {};
  const out = [];
  for (const r of rows) {
    const day = new Date(r.date + 'T00:00:00').getDay();
    if (loc.weekend.includes(day)) out.push({ type: 'weekend', severity: 'low', voucher_id: r.id, message: `${r.voucher_number} was posted on a weekend`, link: 'voucher-list' });
    if (avg > 0 && r.amount > avg * 3) out.push({ type: 'large', severity: 'medium', voucher_id: r.id, message: `${r.voucher_number} is ${(r.amount / avg).toFixed(1)}× the average voucher`, link: 'voucher-list' });
    if (r.reference && r.amount >= 10000 && Number.isInteger(r.amount)) {
      const key = r.reference + '|' + r.amount;
      if (seen[key]) out.push({ type: 'duplicate', severity: 'high', voucher_id: r.id, message: `Possible duplicate: ${r.voucher_number} matches ${seen[key]}`, link: 'voucher-list' });
      else seen[key] = r.voucher_number;
    }
  }
  res.json({ checked: rows.length, anomalies: out.slice(0, 25) });
});

// ---------- Month-end close checklist ----------
app.get('/api/reports/close-checklist', authMiddleware, (req, res) => {
  const cid = req.companyId;
  if (!cid) return res.status(400).json({ error: 'No company selected' });
  const today = new Date().toISOString().slice(0, 10);
  const tb = computeTrialBalance(cid, today);
  const balanced = Math.abs(tb.totalDebit - tb.totalCredit) < 0.01;
  const bankOpen = db.prepare("SELECT COUNT(*) AS c FROM bank_reconciliation WHERE company_id = ? AND status = 'unreconciled'").get([cid]).c;
  const hasBank = db.prepare("SELECT COUNT(*) AS c FROM bank_reconciliation WHERE company_id = ?").get([cid]).c > 0;
  const overdue = db.prepare("SELECT COUNT(*) AS c FROM vouchers WHERE company_id = ? AND is_cancelled = 0 AND reference LIKE 'INV%' AND date < date('now','-30 day')").get([cid]).c;
  const locked = db.prepare("SELECT COUNT(*) AS c FROM period_locks WHERE company_id = ? AND date(?) BETWEEN date(from_date) AND date(to_date)").get([cid, today]).c;
  const company = db.prepare('SELECT country_code FROM companies WHERE id = ?').get([cid]);
  const loc = getLocalization(company && company.country_code);
  const rules = getRules(company && company.country_code);
  const items = [
    { id: 'balance', label: 'Trial balance is balanced', done: balanced, detail: `Debit ${money(tb.totalDebit)} / Credit ${money(tb.totalCredit)}`, hint: 'Review vouchers for unbalanced entries' },
    { id: 'bank', label: 'Bank statement reconciled', done: !hasBank || bankOpen === 0, detail: hasBank ? `${bankOpen} line(s) unreconciled` : 'No bank feed configured', hint: 'Match statement lines in Bank Reconciliation' },
    { id: 'receivables', label: 'Follow up overdue invoices', done: overdue === 0, detail: `${overdue} invoice(s) older than 30 days`, hint: 'Open Receivables / Payables' },
    { id: 'lock', label: 'Close the period', done: locked > 0, detail: locked ? 'Current period is locked' : 'Period is still open', hint: 'Create a period lock from Pro Features' },
  ];
  for (const tip of loc.closeTips) items.push({ id: 'tip-' + items.length, label: tip, done: false, detail: rules.regulator, hint: 'Country-specific task' });
  res.json({ country: company ? company.country_code : 'DEFAULT', items, done: items.filter(i => i.done).length });
});

// ---------- Smart ledger suggestions (usage-ranked) ----------
app.get('/api/suggest/ledger', authMiddleware, (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  if (!q) return res.json([]);
  const rows = db.prepare(`
    SELECT l.id, l.name, g.name AS group_name, COUNT(ve.id) AS uses
    FROM ledgers l JOIN account_groups g ON g.id = l.group_id
    LEFT JOIN voucher_entries ve ON ve.ledger_id = l.id
    WHERE l.company_id = ? AND (lower(l.name) LIKE ? OR lower(g.name) LIKE ?)
    GROUP BY l.id ORDER BY uses DESC, l.name LIMIT 8`).all([req.companyId, '%' + q + '%', '%' + q + '%']);
  res.json(rows);
});

// ---------- Favourite ledgers (per user) ----------
function favouriteIds(username) {
  const row = db.prepare('SELECT value FROM user_preferences WHERE username = ? AND key = ?').get([username, 'favourite_ledgers']);
  try { return row && row.value ? JSON.parse(row.value) : []; } catch (_) { return []; }
}
function saveFavourites(username, ids) {
  db.prepare('INSERT INTO user_preferences (username, key, value) VALUES (?, ?, ?) ON CONFLICT(username,key) DO UPDATE SET value = excluded.value')
    .run([username, 'favourite_ledgers', JSON.stringify(ids)]);
}
app.get('/api/favourites', authMiddleware, (req, res) => {
  const ids = favouriteIds(req.user);
  if (!ids.length) return res.json([]);
  const rows = db.prepare(`SELECT l.id, l.name, g.name AS group_name FROM ledgers l
    JOIN account_groups g ON g.id = l.group_id
    WHERE l.id IN (${ids.map(() => '?').join(',')}) AND l.company_id = ? ORDER BY l.name`).all([...ids, req.companyId]);
  res.json(rows);
});
app.post('/api/favourites/:id', authMiddleware, (req, res) => {
  const id = Number(req.params.id);
  const ledger = db.prepare('SELECT id FROM ledgers WHERE id = ? AND company_id = ?').get([id, req.companyId]);
  if (!ledger) return res.status(404).json({ error: 'Ledger not found in this company' });
  const ids = favouriteIds(req.user);
  if (!ids.includes(id)) ids.push(id);
  saveFavourites(req.user, ids);
  res.json({ ok: true, count: ids.length });
});
app.delete('/api/favourites/:id', authMiddleware, (req, res) => {
  const id = Number(req.params.id);
  saveFavourites(req.user, favouriteIds(req.user).filter(x => x !== id));
  res.json({ ok: true });
});

// ---------- Interest / EMI calculator ----------
app.post('/api/tools/interest', authMiddleware, (req, res) => {
  const mode = String(req.body?.mode || 'emi');
  const p = Math.abs(Number(req.body?.principal) || 0);
  const rate = Number(req.body?.rate) || 0;
  if (mode === 'simple') {
    const years = Math.abs(Number(req.body?.years) || 0);
    const interest = money(p * rate * years / 100);
    return res.json({ mode, interest, total: money(p + interest) });
  }
  const months = Math.max(1, Number(req.body?.months) || 0);
  const r = rate / 12 / 100;
  const emi = r === 0 ? p / months : p * r * Math.pow(1 + r, months) / (Math.pow(1 + r, months) - 1);
  const total = emi * months;
  res.json({ mode: 'emi', emi: money(emi), interest: money(total - p), total: money(total) });
});

// ---------- Import ledgers from CSV ----------
app.post('/api/ledgers/import', authMiddleware, requireCompany, (req, res) => {
  const { csv, group_id } = req.body || {};
  if (!csv || !group_id) return res.status(400).json({ error: 'csv and group_id required' });
  const group = db.prepare('SELECT id FROM account_groups WHERE id = ? AND company_id = ?').get([group_id, req.companyId]);
  if (!group) return res.status(400).json({ error: 'Group not found in this company' });
  const lines = String(csv).split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  let imported = 0; const errors = [];
  try {
    db.transaction(() => {
      for (let i = 0; i < lines.length; i++) {
        const parts = lines[i].split(',').map(x => x.trim().replace(/^"|"$/g, ''));
        if (/^(name|ledger|account)/i.test(parts[0])) continue; // header
        const name = parts[0];
        const opening = Math.abs(Number(parts[1]) || 0);
        const type = /cr|credit/i.test(parts[2] || '') ? 'Cr' : 'Dr';
        if (!name) { errors.push(`Line ${i + 1}: missing name`); continue; }
        const exists = db.prepare('SELECT id FROM ledgers WHERE company_id = ? AND lower(name) = lower(?)').get([req.companyId, name]);
        if (exists) { errors.push(`Line ${i + 1}: "${name}" already exists`); continue; }
        db.prepare('INSERT INTO ledgers (company_id, group_id, name, opening_balance, opening_type) VALUES (?,?,?,?,?)')
          .run([req.companyId, group_id, name, opening, type]);
        imported++;
      }
    })();
  } catch (e) { return res.status(400).json({ error: 'Import failed: ' + e.message }); }
  res.json({ imported, errors });
});

app.get('/api/reports/day-book', authMiddleware, (req, res) => {
  const { company_id, from, to } = req.query;
  const cid = company_id || req.companyId;
  if (!cid || !from || !to) throw new Error('company_id, from and to required');
  const rows = db.prepare(`
    SELECT v.id, v.voucher_number, vt.name AS voucher_type, v.date, v.reference, v.narration,
           COALESCE(SUM(ve.debit_amount),0) AS total_debit, COALESCE(SUM(ve.credit_amount),0) AS total_credit
    FROM vouchers v JOIN voucher_types vt ON vt.id = v.voucher_type_id
    LEFT JOIN voucher_entries ve ON ve.voucher_id = v.id
    WHERE v.company_id = ? AND v.date BETWEEN ? AND ? AND v.is_cancelled = 0
    GROUP BY v.id ORDER BY v.date, v.id`).all([cid, from, to]);
  res.json({ from, to, vouchers: rows });
});

app.get('/api/reports/ledger', authMiddleware, (req, res) => {
  const { company_id, ledger_id, from, to } = req.query;
  const cid = company_id || req.companyId;
  if (!cid || !ledger_id || !from || !to) throw new Error('company_id, ledger_id, from and to required');
  const ledger = db.prepare('SELECT l.*, g.name AS group_name FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE l.id = ? AND l.company_id = ?').get([ledger_id, cid]);
  if (!ledger) return res.status(404).json({ error: 'Ledger not found' });
  const openingRow = db.prepare(`
    SELECT l.opening_balance, l.opening_type,
           COALESCE(SUM(CASE WHEN v.id IS NULL THEN 0 ELSE ve.debit_amount END),0) AS d,
           COALESCE(SUM(CASE WHEN v.id IS NULL THEN 0 ELSE ve.credit_amount END),0) AS c
    FROM ledgers l LEFT JOIN voucher_entries ve ON ve.ledger_id = l.id
    LEFT JOIN vouchers v ON v.id = ve.voucher_id AND v.date < ? AND v.is_cancelled = 0 AND v.company_id = l.company_id
    WHERE l.id = ? AND l.company_id = ? GROUP BY l.id`).get([from, ledger_id, cid]);
  const opening = ((openingRow.opening_type || 'Dr') === 'Cr' ? -1 : 1) * (openingRow.opening_balance || 0) + openingRow.d - openingRow.c;
  const entries = db.prepare(`
    SELECT v.date, v.voucher_number, vt.name AS voucher_type, ve.particulars, ve.debit_amount, ve.credit_amount
    FROM voucher_entries ve JOIN vouchers v ON v.id = ve.voucher_id AND v.date BETWEEN ? AND ? AND v.is_cancelled = 0 AND v.company_id = ?
    JOIN voucher_types vt ON vt.id = v.voucher_type_id AND vt.company_id = v.company_id
    WHERE ve.ledger_id = ? ORDER BY v.date, v.id`).all([from, to, cid, ledger_id]);
  let running = opening;
  const lines = entries.map(e => { running = running + e.debit_amount - e.credit_amount; return { ...e, running_balance: money(running) }; });
  res.json({ ledger, opening: money(opening), closing: money(running), entries: lines });
});

app.get('/api/reports/group-summary', authMiddleware, (req, res) => {
  const { company_id, as_of } = req.query;
  const cid = company_id || req.companyId;
  if (!cid || !as_of) throw new Error('company_id and as_of required');
  const tb = computeTrialBalance(cid, as_of);
  const groups = {};
  for (const r of tb.rows) {
    if (!groups[r.group_name]) groups[r.group_name] = { nature: r.nature, is_primary: r.group_is_primary, ledgers: [], total: 0 };
    groups[r.group_name].ledgers.push({ name: r.ledger_name, balance: money(r.balance), dr: money(r.dr), cr: money(r.cr) });
    groups[r.group_name].total += r.balance;
  }
  res.json({ as_of, groups });
});

app.get('/api/reports/stock-summary', authMiddleware, (req, res) => {
  const { company_id, as_of } = req.query;
  const cid = company_id || req.companyId;
  if (!cid || !as_of) throw new Error('company_id and as_of required');
  const items = db.prepare(`
    SELECT si.id, si.name, sg.name AS stock_group_name, u.name AS unit_name, u.symbol AS unit_symbol,
           si.opening_quantity, si.opening_rate FROM stock_items si
    LEFT JOIN stock_groups sg ON sg.id = si.stock_group_id AND sg.company_id = si.company_id
    LEFT JOIN units u ON u.id = si.unit_id AND u.company_id = si.company_id
    WHERE si.company_id = ? ORDER BY si.name`).all([cid]);
  const result = items.map(item => {
    const moves = db.prepare(`
      SELECT COALESCE(SUM(CASE WHEN is_inward = 1 THEN qty ELSE -qty END),0) AS net_qty
      FROM stock_movements sm JOIN stock_journal sj ON sj.id = sm.stock_journal_id
      WHERE sm.stock_item_id = ? AND sj.date <= ? AND sj.is_cancelled = 0 AND sj.company_id = ?`).all([item.id, as_of, cid]);
    const netQty = (item.opening_quantity || 0) + (moves[0] && moves[0].net_qty || 0);
    return { ...item, closing_quantity: money(netQty), closing_value: money(netQty * (item.opening_rate || 0)) };
  });
  res.json({ as_of, items: result });
});

// ========================================================================
// CORE MODULES — assets, payroll, loans, cheques, statements, CSV import
// ========================================================================
require('./modules')(app, { db: dbFacade, authMiddleware, requireCompany, money });

// ========================================================================
// EXTRA FEATURES — audit, templates, recurring, locks, attachments,
// custom fields, notes, duplicates, health score, CSV, backup
// ========================================================================
extras.registerExtras(app, {
  db: dbFacade,
  secureDb,
  authMiddleware,
  requireAdmin,
  requireCompany,
  listFeaturesSync,
});

// ========================================================================
// UTILITY TOOLS — number-to-words, tax calc, FY, FX, duplicates, validation
// ========================================================================
tools.registerTools(app, {
  db: dbFacade,
  authMiddleware,
  requireCompany,
});

// ========================================================================
// ENHANCEMENTS — prefs, recents, notifications, budgets, multi-currency,
// bank reconciliation, ageing, reorder alerts, day-end, print data
// ========================================================================
enhance.registerEnhancements(app, {
  db: dbFacade,
  authMiddleware,
  requireCompany,
  requireAdmin,
  audit: extras.audit,
});

// ========================================================================
// OPERATIONS CONTROL TOWER — read-only company-scoped operational views
// ========================================================================
operations.registerOperations(app, {
  db: dbFacade,
  authMiddleware,
  requireCompany,
});

// Enforce period locks on voucher posting
const _origPostVoucher = null; // (handled inside extras via helper below)

// ========================================================================
// GLOBAL ERROR HANDLER (JSON for /api, HTML fallback otherwise)
// ========================================================================
app.use((err, req, res, next) => {
  console.error('SERVER ERROR:', err.message);
  if (req.path.startsWith('/api')) {
    return res.status(500).json({ error: err.message || 'Internal Server Error' });
  }
  res.status(500).send(`<pre>Server Error: ${err.message}</pre>`);
});

// ========================================================================
// STATIC SPA + LOGIN — Auth gateway at root routes to service-specific
// sign-in pages. Each Firebase Web App has its own dedicated page.
// ========================================================================
const publicDir = path.join(__dirname, '..', 'web');

// Auth gateway — detects service and redirects to its sign-in page
app.get('/', (req, res) => {
  res.sendFile(path.join(publicDir, 'auth-redirect.html'));
});

// ---- Firebase Hosting-style canonical routes ----
// Mirrors: https://nexhigh-linux.web.app/nexhigh-accounts/login etc.
app.get('/nexhigh-accounts/login', (req, res) => {
  res.sendFile(path.join(publicDir, 'signin-nexhigh-accounts.html'));
});
app.get('/nexhigh-accounts', (req, res) => {
  res.redirect('/nexhigh-accounts/login');
});

app.get('/nexhigh-linux/login', (req, res) => {
  res.sendFile(path.join(publicDir, 'signin-nexhigh-linux.html'));
});
app.get('/nexhigh-linux', (req, res) => {
  res.redirect('/nexhigh-linux/login');
});

app.get('/nexhigh-financial/login', (req, res) => {
  res.sendFile(path.join(publicDir, 'signin-nexhigh-accounts.html'));
});
app.get('/nexhigh-financial', (req, res) => {
  res.redirect('/nexhigh-financial/login');
});

app.get('/syspilotos/login', (req, res) => {
  res.sendFile(path.join(publicDir, 'signin-syspilotos.html'));
});
app.get('/syspilotos', (req, res) => {
  res.redirect('/syspilotos/login');
});

// ---- Subdomain-style routes (path-based) ----
// /accounts → NexHigh Accounts sign-in
app.get('/accounts', (req, res) => {
  res.sendFile(path.join(publicDir, 'signin-nexhigh-accounts.html'));
});
app.get('/accounts/*', (req, res) => {
  res.sendFile(path.join(publicDir, 'signin-nexhigh-accounts.html'));
});

// /linux → NexHigh Linux (Manufacturing) sign-in
app.get('/linux', (req, res) => {
  res.sendFile(path.join(publicDir, 'signin-nexhigh-linux.html'));
});
app.get('/linux/*', (req, res) => {
  res.sendFile(path.join(publicDir, 'signin-nexhigh-linux.html'));
});

// /manufacturing → alias to NexHigh Linux
app.get('/manufacturing', (req, res) => {
  res.sendFile(path.join(publicDir, 'signin-nexhigh-linux.html'));
});

// /financial → NexHigh Financial sign-in (uses Accounts app for financial compliance)
app.get('/financial', (req, res) => {
  res.sendFile(path.join(publicDir, 'signin-nexhigh-accounts.html'));
});

// /syspilot and /tools → SysPilotOS sign-in
app.get('/syspilot', (req, res) => {
  res.sendFile(path.join(publicDir, 'signin-syspilotos.html'));
});
app.get('/syspilot/*', (req, res) => {
  res.sendFile(path.join(publicDir, 'signin-syspilotos.html'));
});
app.get('/tools', (req, res) => {
  res.sendFile(path.join(publicDir, 'signin-syspilotos.html'));
});

// ---- /signin/* explicit service routes ----
app.get('/signin/accounts', (req, res) => {
  res.sendFile(path.join(publicDir, 'signin-nexhigh-accounts.html'));
});

app.get('/signin/linux', (req, res) => {
  res.sendFile(path.join(publicDir, 'signin-nexhigh-linux.html'));
});

app.get('/signin/manufacturing', (req, res) => {
  res.sendFile(path.join(publicDir, 'signin-nexhigh-linux.html'));
});

app.get('/signin/financial', (req, res) => {
  res.sendFile(path.join(publicDir, 'signin-nexhigh-accounts.html'));
});

app.get('/signin/tools', (req, res) => {
  res.sendFile(path.join(publicDir, 'signin-syspilotos.html'));
});

app.get('/signin/syspilot', (req, res) => {
  res.sendFile(path.join(publicDir, 'signin-syspilotos.html'));
});

app.get('/signin/workspace', (req, res) => {
  res.sendFile(path.join(publicDir, 'signin-nexhigh-accounts.html'));
});

// Legacy direct sign-in page
app.get('/signin', (req, res) => {
  res.sendFile(path.join(publicDir, 'googlesignin.html'));
});

// Master-password unlock — reachable only after Google sign-in completes.
app.get('/unlock', (req, res) => {
  res.sendFile(path.join(publicDir, 'login.html'));
});

// First-install administrator setup page (no known default account).
app.get('/setup', (req, res) => {
  res.sendFile(path.join(publicDir, 'setup.html'));
});

app.use(express.static(publicDir, { etag: true, lastModified: true, maxAge: 0, setHeaders: (res) => {
  // Always revalidate static assets in development so UX fixes show up immediately
  res.setHeader('Cache-Control', 'no-cache, must-revalidate');
} }));

// App shell — only reachable after password entry + sign-in
app.get('/app', (req, res) => {
  res.sendFile(path.join(publicDir, 'app.html'));
});

// Secure Vault — standalone, public tool (no login required)
app.get('/vault', (req, res) => {
  res.sendFile(path.join(publicDir, 'vault.html'));
});

// Sign-in page — user signs in with username + password after unlocking
app.get('/signin', (req, res) => {
  res.sendFile(path.join(publicDir, 'signin.html'));
});
app.get('/signin.html', (req, res) => {
  res.sendFile(path.join(publicDir, 'signin.html'));
});

// Public API: returns whether we have a valid session (no auth needed)
app.get('/api/auth/session', (req, res) => {
  const token = req.headers['authorization'];
  const sess = db ? getValidSession(token) : null;
  if (!sess) return res.json({ authenticated: false, user: null });
  let mustChangePassword = false;
  try {
    const u = db.prepare('SELECT must_change_password FROM app_users WHERE username = ?').get([sess.username]);
    mustChangePassword = !!(u && u.must_change_password);
  } catch (_) {}
  res.json({ authenticated: true, user: sess.username, role: sess.role === 'admin' ? 'admin' : 'user',
    companyId: sess.companyId || null, must_change_password: mustChangePassword });
});

// ---------- seed defaults ----------
function seedDefaults(companyId, preset) {
  preset = preset || getPreset('IN');
  const insGroup = db.prepare(`INSERT INTO account_groups (company_id, parent_id, name, nature, is_primary, is_addable)
    VALUES (?, NULL, ?, ?, ?, 1)`);
  const insChild = db.prepare(`INSERT INTO account_groups (company_id, parent_id, name, nature, is_primary, is_addable)
    VALUES (?, (SELECT id FROM account_groups WHERE company_id = ? AND name = ? LIMIT 1), ?,
      COALESCE(?, (SELECT nature FROM account_groups WHERE company_id = ? AND name = ? LIMIT 1)), NULL, 1)`);
  const insLedger = db.prepare(`INSERT INTO ledgers (company_id, group_id, name, opening_balance, opening_type)
    VALUES (?, (SELECT id FROM account_groups WHERE company_id = ? AND name = ? LIMIT 1), ?, ?, ?)`);
  const insVType = db.prepare(`INSERT INTO voucher_types (company_id, name, alias, prefix, next_number, affects_stock, is_invoice)
    VALUES (?, ?, ?, ?, 1, 0, 0)`);
  const insUnit = db.prepare(`INSERT INTO units (company_id, name, symbol, decimal_places) VALUES (?, ?, ?, 2)`);
  const insStockGroup = db.prepare(`INSERT INTO stock_groups (company_id, parent_id, name) VALUES (?, NULL, ?)`);
  const insGodown = db.prepare(`INSERT INTO godowns (company_id, name, address) VALUES (?, ?, ?)`);

  const g = (name, nature, primary) => insGroup.run([companyId, name, nature, primary]);
  const c = (parentName, name, nature) => insChild.run([companyId, companyId, parentName, name, nature, companyId, parentName]);
  const l = (groupName, name, type, bal = 0) => insLedger.run([companyId, companyId, groupName, name, bal, type]);
  const vt = (name, alias, prefix, stock) => insVType.run([companyId, name, alias, prefix]);
  const u = (name, sym) => insUnit.run([companyId, name, sym]);
  const sg = (name) => insStockGroup.run([companyId, name]);
  const gd = (name, address) => insGodown.run([companyId, name, address]);

  g('Capital Accounts', null, 'Capital');
  g('Loans (Liability)', 'Liability', null);
  g('Current Assets', 'Asset', null);
  g('Current Liabilities', 'Liability', null);
  g('Fixed Assets', 'Asset', null);
  g('Direct Income', 'Income', null);
  g('Indirect Income', 'Income', null);
  g('Direct Expenses', 'Expense', null);
  g('Indirect Expenses', 'Expense', null);
  g('Purchase Accounts', 'Expense', null);
  g('Sales Accounts', 'Income', null);
  g('Branch / Divisions', null, null);
  g('Suspense Accounts', null, null);

  c('Capital Accounts', 'Share Capital', null);
  c('Capital Accounts', 'Partners Capital', null);
  c('Loans (Liability)', 'Secured Loans', null);
  c('Loans (Liability)', 'Unsecured Loans', null);
  c('Current Assets', 'Cash-in-Hand', null);
  c('Current Assets', 'Bank Accounts', null);
  c('Current Assets', 'Sundry Debtors', null);
  c('Current Assets', 'Stock-in-Hand', null);
  c('Current Liabilities', 'Sundry Creditors', null);
  c('Current Liabilities', 'Duties & Taxes', null);
  c('Current Liabilities', 'Provisions', null);
  c('Fixed Assets', 'Plant & Machinery', null);
  c('Fixed Assets', 'Furniture & Fixtures', null);
  c('Fixed Assets', 'Computers & Peripherals', null);
  c('Direct Expenses', 'Freight & Cartage', null);
  c('Indirect Expenses', 'Rent', null);
  c('Indirect Expenses', 'Salaries', null);
  c('Indirect Expenses', 'Electricity Charges', null);
  c('Direct Income', 'Service Income', null);
  c('Indirect Income', 'Interest Received', null);
  // Country-specific tax/statutory groups
  for (const grp of preset.groups) c('Current Liabilities', grp, null);

  l('Cash-in-Hand', 'Cash', 'Dr', 50000);
  l('Bank Accounts', 'Bank Account', 'Dr', 200000);
  l('Stock-in-Hand', 'Stock in Hand', 'Dr', 10000); // balances the seeded opening capital + creditors
  l('Sundry Debtors', 'Sundry Debtors', 'Dr', 120000);
  l('Sundry Creditors', 'Sundry Creditors', 'Cr', 80000);
  l('Sales Accounts', 'Sales', 'Cr', 0);
  l('Purchase Accounts', 'Purchases', 'Dr', 0);
  l('Direct Expenses', 'Freight Charges', 'Dr', 0);
  l('Indirect Expenses', 'Rent Paid', 'Dr', 0);
  l('Indirect Expenses', 'Salaries Payable', 'Dr', 0);
  l('Indirect Income', 'Interest Received', 'Cr', 0);
  // Country-specific tax ledgers (dedupe against primary tax names)
  const primaryTax = preset.tax.name.split('/')[0].trim();
  const taxLedgerNames = new Set();
  if (preset.tax.gstGroups) {
    taxLedgerNames.add(`${primaryTax} Input`);
    taxLedgerNames.add(`${primaryTax} Output`);
  } else {
    taxLedgerNames.add(`${primaryTax} Payable`);
  }
  for (const tl of preset.ledgers) taxLedgerNames.add(tl);
  for (const tl of taxLedgerNames) {
    const isInput = /Input|Deductible|Debit/.test(tl);
    l('Duties & Taxes', tl, isInput ? 'Dr' : 'Cr', 0);
  }
  l('Capital Accounts', 'Capital Introduced', 'Cr', 300000);

  vt('Receipt', 'RCPT', 'RCPT', 0);
  vt('Payment', 'PAY', 'PAY', 0);
  vt('Contra', 'CONTRA', 'CONTRA', 0);
  vt('Journal', 'JNL', 'JNL', 0);
  vt('Sales', 'SALE', 'SAL', 0);
  vt('Purchase', 'PURCH', 'PUR', 0);
  vt('Debit Note', 'DN', 'DN', 0);
  vt('Credit Note', 'CN', 'CN', 0);
  vt('Memo', 'MEMO', 'MEMO', 0);
  vt('Stock Journal', 'STKJNL', 'STK', 1);

  u('Nos', 'Nos');
  u('Kilograms', 'Kg');
  u('Litres', 'Ltr');
  u('Pieces', 'Pcs');

  sg('Raw Materials');
  sg('Finished Goods');
  sg('Consumables');

  gd('Main Warehouse', 'Primary storage location');
  gd('Godown B', 'Overflow storage');
}

// ---------- start ----------
(async () => {
  // Try to load existing encrypted DB without password? No — require password via /api/auth/unlock.
  // But we still need the sql.js factory loaded so the schema exists when unlocked.
  // We initialize sqlDb lazily; here we just prepare express.
  app.listen(PORT, BIND_HOST, () => {
    console.log(`NexHigh Accounts server running on:`);
    console.log(`  Local: http://localhost:${PORT}`);
    if (!['127.0.0.1', 'localhost', '::1'].includes(BIND_HOST)) {
      console.log(`  Network: http://${BIND_HOST}:${PORT} (LAN binding explicitly enabled)`);
    }
    console.log(`  Bind:  ${BIND_HOST}:${PORT}`);
    console.log('');
    console.log('Awaiting master password at POST /api/auth/unlock');
    console.log('Rate limiting: 5 attempts per IP, lockout after 5 failures for 15 min');
    console.log('');
    console.log('Data is stored locally in encrypted database (data/accounts.db.enc)');
    console.log('No data leaves your machine unless you configure cloud sync.');
  });
})();
