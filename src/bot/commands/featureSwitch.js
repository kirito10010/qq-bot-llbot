'use strict';

const TARGETS = {
  问答: { key: 'qa', label: '问答功能' },
  群管: { key: 'groupAdmin', label: '群管功能' },
  定时: { key: 'cron', label: '定时任务' },
  榜单: { key: 'ranking', label: '发言榜单' }
};

module.exports = {
  name: '切换功能',
  aliases: [
    '开启问答',
    '关闭问答',
    '开启群管',
    '关闭群管',
    '开启定时',
    '关闭定时',
    '开启榜单',
    '关闭榜单'
  ],
  category: '基础',
  description: '开启或关闭本群功能',
  usage: '开启问答 / 关闭问答 / 开启群管 / 开启定时 / 开启榜单',
  minLevel: 40,
  groupOnly: true,

  async run(ctx) {
    const token = String(ctx.text || '').trim().split(' ')[0];
    const match = /^(开启|关闭)(问答|群管|定时|榜单)$/.exec(token);
    if (!match) {
      return { text: '用法：开启问答 / 关闭问答 / 开启群管 / 开启定时 / 开启榜单' };
    }

    const enabled = match[1] === '开启';
    const target = TARGETS[match[2]];
    const group = ctx.groupConfig;
    const features = { ...(group.features || {}), [target.key]: enabled };
    ctx.services.groupStore.update(ctx.groupOpenid, { features });

    return { text: `本群「${target.label}」已${enabled ? '开启' : '关闭'}` };
  }
};
