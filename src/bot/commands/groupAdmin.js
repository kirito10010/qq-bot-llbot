'use strict';

const { renderGroupAdminMenu } = require('../groupAdminShared');

module.exports = {
  name: '群管功能',
  aliases: ['群管'],
  category: '基础',
  description: '查看群管指令',
  usage: '群管功能',
  minLevel: 0,

  async run(ctx) {
    return { text: renderGroupAdminMenu(ctx.registry, ctx.groupConfig) };
  }
};
