'use strict';

const STATE_TEXT = {
  online: '已连接',
  connecting: '连接中',
  reconnecting: '重连中',
  error: '异常',
  stopped: '已停止',
  unconfigured: '未配置'
};

function uptimeText(startedAt) {
  if (!startedAt) return '-';
  const minutes = Math.max(0, Math.floor((Date.now() - startedAt) / 60000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  return `${days} 天 ${hours} 时 ${minutes % 60} 分`;
}

function clockText(ts) {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '-';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function renderPluginInfo(ctx) {
  const status = ctx.services.getStatus ? ctx.services.getStatus() : {};
  const state = status.state || 'stopped';
  const lines = [
    '——插件版本——',
    `版本：${status.version || '-'}`,
    `状态：${STATE_TEXT[state] || state}${status.detail ? `（${status.detail}）` : ''}`,
    `机器人QQ：${status.selfId || '-'}`,
    `昵称：${status.nickname || '-'}`,
    `OneBot 接入：${status.onebotEndpoint || '-'}`,
    `运行时长：${uptimeText(status.startedAt)}`,
    `群数量：${Number(status.groupCount) || 0}`,
    `指令数：${Number(status.commandCount) || 0}`,
    `后台端口：${Number(status.webPort) || '-'}`
  ];

  const close = status.lastClose;
  if (close) {
    lines.push(`最近掉线：${clockText(close.at)} · ${status.lastCloseText || close.reason || '原因未知'}`);
    if (close.uptimeMs) lines.push(`掉线前在线：${uptimeText(Date.now() - close.uptimeMs)}`);
  } else {
    lines.push('最近掉线：无记录');
  }
  if (state === 'online' && Number(status.attempts) > 0) {
    lines.push(`重连结果：第 ${status.attempts} 次重连成功`);
  } else if (state !== 'online' && Number(status.attempts) > 0) {
    lines.push(`重连结果：已尝试 ${status.attempts} 次，仍在重试`);
  }

  return lines.join('\n');
}

module.exports = {
  name: '插件版本',
  aliases: ['版本', '机器人状态', '状态'],
  category: '基础',
  description: '查看机器人版本与运行状态',
  usage: '插件版本',
  minLevel: 0,

  async run(ctx) {
    return { text: renderPluginInfo(ctx) };
  },

  renderPluginInfo
};
