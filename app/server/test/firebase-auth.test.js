const test = require('node:test');
const assert = require('node:assert/strict');
const { parseProjectIds, validateClaims } = require('../firebase-auth');

const NOW = 1_700_000_000;
const claims = (over = {}) => ({
  exp: NOW + 3600,
  iat: NOW - 60,
  aud: 'nexhigh-linux',
  iss: 'https://securetoken.google.com/nexhigh-linux',
  sub: 'uid-123',
  email: 'owner@example.com',
  email_verified: true,
  firebase: { sign_in_provider: 'google.com' },
  ...over,
});

test('project IDs are parsed from a comma-separated allowlist', () => {
  assert.deepEqual(parseProjectIds('nexhigh-linux'), ['nexhigh-linux']);
  assert.deepEqual(parseProjectIds(' nexhigh-linux, nexhub-github ,, '), ['nexhigh-linux', 'nexhub-github']);
  assert.deepEqual(parseProjectIds('a,a,b'), ['a', 'b']);
  assert.deepEqual(parseProjectIds(''), []);
  assert.deepEqual(parseProjectIds(undefined), []);
});

test('tokens are accepted from every configured Firebase project', () => {
  const projects = ['nexhigh-linux', 'nexhub-github'];
  assert.doesNotThrow(() => validateClaims(claims(), projects, NOW));
  assert.doesNotThrow(() => validateClaims(claims({
    aud: 'nexhub-github', iss: 'https://securetoken.google.com/nexhub-github',
  }), projects, NOW));
});

test('a token must match one allowed project with its own issuer', () => {
  const projects = ['nexhigh-linux', 'nexhub-github'];
  assert.throws(() => validateClaims(claims({ aud: 'someone-else', iss: 'https://securetoken.google.com/someone-else' }), projects, NOW),
    /another app/);
  // Allowed audience, but the issuer claims a different project.
  assert.throws(() => validateClaims(claims({ aud: 'nexhub-github', iss: 'https://securetoken.google.com/nexhigh-linux' }), projects, NOW),
    /unknown provider/);
});

test('expired, future and malformed tokens are rejected', () => {
  assert.throws(() => validateClaims(claims({ exp: NOW }), ['nexhigh-linux'], NOW), /expired/);
  assert.throws(() => validateClaims(claims({ exp: undefined }), ['nexhigh-linux'], NOW), /expired/);
  assert.throws(() => validateClaims(claims({ iat: NOW + 120 }), ['nexhigh-linux'], NOW), /issue time/);
  assert.throws(() => validateClaims(claims({ sub: '' }), ['nexhigh-linux'], NOW), /user identity/);
  assert.throws(() => validateClaims(null, ['nexhigh-linux'], NOW), /Malformed/);
});

test('only verified Google sign-ins are accepted', () => {
  assert.throws(() => validateClaims(claims({ firebase: { sign_in_provider: 'password' } }), ['nexhigh-linux'], NOW), /Google sign-in/);
  assert.throws(() => validateClaims(claims({ firebase: undefined }), ['nexhigh-linux'], NOW), /Google sign-in/);
  assert.throws(() => validateClaims(claims({ email_verified: false }), ['nexhigh-linux'], NOW), /verified Google email/);
  assert.throws(() => validateClaims(claims({ email: undefined }), ['nexhigh-linux'], NOW), /email is required/);
});
