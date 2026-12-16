'use strict';

const { clamp } = require('./text');

class ReplyService {
  /**
   * @param {{api:any, config:any, logger:any}} options
   */
  constructor({ api, config, logger }) {
    this.api = api;
    this.config = config;
    this.logger = logger;
    this.seen = new Set();
  }

  /** 同一事件重复推送时返回 true */
  isDuplicate(eventId) {
    if (!eventId) return false;
    if (this.seen.has(eventId)) return true;
    this.seen.add(eventId);
    if (this.seen.size > 1000) {
      const first = this.seen.values().next().value;
      this.seen.delete(first);
    }
    return false;
  }

  _content(text) {
    const maxChars = Number(this.config.get().command.maxReplyChars) || 1500;
    return clamp(String(text || '').trim(), maxChars);
  }

  _target(ctx, segments) {
    if (ctx.chatType === 'c2c') return this.api.sendPrivateMessage(ctx.userOpenid, segments);
    return this.api.sendGroupMessage(ctx.groupOpenid, segments);
  }

  /** 发送任意 OneBot 消息段 */
  async replyMessage(ctx, segments) {
    if (!Array.isArray(segments) || !segments.length) return null;
    try {
      return await this._target(ctx, segments);
    } catch (err) {
      this.logger.warn(`发送消息失败: ${err.message}${err.hint ? ` -> ${err.hint}` : ''}`);
      return null;
    }
  }

  /** 回复文字 */
  async reply(ctx, text) {
    const content = this._content(text);
    if (!content) return null;
    return this.replyMessage(ctx, [{ type: 'text', data: { text: content } }]);
  }

  /** 回复图文混合（文字 + 图片放在同一条消息里） */
  async replyRich(ctx, text, imageSegment) {
    const content = this._content(text);
    const segments = [];
    if (content) segments.push({ type: 'text', data: { text: content } });
    if (imageSegment) segments.push(imageSegment);
    if (!segments.length) return null;
    return this.replyMessage(ctx, segments);
  }

  /** 回复图片（OneBot image 消息段，或消息段数组） */
  async replyImage(ctx, fileInfo) {
    if (!fileInfo) return null;
    const segments = Array.isArray(fileInfo) ? fileInfo : [fileInfo];
    if (!segments.length) return null;
    return this.replyMessage(ctx, segments);
  }

  /** OneBot 11 不支持官方 Markdown 消息，降级为普通文字 */
  async replyMarkdown(ctx, markdownContent) {
    return this.reply(ctx, String(markdownContent || '').replace(/^!\[[^\]]*\]\([^)]*\)\s*/gm, ''));
  }

  /** 主动消息：文字（定时任务用） */
  async sendActive(ctx, text) {
    const content = this._content(text);
    if (!content) return null;
    try {
      return await this.api.sendGroupMessage(ctx.groupOpenid, [
        { type: 'text', data: { text: content } }
      ]);
    } catch (err) {
      this.logger.warn(`主动文字消息失败: ${err.message}${err.hint ? ` | ${err.hint}` : ''}`);
      throw err;
    }
  }

  /** 主动消息：图片（定时任务用） */
  async sendActiveImage(ctx, fileInfo) {
    if (!fileInfo) return null;
    const segments = Array.isArray(fileInfo) ? fileInfo : [fileInfo];
    try {
      return await this.api.sendGroupMessage(ctx.groupOpenid, segments);
    } catch (err) {
      this.logger.warn(`主动图片消息失败: ${err.message}${err.hint ? ` | ${err.hint}` : ''}`);
      throw err;
    }
  }

  /** 回复事件（如入群欢迎） */
  async replyEvent(ctx, text) {
    if (ctx.chatType !== 'group') return null;
    return this.reply(ctx, text);
  }
}

module.exports = { ReplyService };
