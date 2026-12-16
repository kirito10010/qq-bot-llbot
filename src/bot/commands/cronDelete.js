'use strict';

module.exports = {
  name: '删除任务',
  aliases: ['删任务'],
  category: '定时任务',
  featureExempt: true,
  description: '删除本群定时任务',
  usage: '删除任务 名称',
  minLevel: 60,
  groupOnly: true,
  management: true,

  async run(ctx) {
    const name = (ctx.args || []).join(' ').trim();
    if (!name) return { text: '用法：删除任务 <名称>，例如：删除任务 每日提醒' };

    const tasks = ctx.services.schedules.listByGroup(ctx.groupOpenid);
    const task = tasks.find((item) => item.name === name);
    if (!task) return { text: `本群没有名为「${name}」的任务` };

    try {
      ctx.services.schedules.remove(task.id);
      return { text: `已删除任务：${task.name}` };
    } catch (err) {
      return { text: `删除失败：${err.message}` };
    }
  }
};
