'use strict';

const path = require('node:path');

let version = '1.0.13';
try {
  // eslint-disable-next-line import/no-dynamic-require, global-require
  version = require(path.resolve(__dirname, '../../../package.json')).version || version;
} catch {
  /* 打包环境读取失败时使用默认版本号 */
}

module.exports = {
  name: '关于',
  aliases: ['about'],
  category: '基础',
  description: '查看机器人版本与运行信息',
  usage: '关于',
  permission: 'member',

  async run(ctx) {
    const lines = [
      `QQ 非官方指令机器人 v${version}`,
      '连接方式：LLBot / OneBot 11（WebSocket）',
      `已注册指令：${ctx.registry.all().length} 个`,
      `数据目录：${ctx.appInfo && ctx.appInfo.dataDir ? ctx.appInfo.dataDir : '未知'}`
    ];
    return { text: lines.join('\n') };
  }
};
