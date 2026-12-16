'use strict';

function renderQaAdminMenu(registry) {
  const commands = registry.listByCategory('问答管理');
  const lines = ['——问答管理——'];
  if (commands.length) {
    for (const cmd of commands) lines.push(cmd.name);
  } else {
    lines.push('暂时没有可用指令');
  }
  return lines.join('\n');
}

module.exports = {
  name: '问答管理',
  aliases: ['问答'],
  category: '基础',
  description: '查看问答功能的指令',
  usage: '问答管理',
  minLevel: 0,

  async run(ctx) {
    return { text: renderQaAdminMenu(ctx.registry, ctx.groupConfig) };
  },

  renderQaAdminMenu
};
