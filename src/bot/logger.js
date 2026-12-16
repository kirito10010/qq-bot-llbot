'use strict';

const fs = require('node:fs');
const path = require('node:path');

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };
const MAX_DAILY_BYTES = 2 * 1024 * 1024;

function readLogTail(file, maxBytes) {
  const fd = fs.openSync(file, 'r');
  try {
    const { size } = fs.fstatSync(fd);
    const start = Math.max(0, size - maxBytes);
    const offset = start > 0 ? start - 1 : 0;
    const buffer = Buffer.alloc(size - offset);
    const read = fs.readSync(fd, buffer, 0, buffer.length, offset);
    if (!read) return Buffer.alloc(0);
    const bytes = buffer.subarray(0, read);
    const last = bytes.lastIndexOf(10);
    const first = start > 0 ? bytes.indexOf(10) + 1 : 0;
    if (last < first || (start > 0 && first === 0)) return Buffer.alloc(0);
    return bytes.subarray(first, last + 1);
  } finally {
    fs.closeSync(fd);
  }
}

function appendLog(file, line, maxBytes) {
  let entry = Buffer.from(`${line}\n`);
  if (entry.length > maxBytes / 2) {
    const head = line.slice(0, 1024).replace(/[\uD800-\uDBFF]$/, '');
    entry = Buffer.from(`${head} … [单条日志过长，已省略余下内容]\n`);
  }
  let currentSize = 0;
  try {
    currentSize = fs.statSync(file).size;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (currentSize + entry.length > maxBytes) {
    const tail = readLogTail(file, Math.min(maxBytes / 2, maxBytes - entry.length));
    fs.writeFileSync(file, Buffer.concat([tail, entry]));
  } else {
    fs.appendFileSync(file, entry);
  }
}

function pad(n, size = 2) {
  return String(n).padStart(size, '0');
}

function stamp(date = new Date()) {
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.` +
    `${pad(date.getMilliseconds(), 3)}`
  );
}

function dayKey(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

class Logger {
  /**
   * @param {{dir:string, level?:string, keepDays?:number, bufferSize?:number, echo?:boolean}} options
   */
  constructor({ dir, level = 'info', keepDays = 14, bufferSize = 200, echo = true }) {
    this.dir = dir;
    this.level = level;
    this.keepDays = keepDays;
    this.bufferSize = bufferSize;
    this.echo = echo;
    this.buffer = [];
    fs.mkdirSync(dir, { recursive: true });
  }

  setLevel(level) {
    if (LEVELS[level] !== undefined) this.level = level;
  }

  fileFor(date = new Date()) {
    return path.join(this.dir, `bot-${dayKey(date)}.log`);
  }

  _emit(level, message, meta) {
    if ((LEVELS[level] || 0) < (LEVELS[this.level] ?? LEVELS.info)) return;

    let text = typeof message === 'string' ? message : String(message);
    if (meta instanceof Error) {
      text += ` | ${meta.stack || meta.message}`;
    } else if (meta !== undefined && meta !== null) {
      try {
        text += ` | ${typeof meta === 'string' ? meta : JSON.stringify(meta)}`;
      } catch {
        text += ' | [unserializable meta]';
      }
    }

    const line = `[${stamp()}] [${level.toUpperCase()}] ${text}`;

    this.buffer.push(line);
    if (this.buffer.length > this.bufferSize) {
      this.buffer.splice(0, this.buffer.length - this.bufferSize);
    }

    if (this.echo) {
      const fn = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
      fn(line);
    }

    try {
      appendLog(this.fileFor(), line, MAX_DAILY_BYTES);
    } catch (err) {
      if (this.echo) console.error(`[logger] 写入日志失败: ${err.message}`);
    }
  }

  debug(message, meta) { this._emit('debug', message, meta); }
  info(message, meta) { this._emit('info', message, meta); }
  warn(message, meta) { this._emit('warn', message, meta); }
  error(message, meta) { this._emit('error', message, meta); }

  /** 最近 n 行（供控制台展示） */
  tail(n = 200) {
    return this.buffer.slice(-n);
  }

  /** 清理超过 keepDays 的日志 */
  cleanup() {
    if (!this.keepDays || this.keepDays <= 0) return;
    const date = new Date();
    date.setDate(date.getDate() - this.keepDays);
    const cutoff = dayKey(date);
    let files = [];
    try {
      files = fs.readdirSync(this.dir);
    } catch {
      return;
    }
    for (const name of files) {
      const match = /^bot-(\d{4}-\d{2}-\d{2})\.log$/.exec(name);
      if (!match) continue;
      const date = new Date(`${match[1]}T00:00:00`);
      if (dayKey(date) === match[1] && match[1] < cutoff) {
        try {
          fs.unlinkSync(path.join(this.dir, name));
        } catch {
          /* ignore */
        }
      }
    }
  }
}

module.exports = { Logger, LEVELS, appendLog, readLogTail };
