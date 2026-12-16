'use strict';

const { resolveTargets, roleLabel } = require('../groupAdminShared');

function formatTime(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value <= 0) return '-';
  const d = new Date(value * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

module.exports = {
  name: '查成员',
  aliases: ['成员信息', '查询成员'],
  category: '群管功能',
  order: 19,
  description: '查看群成员信息',
  usage: '查成员 @成员 或 查成员 QQ号',
  minLevel: 0,
  groupOnly: true,

  async run(ctx) {
    const { targets } = await resolveTargets(ctx);
    const userId = targets[0] ? targets[0].openid : ctx.userOpenid;
    const result = await ctx.services.admin.getMemberInfo(ctx.groupOpenid, userId, { fresh: true });
    if (!result.ok) return { text: `查询成员失败：${result.message}` };
    const member = result.member;
    const lines = [
      '——成员信息——',
      `昵称：${member.nickname || '-'}`,
      `群名片：${member.card || '-'}`,
      `QQ：${member.openid}`,
      `群身份：${roleLabel(member.role)}`,
      `头衔：${member.title || '无'}`,
      `等级：${member.level || '-'}`,
      `入群时间：${formatTime(member.joinTime)}`,
      `最近发言：${formatTime(member.lastSentTime)}`
    ];
    return { text: lines.join('\n') };
  }
};
