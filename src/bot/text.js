'use strict';

/**
 * 去掉消息里的 @ 标记（群聊里可能是 <@openid> / <@!openid> 形式）
 * @param {string} content
 */
function stripMentions(content) {
  return String(content || '')
    .replace(/<@!?[^>]+>/g, ' ')
    .replace(/\[CQ:at,[^\]]*\]/g, ' ')
    .replace(/\u0000/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 截断长文本
 * @param {string} text
 * @param {number} max
 */
function clamp(text, max = 1500) {
  const value = String(text == null ? '' : text);
  if (!Number.isFinite(max) || max <= 0 || value.length <= max) return value;
  return `${value.slice(0, Math.max(0, max - 14))}…（内容过长已截断）`;
}

/**
 * 统一空白并去除首尾空格
 * @param {string} text
 */
function normalize(text) {
  return String(text || '').replace(/\u3000/g, ' ').replace(/[ \t]+/g, ' ').trim();
}

/**
 * 以空格切分参数，保留指令名大小写
 * @param {string} text
 */
function tokenize(text) {
  return normalize(text).split(' ').filter(Boolean);
}

/**
 * 字符显示宽度（中文/全角按 2 计）
 * @param {string} text
 */
function displayWidth(text) {
  let width = 0;
  for (const ch of String(text)) {
    width += /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/.test(ch) ? 2 : 1;
  }
  return width;
}

/**
 * 右侧补空格，按显示宽度对齐
 * @param {string} text
 * @param {number} width
 */
function padRight(text, width) {
  const value = String(text);
  const diff = width - displayWidth(value);
  return diff > 0 ? value + ' '.repeat(diff) : value;
}

module.exports = { stripMentions, clamp, normalize, tokenize, displayWidth, padRight };
