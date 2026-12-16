'use strict';

const { resolveTargets, authorName } = require('../groupAdminShared');

const RECALL_WINDOW_MS = 2 * 60 * 1000;

function messageTime(message) {
  if (!message) return NaN;
  const value = Number(message.at);
  if (Number.isFinite(value) && value > 0) return value;
  return new Date(message.at).getTime();
}

function snippet(content) {
  const text = String(content || '').replace(/\s+/g, ' ').trim();
  if (!text) return '（非文本消息）';
  return text.length > 20 ? `${text.slice(0, 20)}…` : text;
}

module.exports = {
  name: '撤回',
  aliases: ['recall'],
  category: '群管功能',
  order: 8,
  description: '撤回最近的消息',
  usage: '撤回 <编号|@成员|QQ号>',
  minLevel: 40,
  groupOnly: true,
  management: true,

  async run(ctx) {
    const { targets, restArgs } = await resolveTargets(ctx);
    const arg = (restArgs || [])[0];
    const cache = ctx.services.cache;
    let message = null;

    if (targets.length) {
      message = cache.getLatestByAuthor(ctx.groupOpenid, targets[0].openid);
      if (!message) return { text: `没有找到 ${targets[0].name} 最近的消息` };
    } else if (arg && /^\d+$/.test(arg)) {
      const index = Number(arg);
      message = cache.getByIndex(ctx.groupOpenid, index);
      if (!message) {
        const total = cache.size(ctx.groupOpenid);
        return { text: `没有找到第 ${index} 条消息，本群目前只记录到第 ${total} 条` };
      }
    } else {
      return { text: '用法：撤回 3，或 撤回 @某成员，或 撤回 QQ号' };
    }

    const at = messageTime(message);
    if (Number.isFinite(at) && Date.now() - at > RECALL_WINDOW_MS) {
      return { text: '消息超过 2 分钟，无法撤回' };
    }

    const state = await ctx.services.admin.ensureAdmin(ctx.groupOpenid);
    if (!state.ok) return { text: state.message };

    const result = await ctx.services.admin.recall(ctx.groupOpenid, message.id);
    ctx.services.audit.record({
      groupOpenid: ctx.groupOpenid,
      operator: ctx.userOpenid,
      operatorName: authorName(ctx),
      operatorLevel: ctx.level,
      action: 'recall',
      target: message.authorName || message.authorOpenid,
      result: result.ok ? 'ok' : result.message
    });

    if (!result.ok) return { text: `撤回失败：${result.message}` };
    return { text: `已撤回 ${message.authorName || '成员'} 的消息：${snippet(message.content)}` };
  }
};
