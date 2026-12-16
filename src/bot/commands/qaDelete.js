'use strict';

const { normalize } = require('../qaService');

module.exports = {
  name: '删除问答',
  aliases: ['删问答'],
  category: '问答管理',
  order: 2,
  description: '删除本群问答',
  usage: '删除问答 触发词',
  minLevel: 40,
  groupOnly: true,
  management: true,

  async run(ctx) {
    const keyword = (ctx.args || []).join(' ').trim();
    if (!keyword) return { text: '用法：删除问答 <触发词>\n例如：删除问答 查看照片' };

    const entries = ctx.services.qaStore.listByGroup(ctx.groupOpenid);
    const target = normalize(keyword);

    let matches = entries.filter((entry) => normalize(entry.question) === target);
    if (!matches.length) {
      matches = entries.filter((entry) => normalize(entry.question).includes(target));
    }

    if (!matches.length) {
      return { text: `本群没有找到触发词为「${keyword}」的问答` };
    }
    if (matches.length > 1) {
      const names = matches.slice(0, 5).map((entry) => entry.question).join('、');
      return { text: `找到 ${matches.length} 条相似问答：${names}。请发送完整触发词再删除` };
    }

    const [entry] = matches;
    try {
      ctx.services.qaStore.remove(entry.id);
      return { text: `已删除问答：${entry.question}` };
    } catch (err) {
      return { text: `删除失败：${err.message}` };
    }
  }
};
