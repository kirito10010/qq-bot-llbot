'use strict';

/** 匹配前归一化：空白、全角字母数字、英文大小写 */
function normalize(text) {
  return String(text == null ? '' : text)
    .replace(/\u3000/g, ' ')
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

class QaService {
  /**
   * @param {{store:any, logger:any}} options
   */
  constructor({ store, logger }) {
    this.store = store;
    this.logger = logger;
    this.cooldown = new Map();
    this._indexes = new Map();
  }

  _buildIndex(groupOpenid) {
    const entries = this.store
      .listByGroup(groupOpenid)
      .filter((entry) => entry.enabled !== false);
    const exact = new Map();
    const fuzzy = [];
    for (const entry of entries) {
      const key = normalize(entry.question);
      if (!key) continue;
      if (entry.matchType === 'exact') {
        if (!exact.has(key)) exact.set(key, entry);
      } else if (entry.matchType === 'fuzzy') {
        fuzzy.push({
          key,
          length: key.length,
          createdAt: String(entry.createdAt || ''),
          entry
        });
      }
    }
    fuzzy.sort((a, b) => {
      if (b.length !== a.length) return b.length - a.length;
      if (a.createdAt && b.createdAt) return a.createdAt.localeCompare(b.createdAt);
      if (a.createdAt) return -1;
      if (b.createdAt) return 1;
      return 0;
    });
    return { exact, fuzzy };
  }

  _groupIndex(groupOpenid) {
    const revision = this.store.revision ?? 0;
    const cached = this._indexes.get(groupOpenid);
    if (cached && cached.revision === revision) return cached;
    const index = { revision, ...this._buildIndex(groupOpenid) };
    this._indexes.delete(groupOpenid);
    this._indexes.set(groupOpenid, index);
    if (this._indexes.size > 64) {
      this._indexes.delete(this._indexes.keys().next().value);
    }
    return index;
  }

  _applicable(entry, groupOpenid) {
    if (!entry || entry.enabled === false) return false;
    if (!groupOpenid) return false;
    return entry.groupOpenid === groupOpenid;
  }

  _cooling(entry, groupOpenid, userOpenid, cooldownSeconds) {
    const seconds = cooldownSeconds !== undefined
      ? Number(cooldownSeconds) || 0
      : Number(this.store.getSettings().cooldownSeconds) || 0;
    if (seconds <= 0) return false;
    const key = `${groupOpenid || 'c2c'}:${userOpenid || ''}:${entry.id}`;
    const last = this.cooldown.get(key) || 0;
    if (Date.now() - last < seconds * 1000) return true;

    this.cooldown.set(key, Date.now());
    if (this.cooldown.size > 1000) {
      const cutoff = Date.now() - seconds * 1000;
      for (const [k, ts] of this.cooldown) {
        if (ts < cutoff) this.cooldown.delete(k);
      }
    }
    return false;
  }

  /**
   * 返回命中的条目；精准优先，其次模糊（关键词最长、创建更早）。
   * @param {string} text
   * @param {{groupOpenid?:string|null, userOpenid?:string, cooldownSeconds?:number}} options
   */
  match(text, options) {
    const result = this.matchResult(text, options);
    return result?.entry || null;
  }

  matchResult(text, { groupOpenid = null, userOpenid = '', cooldownSeconds } = {}) {
    const settings = this.store.getSettings();
    if (settings.enabled === false) return null;

    const value = normalize(text);
    if (!value) return null;
    if (!groupOpenid) return null;

    const index = this._groupIndex(groupOpenid);
    const exact = index.exact.get(value);
    if (exact) {
      if (this._cooling(exact, groupOpenid, userOpenid, cooldownSeconds)) return { cooling: true };
      return { entry: exact };
    }

    let fuzzy = null;
    for (const item of index.fuzzy) {
      if (value.includes(item.key)) {
        fuzzy = item.entry;
        break;
      }
    }

    if (!fuzzy) return null;
    if (this._cooling(fuzzy, groupOpenid, userOpenid, cooldownSeconds)) return { cooling: true };
    return { entry: fuzzy };
  }

  recordHit(id) {
    this.store.recordHit(id);
  }

  recordError(id, message) {
    this.store.recordHit(id, message);
  }
}

module.exports = { QaService, normalize };
