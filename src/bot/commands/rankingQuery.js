'use strict';

const { build, renderText } = require('../ranking');

const PERIODS = {
  本月榜单: 'month',
  本周榜单: 'week',
  今日榜单: 'today',
  总榜: 'all'
};

module.exports = {
  name: '本月榜单',
  aliases: ['本周榜单', '今日榜单', '总榜'],
  category: '发言榜单',
  description: '查询本群发言榜',
  usage: '本月榜单 / 本周榜单 / 今日榜单 / 总榜',
  minLevel: 0,
  groupOnly: true,

  async run(ctx) {
    const token = String(ctx.text || '').trim().split(' ')[0];
    const period = PERIODS[token] || 'month';
    const data = build(ctx.services.speakerStats, ctx.groupOpenid, period, 10);
    return {
      text: renderText(data),
      ranking: data
    };
  }
};
