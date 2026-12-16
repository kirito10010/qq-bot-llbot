'use strict';

module.exports = {
  name: '黑名单',
  aliases: ['黑名单列表'],
  category: '群管功能',
  order: 4,
  description: '查看本群黑名单',
  usage: '黑名单',
  minLevel: 40,
  groupOnly: true,

  async run(ctx) {
    const list = Array.isArray(ctx.groupConfig.blacklist) ? ctx.groupConfig.blacklist : [];
    if (!list.length) return { text: '本群黑名单是空的' };
    const lines = [`本群黑名单（${list.length} 人）：`];
    list.forEach((item, index) => lines.push(`${index + 1}. ${item.name || item.openid}`));
    return { text: lines.join('\n') };
  }
};
