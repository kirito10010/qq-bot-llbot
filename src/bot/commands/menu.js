'use strict';

const { displayWidth, padRight } = require('../text');
const { renderGroupAdminMenu } = require('../groupAdminShared');
const { renderQaAdminMenu } = require('./qaAdmin');
const { renderPluginInfo } = require('./pluginInfo');
const { renderFeatureSwitchPanel } = require('./featurePanel');
const { renderNarutoMenu } = require('./narutoAdmin');
const cronAdmin = require('./cronAdmin');
const rankingAdmin = require('./rankingAdmin');

const CATEGORIES = [
  '群管功能',
  '问答管理',
  '定时任务',
  '火影菜单',
  '发言榜单',
  '插件版本',
  '功能开关',
  '基础功能'
];
const UNOPENED = new Set([]);

function renderCategories() {
  const width = Math.max(...CATEGORIES.map((name) => displayWidth(name))) + 2;
  const lines = ['——指令菜单——'];
  for (let i = 0; i < CATEGORIES.length; i += 2) {
    const left = padRight(CATEGORIES[i], width);
    const right = CATEGORIES[i + 1] || '';
    lines.push(`${left}${right}`.trimEnd());
  }
  return lines.join('\n');
}

module.exports = {
  name: '菜单',
  aliases: ['menu', '指令', '功能'],
  category: '基础',
  description: '查看所有指令分类',
  usage: '菜单',
  minLevel: 0,

  async run(ctx) {
    const arg = (ctx.args || []).join(' ').trim();
    if (!arg) return { text: renderCategories() };

    if (arg === '群管功能' || arg === '群管') return { text: renderGroupAdminMenu(ctx.registry) };
    if (arg === '问答管理' || arg === '问答') return { text: renderQaAdminMenu(ctx.registry) };
    if (arg === '火影菜单' || arg === '火影') return { text: renderNarutoMenu(ctx.registry) };
    if (arg === '定时任务' || arg === '定时') {
      return cronAdmin.run({ ...ctx, args: [], groupConfig: ctx.groupConfig });
    }
    if (arg === '发言榜单' || arg === '排行榜') {
      return rankingAdmin.run({ ...ctx, args: [], groupConfig: ctx.groupConfig });
    }
    if (arg === '插件版本' || arg === '版本' || arg === '状态') {
      return { text: renderPluginInfo(ctx) };
    }
    if (arg === '功能开关' || arg === '开关') {
      return { text: renderFeatureSwitchPanel(ctx) };
    }
    if (arg === '基础功能' || arg === '基础') {
      const basic = ctx.registry.find('基础功能');
      if (basic) return basic.run({ ...ctx, args: [] });
    }
    if (UNOPENED.has(arg)) return { text: `「${arg}」还没开放，敬请期待` };

    return { text: `没有找到分类「${arg}」，发送「菜单」查看全部分类` };
  }
};
