'use strict';

const {
  resolveTargets,
  authorName,
  targetRejectText,
  parseDuration,
  formatClock
} = require('../groupAdminShared');

module.exports = {
  name: '禁言',
  aliases: ['口球', 'mute'],
  category: '群管功能',
  order: 5,
  description: '禁言 @成员或QQ号 [分钟]，默认 10 分钟',
  usage: '禁言 @成员 [分钟] 或 禁言 QQ号 [分钟]',
  minLevel: 40,
  groupOnly: true,
  management: true,

  async run(ctx) {
    const { groupAdmin } = ctx.services.config.get();
    const maxTargets = Number(groupAdmin.maxTargetsPerCommand) || 5;
    const defaultMinutes = Number(groupAdmin.defaultMuteMinutes) || 10;
    const maxMinutes = Number(groupAdmin.maxMuteMinutes) || 43200;

    const { targets, restArgs } = await resolveTargets(ctx);
    if (!targets.length) return { text: '请 @ 要操作的成员或填写 QQ 号，例如：禁言 @阿伞 30 或 禁言 123456789 30' };
    if (targets.length > maxTargets) return { text: `一次最多 @ ${maxTargets} 个人` };

    const parsed = parseDuration(restArgs, defaultMinutes, maxMinutes);
    if (parsed.minutes === null) {
      return { text: `分钟数要在 1–${maxMinutes} 之间，例如：禁言 @阿伞 30` };
    }
    const minutes = parsed.minutes;
    const isDefault = !(restArgs || []).join('').trim();

    for (const target of targets) {
      const reject = targetRejectText(target, ctx);
      if (reject) return { text: reject };
    }

    const state = await ctx.services.admin.ensureAdmin(ctx.groupOpenid);
    if (!state.ok) return { text: state.message };

    const execute = async () => {
      const group = ctx.services.groupStore.ensure(ctx.groupOpenid);
      const now = Date.now();
      const mutes = (Array.isArray(group.mutes) ? group.mutes : []).filter(
        (item) => new Date(item.expireAt).getTime() > now
      );
      const lines = [];

      for (const target of targets) {
        const result = await ctx.services.admin.mute(ctx.groupOpenid, target.openid, minutes);
        if (result.ok) {
          const expireAt = new Date(now + minutes * 60000).toISOString();
          const index = mutes.findIndex((item) => item.openid === target.openid);
          const entry = {
            openid: target.openid,
            name: target.name,
            expireAt,
            by: authorName(ctx)
          };
          if (index >= 0) mutes[index] = entry;
          else mutes.push(entry);
          const suffix = isDefault ? '（默认）' : '';
          lines.push(`已禁言 ${target.name} ${minutes} 分钟${suffix}，到期 ${formatClock(expireAt)}`);
        } else {
          lines.push(`禁言 ${target.name} 失败：${result.message}`);
        }

        ctx.services.audit.record({
          groupOpenid: ctx.groupOpenid,
          operator: ctx.userOpenid,
          operatorName: authorName(ctx),
          operatorLevel: ctx.level,
          action: 'mute',
          target: `${target.name} ${minutes}分钟`,
          result: result.ok ? 'ok' : result.message
        });
      }

      ctx.services.groupStore.update(ctx.groupOpenid, { mutes });
      return { text: lines.join('\n') };
    };

    return execute();
  }
};
