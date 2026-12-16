'use strict';

const STATE_TTL = 60000;
const MEMBER_TTL = 60000;

function translate(err) {
  const message = String((err && err.message) || err || '');
  const code = err && err.code;
  const numericCode = Number(code);
  const lower = message.toLowerCase();

  if (code === 'OFFLINE') return message || 'LLBot 尚未连接，暂时无法执行群管操作';
  if (code === 'TIMEOUT') return 'LLBot 响应超时，请稍后再试';
  if (numericCode === 104) return 'OneBot 鉴权失败，请检查 Token 设置';
  if (numericCode === 103) return '当前 LLBot / OneBot 实现不支持该操作';
  if (/not admin|is not admin|not.*permission|permission denied|无权限|权限不足|不是管理员/.test(lower)) {
    return '我没有该操作权限：机器人需要是本群管理员，部分操作仅群主或管理员可执行';
  }
  if (/owner|群主/.test(lower)) {
    return '对方是群主，无法操作';
  }
  if (/not exist|member.*not|member not found|不存在|已退群/.test(lower)) {
    return '没有找到这个成员，可能已退群';
  }
  if (/frequen|rate|limit|频繁|限流|太快/.test(lower)) {
    return '操作太频繁，请稍后再试';
  }
  if (/2 ?min|expire|超时|过期|too old|cannot.*recall|撤回/.test(lower)) {
    return '消息已超过 2 分钟或无法撤回';
  }
  return message ? `操作失败：${message}` : '操作失败，请稍后再试';
}

function normalizeMember(data = {}) {
  const openid = String(data.user_id !== undefined ? data.user_id : data.openid || '');
  const nickname = String(data.nickname || '');
  const card = String(data.card || '');
  const roleRaw = String(data.role || 'member').toLowerCase();
  const role = roleRaw === 'owner' || roleRaw === 'admin' ? roleRaw : 'member';
  return {
    openid,
    name: card || nickname || openid,
    nickname,
    card,
    role,
    title: String(data.title || ''),
    level: Number(data.level) || 0,
    joinTime: Number(data.join_time) || 0,
    lastSentTime: Number(data.last_sent_time) || 0
  };
}

function roleLabel(role) {
  if (role === 'owner') return '群主';
  if (role === 'admin') return '管理员';
  return '成员';
}

class AdminActions {
  constructor({ getApi, logger }) {
    this.getApi = getApi;
    this.logger = logger;
    this.stateCache = new Map();
    this.memberCache = new Map();
  }

  _api() {
    const api = this.getApi();
    if (!api) {
      const err = new Error('机器人尚未连接，暂时无法执行群管操作');
      err.code = 'OFFLINE';
      throw err;
    }
    return api;
  }

  /** 机器人是否管理员；接口不可用时不阻断操作 */
  async ensureAdmin(groupOpenid) {
    const cached = this.stateCache.get(groupOpenid);
    if (cached && Date.now() - cached.at < STATE_TTL) {
      return cached.result;
    }

    let result = { ok: true, unknown: true };
    try {
      const data = (await this._api().getBotState(groupOpenid)) || {};
      const role = String(data.member_role || '').toLowerCase();
      const isAdmin =
        role === 'admin' ||
        role === 'owner' ||
        data.is_admin === true ||
        data.is_admin === 1 ||
        data.admin === true;
      if (role || data.is_admin !== undefined || data.admin !== undefined) {
        result = isAdmin
          ? { ok: true }
          : { ok: false, message: '我在本群还不是管理员，请群主先把我设为管理员' };
      }
    } catch (err) {
      this.logger.warn(`查询机器人群状态失败: ${err.message}`);
      if (err.code === 'OFFLINE') {
        result = { ok: false, message: translate(err) };
      }
    }

    this.stateCache.set(groupOpenid, { at: Date.now(), result });
    return result;
  }

  invalidate(groupOpenid) {
    this.stateCache.delete(groupOpenid);
    const prefix = `${groupOpenid}:`;
    for (const key of this.memberCache.keys()) {
      if (String(key).startsWith(prefix)) this.memberCache.delete(key);
    }
  }

  clearCache() {
    this.stateCache.clear();
    this.memberCache.clear();
  }

  /** 查询机器人自己在群里的身份：owner / admin / member；离线或失败返回空 */
  async getBotRole(groupOpenid) {
    const api = this.getApi();
    if (!api || !api.selfId) return '';
    const selfId = String(api.selfId);
    const key = `${groupOpenid}:${selfId}`;
    const cached = this.memberCache.get(key);
    if (cached && Date.now() - cached.at < MEMBER_TTL) return cached.member.role || '';
    try {
      const data = await api.getGroupMemberInfo(groupOpenid, selfId, 3000);
      const member = normalizeMember(data || {});
      if (!member.openid) member.openid = selfId;
      this.memberCache.set(key, { at: Date.now(), member });
      return member.role || '';
    } catch {
      return '';
    }
  }

  async getMemberInfo(groupOpenid, userId, { fresh = false } = {}) {
    const key = `${groupOpenid}:${userId}`;
    const cached = this.memberCache.get(key);
    if (!fresh && cached && Date.now() - cached.at < MEMBER_TTL) {
      return { ok: true, member: cached.member };
    }
    try {
      const data = await this._api().getGroupMemberInfo(groupOpenid, userId);
      const member = normalizeMember(data || {});
      if (!member.openid) member.openid = String(userId);
      this.memberCache.set(key, { at: Date.now(), member });
      return { ok: true, member };
    } catch (err) {
      this.logger.warn(`查询群成员失败 ${groupOpenid}/${userId}: ${err.message}`);
      return { ok: false, message: translate(err) };
    }
  }

  async memberInfo(groupOpenid, userId) {
    const result = await this.getMemberInfo(groupOpenid, userId);
    return result.ok ? result.member : null;
  }

  async getGroupInfo(groupOpenid) {
    try {
      const data = (await this._api().getGroupInfo(groupOpenid)) || {};
      return {
        ok: true,
        info: {
          openid: String(data.group_id ?? groupOpenid),
          name: String(data.group_name || ''),
          memberCount: Number(data.member_count) || 0,
          maxMemberCount: Number(data.max_member_count) || 0
        }
      };
    } catch (err) {
      this.logger.warn(`查询群信息失败 ${groupOpenid}: ${err.message}`);
      return { ok: false, message: translate(err) };
    }
  }

  async getGroupAdmins(groupOpenid) {
    try {
      const list = await this._api().getGroupMemberList(groupOpenid);
      if (!Array.isArray(list)) return { ok: false, message: 'OneBot 未返回成员列表' };
      const members = list.map(normalizeMember).filter((item) => item.openid);
      const owner = members.find((item) => item.role === 'owner') || null;
      const admins = members.filter((item) => item.role === 'admin');
      return { ok: true, owner, admins, total: members.length };
    } catch (err) {
      this.logger.warn(`查询群管理员列表失败 ${groupOpenid}: ${err.message}`);
      return { ok: false, message: translate(err) };
    }
  }

  async kick(groupOpenid, memberOpenid) {
    try {
      await this._api().kickMember(groupOpenid, memberOpenid);
      this._forgetMember(groupOpenid, memberOpenid);
      return { ok: true };
    } catch (err) {
      this.logger.warn(`踢人失败 ${groupOpenid}/${memberOpenid}: ${err.message}`);
      return { ok: false, message: translate(err) };
    }
  }

  async mute(groupOpenid, memberOpenid, minutes) {
    const seconds = Math.min(30 * 24 * 60 * 60, Math.round(minutes * 60));
    try {
      await this._api().muteMember(groupOpenid, memberOpenid, seconds);
      return { ok: true };
    } catch (err) {
      this.logger.warn(`禁言失败 ${groupOpenid}/${memberOpenid}: ${err.message}`);
      return { ok: false, message: translate(err) };
    }
  }

  async unmute(groupOpenid, memberOpenid) {
    try {
      await this._api().unmuteMember(groupOpenid, memberOpenid);
      return { ok: true };
    } catch (err) {
      this.logger.warn(`解禁失败 ${groupOpenid}/${memberOpenid}: ${err.message}`);
      return { ok: false, message: translate(err) };
    }
  }

  async recall(groupOpenid, messageId) {
    try {
      await this._api().recallMessage(groupOpenid, messageId);
      return { ok: true };
    } catch (err) {
      this.logger.warn(`撤回失败 ${groupOpenid}/${messageId}: ${err.message}`);
      return { ok: false, message: translate(err) };
    }
  }

  async setAdmin(groupOpenid, memberOpenid, enable) {
    try {
      await this._api().setGroupAdmin(groupOpenid, memberOpenid, enable);
      this._forgetMember(groupOpenid, memberOpenid);
      return { ok: true };
    } catch (err) {
      this.logger.warn(`设置管理员失败 ${groupOpenid}/${memberOpenid}: ${err.message}`);
      return { ok: false, message: translate(err) };
    }
  }

  async setWholeBan(groupOpenid, enable) {
    try {
      await this._api().setGroupWholeBan(groupOpenid, enable);
      return { ok: true };
    } catch (err) {
      this.logger.warn(`全体禁言操作失败 ${groupOpenid}: ${err.message}`);
      return { ok: false, message: translate(err) };
    }
  }

  async setCard(groupOpenid, memberOpenid, card) {
    try {
      await this._api().setGroupCard(groupOpenid, memberOpenid, card);
      this._forgetMember(groupOpenid, memberOpenid);
      return { ok: true };
    } catch (err) {
      this.logger.warn(`设置群名片失败 ${groupOpenid}/${memberOpenid}: ${err.message}`);
      return { ok: false, message: translate(err) };
    }
  }

  async renameGroup(groupOpenid, name) {
    try {
      await this._api().setGroupName(groupOpenid, name);
      return { ok: true };
    } catch (err) {
      this.logger.warn(`修改群名失败 ${groupOpenid}: ${err.message}`);
      return { ok: false, message: translate(err) };
    }
  }

  async sendNotice(groupOpenid, content) {
    try {
      await this._api().sendGroupNotice(groupOpenid, content);
      return { ok: true };
    } catch (err) {
      this.logger.warn(`发送群公告失败 ${groupOpenid}: ${err.message}`);
      return { ok: false, message: translate(err) };
    }
  }

  async setSpecialTitle(groupOpenid, memberOpenid, title) {
    try {
      await this._api().setGroupSpecialTitle(groupOpenid, memberOpenid, title);
      this._forgetMember(groupOpenid, memberOpenid);
      return { ok: true };
    } catch (err) {
      this.logger.warn(`设置头衔失败 ${groupOpenid}/${memberOpenid}: ${err.message}`);
      return { ok: false, message: translate(err) };
    }
  }

  _forgetMember(groupOpenid, memberOpenid) {
    const key = `${groupOpenid}:${memberOpenid}`;
    this.memberCache.delete(key);
    const selfKey = `${groupOpenid}:`;
    for (const item of this.memberCache.keys()) {
      if (String(item).startsWith(selfKey) && String(item).endsWith(`:${memberOpenid}`)) this.memberCache.delete(item);
    }
  }
}

module.exports = { AdminActions, translate, normalizeMember, roleLabel };
