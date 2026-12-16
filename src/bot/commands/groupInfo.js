'use strict';

module.exports = {
  name: '群信息',
  aliases: ['本群信息', '群资料'],
  category: '群管功能',
  order: 20,
  description: '查看本群基本信息',
  usage: '群信息',
  minLevel: 0,
  groupOnly: true,

  async run(ctx) {
    const result = await ctx.services.admin.getGroupInfo(ctx.groupOpenid);
    if (!result.ok) return { text: `获取群信息失败：${result.message}` };
    const info = result.info;
    if (info.name && ctx.services.updateGroupName) {
      ctx.services.updateGroupName(ctx.groupOpenid, info.name);
    }
    const lines = [
      '——群信息——',
      `群名称：${info.name || '未知'}`,
      `群号：${info.openid}`,
      `成员数：${info.memberCount || '-'}${info.maxMemberCount ? ` / ${info.maxMemberCount}` : ''}`,
      `本群状态：${ctx.groupConfig.enabled === false ? '已禁用' : '已启用'}`
    ];
    return { text: lines.join('\n') };
  }
};
