'use strict';

const { authorName } = require('../groupAdminShared');

module.exports = {
  name: '改群名',
  aliases: ['修改群名', '设置群名'],
  category: '群管功能',
  order: 16,
  description: '修改本群群名称',
  usage: '改群名 新群名称',
  minLevel: 40,
  groupOnly: true,
  management: true,

  async run(ctx) {
    const name = (ctx.args || []).join(' ').trim();
    if (!name) return { text: '用法：改群名 新群名称' };
    if (Array.from(name).length > 30) return { text: '群名称最多 30 个字' };
    const state = await ctx.services.admin.ensureAdmin(ctx.groupOpenid);
    if (!state.ok) return { text: state.message };
    const result = await ctx.services.admin.renameGroup(ctx.groupOpenid, name);
    ctx.services.audit.record({
      groupOpenid: ctx.groupOpenid,
      operator: ctx.userOpenid,
      operatorName: authorName(ctx),
      operatorLevel: ctx.level,
      action: 'rename-group',
      target: name,
      result: result.ok ? 'ok' : result.message
    });
    if (!result.ok) return { text: `修改群名失败：${result.message}` };
    if (ctx.services.updateGroupName) ctx.services.updateGroupName(ctx.groupOpenid, name);
    return { text: `已将本群群名修改为「${name}」` };
  }
};
