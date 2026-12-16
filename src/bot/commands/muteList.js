'use strict';

const { formatRemaining } = require('../groupAdminShared');

module.exports = {
  name: '禁言列表',
  aliases: ['查禁言'],
  category: '群管功能',
  order: 7,
  description: '查看禁言中的成员',
  usage: '禁言列表',
  minLevel: 40,
  groupOnly: true,

  async run(ctx) {
    const group = ctx.services.groupStore.ensure(ctx.groupOpenid);
    const now = Date.now();
    const mutes = (Array.isArray(group.mutes) ? group.mutes : []).filter(
      (item) => new Date(item.expireAt).getTime() > now
    );
    if (mutes.length !== (group.mutes || []).length) {
      ctx.services.groupStore.update(ctx.groupOpenid, { mutes });
    }
    if (!mutes.length) return { text: '当前没有被禁言的成员' };

    const lines = [`本群禁言中（${mutes.length} 人）：`];
    mutes.forEach((item, index) => {
      lines.push(`${index + 1}. ${item.name || item.openid} ${formatRemaining(item.expireAt)}`);
    });
    return { text: lines.join('\n') };
  }
};
