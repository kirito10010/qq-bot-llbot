'use strict';

const { translateError } = require('../narutoService');

module.exports = {
  name: '分包名单',
  aliases: ['分包', '礼包名单'],
  category: '火影菜单',
  description: '查看最新一次分包名单（图片）',
  usage: '分包名单',
  minLevel: 0,
  groupOnly: true,
  feature: 'naruto',

  async run(ctx) {
    const service = ctx.services.naruto;
    if (!service) return { text: '火影数据功能未启用，请重启机器人后再试' };

    try {
      const view = await service.buildSubcontract(ctx.groupOpenid);
      if (!view.groups.length) return { text: '暂无分包记录' };
      return { text: '', narutoImage: { kind: 'subcontract', view } };
    } catch (err) {
      ctx.logger.warn(`分包名单查询失败: ${err.message}`);
      return { text: translateError(err) };
    }
  }
};
