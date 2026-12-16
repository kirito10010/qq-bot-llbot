'use strict';

const { resolveTargets, authorName, targetRejectText } = require('../groupAdminShared');

module.exports = {
  name: '踢黑',
  aliases: ['拉黑踢'],
  category: '群管功能',
  order: 2,
  description: '踢出并拉黑，再发言会被自动踢',
  usage: '踢黑 @成员 或 踢黑 QQ号',
  minLevel: 40,
  groupOnly: true,
  management: true,

  async run(ctx) {
    const { groupAdmin } = ctx.services.config.get();
    const maxTargets = Number(groupAdmin.maxTargetsPerCommand) || 5;
    const { targets } = await resolveTargets(ctx);

    if (!targets.length) return { text: '请 @ 要操作的成员或填写 QQ 号，例如：踢黑 @阿伞 或 踢黑 123456789' };
    if (targets.length > maxTargets) return { text: `一次最多 @ ${maxTargets} 个人` };

    for (const target of targets) {
      const reject = targetRejectText(target, ctx);
      if (reject) return { text: reject };
    }

    const execute = async () => {
      const group = ctx.services.groupStore.ensure(ctx.groupOpenid);
      const blacklist = Array.isArray(group.blacklist) ? group.blacklist.slice() : [];
      const lines = [];

      for (const target of targets) {
        const kick = await ctx.services.admin.kick(ctx.groupOpenid, target.openid);
        const exists = blacklist.some((item) => item.openid === target.openid);
        if (!exists) {
          blacklist.push({
            openid: target.openid,
            name: target.name,
            by: authorName(ctx),
            at: new Date().toISOString()
          });
        }

        if (kick.ok) {
          lines.push(exists ? `已踢出 ${target.name}（本来就在黑名单里）` : `已踢出 ${target.name}，并加入本群黑名单`);
        } else {
          lines.push(`已把 ${target.name} 加入黑名单；踢出失败：${kick.message}`);
        }

        ctx.services.audit.record({
          groupOpenid: ctx.groupOpenid,
          operator: ctx.userOpenid,
          operatorName: authorName(ctx),
          operatorLevel: ctx.level,
          action: 'kick-black',
          target: target.name,
          result: kick.ok ? 'ok' : kick.message
        });
      }

      ctx.services.groupStore.update(ctx.groupOpenid, { blacklist });
      return { text: lines.join('\n') };
    };

    return execute();
  }
};
