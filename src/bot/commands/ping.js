'use strict';

function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '刚刚上线';
  const totalSeconds = Math.floor(ms / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const parts = [];
  if (days) parts.push(`${days} 天`);
  if (hours) parts.push(`${hours} 小时`);
  if (minutes) parts.push(`${minutes} 分`);
  if (!days && !hours) parts.push(`${seconds} 秒`);
  return parts.join(' ') || '刚刚上线';
}

module.exports = {
  name: 'ping',
  aliases: ['在吗', '测活'],
  category: '基础',
  description: '测试机器人是否在线',
  usage: 'ping',
  permission: 'member',

  async run(ctx) {
    const status = ctx.bot.getStatus();
    const lines = [
      'pong',
      `状态：${status.state}`,
      `在线时长：${status.connectedAt ? formatDuration(Date.now() - status.connectedAt) : '未连接'}`,
      `聊天气泡：${ctx.chatType === 'group' ? '群聊' : '单聊'}`
    ];
    return { text: lines.join('\n') };
  }
};
