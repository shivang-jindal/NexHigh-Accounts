/**
 * firebase-auth.js — verifies Firebase ID tokens on the SERVER.
 *
 * Client-side sign-in alone is not a security boundary: anyone could call our
 * API directly. Every protected request must carry a Firebase ID token which
 * we verify cryptographically against Google's public signing certificates.
 *
 * Uses only Node built-ins, so no extra npm dependency is required.
 */

const crypto = require('crypto');
const https = require('https');

// Sign-in pages can come from more than one Firebase project (for example the
// nexhigh-linux apps and the nexhub-github web app), so the accepted project
// IDs are a comma-separated allowlist. A token is accepted only when its
// audience is on the list and its issuer is that same project.
function parseProjectIds(raw) {
  return [...new Set(String(raw || '').split(',').map(s => s.trim()).filter(Boolean))];
}
const configuredProjectIds = parseProjectIds(process.env.FIREBASE_PROJECT_ID);
const PROJECT_IDS = Object.freeze(configuredProjectIds.length ? configuredProjectIds : ['nexhigh-linux']);
const PROJECT_ID = PROJECT_IDS[0];
const CERTS_URL = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

let certCache = { certs: null, expires: 0 };

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, res => {
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('Google certificate fetch returned ' + res.statusCode)); }
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => {
        try { resolve({ data: JSON.parse(body), headers: res.headers }); }
        catch (e) { reject(new Error('Invalid Google certificate response')); }
      });
    });
    req.setTimeout(8000, () => req.destroy(new Error('Google certificate fetch timed out')));
    req.on('error', reject);
  });
}

async function getCerts() {
  if (certCache.certs && Date.now() < certCache.expires) return certCache.certs;
  const { data, headers } = await fetchJson(CERTS_URL);
  const cacheControl = String(headers['cache-control'] || '');
  const match = /max-age=(\d+)/.exec(cacheControl);
  certCache = { certs: data, expires: Date.now() + (match ? Number(match[1]) * 1000 : 3600 * 1000) };
  return certCache.certs;
}

function b64urlDecode(input) {
  return Buffer.from(String(input).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

// Claim checks shared by verifyIdToken and the tests. The signature is checked
// separately, before this runs.
function validateClaims(payload, allowedProjectIds = PROJECT_IDS, now = Math.floor(Date.now() / 1000)) {
  if (!payload || typeof payload !== 'object') throw new Error('Malformed ID token');
  if (typeof payload.exp !== 'number' || payload.exp <= now) throw new Error('Sign-in expired — please sign in again');
  if (typeof payload.iat !== 'number' || payload.iat > now + 60) throw new Error('Invalid token issue time');
  const audience = typeof payload.aud === 'string' ? payload.aud : '';
  if (!audience || !allowedProjectIds.includes(audience)) throw new Error('Token issued for another app');
  if (payload.iss !== `https://securetoken.google.com/${audience}`) throw new Error('Token issued by an unknown provider');
  if (!payload.sub || typeof payload.sub !== 'string') throw new Error('Missing user identity');
  // This gate is specifically for Google sign-in — reject other providers.
  const provider = payload.firebase && payload.firebase.sign_in_provider;
  if (provider !== 'google.com') throw new Error('Google sign-in is required');
  if (!payload.email_verified) throw new Error('A verified Google email is required');
  if (!payload.email) throw new Error('Google account email is required');
}

/**
 * Verify a Firebase ID token. Throws on any failure (fail closed).
 * @returns {{uid:string, email:string|null, name:string|null, emailVerified:boolean}}
 */
async function verifyIdToken(idToken) {
  if (!idToken || typeof idToken !== 'string') throw new Error('Missing ID token');
  const parts = idToken.split('.');
  if (parts.length !== 3) throw new Error('Malformed ID token');

  let header, payload;
  try {
    header = JSON.parse(b64urlDecode(parts[0]).toString('utf8'));
    payload = JSON.parse(b64urlDecode(parts[1]).toString('utf8'));
  } catch (_) { throw new Error('Malformed ID token'); }

  if (header.alg !== 'RS256') throw new Error('Unsupported token algorithm');
  if (!header.kid) throw new Error('Missing token key id');

  const certs = await getCerts();
  const certificate = certs[header.kid];
  if (!certificate) throw new Error('Unknown token key — sign in again');

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(parts[0] + '.' + parts[1]);
  let valid = false;
  try { valid = verifier.verify(certificate, b64urlDecode(parts[2])); } catch (_) { valid = false; }
  if (!valid) throw new Error('Invalid token signature');

  validateClaims(payload);

  return {
    uid: payload.sub,
    email: payload.email || null,
    name: payload.name || null,
    emailVerified: !!payload.email_verified,
  };
}

module.exports = { verifyIdToken, validateClaims, parseProjectIds, PROJECT_ID, PROJECT_IDS };
