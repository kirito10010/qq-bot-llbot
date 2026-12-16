'use strict';

module.exports = {
  name: '问答列表',
  aliases: ['问答清单', '查问答'],
  category: '问答管理',
  order: 3,
  description: '查看本群已配置的问题',
  usage: '问答列表',
  minLevel: 40,
  groupOnly: true,

  async run(ctx) {
    const entries = ctx.services.qaStore.listByGroup(ctx.groupOpenid).filter((entry) => entry.enabled !== false);

    if (!entries.length) {
      return { text: '本群还没有配置问答，发送「添加问答」或到 Web 后台添加' };
    }

    const lines = [`——问答列表——（${entries.length} 条）`];
    entries.slice(0, 30).forEach((entry, index) => {
      lines.push(`${index + 1}. ${entry.question}（${entry.matchType === 'exact' ? '精准' : '模糊'}）`);
    });
    if (entries.length > 30) lines.push(`…… 还有 ${entries.length - 30} 条，请到 Web 后台查看`);
    lines.push('', '发送「问答查询 <关键词>」查看具体回复');
    return { text: lines.join('\n') };
  }
};
