'use strict';

const { build, renderText } = require('../ranking');

function periodFromArg(arg) {
  if (!arg) return '';
  if (/本月|月榜/.test(arg)) return 'month';
  if (/本周|周榜/.test(arg)) return 'week';
  if (/今日|今天/.test(arg)) return 'today';
  if (/总榜|全部/.test(arg)) return 'all';
  return '';
}

function answer(ctx, period) {
  if (ctx.groupConfig && ctx.groupConfig.features && ctx.groupConfig.features.ranking === false) {
    return { text: '本群已关闭「发言榜单」' };
  }
  const data = build(ctx.services.speakerStats, ctx.groupOpenid, period, 10);
  return {
    text: renderText(data),
    ranking: data
  };
}

module.exports = {
  name: '发言榜单',
  aliases: ['发言排行', '排行榜'],
  category: '基础',
  description: '查看本群发言榜',
  usage: '发言榜单 [本月|本周|今日|总榜]',
  minLevel: 0,
  groupOnly: true,

  async run(ctx) {
    const arg = (ctx.args || [])[0] || '';
    const period = periodFromArg(arg);
    if (period) return answer(ctx, period);

    return {
      text: ['——发言榜单——', '本月榜单', '本周榜单', '今日榜单', '总榜'].join('\n')
    };
  },

  answer
};
