'use strict';

const { authorName } = require('../groupAdminShared');

module.exports = {
  name: '全体禁言',
  aliases: ['开启全体禁言', '全员禁言', '开启全员禁言'],
  category: '群管功能',
  order: 13,
  description: '开启全体禁言',
  usage: '全体禁言',
  minLevel: 40,
  groupOnly: true,
  management: true,

  async run(ctx) {
    const state = await ctx.services.admin.ensureAdmin(ctx.groupOpenid);
    if (!state.ok) return { text: state.message };
    const result = await ctx.services.admin.setWholeBan(ctx.groupOpenid, true);
    ctx.services.audit.record({
      groupOpenid: ctx.groupOpenid,
      operator: ctx.userOpenid,
      operatorName: authorName(ctx),
      operatorLevel: ctx.level,
      action: 'whole-ban',
      target: '全体成员',
      result: result.ok ? 'ok' : result.message
    });
    if (!result.ok) return { text: `开启全体禁言失败：${result.message}` };
    return { text: '已开启全体禁言' };
  }
};
