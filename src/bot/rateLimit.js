'use strict';

const DEFAULT_LIMIT = 3;
const DEFAULT_WINDOW = 10000;

class RateLimiter {
  constructor({ limit = DEFAULT_LIMIT, windowMs = DEFAULT_WINDOW } = {}) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.hits = new Map();
  }

  /** true = 允许，false = 超限 */
  check(key) {
    const now = Date.now();
    const list = (this.hits.get(key) || []).filter((ts) => now - ts < this.windowMs);
    if (list.length >= this.limit) {
      this.hits.set(key, list);
      return false;
    }
    list.push(now);
    this.hits.set(key, list);

    if (this.hits.size > 500) {
      for (const [k, v] of this.hits) {
        if (!v.length || now - v[v.length - 1] > this.windowMs) this.hits.delete(k);
      }
    }
    return true;
  }
}

module.exports = { RateLimiter, DEFAULT_LIMIT, DEFAULT_WINDOW };
