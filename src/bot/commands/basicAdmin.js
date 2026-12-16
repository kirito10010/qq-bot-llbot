'use strict';

const ITEMS = ['帮助', '我的权限', '回复模式', '我是主人', '关于', 'ping', '群诊断'];

module.exports = {
  name: '基础功能',
  aliases: ['基础'],
  category: '基础',
  description: '查看基础指令',
  usage: '基础功能',
  minLevel: 0,

  async run(ctx) {
    const names = ITEMS.filter((name) => ctx.registry.find(name));
    return { text: ['——基础功能——', ...names].join('\n') };
  }
};
