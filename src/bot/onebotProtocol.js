'use strict';

/**
 * OneBot 11 事件 → 内部兼容事件结构的转换。
 * 内部部分模块沿用 openid 命名，这里用 QQ 号 / 群号字符串填充，
 * 这样群管、问答、统计等功能不需要知道底层协议差异。
 */

function decodeCQ(text) {
  return String(text || '')
    .replace(/&#91;/g, '[')
    .replace(/&#93;/g, ']')
    .replace(/&#44;/g, ',')
    .replace(/&amp;/g, '&');
}

function parseCQString(input) {
  const str = String(input || '');
  const segments = [];
  const re = /\[CQ:([A-Za-z_]+)((?:,[^\]]*)?)\]/g;
  let last = 0;
  let match;
  while ((match = re.exec(str))) {
    if (match.index > last) {
      segments.push({ type: 'text', data: { text: decodeCQ(str.slice(last, match.index)) } });
    }
    const data = {};
    for (const part of String(match[2] || '').split(',')) {
      if (!part) continue;
      const index = part.indexOf('=');
      if (index >= 0) data[part.slice(0, index)] = decodeCQ(part.slice(index + 1));
      else data[part] = true;
    }
    segments.push({ type: match[1], data });
    last = re.lastIndex;
  }
  if (last < str.length) segments.push({ type: 'text', data: { text: decodeCQ(str.slice(last)) } });
  if (!segments.length) segments.push({ type: 'text', data: { text: '' } });
  return segments;
}

function parseSegments(message) {
  if (Array.isArray(message)) {
    return message.map((segment) => ({
      type: segment && segment.type,
      data: (segment && segment.data) || {}
    }));
  }
  if (typeof message === 'string') return parseCQString(message);
  return [];
}

function toIsoTime(event) {
  const seconds = Number(event && event.time);
  if (Number.isFinite(seconds) && seconds > 0) return new Date(seconds * 1000).toISOString();
  return new Date().toISOString();
}

function normalizeRole(role) {
  const value = String(role || '').toLowerCase();
  if (value === 'owner') return 'owner';
  if (value === 'admin') return 'admin';
  return 'member';
}

function extractContent(segments, selfId, botNickname) {
  let content = '';
  const mentions = [];
  const attachments = [];
  for (const segment of segments || []) {
    if (!segment || !segment.type) continue;
    const data = segment.data || {};
    if (segment.type === 'text') {
      content += String(data.text || '');
    } else if (segment.type === 'at') {
      const qq = String(data.qq || '').trim();
      if (!qq) continue;
      const isYou = qq === String(selfId || '');
      const name = String(data.name || '') || (isYou ? String(botNickname || '') : '');
      content += `<@!${qq}>`;
      mentions.push({
        member_openid: qq,
        nickname: name,
        is_you: isYou
      });
    } else if (segment.type === 'image') {
      const file = String(data.file || '');
      const url = String(data.url || (/^https?:\/\//i.test(file) ? file : ''));
      attachments.push({
        url,
        file,
        content_type: 'image/*'
      });
    }
  }
  return { content, mentions, attachments };
}

/**
 * 把 OneBot 11 message 事件转换为内部事件。
 * @param {any} event
 * @param {{selfId?:string, botNickname?:string}} [context]
 */
function buildCompatEvent(event, { selfId = '', botNickname = '' } = {}) {
  if (!event || event.post_type !== 'message') return null;
  const messageId =
    event.message_id !== undefined && event.message_id !== null
      ? String(event.message_id)
      : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const timestamp = toIsoTime(event);
  const sender = event.sender || {};
  const segments = parseSegments(event.message !== undefined ? event.message : event.raw_message);

  if (event.message_type === 'group') {
    const { content, mentions, attachments } = extractContent(segments, selfId, botNickname);
    return {
      eventType: 'GROUP_MESSAGE_CREATE',
      data: {
        id: messageId,
        group_openid: String(event.group_id ?? ''),
        content,
        mentions,
        attachments,
        author: {
          member_openid: String(event.user_id ?? sender.user_id ?? ''),
          nickname: String(sender.card || sender.nickname || event.user_id || '成员'),
          member_role: normalizeRole(sender.role),
          bot: false
        },
        timestamp,
        raw: event
      }
    };
  }

  if (event.message_type === 'private') {
    const { content, attachments } = extractContent(segments, selfId, botNickname);
    return {
      eventType: 'C2C_MESSAGE_CREATE',
      data: {
        id: messageId,
        content,
        attachments,
        author: {
          user_openid: String(event.user_id ?? sender.user_id ?? ''),
          nickname: String(sender.nickname || event.user_id || '成员'),
          bot: false
        },
        timestamp,
        raw: event
      }
    };
  }

  return null;
}

/** OneBot notice 事件 → 内部事件（仅处理机器人自身相关事件） */
function buildNoticeEvent(event, { selfId = '' } = {}) {
  if (!event || event.post_type !== 'notice') return null;
  const groupOpenid = String(event.group_id ?? '');
  if (!groupOpenid) return null;

  if (event.notice_type === 'group_increase' && String(event.user_id ?? '') === String(selfId || '')) {
    return {
      eventType: 'GROUP_ADD_ROBOT',
      data: {
        id: `add-${groupOpenid}-${event.time || Date.now()}`,
        group_openid: groupOpenid,
        op_member_openid: String(event.operator_id ?? ''),
        timestamp: toIsoTime(event),
        raw: event
      }
    };
  }

  if (event.notice_type === 'group_decrease' && String(event.user_id ?? '') === String(selfId || '')) {
    return {
      eventType: 'GROUP_DEL_ROBOT',
      data: {
        id: `del-${groupOpenid}-${event.time || Date.now()}`,
        group_openid: groupOpenid,
        timestamp: toIsoTime(event),
        raw: event
      }
    };
  }

  if (event.notice_type === 'group_admin' && String(event.user_id ?? '') === String(selfId || '')) {
    return {
      eventType: 'GROUP_BOT_PERMISSION_CHANGE',
      data: { group_openid: groupOpenid, raw: event }
    };
  }

  return null;
}

module.exports = {
  parseCQString,
  parseSegments,
  buildCompatEvent,
  buildNoticeEvent,
  normalizeRole
};
