'use strict';

function renderNarutoMenu(registry) {
  const commands = registry.listByCategory('火影菜单');
  const lines = ['——火影菜单——'];
  if (commands.length) {
    for (const cmd of commands) lines.push(cmd.name);
  } else {
    lines.push('暂时没有可用指令');
  }
  return lines.join('\n');
}

module.exports = {
  name: '火影菜单',
  aliases: ['火影'],
  category: '基础',
  description: '查看火影相关指令',
  usage: '火影菜单',
  minLevel: 0,
  featureExempt: true,

  async run(ctx) {
    return { text: renderNarutoMenu(ctx.registry) };
  },

  renderNarutoMenu
};
