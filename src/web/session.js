'use strict';

const crypto = require('node:crypto');

const KEY_LEN = 64;
const SCRYPT_OPTS = { N: 16384, r: 8, p: 1 };

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, KEY_LEN, SCRYPT_OPTS).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  try {
    const expected = Buffer.from(parts[2], 'hex');
    const actual = crypto.scryptSync(String(password), parts[1], expected.length, SCRYPT_OPTS);
    return crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

const REMEMBER_DAYS = 90;

class SessionStore {
  constructor() {
    this.sessions = new Map();
  }

  create({ remember = true, hours = 24 } = {}) {
    const token = crypto.randomBytes(32).toString('hex');
    const csrf = crypto.randomBytes(24).toString('hex');
    const ttlMs = (remember ? REMEMBER_DAYS * 24 : Math.max(1, Number(hours) || 24)) * 3600 * 1000;
    this.sessions.set(token, {
      csrf,
      remember: Boolean(remember),
      expiresAt: Date.now() + ttlMs,
      createdAt: Date.now()
    });
    this._cleanup();
    return { token, csrf, ttlMs };
  }

  get(token) {
    if (!token) return null;
    const item = this.sessions.get(token);
    if (!item) return null;
    if (item.expiresAt <= Date.now()) {
      this.sessions.delete(token);
      return null;
    }
    return { ...item, token };
  }

  destroy(token) {
    if (token) this.sessions.delete(token);
  }

  destroyAll() {
    this.sessions.clear();
  }

  _cleanup() {
    const now = Date.now();
    for (const [token, item] of this.sessions) {
      if (item.expiresAt <= now) this.sessions.delete(token);
    }
  }
}

module.exports = {
  hashPassword,
  verifyPassword,
  SessionStore,
  REMEMBER_DAYS
};
