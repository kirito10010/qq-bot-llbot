'use strict';

const { normalize } = require('../qaService');

module.exports = {
  name: '问答查询',
  aliases: ['问答搜索'],
  category: '问答管理',
  order: 4,
  description: '查看本群匹配的问答内容',
  usage: '问答查询 <关键词>',
  minLevel: 40,
  groupOnly: true,

  async run(ctx) {
    const keyword = normalize((ctx.args || []).join(' '));
    if (!keyword) return { text: '用法：问答查询 <关键词>，例如：问答查询 签到' };

    const entries = ctx.services.qaStore.listByGroup(ctx.groupOpenid).filter((entry) => entry.enabled !== false);

    const exact = entries.find((entry) => normalize(entry.question) === keyword);
    let hit = exact;
    if (!hit) {
      const fuzzy = entries.filter(
        (entry) => normalize(entry.question).includes(keyword) || normalize(entry.replyText).includes(keyword)
      );
      fuzzy.sort((a, b) => normalize(b.question).length - normalize(a.question).length);
      hit = fuzzy[0];
    }

    if (!hit) return { text: `本群没有找到包含「${keyword}」的问答` };

    return {
      text: hit.replyText || '',
      image: hit.image || null,
      qaId: hit.id
    };
  }
};
