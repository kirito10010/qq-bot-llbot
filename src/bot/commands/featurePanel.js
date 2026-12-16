'use strict';

const MODE_LABELS = { text: '文字', image: '图片' };

function renderFeatureSwitchPanel(ctx) {
  const features = (ctx.groupConfig && ctx.groupConfig.features) || {};
  const on = (key) => (features[key] !== false ? '开' : '关');
  return [
    '——功能开关——',
    `群管功能：${on('groupAdmin')}`,
    `问答管理：${on('qa')}`,
    `定时任务：${on('cron')}`,
    `发言榜单：${on('ranking')}`,
    `回复模式：${MODE_LABELS[features.replyMode] || '文字'}`,
    '',
    '开启群管 / 关闭群管',
    '开启问答 / 关闭问答',
    '开启定时 / 关闭定时',
    '开启榜单 / 关闭榜单',
    '文字模式 / 图片模式'
  ].join('\n');
}

module.exports = {
  name: '功能开关',
  aliases: ['开关'],
  category: '基础',
  description: '查看和切换本群功能开关',
  usage: '功能开关',
  minLevel: 0,
  groupOnly: true,

  async run(ctx) {
    return { text: renderFeatureSwitchPanel(ctx) };
  },

  renderFeatureSwitchPanel
};
