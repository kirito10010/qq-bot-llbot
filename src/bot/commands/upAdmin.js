'use strict';

const { resolveTargets, authorName, targetRejectText } = require('../groupAdminShared');

module.exports = {
  name: '添加管理员',
  aliases: ['上管', '设置管理员', '加管理', '设管理'],
  category: '群管功能',
  order: 9,
  description: '设置 QQ 群管理员',
  usage: '添加管理员 @成员 或 添加管理员 QQ号',
  minLevel: 40,
  groupOnly: true,
  management: true,

  async run(ctx) {
    const { targets } = await resolveTargets(ctx);
    if (!targets.length) {
      return { text: '请 @ 要设置的成员或填写 QQ 号，例如：添加管理员 @阿伞 或 添加管理员 123456789' };
    }
    if (targets.length > 1) return { text: '一次只能设置 1 个管理员' };

    const target = targets[0];
    const reject = targetRejectText(target, ctx);
    if (reject) return { text: reject };
    if (target.role === 'admin') {
      return { text: `${target.name}（${target.openid}）已经是群管理员` };
    }

    const state = await ctx.services.admin.ensureAdmin(ctx.groupOpenid);
    if (!state.ok) return { text: state.message };

    const result = await ctx.services.admin.setAdmin(ctx.groupOpenid, target.openid, true);
    ctx.services.audit.record({
      groupOpenid: ctx.groupOpenid,
      operator: ctx.userOpenid,
      operatorName: authorName(ctx),
      operatorLevel: ctx.level,
      action: 'add-admin',
      target: `${target.name}（${target.openid}）`,
      result: result.ok ? 'ok' : result.message
    });
    if (!result.ok) return { text: `设置管理员失败：${result.message}` };
    return { text: `已将 ${target.name}（${target.openid}）设为 QQ 群管理员` };
  }
};
