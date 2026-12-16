'use strict';

const { resolveTargets, authorName } = require('../groupAdminShared');

module.exports = {
  name: '洗白',
  aliases: ['取消拉黑'],
  category: '群管功能',
  order: 3,
  description: '移出黑名单',
  usage: '洗白 @成员 或 洗白 QQ号',
  minLevel: 40,
  groupOnly: true,
  management: true,

  async run(ctx) {
    const { targets } = await resolveTargets(ctx);
    if (!targets.length) return { text: '请 @ 要操作的成员或填写 QQ 号，例如：洗白 @阿伞 或 洗白 123456789' };

    const group = ctx.services.groupStore.ensure(ctx.groupOpenid);
    const blacklist = Array.isArray(group.blacklist) ? group.blacklist.slice() : [];
    const lines = [];

    for (const target of targets) {
      const index = blacklist.findIndex((item) => item.openid === target.openid);
      if (index < 0) {
        lines.push(`${target.name} 不在黑名单里`);
        continue;
      }
      blacklist.splice(index, 1);
      lines.push(`已把 ${target.name} 移出黑名单`);
      ctx.services.audit.record({
        groupOpenid: ctx.groupOpenid,
        operator: ctx.userOpenid,
        operatorName: authorName(ctx),
        operatorLevel: ctx.level,
        action: 'unblack',
        target: target.name,
        result: 'ok'
      });
    }

    if (blacklist.length !== (group.blacklist || []).length) {
      ctx.services.groupStore.update(ctx.groupOpenid, { blacklist });
    }
    return { text: lines.join('\n') };
  }
};
