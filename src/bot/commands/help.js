'use strict';

const { levelName } = require('../permissions');

module.exports = {
  name: '帮助',
  aliases: ['help', '?'],
  category: '基础',
  description: '查看某个指令的详细用法',
  usage: '帮助 <指令名>',
  minLevel: 0,

  async run(ctx) {
    const name = (ctx.args || [])[0];
    if (!name) {
      return { text: '用法：帮助 <指令名>，例如：帮助 菜单' };
    }

    const cmd = ctx.registry.find(name);
    if (!cmd) {
      return { text: `没有找到指令「${name}」，发送「菜单」查看全部指令` };
    }

    const required = ctx.registry.requiredLevel(cmd);
    const lines = [
      `【${cmd.name}】${cmd.description || ''}`,
      `分类：${cmd.category || '基础'}`,
      `用法：${cmd.usage || cmd.name}`,
      `权限：${required <= 0 ? '所有成员' : `${levelName(required)}及以上`}`
    ];
    if (cmd.aliases && cmd.aliases.length) {
      lines.push(`别名：${cmd.aliases.join('、')}`);
    }
    if (cmd.groupOnly) lines.push('仅限群聊使用');
    return { text: lines.join('\n') };
  }
};
