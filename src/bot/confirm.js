'use strict';

const DEFAULT_TTL = 10000;

class ConfirmService {
  constructor({ ttlMs = DEFAULT_TTL } = {}) {
    this.ttlMs = ttlMs;
    this.pending = new Map();
  }

  _key(ctx) {
    const chat = ctx.chatType === 'group' ? ctx.groupOpenid : ctx.userOpenid;
    return `${ctx.chatType}:${chat}:${ctx.userOpenid}`;
  }

  request(ctx, { prompt, run, action }) {
    const key = this._key(ctx);
    const timer = setTimeout(() => {
      const item = this.pending.get(key);
      if (item && item.timer === timer) this.pending.delete(key);
    }, this.ttlMs);
    if (typeof timer.unref === 'function') timer.unref();
    this.pending.set(key, { run, action, timer, expiresAt: Date.now() + this.ttlMs });
    return prompt;
  }

  /**
   * 处理一条新消息：
   * - 发送「确认」且有待确认操作 → { run }
   * - 有待确认操作但发送了其他内容 → { cancelled: true }
   * - 无待确认操作 → null
   */
  take(ctx, text) {
    const key = this._key(ctx);
    const item = this.pending.get(key);
    if (!item) return null;
    clearTimeout(item.timer);
    this.pending.delete(key);

    if (String(text || '').trim() === '确认') return { run: item.run, action: item.action };
    return { cancelled: true };
  }
}

module.exports = { ConfirmService, DEFAULT_TTL };
