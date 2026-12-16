'use strict';

const LEVEL = {
  MASTER: 100,
  OWNER: 60,
  ADMIN: 40,
  MEMBER: 0
};

const LEVEL_NAMES = {
  100: '主人',
  60: '群主',
  40: '群管理员',
  0: '普通成员'
};

function levelName(level) {
  return LEVEL_NAMES[level] ?? LEVEL_NAMES[0];
}

/**
 * 解析消息发送者的权限等级。
 * 判定顺序：主人 → 群主 → 群管理员 → 普通成员。
 * @param {{chatType:string, userOpenid:string, memberRole?:string}} ctx
 * @param {any} config 全局配置数据
 */
function resolveLevel(ctx, config) {
  const openid = ctx.userOpenid || '';
  const master = config && config.master ? config.master.openid : '';
  if (openid && master && openid === master) return LEVEL.MASTER;

  if (ctx.chatType !== 'group') return LEVEL.MEMBER;

  if (ctx.memberRole === 'owner') return LEVEL.OWNER;
  if (ctx.memberRole === 'admin') return LEVEL.ADMIN;
  return LEVEL.MEMBER;
}

/** 操作目标必须严格低于操作者等级。 */
function canOperate(actorLevel, targetLevel) {
  return Number(actorLevel) > Number(targetLevel);
}

function demoteLevel(level) {
  if (level >= LEVEL.MASTER) return LEVEL.ADMIN;
  if (level >= LEVEL.OWNER) return LEVEL.ADMIN;
  return LEVEL.MEMBER;
}

/** 「需要 X 及以上，你当前是 Y」 */
function deniedText(requiredLevel, currentLevel) {
  return `权限不足：该指令需要「${levelName(requiredLevel)}」及以上，你当前是「${levelName(currentLevel)}」`;
}

module.exports = {
  LEVEL,
  LEVEL_NAMES,
  levelName,
  resolveLevel,
  canOperate,
  demoteLevel,
  deniedText
};
