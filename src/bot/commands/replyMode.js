'use strict';

const MODES = { 文字: 'text', 图片: 'image' };
const MODES_EN = { text: 'text', image: 'image' };
const LABELS = { text: '文字', image: '图片' };
const USAGE = '用法：回复模式 / 文字模式 / 图片模式';

function modeLabel(mode) {
  return LABELS[mode] || LABELS.text;
}

function renderPanel(current) {
  return [
    '——回复模式——',
    `当前：${modeLabel(current)}`,
    '文字模式',
    '图片模式',
    '',
    '图片模式会把所有回复渲染成图片（含问答配图）'
  ].join('\n');
}

module.exports = {
  name: '回复模式',
  aliases: ['文字模式', '图片模式', '模式'],
  category: '基础',
  description: '查看或切换本群回复模式',
  usage: '回复模式 [文字|图片]',
  minLevel: 0,
  groupOnly: true,

  async run(ctx) {
    const tokens = String(ctx.text || '')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    const group = ctx.groupConfig || {};
    const current = (group.features && group.features.replyMode) || 'text';

    let target = tokens[0] || '';
    if (target === '回复模式' || target === '模式') {
      target = tokens[1] || '';
      if (!target) return { text: renderPanel(current) };
    }

    const key = String(target).replace(/模式$/, '');
    const mode = MODES[key] || MODES_EN[String(target).toLowerCase()];
    if (!mode) return { text: USAGE };

    if (ctx.level < 40) {
      return { text: '权限不足：切换回复模式需要「群主或群管理员」及以上' };
    }

    const features = { ...(group.features || {}), replyMode: mode };
    ctx.services.groupStore.update(ctx.groupOpenid, { features });
    return { text: `本群回复模式已切换为：${modeLabel(mode)}` };
  },

  renderPanel,
  modeLabel
};
