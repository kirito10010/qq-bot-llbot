'use strict';

const { formatClock } = require('../groupAdminShared');

const STATE_TEXT = {
  online: '已连接',
  connecting: '连接中',
  reconnecting: '重连中',
  error: '异常',
  stopped: '已停止',
  unconfigured: '未配置'
};

function onOff(value) {
  return value === false ? '关' : '开';
}

/** 群内自查：把「为什么没反应」的每个门禁都摊开 */
function renderDiagnose(ctx) {
  const group = ctx.groupConfig || {};
  const features = group.features || {};
  const status = ctx.services.getStatus ? ctx.services.getStatus() : {};
  const auth = group.authorization || {};
  const messages = Number((group.stats && group.stats.messages) || 0);
  const openid = String(ctx.groupOpenid || '');

  const lines = [
    '——群诊断——',
    `群名称：${group.groupName || '未记录'}（群号 ${openid || '-'}）`,
    `收到消息：${messages} 条${group.lastActiveAt ? ` ｜ 最近 ${formatClock(group.lastActiveAt)}` : ''}`,
    `本群状态：${group.enabled === false ? '已禁用' : '已启用'} ｜ ${
      group.requirePrefix ? `需要前缀 ${group.prefix || '#'}` : '免前缀'
    }`,
    `授权：${auth.enabled === false ? '已关闭' : '已开启'}`,
    `功能：群管 ${onOff(features.groupAdmin)} / 问答 ${onOff(features.qa)} / 定时 ${onOff(
      features.cron
    )} / 榜单 ${onOff(features.ranking)} ｜ 回复：${
      { text: '文字', image: '图片', both: '图文' }[features.replyMode] || '文字'
    }`,
    `网关：${STATE_TEXT[status.state] || status.state || '-'}${
      status.detail ? `（${status.detail}）` : ''
    }`
  ];

  if (messages === 0) {
    lines.push(
      '提示：本群还没收到过群消息。请检查 LLBot 是否已登录 QQ，',
      '以及 OneBot 11 插件是否已添加「WebSocket反向」适配器并连到本程序、Token 是否一致。'
    );
  }

  return lines.join('\n');
}

module.exports = {
  name: '群诊断',
  aliases: ['诊断'],
  category: '基础',

  description: '检查本群为什么没有响应',
  usage: '群诊断',
  minLevel: 40,
  groupOnly: true,
  featureExempt: true,

  async run(ctx) {
    return { text: renderDiagnose(ctx) };
  },

  renderDiagnose
};
