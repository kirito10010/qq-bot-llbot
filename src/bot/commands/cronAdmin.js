'use strict';

function renderCronMenu(registry) {
  const commands = registry.listByCategory('定时任务');
  const lines = ['——定时任务——'];
  if (commands.length) {
    for (const cmd of commands) lines.push(cmd.name);
  } else {
    lines.push('暂时没有可用指令');
  }
  return lines.join('\n');
}

module.exports = {
  name: '定时任务',
  aliases: ['定时'],
  category: '基础',
  description: '查看定时任务指令',
  usage: '定时任务',
  minLevel: 0,
  groupOnly: true,

  async run(ctx) {
    return { text: renderCronMenu(ctx.registry) };
  },

  renderCronMenu
};
