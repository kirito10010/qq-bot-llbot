'use strict';

const { stripMentions } = require('./text');
const { normalizeMode } = require('./replyMode');
const { renderRankingImage } = require('./rankingImage');
const { renderTextImage } = require('./textImage');
const { renderNarutoImage, renderNarutoText } = require('./narutoImage');

const WELCOME_TEXT = [
  '我是指令机器人，已接入本群。',
  '群里直接发送「菜单」即可，不需要前缀，也不需要 @ 我。',
  '如果发了没反应：请群主在 群设置 → 机器人 → 允许接收本群全部消息 中开启；',
  '也可以在群里 @我 发送「群诊断」查看本群到底卡在哪一步。'
].join('\n');

class Dispatcher {
  /**
   * @param {{config:any, groupStore:any, router:any, reply:any, logger:any, botContext:any, admin?:any, cache?:any, audit?:any, qaStore?:any, qaImage?:any}} options
   */
  constructor({
    config,
    groupStore,
    router,
    reply,
    logger,
    botContext,
    admin = null,
    cache = null,
    audit = null,
    qaStore = null,
    qaImage = null,
    speakerStats = null
  }) {
    this.config = config;
    this.groupStore = groupStore;
    this.router = router;
    this.reply = reply;
    this.logger = logger;
    this.botContext = botContext;
    this.admin = admin;
    this.cache = cache;
    this.audit = audit;
    this.qaStore = qaStore;
    this.qaImage = qaImage;
    this.speakerStats = speakerStats;
  }

  async handle(eventType, data, isCurrent) {
    try {
      const dedupeEvents = new Set([
        'C2C_MESSAGE_CREATE',
        'GROUP_AT_MESSAGE_CREATE',
        'GROUP_MESSAGE_CREATE',
        'GROUP_ADD_ROBOT'
      ]);
      if (dedupeEvents.has(eventType) && data && data.id && this.reply.isDuplicate(data.id)) {
        this.logger.debug(`重复事件，已忽略: ${data.id}`);
        return null;
      }

      switch (eventType) {
        case 'C2C_MESSAGE_CREATE':
          return await this._handleC2C(data);
        case 'GROUP_AT_MESSAGE_CREATE':
          return await this._handleGroupMessage(data, true, isCurrent);
        case 'GROUP_MESSAGE_CREATE':
          return await this._handleGroupMessage(data, false, isCurrent);
        case 'GROUP_ADD_ROBOT':
          return await this._handleGroupAdd(data);
        case 'GROUP_DEL_ROBOT':
          return this._handleGroupDel(data);
        case 'GROUP_BOT_PERMISSION_CHANGE':
          if (data && data.group_openid && this.admin && this.admin.invalidate) {
            this.admin.invalidate(data.group_openid);
          }
          return null;
        default:
          this.logger.debug(`忽略事件: ${eventType}`);
          return null;
      }
    } catch (err) {
      this.logger.error(`处理事件异常: ${eventType}`, err);
      return null;
    }
  }

  _baseContext(extra) {
    return {
      bot: this.botContext,
      appInfo: this.botContext.appInfo,
      logger: this.logger,
      ...extra
    };
  }

  /** 发送路由结果；按群回复模式决定文字 / 图片 */
  async _deliver(ctx, result) {
    if (!result) return;
    // 火影表格固定出图，与回复模式无关
    if (result.narutoImage) {
      await this._sendNarutoImage(ctx, result);
      return;
    }
    if (result.passiveOnly === true) {
      if (result.canSend?.() && result.text) await this.reply.reply(ctx, result.text, { passiveOnly: true });
      return;
    }
    if (result.forceText === true && result.text) {
      await this.reply.reply(ctx, result.text);
      return;
    }
    const mode = normalizeMode(
      ctx.chatType === 'group' && ctx.groupConfig && ctx.groupConfig.features
        ? ctx.groupConfig.features.replyMode
        : 'text'
    );

    // 带图片的问答：不受回复模式影响，文字和图片尽量合并为一条消息发送；
    // 失败则回退为文字一条 + 图片一条，保证内容不丢
    if (result.image) {
      await this._sendQaImage(ctx, result);
      return;
    }

    // 纯文字回复：文字模式发文字，图片模式渲染成图
    if (mode !== 'image') {
      if (result.text) await this.reply.reply(ctx, result.text);
      return;
    }

    // 图片模式：所有纯文字回复都出图
    if (result.ranking) {
      await this._sendRanking(ctx, result);
      return;
    }
    await this._sendTextImage(ctx, result);
  }

  /** 发送问答配图（带文字时合并为一条图文消息） */
  async _sendQaImage(ctx, result) {
    const text = String(result.text || '').trim();
    if (!this.qaImage) {
      if (text) await this.reply.reply(ctx, text);
      return;
    }
    const info = await this.qaImage.ensureFileInfo(ctx, result.image);
    if (!info.ok) {
      if (this.qaStore && result.qaId) this.qaStore.setLastError(result.qaId, info.message || '图片不可用');
      this.logger.warn(`问答图片不可用: ${info.message || 'unknown'}`);
      if (text) await this.reply.reply(ctx, text);
      else await this.reply.reply(ctx, '图片暂时发送不了，请稍后再试');
      return;
    }
    if (text) {
      const sent = await this.reply.replyRich(ctx, text, info.fileInfo);
      if (sent) return;
      await this.reply.reply(ctx, text);
      const imageSent = await this.reply.replyImage(ctx, info.fileInfo);
      if (!imageSent && this.qaStore && result.qaId) this.qaStore.setLastError(result.qaId, '图片发送失败');
      return;
    }
    const sent = await this.reply.replyImage(ctx, info.fileInfo);
    if (!sent && this.qaStore && result.qaId) this.qaStore.setLastError(result.qaId, '图片发送失败');
  }

  /** 榜单图（失败回退文字） */
  async _sendRanking(ctx, result) {
    const png = await renderRankingImage(result.ranking);
    if (!png || !this.qaImage) {
      if (result.text) await this.reply.reply(ctx, result.text);
      return;
    }
    const info = await this.qaImage.ensureBuffer(ctx, png, 'ranking.png');
    if (!info.ok) {
      this.logger.warn(`榜单图片上传失败: ${info.message}`);
      if (result.text) await this.reply.reply(ctx, result.text);
      return;
    }
    const sent = await this.reply.replyImage(ctx, info.fileInfo);
    if (!sent && result.text) await this.reply.reply(ctx, result.text);
  }

  /** 火影表格图（固定出图，失败回退文字表格） */
  async _sendNarutoImage(ctx, result) {
    const { kind, view } = result.narutoImage || {};
    if (kind === 'udonOptions' || kind === 'udonBoard' || kind === 'udonNinjaDetail') {
      await this._sendUdonImages(ctx, result.narutoImage);
      return;
    }
    const fallback = () => renderNarutoText(kind, view) || result.text || '数据渲染失败';

    const png = await renderNarutoImage(kind, view);
    if (!png || !this.qaImage) {
      await this.reply.reply(ctx, fallback());
      return;
    }
    const info = await this.qaImage.ensureBuffer(ctx, png, `${kind || 'naruto'}.png`);
    if (!info.ok) {
      this.logger.warn(`火影数据图片上传失败: ${info.message}`);
      await this.reply.reply(ctx, fallback());
      return;
    }
    const sent = await this.reply.replyImage(ctx, info.fileInfo);
    if (!sent) await this.reply.reply(ctx, fallback());
  }

  async _sendUdonImages(ctx, { kind, view, isCurrent, onFailure }, render = renderNarutoImage) {
    const count = kind === 'udonNinjaDetail' ? view.sections.length : 1;
    for (let index = 0; index < count; index += 1) {
      if (isCurrent && !isCurrent()) return;
      let failure = '图片暂时发送不了';
      try {
        const png = await render(kind, view, index);
        if (isCurrent && !isCurrent()) return;
        if (!png) {
          failure = process.versions.electron ? '完整图片生成失败' : '图片生成失败，请确认机器人正在桌面模式运行';
        } else if (this.qaImage) {
          const info = await this.qaImage.ensureBuffer(ctx, png, `${kind}-${index + 1}.png`);
          if (isCurrent && !isCurrent()) return;
          if (info.ok && await this.reply.replyImage(ctx, info.fileInfo)) continue;
        }
      } catch (error) {
        if (error?.code === 'ERR_IMAGE_TOO_TALL') failure = '内容超过单张长图的高度上限，未发送截断图片';
        else this.logger.warn('火影图片发送异常');
      }
      if (isCurrent && !isCurrent()) return;
      if (onFailure) onFailure();
      const progress = index ? `（仅发出 ${index}/${count} 张）` : '';
      const retry = kind === 'udonNinjaDetail' ? '请重新发送刚才的忍者详情指令' : `请重新发送「${view.name}」`;
      await this.reply.reply(ctx, `${failure}${progress}，${retry}。`);
      return;
    }
  }

  /** 把文字（可带配图）渲染成一张图发送；任何一步失败都回退文字 */
  async _sendTextImage(ctx, result) {
    const text = String(result.text || '').trim();
    const image = result.image && this.qaImage ? this.qaImage.sourceOf(result.image) : null;

    if (!text && !image) return;

    const png = await renderTextImage({ text, image });
    if (!png) {
      this.logger.warn('文字转图片失败（可能是无界面模式），已回退为文字');
      if (text) await this.reply.reply(ctx, text);
      return;
    }
    if (!this.qaImage) {
      if (text) await this.reply.reply(ctx, text);
      return;
    }

    const info = await this.qaImage.ensureBuffer(ctx, png, 'reply.png');
    if (!info.ok) {
      this.logger.warn(`回复图片上传失败: ${info.message}`);
      if (text) await this.reply.reply(ctx, text);
      return;
    }
    const sent = await this.reply.replyImage(ctx, info.fileInfo);
    if (!sent && text) await this.reply.reply(ctx, text);
  }

  async _handleC2C(data) {
    const author = data.author || {};
    const ctx = this._baseContext({
      chatType: 'c2c',
      isAt: true,
      eventId: data.id,
      content: data.content || '',
      userOpenid: author.user_openid || '',
      memberRole: 'member',
      authorBot: Boolean(author.bot),
      timestamp: data.timestamp || '',
      raw: data
    });

    if (!ctx.userOpenid) {
      this.logger.debug('单聊消息缺少 user_openid，忽略');
      return null;
    }

    this.logger.debug(`收到单聊消息: ${ctx.content}`);
    const result = await this.router.handle(ctx);
    await this._deliver(ctx, result);
    return result;
  }

  async _handleGroupMessage(data, isAt, isCurrent) {
    const groupOpenid = data.group_openid;
    if (!groupOpenid) {
      this.logger.debug('群消息缺少 group_openid，忽略');
      return null;
    }

    const author = data.author || {};
    let groupConfig = this.groupStore.touch(groupOpenid);
    if (data.group_name && groupConfig.groupName !== data.group_name) {
      groupConfig = this.groupStore.update(groupOpenid, { groupName: String(data.group_name) });
    }
    const authorOpenid = author.member_openid || '';
    const authorName = author.nickname || author.username || '成员';

    if (this.speakerStats && !author.bot && authorOpenid) {
      this.speakerStats.record(groupOpenid, authorOpenid, authorName);
    }

    if (this.cache) {
      this.cache.push(groupOpenid, {
        id: data.id,
        authorOpenid,
        authorName,
        content: stripMentions(data.content || ''),
        at: data.timestamp || String(Date.now())
      });
    }

    const mentioned =
      isAt ||
      (Array.isArray(data.mentions) && data.mentions.some((mention) => mention && mention.is_you === true));

    const ctx = this._baseContext({
      chatType: 'group',
      isAt: mentioned,
      isCurrent,
      eventId: data.id,
      content: data.content || '',
      groupOpenid,
      userOpenid: authorOpenid,
      memberRole: author.member_role || 'member',
      authorBot: Boolean(author.bot),
      timestamp: data.timestamp || '',
      groupConfig,
      raw: data
    });

    const kicked = await this._enforceBlacklist(ctx, groupConfig, authorOpenid, authorName, author);
    if (kicked) return kicked;

    this.logger.debug(
      `收到群消息 [${mentioned ? '@' : '免@'}] ${groupOpenid}: ${typeof ctx.content === 'string' ? ctx.content.slice(0, 60) : ''}`
    );

    const result = await this.router.handle(ctx);
    await this._deliver(ctx, result);
    return result;
  }

  /** 黑名单成员发言即踢出。返回 {text} 表示已处理并已回复 */
  async _enforceBlacklist(ctx, groupConfig, authorOpenid, authorName, author) {
    if (!this.admin || !authorOpenid) return null;
    const list = Array.isArray(groupConfig.blacklist) ? groupConfig.blacklist : [];
    const hit = list.find((item) => item && item.openid === authorOpenid);
    if (!hit) return null;

    // 群主 / 群管理员 / 主人 不自动踢，避免误伤
    if (author.member_role === 'owner' || author.member_role === 'admin') return null;
    const master = this.config.get().master || {};
    if (master.openid && master.openid === authorOpenid) return null;

    const result = await this.admin.kick(ctx.groupOpenid, authorOpenid);
    if (!result.ok) {
      this.logger.warn(`黑名单自动踢失败: ${authorOpenid} | ${result.message}`);
      return null;
    }

    const notice = `${authorName} 在黑名单中，已移出本群`;
    if (this.audit) {
      this.audit.record({
        groupOpenid: ctx.groupOpenid,
        operator: 'system',
        operatorName: '黑名单',
        operatorLevel: 100,
        action: 'blacklist-kick',
        target: authorName,
        result: 'ok'
      });
    }
    await this.reply.reply(ctx, notice);
    return { text: notice };
  }

  async _handleGroupAdd(data) {
    const groupOpenid = data.group_openid;
    if (!groupOpenid) return null;

    const existing = this.groupStore.ensure(groupOpenid);
    this.groupStore.update(groupOpenid, {
      removed: false,
      removedAt: '',
      authorization: { ...(existing.authorization || {}), enabled: true, expireAt: '' }
    });
    const groupConfig = this.groupStore.ensure(groupOpenid);
    const ctx = this._baseContext({
      chatType: 'group',
      groupOpenid,
      isAt: true,
      eventId: data.id,
      content: '',
      userOpenid: data.op_member_openid || '',
      memberRole: 'member',
      authorBot: false,
      timestamp: data.timestamp || '',
      groupConfig,
      raw: data
    });

    this.logger.info(`机器人被添加到群: ${groupOpenid}`);
    await this.reply.replyEvent(ctx, WELCOME_TEXT);
    return null;
  }

  _handleGroupDel(data) {
    const groupOpenid = data.group_openid;
    if (!groupOpenid) return null;
    const existing = this.groupStore.ensure(groupOpenid);
    this.groupStore.update(groupOpenid, {
      removed: true,
      removedAt: new Date().toISOString(),
      authorization: { ...(existing.authorization || {}), enabled: false, expireAt: '' }
    });
    this.logger.info(`机器人被移除出群: ${groupOpenid}`);
    return null;
  }
}

module.exports = { Dispatcher, WELCOME_TEXT };
