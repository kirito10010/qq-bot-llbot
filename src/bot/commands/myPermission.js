'use strict';

const { levelName, LEVEL } = require('../permissions');

module.exports = {
  name: '我的权限',
  aliases: ['权限', '我的等级'],
  category: '群管功能',
  order: 12,
  description: '查看自己的身份等级',
  usage: '我的权限',
  minLevel: 0,

  async run(ctx) {
    if (ctx.chatType !== 'group') {
      return {
        text: ctx.level === LEVEL.MASTER ? '你的权限：主人' : '私聊中你的身份是普通用户；群管指令请在群里使用'
      };
    }
    return { text: `你的权限：${levelName(ctx.level)}` };
  }
};
