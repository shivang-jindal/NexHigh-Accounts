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

const PROJECT_ID = 'nexhigh-linux';
const CERTS_URL = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const ISSUER = `https://securetoken.google.com/${PROJECT_ID}`;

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

  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp <= now) throw new Error('Sign-in expired — please sign in again');
  if (typeof payload.iat !== 'number' || payload.iat > now + 60) throw new Error('Invalid token issue time');
  if (payload.aud !== PROJECT_ID) throw new Error('Token issued for another app');
  if (payload.iss !== ISSUER) throw new Error('Token issued by an unknown provider');
  if (!payload.sub || typeof payload.sub !== 'string') throw new Error('Missing user identity');
  // This gate is specifically for Google sign-in — reject other providers.
  const provider = payload.firebase && payload.firebase.sign_in_provider;
  if (provider !== 'google.com') throw new Error('Google sign-in is required');
  if (!payload.email_verified) throw new Error('A verified Google email is required');
  if (!payload.email) throw new Error('Google account email is required');

  return {
    uid: payload.sub,
    email: payload.email || null,
    name: payload.name || null,
    emailVerified: !!payload.email_verified,
  };
}

module.exports = { verifyIdToken, PROJECT_ID };
