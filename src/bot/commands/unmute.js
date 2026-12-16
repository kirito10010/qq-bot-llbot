'use strict';

const { resolveTargets, authorName, targetRejectText } = require('../groupAdminShared');

module.exports = {
  name: '解禁',
  aliases: ['解除禁言'],
  category: '群管功能',
  order: 6,
  description: '解除禁言',
  usage: '解禁 @成员 或 解禁 QQ号',
  minLevel: 40,
  groupOnly: true,
  management: true,

  async run(ctx) {
    const { targets } = await resolveTargets(ctx);
    if (!targets.length) return { text: '请 @ 要解禁的成员或填写 QQ 号，例如：解禁 @阿伞 或 解禁 123456789' };

    for (const target of targets) {
      const reject = targetRejectText(target, ctx);
      if (reject) return { text: reject };
    }

    const state = await ctx.services.admin.ensureAdmin(ctx.groupOpenid);
    if (!state.ok) return { text: state.message };

    const execute = async () => {
      const group = ctx.services.groupStore.ensure(ctx.groupOpenid);
      const mutes = (Array.isArray(group.mutes) ? group.mutes : []).slice();
      const lines = [];

      for (const target of targets) {
        const result = await ctx.services.admin.unmute(ctx.groupOpenid, target.openid);
        if (result.ok) {
          const index = mutes.findIndex((item) => item.openid === target.openid);
          if (index >= 0) mutes.splice(index, 1);
          lines.push(`已解除 ${target.name} 的禁言`);
        } else {
          lines.push(`解除 ${target.name} 禁言失败：${result.message}`);
        }

        ctx.services.audit.record({
          groupOpenid: ctx.groupOpenid,
          operator: ctx.userOpenid,
          operatorName: authorName(ctx),
          operatorLevel: ctx.level,
          action: 'unmute',
          target: target.name,
          result: result.ok ? 'ok' : result.message
        });
      }

      ctx.services.groupStore.update(ctx.groupOpenid, { mutes });
      return { text: lines.join('\n') };
    };

    return execute();
  }
};
