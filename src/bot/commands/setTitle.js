'use strict';

const { resolveTargets, authorName, targetRejectText } = require('../groupAdminShared');

module.exports = {
  name: '设置头衔',
  aliases: ['改头衔', '群头衔'],
  category: '群管功能',
  order: 18,
  description: '设置群成员专属头衔',
  usage: '设置头衔 @成员 头衔 或 设置头衔 QQ号 头衔',
  minLevel: 40,
  groupOnly: true,
  management: true,

  async run(ctx) {
    const { targets, restArgs } = await resolveTargets(ctx);
    if (!targets.length) {
      return { text: '请 @ 要设置的成员或填写 QQ 号，例如：设置头衔 @阿伞 头衔' };
    }
    if (targets.length > 1) return { text: '一次只能设置 1 个成员的头衔' };
    const title = (restArgs || []).join(' ').trim();
    if (!title) return { text: '请填写头衔内容，例如：设置头衔 @阿伞 头衔' };
    if (Array.from(title).length > 20) return { text: '头衔最多 20 个字' };

    const target = targets[0];
    const reject = targetRejectText(target, ctx);
    if (reject) return { text: reject };

    const state = await ctx.services.admin.ensureAdmin(ctx.groupOpenid);
    if (!state.ok) return { text: state.message };
    const result = await ctx.services.admin.setSpecialTitle(ctx.groupOpenid, target.openid, title);
    ctx.services.audit.record({
      groupOpenid: ctx.groupOpenid,
      operator: ctx.userOpenid,
      operatorName: authorName(ctx),
      operatorLevel: ctx.level,
      action: 'set-title',
      target: `${target.name}（${target.openid}） -> ${title}`,
      result: result.ok ? 'ok' : result.message
    });
    if (!result.ok) return { text: `设置头衔失败：${result.message}` };
    return { text: `已把 ${target.name} 的头衔设置为「${title}」` };
  }
};
