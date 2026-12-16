'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { appendLog, readLogTail } = require('./logger');

const KEEP_DAYS = 30;
const MAX_DAILY_BYTES = 256 * 1024;
const RETRY_LOG_GAP_MS = 10 * 60 * 1000;
const FILE_PREFIX = 'connection';

function pad(value) {
  return String(value).padStart(2, '0');
}

function dateKey(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function stamp(date = new Date()) {
  return `${dateKey(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * 专用掉线日志：logs/connection-YYYY-MM-DD.log
 * 只记录时间、原因、次数、时长，不记录群号/消息内容/凭据。
 */
class ConnectionLog {
  /**
   * @param {{dir:string, logger:any}} options
   */
  constructor({ dir, logger, now = Date.now }) {
    this.dir = dir;
    this.logger = logger;
    this.now = now;
    this.resetRetry();
  }

  fileFor(key = dateKey(new Date(this.now()))) {
    return path.join(this.dir, `${FILE_PREFIX}-${key}.log`);
  }

  _write(kind, message) {
    const line = `[${stamp(new Date(this.now()))}] ${kind.padEnd(5)} ${String(message).replace(/[\r\n]+/g, ' ')}`;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      appendLog(this.fileFor(), line, MAX_DAILY_BYTES);
    } catch (err) {
      this.logger.warn(`写入掉线日志失败: ${err.message}`);
    }
    return line;
  }

  /** 掉线 */
  drop({ reason, uptimeMs = 0 } = {}) {
    this.resetRetry();
    const parts = [`掉线 ｜ 原因：${reason || '未知'}`];
    if (uptimeMs) parts.push(`掉线前已在线 ${durationText(uptimeMs)}`);
    return this._write('DROP', parts.join(' ｜ '));
  }

  resetRetry() {
    this.lastRetryAt = null;
    this.skippedRetries = 0;
  }

  /** 首次记录，持续失败时只定期写摘要 */
  retry({ attempt = 1, delay = 0, reason = '' } = {}) {
    const now = this.now();
    if (this.lastRetryAt !== null && now - this.lastRetryAt >= 0 && now - this.lastRetryAt < RETRY_LOG_GAP_MS) {
      this.skippedRetries += 1;
      return;
    }
    const summary = this.skippedRetries ? ` ｜ 期间省略 ${this.skippedRetries} 条重复记录` : '';
    this.lastRetryAt = now;
    this.skippedRetries = 0;
    return this._write('RETRY', `第 ${attempt} 次重连，${delay}ms 后${reason ? ` ｜ 最近原因：${reason}` : ''}${summary}`);
  }

  /** 重连成功 */
  ok({ outageMs = 0, attempts = 0 } = {}) {
    return this._write(
      'OK',
      `重连成功 ｜ 中断 ${durationText(outageMs)} ｜ 第 ${attempts || 1} 次`
    );
  }

  /** 连续失败 */
  fail({ attempts = 0, reason = '' } = {}) {
    return this._write(
      'FAIL',
      `连续 ${attempts} 次重连仍未成功 ｜ 最近原因：${reason || '未知'}`
    );
  }

  /** 手动操作 */
  manual({ action = '' } = {}) {
    return this._write('MANUAL', `后台手动操作：${action || '未知操作'}`);
  }

  /** 读最近一次日志（当天没有就回退前一天） */
  tail(lines = 100) {
    const limit = Math.max(1, Number(lines) || 100);
    const today = new Date(this.now());
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    const candidates = [today, yesterday];
    for (const date of candidates) {
      const file = this.fileFor(dateKey(date));
      try {
        const text = readLogTail(file, MAX_DAILY_BYTES).toString('utf8');
        const all = text.split(/\r?\n/).filter(Boolean);
        if (all.length) return all.slice(-limit);
      } catch {
        /* 试下一个 */
      }
    }
    return [];
  }

  /** 清理超过保留期的日志 */
  cleanup() {
    try {
      const files = fs.readdirSync(this.dir).filter((name) => /^connection-\d{4}-\d{2}-\d{2}\.log$/.test(name));
      if (!files.length) return;
      const cutoff = new Date(this.now());
      cutoff.setDate(cutoff.getDate() - KEEP_DAYS);
      const limit = dateKey(cutoff);
      for (const name of files) {
        const key = name.slice(FILE_PREFIX.length + 1, -4);
        if (key >= limit || dateKey(new Date(`${key}T00:00:00`)) !== key) continue;
        try {
          fs.unlinkSync(path.join(this.dir, name));
        } catch (err) {
          if (err.code !== 'ENOENT') this.logger.debug('清理单个掉线日志失败');
        }
      }
    } catch (err) {
      if (err && err.code !== 'ENOENT') this.logger.warn(`清理掉线日志失败: ${err.message}`);
    }
  }
}

function durationText(ms) {
  const seconds = Math.max(0, Math.round(Number(ms) / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes < 60) return rest ? `${minutes} 分 ${rest} 秒` : `${minutes} 分`;
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  if (hours < 24) return restMinutes ? `${hours} 小时 ${restMinutes} 分` : `${hours} 小时`;
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours ? `${days} 天 ${restHours} 小时` : `${days} 天`;
}

module.exports = { ConnectionLog, dateKey, stamp, durationText, KEEP_DAYS };
