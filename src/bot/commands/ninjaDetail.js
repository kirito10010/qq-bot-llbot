'use strict';

module.exports = {
  name: '忍者详情',
  category: '火影菜单',
  description: '查询忍者技能、变身与突破（图片）',
  usage: '忍者详情 <忍者名>',
  order: 1004,
  minLevel: 0,
  groupOnly: true,
  feature: 'naruto',

  async run(ctx) {
    const text = value => ({ text: value, forceText: true });
    const prefix = ctx.groupConfig.requirePrefix === false ? '' : ctx.prefix;
    const command = `${prefix}忍者详情`;
    const query = ctx.args.join(' ').trim();
    if (!query) return text(`用法：${command} 宇智波带土[暴走]`);
    if (query.length > 80) return text('忍者名称过长，请输入完整名称或较短的关键词。');
    try {
      const service = ctx.services.udonNinjas;
      const result = await service.find(query);
      if (result.kind === 'none') return text('未找到匹配的忍者，请检查名称或换个关键词。');
      if (result.kind === 'ambiguous') return text('图鉴中有多个同名条目，无法确定要查哪个。请尝试带称号的完整名称。');
      if (result.kind === 'candidates') {
        const names = result.names.join('\n');
        const more = result.more ? '\n仅列出部分结果，请用更具体的关键词缩小范围。' : '';
        return text(`找到以下忍者，请复制完整名称重新查询：\n${names}${more}\n例如：${command} ${result.names[0]}`);
      }
      const view = await service.getDetail(result.entry);
      return { text: '', narutoImage: { kind: 'udonNinjaDetail', view } };
    } catch {
      return text('暂时无法获取乌冬图鉴的忍者资料，请稍后重试。');
    }
  }
};
