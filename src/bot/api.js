'use strict';

const ERROR_HINTS = {
  100: 'OneBot 请求参数不合法',
  102: 'OneBot 接口不存在或目标不存在',
  103: '当前 OneBot 实现不支持该操作',
  104: 'OneBot 鉴权失败，请检查 Token',
  201: 'OneBot 暂时无法处理该请求',
  OFFLINE: 'LLBot / OneBot 11 尚未连接'
};

class ApiError extends Error {
  constructor(message, { code, status, hint } = {}) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.hint = hint || ERROR_HINTS[code] || '';
  }
}

function toId(value) {
  const text = String(value == null ? '' : value).trim();
  if (/^-?\d+$/.test(text) && Number.isSafeInteger(Number(text))) return Number(text);
  return text;
}

class Api {
  /**
   * OneBot 11 API 客户端（通过当前 WebSocket 连接发送 action）
   * @param {{config:any, logger:any}} options
   */
  constructor({ config, logger }) {
    this.config = config;
    this.logger = logger;
    this.transport = null;
    this.pending = new Map();
    this.seq = 0;
    this.selfId = '';
  }

  setTransport(transport) {
    this.transport = transport;
  }

  clearTransport(transport = null) {
    if (transport && this.transport !== transport) return;
    this.transport = null;
    this.rejectAll('LLBot 连接已断开，操作未完成');
  }

  rejectAll(message) {
    for (const [echo, item] of this.pending) {
      clearTimeout(item.timer);
      item.reject(new ApiError(message, { code: 'OFFLINE' }));
      this.pending.delete(echo);
    }
  }

  handleResponse(message) {
    if (!message || message.echo === undefined || message.echo === null) return false;
    const echo = String(message.echo);
    const item = this.pending.get(echo);
    if (!item) return true;
    clearTimeout(item.timer);
    this.pending.delete(echo);
    const ok = message.status === 'ok' || message.retcode === 0;
    if (ok) {
      item.resolve(message.data === undefined ? {} : message.data);
    } else {
      const text = String(
        message.wording || message.message || `OneBot 调用失败（retcode ${message.retcode}）`
      );
      item.reject(
        new ApiError(text, {
          code: message.retcode,
          status: message.status,
          hint: ERROR_HINTS[message.retcode]
        })
      );
    }
    return true;
  }

  call(action, params = {}, timeout = 15000) {
    if (!this.transport) {
      return Promise.reject(
        new ApiError('LLBot / OneBot 11 尚未连接，暂时无法执行该操作', { code: 'OFFLINE' })
      );
    }
    this.seq = (this.seq + 1) % 1000000;
    const echo = `qqbot-${Date.now()}-${this.seq}`;
    const transport = this.transport;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(echo);
        reject(new ApiError(`OneBot 接口 ${action} 请求超时`, { code: 'TIMEOUT' }));
      }, timeout);
      if (typeof timer.unref === 'function') timer.unref();
      this.pending.set(echo, { resolve, reject, timer, action });
      try {
        const sent = transport.send({ action, params, echo });
        if (sent === false) throw new Error('连接不可写');
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(echo);
        reject(new ApiError(`发送 OneBot 请求失败：${err.message}`, { code: 'OFFLINE' }));
      }
    });
  }

  async getLoginInfo() {
    const data = await this.call('get_login_info', {}, 8000);
    const selfId = String(data.user_id ?? '');
    if (selfId) this.selfId = selfId;
    return { ...data, user_id: selfId, nickname: String(data.nickname ?? '') };
  }

  sendGroupMessage(groupId, segments, timeout = 30000) {
    return this.call(
      'send_group_msg',
      { group_id: toId(groupId), message: segments, auto_escape: false },
      timeout
    );
  }

  sendPrivateMessage(userId, segments, timeout = 30000) {
    return this.call(
      'send_private_msg',
      { user_id: toId(userId), message: segments, auto_escape: false },
      timeout
    );
  }

  /** 机器人在群内的状态（是否管理员） */
  async getBotState(groupId) {
    const selfId = this.selfId || String(this.config.get().bot.selfId || '');
    if (!selfId) return {};
    const data = await this.call('get_group_member_info', {
      group_id: toId(groupId),
      user_id: toId(selfId),
      no_cache: false
    });
    const role = String((data && data.role) || 'member').toLowerCase();
    return { member_role: role, is_admin: role === 'admin' || role === 'owner' };
  }

  kickMember(groupId, memberId) {
    return this.call('set_group_kick', {
      group_id: toId(groupId),
      user_id: toId(memberId),
      reject_add_request: false
    });
  }

  kickMemberAlt(groupId, memberId) {
    return this.kickMember(groupId, memberId);
  }

  muteMember(groupId, memberId, seconds) {
    return this.call('set_group_ban', {
      group_id: toId(groupId),
      user_id: toId(memberId),
      duration: Math.max(0, Math.round(Number(seconds) || 0))
    });
  }

  muteMemberUpdate(groupId, memberId, seconds) {
    return this.muteMember(groupId, memberId, seconds);
  }

  unmuteMember(groupId, memberId) {
    return this.call('set_group_ban', {
      group_id: toId(groupId),
      user_id: toId(memberId),
      duration: 0
    });
  }

  recallMessage(groupId, messageId) {
    return this.call('delete_msg', { message_id: toId(messageId) });
  }

  getGroupMemberInfo(groupId, userId, timeout = 15000) {
    return this.call(
      'get_group_member_info',
      {
        group_id: toId(groupId),
        user_id: toId(userId),
        no_cache: false
      },
      timeout
    );
  }

  getGroupInfo(groupId) {
    return this.call('get_group_info', { group_id: toId(groupId), no_cache: false });
  }

  getGroupList() {
    return this.call('get_group_list', {}, 10000);
  }

  getGroupMemberList(groupId) {
    return this.call('get_group_member_list', { group_id: toId(groupId) }, 10000);
  }

  setGroupAdmin(groupId, memberId, enable) {
    return this.call('set_group_admin', {
      group_id: toId(groupId),
      user_id: toId(memberId),
      enable: Boolean(enable)
    });
  }

  setGroupWholeBan(groupId, enable) {
    return this.call('set_group_whole_ban', {
      group_id: toId(groupId),
      enable: Boolean(enable)
    });
  }

  setGroupCard(groupId, memberId, card) {
    return this.call('set_group_card', {
      group_id: toId(groupId),
      user_id: toId(memberId),
      card: String(card || '')
    });
  }

  setGroupName(groupId, name) {
    return this.call('set_group_name', {
      group_id: toId(groupId),
      group_name: String(name || '')
    });
  }

  async sendGroupNotice(groupId, content) {
    const params = { group_id: toId(groupId), content: String(content || '') };
    try {
      return await this.call('send_group_notice', params);
    } catch (err) {
      if (err.code === 102 || err.code === 103 || /not found|unsupported|不支持/i.test(err.message || '')) {
        return this.call('_send_group_notice', params);
      }
      throw err;
    }
  }

  setGroupSpecialTitle(groupId, memberId, title) {
    return this.call('set_group_special_title', {
      group_id: toId(groupId),
      user_id: toId(memberId),
      special_title: String(title || '')
    });
  }

  leaveGroup(groupId) {
    return this.call('set_group_leave', { group_id: toId(groupId), is_dismiss: false });
  }
}

module.exports = { Api, ApiError, ERROR_HINTS, toId };
