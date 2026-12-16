'use strict';

module.exports = {
  name: '我是主人',
  aliases: ['绑定主人'],
  category: '基础',
  description: '私聊绑定机器人主人身份',
  usage: '我是主人 <6位绑定码>',
  minLevel: 0,

  async run(ctx) {
    if (ctx.chatType !== 'c2c') {
      return { text: '请私聊机器人发送「我是主人 绑定码」完成绑定' };
    }
    const code = (ctx.args || [])[0];
    if (!code || !/^\d{6}$/.test(code)) {
      return { text: '用法：我是主人 482913（6 位绑定码在 Web 后台「设置」生成）' };
    }

    const result = ctx.services.ownerBind
      ? ctx.services.ownerBind(ctx.userOpenid, code)
      : { ok: false, message: '当前版本不支持绑定，请升级' };
    return { text: result.message };
  }
};
