const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

class AuthError extends Error { constructor(message, statusCode = 401) { super(message); this.statusCode = statusCode; } }

function keyOf(tenantId, userId) { return `${tenantId}:${userId}`; }

class SessionAuth {
  constructor({ filePath = null, allowHeaders = false, clock = () => Date.now(), sessionMs = 8 * 60 * 60 * 1000 } = {}) {
    this.filePath = filePath ? path.resolve(filePath) : null;
    this.allowHeaders = allowHeaders;
    this.clock = clock;
    this.sessionMs = sessionMs;
    this.sessions = new Map();
    this.users = new Map();
    this.load();
  }

  load() {
    if (!this.filePath || !fs.existsSync(this.filePath)) return;
    const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
    for (const user of parsed.users || []) this.users.set(keyOf(user.tenantId, user.userId), user);
  }

  save() {
    if (!this.filePath) return;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const temp = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(temp, JSON.stringify({ schemaVersion: 1, users: [...this.users.values()] }, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temp, this.filePath);
  }

  validatePassword(password) {
    const value = String(password || '');
    if (value.length < 12) throw new AuthError('Password must be at least 12 characters', 400);
    if (/^(password|admin|123456|qwerty|letmein)/i.test(value)) throw new AuthError('Password is too common', 400);
  }

  createUser({ tenantId, userId, role, password }) {
    tenantId = String(tenantId || '').trim(); userId = String(userId || '').trim(); role = String(role || '').trim();
    if (!tenantId || !userId || !['admin', 'owner', 'reviewer', 'seller', 'buyer', 'operator', 'supervisor', 'technician', 'member'].includes(role)) throw new AuthError('Valid tenantId, userId, and role are required', 400);
    this.validatePassword(password);
    const key = keyOf(tenantId, userId);
    if (this.users.has(key)) throw new AuthError('User already exists', 409);
    const salt = crypto.randomBytes(16).toString('hex');
    const passwordHash = crypto.scryptSync(String(password), salt, 64).toString('hex');
    const user = { tenantId, userId, role, salt, passwordHash, createdAt: new Date(this.clock()).toISOString() };
    this.users.set(key, user); this.save();
    return { tenantId, id: userId, role };
  }

  login({ tenantId, userId, password }) {
    const user = this.users.get(keyOf(String(tenantId || '').trim(), String(userId || '').trim()));
    if (!user) throw new AuthError('Invalid credentials');
    const actual = crypto.scryptSync(String(password || ''), user.salt, 64);
    const expected = Buffer.from(user.passwordHash, 'hex');
    if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) throw new AuthError('Invalid credentials');
    const token = crypto.randomBytes(32).toString('hex');
    const actor = { tenantId: user.tenantId, id: user.userId, role: user.role };
    this.sessions.set(token, { actor, expiresAt: this.clock() + this.sessionMs });
    return { token, expiresAt: new Date(this.clock() + this.sessionMs).toISOString(), actor };
  }

  authenticate(req) {
    const header = String(req.headers.authorization || '');
    if (header.startsWith('Bearer ')) {
      const token = header.slice(7).trim();
      const session = this.sessions.get(token);
      if (!session || session.expiresAt <= this.clock()) { this.sessions.delete(token); throw new AuthError('Session expired'); }
      return session.actor;
    }
    if (this.allowHeaders) {
      const tenantId = String(req.headers['x-tenant-id'] || '').trim();
      const id = String(req.headers['x-user-id'] || '').trim();
      const role = String(req.headers['x-role'] || '').trim();
      if (tenantId && id && role) return { tenantId, id, role };
    }
    throw new AuthError('Bearer session token required');
  }

  logout(req) {
    const header = String(req.headers.authorization || '');
    if (header.startsWith('Bearer ')) this.sessions.delete(header.slice(7).trim());
  }

  status() { return { setupRequired: this.users.size === 0, userCount: this.users.size }; }
  me(req) { return this.authenticate(req); }
}

module.exports = { SessionAuth, AuthError };
