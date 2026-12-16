'use strict';

const { authorName } = require('../groupAdminShared');

module.exports = {
  name: '群公告',
  aliases: ['发公告', '设置公告'],
  category: '群管功能',
  order: 17,
  description: '发送群公告',
  usage: '群公告 公告内容',
  minLevel: 40,
  groupOnly: true,
  management: true,

  async run(ctx) {
    const content = (ctx.args || []).join(' ').trim();
    if (!content) return { text: '用法：群公告 公告内容' };
    if (content.length > 500) return { text: '群公告内容最多 500 个字' };
    const state = await ctx.services.admin.ensureAdmin(ctx.groupOpenid);
    if (!state.ok) return { text: state.message };
    const result = await ctx.services.admin.sendNotice(ctx.groupOpenid, content);
    ctx.services.audit.record({
      groupOpenid: ctx.groupOpenid,
      operator: ctx.userOpenid,
      operatorName: authorName(ctx),
      operatorLevel: ctx.level,
      action: 'group-notice',
      target: content.slice(0, 40),
      result: result.ok ? 'ok' : result.message
    });
    if (!result.ok) return { text: `发送群公告失败：${result.message}` };
    return { text: '群公告已发送' };
  }
};
