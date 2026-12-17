/**
 * access-map.js — static access maps used by the server.
 *
 * `SERVICE_APPS` lists the Firebase web apps each sign-in page may claim, and
 * `moduleForPath` maps an API path to the data-access module it belongs to
 * (mirrors app.js routeModule). Kept in their own module so the mapping can be
 * tested without starting the full server.
 */

// Firebase Web Apps used by the dedicated sign-in pages. appId is public config,
// but checking it prevents a page from claiming another service's identity.
const SERVICE_APPS = Object.freeze({
  accounts: { appId: '1:930521293017:web:3a9484a1f6b7392f9c5ec8' },
  linux: { appId: '1:930521293017:web:501109d61d24fe8b9c5ec8' },
  manufacturing: { appId: '1:930521293017:web:501109d61d24fe8b9c5ec8' },
  tools: { appId: '1:930521293017:web:95f556e095df58679c5ec8' },
  financial: { appId: '1:930521293017:web:3a9484a1f6b7392f9c5ec8' },
  // nexhub-github project, web app "NexHigh Accounts Web". A separate Firebase
  // project from the entries above, so it has its own service key.
  nexhub: { appId: '1:558198861790:web:bb604aba9f626ba6c1b74f' },
});

// Own-property lookup: `SERVICE_APPS['constructor']` must not resolve through
// Object.prototype and be treated as a valid service.
function getServiceApp(service) {
  const key = String(service ?? '');
  return Object.prototype.hasOwnProperty.call(SERVICE_APPS, key) ? SERVICE_APPS[key] : null;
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
  if (/^\/stock|^\/batches|^\/companies\/[^/]+\/(stock|batches)/.test(p)) return 'inventory';
  if (/^\/operations/.test(p)) return 'reports';
  if (/^\/cost-/.test(p)) return 'costing';
  if (/^\/vouchers|^\/orders|^\/companies\/[^/]+\/voucher/.test(p)) return 'vouchers';
  if (/^\/groups|^\/ledgers|^\/masters|^\/companies\/[^/]+\/(groups|ledgers)/.test(p)) return 'masters';
  return null;
}

module.exports = { SERVICE_APPS, getServiceApp, moduleForPath };
