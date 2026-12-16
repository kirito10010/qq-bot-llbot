'use strict';

module.exports = {
  name: '管理列表',
  aliases: ['管理员列表', '群管理员'],
  category: '群管功能',
  order: 11,
  description: '查看本群群主和管理员',
  usage: '管理列表',
  minLevel: 0,
  groupOnly: true,

  async run(ctx) {
    const result = await ctx.services.admin.getGroupAdmins(ctx.groupOpenid);
    if (!result.ok) return { text: `获取管理列表失败：${result.message}` };
    const lines = ['——本群管理员——'];
    if (result.owner) lines.push(`群主：${result.owner.name}（${result.owner.openid}）`);
    if (result.admins.length) {
      lines.push(`管理员（${result.admins.length} 人）：`);
      result.admins.forEach((member, index) => {
        lines.push(`${index + 1}. ${member.name}（${member.openid}）`);
      });
    } else {
      lines.push('管理员：暂无');
    }
    return { text: lines.join('\n') };
  }
};
