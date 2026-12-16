'use strict';

function fmtTime(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function periodText(task) {
  if (task.period === 'daily') return `每天 ${task.time}`;
  if (task.period === 'weekly') return `每周${task.weekday} ${task.time}`;
  return `每月 ${task.day} 日 ${task.time}`;
}

module.exports = {
  name: '任务列表',
  aliases: ['定时列表'],
  category: '定时任务',
  featureExempt: true,
  description: '查看本群定时任务',
  usage: '任务列表',
  minLevel: 40,
  groupOnly: true,

  async run(ctx) {
    const tasks = ctx.services.schedules.listByGroup(ctx.groupOpenid);
    if (!tasks.length) return { text: '本群还没有定时任务，发送「添加任务」按格式创建' };

    const cronOn = !(ctx.groupConfig && ctx.groupConfig.features && ctx.groupConfig.features.cron === false);
    const lines = ['——任务列表——'];
    tasks.forEach((task, index) => {
      const state = !task.enabled ? '停用' : cronOn ? '开' : '暂停';
      lines.push(`${index + 1}. ${task.name}  ${periodText(task)}  ${state}`);
      lines.push(`   下次：${fmtTime(task.nextRunAt)}${task.lastError ? `  错误：${task.lastError}` : ''}`);
    });
    return { text: lines.join('\n') };
  }
};
