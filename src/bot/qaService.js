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

    const entries = this.store.list().filter((entry) => this._applicable(entry, groupOpenid));

    const exact = entries.find(
      (entry) => entry.matchType === 'exact' && normalize(entry.question) === value
    );
    if (exact) {
      if (this._cooling(exact, groupOpenid, userOpenid, cooldownSeconds)) return { cooling: true };
      return { entry: exact };
    }

    let fuzzy = null;
    for (const entry of entries) {
      if (entry.matchType !== 'fuzzy') continue;
      const keyword = normalize(entry.question);
      if (!keyword || !value.includes(keyword)) continue;
      if (!fuzzy) {
        fuzzy = entry;
        continue;
      }
      const currentLength = normalize(fuzzy.question).length;
      if (keyword.length > currentLength) {
        fuzzy = entry;
      } else if (keyword.length === currentLength) {
        const a = String(entry.createdAt || '');
        const b = String(fuzzy.createdAt || '');
        if (a && (!b || a < b)) fuzzy = entry;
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
