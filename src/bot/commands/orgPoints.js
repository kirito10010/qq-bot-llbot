'use strict';

const { translateError } = require('../narutoService');

module.exports = {
  name: '组织积分',
  aliases: ['组织积分查询', '积分榜'],
  category: '火影菜单',
  description: '查看本组织的积分榜（图片）',
  usage: '组织积分',
  minLevel: 0,
  groupOnly: true,
  feature: 'naruto',

  async run(ctx) {
    const service = ctx.services.naruto;
    if (!service) return { text: '火影数据功能未启用，请重启机器人后再试' };

    try {
      const view = await service.buildOrgPoints(ctx.groupOpenid);
      if (!view.rows.length) return { text: `「${view.organizationName}」${view.weekDate} 没有积分记录` };
      return { text: '', narutoImage: { kind: 'orgPoints', view } };
    } catch (err) {
      ctx.logger.warn(`组织积分查询失败: ${err.message}`);
      return { text: translateError(err) };
    }
  }
};
