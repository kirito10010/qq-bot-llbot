'use strict';

const { resolveTargets, authorName, targetRejectText } = require('../groupAdminShared');

module.exports = {
  name: '改名片',
  aliases: ['修改名片', '设置名片', '改群名片'],
  category: '群管功能',
  order: 15,
  description: '修改群成员群名片',
  usage: '改名片 @成员 新名片 或 改名片 QQ号 新名片',
  minLevel: 40,
  groupOnly: true,
  management: true,

  async run(ctx) {
    const { targets, restArgs } = await resolveTargets(ctx);
    if (!targets.length) {
      return { text: '请 @ 要修改的成员或填写 QQ 号，例如：改名片 @阿伞 新名片 或 改名片 123456789 新名片' };
    }
    if (targets.length > 1) return { text: '一次只能修改 1 个成员的群名片' };
    const card = (restArgs || []).join(' ').trim();
    if (!card) return { text: '请填写新的群名片，例如：改名片 @阿伞 新名片' };
    if (Array.from(card).length > 60) return { text: '群名片最多 60 个字' };

    const target = targets[0];
    const reject = targetRejectText(target, ctx);
    if (reject) return { text: reject };

    const state = await ctx.services.admin.ensureAdmin(ctx.groupOpenid);
    if (!state.ok) return { text: state.message };
    const result = await ctx.services.admin.setCard(ctx.groupOpenid, target.openid, card);
    ctx.services.audit.record({
      groupOpenid: ctx.groupOpenid,
      operator: ctx.userOpenid,
      operatorName: authorName(ctx),
      operatorLevel: ctx.level,
      action: 'set-card',
      target: `${target.name}（${target.openid}） -> ${card}`,
      result: result.ok ? 'ok' : result.message
    });
    if (!result.ok) return { text: `修改群名片失败：${result.message}` };
    return { text: `已将 ${target.name} 的群名片修改为「${card}」` };
  }
};
