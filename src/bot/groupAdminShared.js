'use strict';

const { levelName, LEVEL, canOperate } = require('./permissions');

const MAX_TARGETS = 5;
const QQ_TARGET_RE = /^[1-9]\d{5,12}$/;

/** 取消息里的 @ 目标（过滤掉 @机器人本身） */
function getMentions(ctx) {
  const raw = ctx.raw || {};
  const list = Array.isArray(raw.mentions) ? raw.mentions : [];
  return list
    .filter((m) => m && !m.is_you)
    .map((m, index) => ({
      openid: String(m.member_openid || m.id || ''),
      name: m.nickname || m.username || `成员${index + 1}`,
      role: ''
    }))
    .filter((m) => m.openid);
}

function authorName(ctx) {
  const author = (ctx.raw && ctx.raw.author) || {};
  return author.nickname || author.username || '成员';
}

/**
 * 从指令参数里拆出 QQ 号目标，兼容「禁言 @某人 30」和「禁言 123456 30」。
 * 6 位以上数字视为 QQ 号/群成员号，避免把禁言分钟数误当目标。
 */
function splitTargetArgs(args) {
  const targets = [];
  const restArgs = [];
  for (const raw of args || []) {
    const token = String(raw || '').trim();
    if (QQ_TARGET_RE.test(token)) {
      targets.push({ openid: token, name: token, role: '' });
    } else if (token) {
      restArgs.push(token);
    }
  }
  return { targets, restArgs };
}

/** 解析并补全操作目标：支持 @成员 和直接写 QQ 号，并回填昵称与群身份 */
async function resolveTargets(ctx) {
  const map = new Map();
  for (const target of getMentions(ctx)) map.set(target.openid, target);
  const { targets: numericTargets, restArgs } = splitTargetArgs(ctx.args || []);
  for (const target of numericTargets) {
    if (!map.has(target.openid)) map.set(target.openid, target);
  }
  const targets = [...map.values()];

  const admin = ctx.services && ctx.services.admin;
  if (admin && typeof admin.getMemberInfo === 'function' && ctx.groupOpenid) {
    await Promise.all(
      targets.map(async (target) => {
        try {
          const result = await admin.getMemberInfo(ctx.groupOpenid, target.openid);
          if (result && result.ok && result.member) {
            if (result.member.name) target.name = result.member.name;
            target.role = result.member.role || '';
            target.nickname = result.member.nickname || '';
            target.card = result.member.card || '';
          }
        } catch {
          /* 查询失败时保留 QQ 号作为显示名 */
        }
      })
    );
  }
  return { targets, restArgs };
}

/** 目标当前等级：主人 / 群主 / 群管理员 / 普通成员 */
function targetLevel(ctx, target) {
  const openid = typeof target === 'string' ? target : target && target.openid;
  const config = ctx.services.config.get();
  if (openid && config.master && config.master.openid === openid) return LEVEL.MASTER;
  const role = target && typeof target === 'object' ? target.role : '';
  if (role === 'owner') return LEVEL.OWNER;
  if (role === 'admin') return LEVEL.ADMIN;
  return LEVEL.MEMBER;
}

function targetRejectText(target, ctx) {
  const status = ctx.services.getStatus ? ctx.services.getStatus() : {};
  if (status.selfId && String(status.selfId) === String(target.openid)) {
    return '不能操作机器人自己';
  }
  if (target.openid === ctx.userOpenid) return '不能操作自己';
  if (target.role === 'owner') return `不能操作 ${target.name}：对方是本群群主`;
  const level = targetLevel(ctx, target);
  if (!canOperate(ctx.level, level)) {
    return `不能操作 ${target.name}：对方是「${levelName(level)}」，你的等级是「${levelName(ctx.level)}」`;
  }
  return '';
}

/** 解析「分钟 / 小时 / 天」为分钟，失败返回 null */
function parseDuration(args, defaultMinutes, maxMinutes) {
  const text = (args || []).join('').trim();
  if (!text) return { minutes: defaultMinutes };

  let raw = text;
  let unit = '分钟';
  const unitMatch = /(分钟|分|小时|时|天|d|h|m|min|hour|day)$/i.exec(text);
  if (unitMatch) {
    const token = unitMatch[1].toLowerCase();
    if (token === '小时' || token === '时' || token === 'h' || token === 'hour') unit = '小时';
    else if (token === '天' || token === 'd' || token === 'day') unit = '天';
    raw = text.slice(0, unitMatch.index).trim();
  }

  if (!/^\d+$/.test(raw)) return { minutes: null };
  const value = Number(raw);
  const factor = unit === '小时' ? 60 : unit === '天' ? 1440 : 1;
  const minutes = value * factor;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > maxMinutes) {
    return { minutes: null };
  }
  return { minutes };
}

function formatRemaining(expireAt) {
  const ms = new Date(expireAt).getTime() - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return '已到期';
  const minutes = Math.ceil(ms / 60000);
  if (minutes < 60) return `剩 ${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 24) return rest ? `剩 ${hours} 小时 ${rest} 分钟` : `剩 ${hours} 小时`;
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours ? `剩 ${days} 天 ${restHours} 小时` : `剩 ${days} 天`;
}

function formatClock(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function expiresAtLabel(expireAt) {
  if (!expireAt) return '永久';
  const d = new Date(expireAt);
  if (Number.isNaN(d.getTime())) return '永久';
  if (d.getTime() <= Date.now()) return '已过期';
  const days = Math.ceil((d.getTime() - Date.now()) / 86400000);
  return `剩余 ${days} 天`;
}

function roleLabel(role) {
  if (role === 'owner') return '群主';
  if (role === 'admin') return '管理员';
  return '成员';
}

/** 群管功能分类的指令清单（只列指令名） */
function renderGroupAdminMenu(registry) {
  const commands = registry.listByCategory('群管功能');
  if (!commands.length) return '——群管功能——\n该分类暂时没有可用指令';
  return ['——群管功能——', ...commands.map((cmd) => cmd.name)].join('\n');
}

module.exports = {
  MAX_TARGETS,
  QQ_TARGET_RE,
  getMentions,
  splitTargetArgs,
  resolveTargets,
  authorName,
  targetLevel,
  targetRejectText,
  parseDuration,
  formatRemaining,
  formatClock,
  expiresAtLabel,
  roleLabel,
  renderGroupAdminMenu
};
