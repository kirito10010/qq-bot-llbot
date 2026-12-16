'use strict';

const { stripMentions, normalize, tokenize } = require('./text');
const { resolveLevel, deniedText, levelName, LEVEL } = require('./permissions');

class Router {
  /**
   * @param {{config:any, groupStore:any, registry:any, logger:any, services:any}} options
   */
  constructor({ config, groupStore, registry, logger, services }) {
    this.config = config;
    this.groupStore = groupStore;
    this.registry = registry;
    this.logger = logger;
    this.services = services;
  }

  _authorized(group, globalConfig) {
    if (!globalConfig.groupAdmin.requireAuthorization) return true;
    const auth = group.authorization || {};
    if (auth.enabled === false) return false;
    if (!auth.expireAt) return true;
    const ts = new Date(auth.expireAt).getTime();
    return Number.isFinite(ts) ? ts > Date.now() : true;
  }

  /**
   * 处理一条入站消息，返回 { text, command } 或 null（不回复）
   * @param {any} ctx
   */
  async handle(ctx) {
    if (ctx.authorBot) return null;

    const globalConfig = this.config.get();
    const isGroup = ctx.chatType === 'group';
    let group = null;

    if (isGroup) {
      group = this.groupStore.ensure(ctx.groupOpenid);
      if (!group.enabled) {
        this.logger.info(`群已禁用，忽略消息: ${ctx.groupOpenid}`);
        return null;
      }
    }

    const text = stripMentions(ctx.content);
    if (!text) {
      if (ctx.isAt) return { text: '暂不支持该消息类型，发送「菜单」查看指令' };
      return null;
    }

    const level = resolveLevel(ctx, globalConfig, group);

    const prefix = (group && group.prefix) || globalConfig.command.prefix || '#';
    const requirePrefix = isGroup
      ? ctx.isAt
        ? false
        : group.requirePrefix !== false
      : globalConfig.command.allowPrefixlessInC2C === false;

    let body = normalize(text);
    let hadPrefix = false;
    if (prefix && body.startsWith(prefix)) {
      body = body.slice(prefix.length).trim();
      hadPrefix = true;
    }
    if (requirePrefix && !hadPrefix) {
      const guess = tokenize(body)[0];
      // 群配置要前缀时不再静默丢弃：看起来像指令就明确提示，避免「发了没反应」
      if (guess && this.registry.find(guess)) {
        return { text: `本群需要前缀，请发送「${prefix}${guess}」` };
      }
      return null;
    }
    if (!body) return { text: `请发送具体指令，例如：${prefix}菜单` };

    // 二次确认：有待确认操作时，发送「确认」执行，发送其他内容取消
    if (this.services.confirm) {
      const pending = this.services.confirm.take(ctx, body);
      if (pending && pending.run) {
        try {
          const result = await pending.run();
          if (result && result.text) return result;
          return null;
        } catch (err) {
          this.logger.error('确认后的操作执行失败', err);
          return { text: '操作失败，已记录日志' };
        }
      }
    }

    const tokens = tokenize(body);
    const commandName = tokens[0];
    const args = tokens.slice(1);

    let command = this.registry.find(commandName);
    const udonSelection = !command && isGroup
      ? this.services.udonRankings?.findSelection(ctx, body) : null;
    if (udonSelection) command = this.registry.find(udonSelection.commandName);
    if (!command) {
      if (this.services.qa && (!group || !group.features || group.features.qa !== false)) {
        if (isGroup && level < LEVEL.MASTER && !this._authorized(group, globalConfig)) {
          return { text: '本群尚未授权，请联系机器人主人开通' };
        }
        const match = this.services.qa.matchResult(body, {
          groupOpenid: isGroup ? ctx.groupOpenid : null,
          userOpenid: ctx.userOpenid,
          cooldownSeconds: group && group.features ? group.features.qaCooldown : undefined
        });
        const entry = match?.entry;
        if (entry) {
          this.services.qa.recordHit(entry.id);
          this.logger.info(`问答命中 [${entry.matchType}] ${entry.question}`);
          return {
            text: entry.replyText || '',
            image: entry.image || null,
            qaId: entry.id,
            command: '问答'
          };
        }
      }

      if (!isGroup || ctx.isAt) {
        return { text: `没有找到指令「${commandName}」，发送「菜单」查看全部指令` };
      }
      this.logger.debug(`群内非 @ 消息未命中指令，已忽略: ${body.slice(0, 40)}`);
      return null;
    }

    if (group && Array.isArray(group.disabledCommands) && group.disabledCommands.length) {
      const disabled = group.disabledCommands.map((name) => String(name).toLowerCase());
      const names = [command.name, ...(command.aliases || [])].map((name) => String(name).toLowerCase());
      if (names.some((name) => disabled.includes(name))) {
        return { text: `指令「${command.name}」已被本群禁用` };
      }
    }

    if (isGroup && level < LEVEL.MASTER && !this._authorized(group, globalConfig)) {
      return { text: '本群尚未授权，请联系机器人主人开通' };
    }

    const globalDisabled = (globalConfig.command.disabled || []).map((name) => String(name));
    if (globalDisabled.length && globalDisabled.includes(command.name)) {
      return { text: `指令「${command.name}」已被管理员禁用` };
    }

    if (isGroup && group && !command.featureMenu && !command.featureExempt) {
      const categoryFeature = {
        群管功能: 'groupAdmin',
        问答管理: 'qa',
        定时任务: 'cron',
        发言榜单: 'ranking'
      }[command.category];
      const feature =
        command.feature ||
        (categoryFeature && !(command.category === '群管功能' && command.name === '我的权限')
          ? categoryFeature
          : '');
      if (feature && group.features && group.features[feature] === false) {
      const label = {
          qa: '问答功能',
          cron: '定时任务',
          ranking: '发言榜单',
          groupAdmin: '群管功能',
          naruto: '火影数据'
        }[feature];
        return { text: `本群已关闭「${label}」，请联系群主或机器人主人在后台开启` };
      }
    }

    if (command.groupOnly && !isGroup) {
      return { text: '群管指令只能在群里使用' };
    }

    const required = this.registry.requiredLevel(command);
    if (!this.registry.hasPermission(command, level)) {
      return { text: deniedText(required, level) };
    }

    if (command.management && isGroup && this.services.rateLimit) {
      const key = `${ctx.groupOpenid}:${ctx.userOpenid}`;
      if (!this.services.rateLimit.check(key)) {
        return { text: '操作太频繁，请稍后再试' };
      }
    }

    try {
      const result = await command.run({
        ...ctx,
        text: body,
        args,
        prefix,
        level,
        levelName: levelName(level),
        groupConfig: group,
        udonSelection,
        registry: this.registry,
        services: this.services
      });
      if (!result || (!result.text && !result.image && !result.narutoImage)) return null;
      if (group) this.groupStore.markCommand(ctx.groupOpenid);
      if (this.services.stats) this.services.stats.recordCommand();
      return {
        text: result.text,
        image: result.image || null,
        qaId: result.qaId || null,
        ranking: result.ranking || null,
        narutoImage: result.narutoImage || null,
        ...(result.forceText === true ? { forceText: true } : {}),
        command: command.name
      };
    } catch (err) {
      this.logger.error(`指令执行失败: ${command.name}`, err);
      return { text: '指令执行失败，已记录日志' };
    }
  }
}

module.exports = { Router };
