'use strict';

const { resolveTargets, authorName, targetRejectText } = require('../groupAdminShared');

function buildSummary(success, failed) {
  if (success.length === 1 && failed.length === 0) return `已把 ${success[0]} 移出本群`;
  if (success.length === 1) {
    return [`已把 ${success[0]} 移出本群`, `失败 ${failed.length} 人：${failed.map((f) => `${f.name}（${f.message}）`).join('、')}`].join('\n');
  }
  const lines = [];
  if (success.length) lines.push(`已踢出 ${success.length} 人：${success.join('、')}`);
  if (failed.length) lines.push(`失败 ${failed.length} 人：${failed.map((f) => `${f.name}（${f.message}）`).join('、')}`);
  return lines.join('\n');
}

module.exports = {
  name: '踢',
  aliases: ['踢人', 'kick'],
  category: '群管功能',
  order: 1,
  description: '踢出群，可一次 @ 多个或填写 QQ 号',
  usage: '踢 @成员 或 踢 QQ号 [QQ号...]',
  minLevel: 40,
  groupOnly: true,
  management: true,

  async run(ctx) {
    const { groupAdmin } = ctx.services.config.get();
    const maxTargets = Number(groupAdmin.maxTargetsPerCommand) || 5;
    const { targets } = await resolveTargets(ctx);

    if (!targets.length) return { text: '请 @ 要操作的成员或填写 QQ 号，例如：踢 @阿伞 或 踢 123456789' };
    if (targets.length > maxTargets) return { text: `一次最多 @ ${maxTargets} 个人` };

    for (const target of targets) {
      const reject = targetRejectText(target, ctx);
      if (reject) return { text: reject };
    }

    const state = await ctx.services.admin.ensureAdmin(ctx.groupOpenid);
    if (!state.ok) return { text: state.message };

    const execute = async () => {
      const success = [];
      const failed = [];
      for (const target of targets) {
        const result = await ctx.services.admin.kick(ctx.groupOpenid, target.openid);
        if (result.ok) {
          success.push(target.name);
        } else {
          failed.push({ name: target.name, message: result.message });
        }
        ctx.services.audit.record({
          groupOpenid: ctx.groupOpenid,
          operator: ctx.userOpenid,
          operatorName: authorName(ctx),
          operatorLevel: ctx.level,
          action: 'kick',
          target: target.name,
          result: result.ok ? 'ok' : result.message
        });
      }
      return { text: buildSummary(success, failed) };
    };

    return execute();
  }
};

module.exports.buildSummary = buildSummary;
