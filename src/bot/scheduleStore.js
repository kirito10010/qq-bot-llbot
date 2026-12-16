'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { isSafeImageName } = require('./imageUpload');

const MAX_BACKUPS = 5;
const MAX_CONTENT = 1500;

function nowIso() {
  return new Date().toISOString();
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function daysInMonth(year, month) {
  return new Date(year, month + 1, 0).getDate();
}

function parseTime(time) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(time || ''));
  if (!match) return null;
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

function sameImage(a, b) {
  if (!a && !b) return true;
  if (!a || !b || a.type !== b.type) return false;
  if (a.type === 'url') return a.url === b.url;
  if (a.type === 'file') return a.path === b.path;
  return false;
}

function sameTask(a, b) {
  return a.name === b.name &&
    a.period === b.period &&
    a.time === b.time &&
    (a.weekday ?? null) === (b.weekday ?? null) &&
    (a.day ?? null) === (b.day ?? null) &&
    a.content === b.content &&
    sameImage(a.image, b.image) &&
    (a.enabled !== false) === (b.enabled !== false);
}

/** 计算下一次执行时间（本地时区），返回毫秒时间戳 */
function computeNextRun(task, from = Date.now()) {
  const time = parseTime(task.time);
  if (!time) return 0;
  const base = new Date(from);

  const at = (date) => {
    const d = new Date(date.getFullYear(), date.getMonth(), date.getDate(), time.hour, time.minute, 0, 0);
    return d.getTime();
  };

  if (task.period === 'daily') {
    let candidate = at(base);
    if (candidate <= from) {
      candidate = at(new Date(base.getFullYear(), base.getMonth(), base.getDate() + 1));
    }
    return candidate;
  }

  if (task.period === 'weekly') {
    const target = Math.min(7, Math.max(1, Number(task.weekday) || 1));
    const current = ((base.getDay() + 6) % 7) + 1;
    let diff = (target - current + 7) % 7;
    let candidate = at(new Date(base.getFullYear(), base.getMonth(), base.getDate() + diff));
    if (candidate <= from) {
      diff += 7;
      candidate = at(new Date(base.getFullYear(), base.getMonth(), base.getDate() + diff));
    }
    return candidate;
  }

  const day = Math.min(31, Math.max(1, Number(task.day) || 1));
  let year = base.getFullYear();
  let month = base.getMonth();
  let candidate = at(new Date(year, month, Math.min(day, daysInMonth(year, month))));
  if (candidate <= from) {
    month += 1;
    if (month > 11) {
      month = 0;
      year += 1;
    }
    candidate = at(new Date(year, month, Math.min(day, daysInMonth(year, month))));
  }
  return candidate;
}

class ScheduleStore {
  constructor({ file, backupsDir, imagesDir, logger }) {
    this.file = file;
    this.backupsDir = backupsDir;
    this.imagesDir = imagesDir;
    this.logger = logger;
    this.data = { version: 1, tasks: [] };
    this.load();
  }

  load() {
    try {
      if (!fs.existsSync(this.file)) {
        this.save();
        return;
      }
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.data = { version: 1, tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [] };
      let changed = false;
      for (const task of this.data.tasks) {
        if (!task.nextRunAt) {
          task.nextRunAt = new Date(computeNextRun(task)).toISOString();
          changed = true;
        }
      }
      if (changed) this.save();
    } catch (err) {
      this.logger.error('读取 schedules.json 失败，已重建', err);
      try {
        fs.renameSync(this.file, `${this.file}.broken`);
      } catch {
        /* ignore */
      }
      this.data = { version: 1, tasks: [] };
      this.save();
    }
  }

  list() {
    return this.data.tasks.map((task) => ({ ...task }));
  }

  listByGroup(groupOpenid) {
    return this.data.tasks.filter((task) => task.groupOpenid === groupOpenid).map((task) => ({ ...task }));
  }

  exportGroup(groupOpenid) {
    return this.listByGroup(groupOpenid);
  }

  /** 用导入数据覆盖某个群的定时任务 */
  replaceGroup(groupOpenid, tasks = []) {
    if (!groupOpenid) throw new Error('缺少群标识');
    this.data.tasks = this.data.tasks.filter((task) => task.groupOpenid !== groupOpenid);
    let imported = 0;
    let skipped = 0;
    for (const input of Array.isArray(tasks) ? tasks : []) {
      try {
        const clean = this._sanitize({ ...input, groupOpenid }, null, groupOpenid);
        const task = {
          id: `t_${crypto.randomBytes(6).toString('hex')}`,
          ...clean,
          enabled: input.enabled !== false,
          lastRunAt: '',
          lastError: '',
          createdAt: nowIso(),
          updatedAt: nowIso()
        };
        task.nextRunAt = new Date(computeNextRun(task)).toISOString();
        this.data.tasks.push(task);
        imported += 1;
      } catch {
        skipped += 1;
      }
    }
    this.save({ backup: true });
    return { imported, skipped };
  }

  get(id) {
    const task = this.data.tasks.find((item) => item.id === id);
    return task ? { ...task } : null;
  }

  /** 复制来源群选中的任务到目标群：同名且字段完全一致跳过，同名但不同整条覆盖。 */
  copyTasks({ fromGroup, toGroup, taskIds } = {}) {
    const sourceGroup = String(fromGroup || '').trim();
    const targetGroup = String(toGroup || '').trim();
    if (!sourceGroup || !targetGroup) throw new Error('缺少群标识');
    if (sourceGroup === targetGroup) throw new Error('来源群和目标群不能相同');
    const ids = [...new Set((Array.isArray(taskIds) ? taskIds : []).map((id) => String(id || '')).filter(Boolean))];
    if (!ids.length) throw new Error('请选择要复制的任务');
    const sourceTasks = ids
      .map((id) => this.data.tasks.find((task) => task.id === id && task.groupOpenid === sourceGroup))
      .filter(Boolean);
    if (!sourceTasks.length) throw new Error('来源群没有可复制的任务');

    let copied = 0;
    let overwritten = 0;
    let skipped = 0;
    let invalid = 0;
    let changed = false;
    for (const source of sourceTasks) {
      const targetIndex = this.data.tasks.findIndex((task) => task.groupOpenid === targetGroup && task.name === source.name);
      const target = targetIndex >= 0 ? this.data.tasks[targetIndex] : null;
      let clean;
      try {
        clean = this._sanitize({
          groupOpenid: targetGroup,
          name: source.name,
          period: source.period,
          time: source.time,
          weekday: source.weekday,
          day: source.day,
          content: source.content,
          image: source.image
        }, target ? target.id : null, targetGroup);
      } catch {
        invalid += 1;
        continue;
      }
      const enabled = source.enabled !== false;
      if (target && sameTask(target, { ...clean, enabled })) {
        skipped += 1;
        continue;
      }
      if (target) {
        const timingChanged =
          clean.period !== target.period ||
          clean.time !== target.time ||
          clean.weekday !== target.weekday ||
          clean.day !== target.day ||
          (enabled && target.enabled === false);
        const next = { ...target, ...clean, enabled, updatedAt: nowIso() };
        if (timingChanged) next.nextRunAt = new Date(computeNextRun(next)).toISOString();
        this.data.tasks[targetIndex] = next;
        overwritten += 1;
      } else {
        const task = {
          id: `t_${crypto.randomBytes(6).toString('hex')}`,
          ...clean,
          enabled,
          lastRunAt: '',
          lastError: '',
          createdAt: nowIso(),
          updatedAt: nowIso()
        };
        task.nextRunAt = new Date(computeNextRun(task)).toISOString();
        this.data.tasks.push(task);
        copied += 1;
      }
      changed = true;
    }
    if (changed) this.save({ backup: true });
    return { copied, overwritten, skipped, invalid };
  }

  create(input) {
    const clean = this._sanitize(input, null, input.groupOpenid);
    const task = {
      id: `t_${crypto.randomBytes(6).toString('hex')}`,
      ...clean,
      enabled: input.enabled !== false,
      lastRunAt: '',
      lastError: '',
      createdAt: nowIso(),
      updatedAt: nowIso()
    };
    task.nextRunAt = new Date(computeNextRun(task)).toISOString();
    this.data.tasks.push(task);
    this.save({ backup: true });
    return this.get(task.id);
  }

  update(id, patch) {
    const index = this.data.tasks.findIndex((item) => item.id === id);
    if (index < 0) throw new Error('任务不存在');
    const current = this.data.tasks[index];
    const merged = {
      groupOpenid: current.groupOpenid,
      name: patch.name !== undefined ? patch.name : current.name,
      period: patch.period !== undefined ? patch.period : current.period,
      time: patch.time !== undefined ? patch.time : current.time,
      weekday: patch.weekday !== undefined ? patch.weekday : current.weekday,
      day: patch.day !== undefined ? patch.day : current.day,
      content: patch.content !== undefined ? patch.content : current.content,
      image: patch.image !== undefined ? patch.image : current.image,
      enabled: patch.enabled !== undefined ? patch.enabled : current.enabled
    };
    const clean = this._sanitize(merged, id, current.groupOpenid);
    const timingChanged =
      clean.period !== current.period ||
      clean.time !== current.time ||
      clean.weekday !== current.weekday ||
      clean.day !== current.day ||
      (clean.enabled && current.enabled === false);
    const next = { ...current, ...clean, updatedAt: nowIso() };
    if (timingChanged) next.nextRunAt = new Date(computeNextRun(next)).toISOString();
    this.data.tasks[index] = next;
    this.save({ backup: true });
    return this.get(id);
  }

  toggle(id, enabled) {
    return this.update(id, { enabled: Boolean(enabled) });
  }

  remove(id) {
    const index = this.data.tasks.findIndex((item) => item.id === id);
    if (index < 0) throw new Error('任务不存在');
    const [removed] = this.data.tasks.splice(index, 1);
    this.save({ backup: true });
    return removed;
  }

  recordRun(id, error) {
    const task = this.data.tasks.find((item) => item.id === id);
    if (!task) return;
    task.lastRunAt = nowIso();
    task.lastError = error ? String(error).slice(0, 300) : '';
    task.nextRunAt = new Date(computeNextRun(task, Date.now() + 60000)).toISOString();
    this.save({ backup: false });
  }

  reschedule(id, from = Date.now() + 60000) {
    const task = this.data.tasks.find((item) => item.id === id);
    if (!task) return;
    task.nextRunAt = new Date(computeNextRun(task, from)).toISOString();
    this.save({ backup: false });
  }

  _sanitize(input, excludeId, fixedGroupOpenid) {
    const groupOpenid = String(fixedGroupOpenid || input.groupOpenid || '').trim();
    if (!groupOpenid) throw new Error('缺少群标识');

    const name = String(input.name || '').trim();
    if (!name) throw new Error('任务名称不能为空');
    if (name.length > 40) throw new Error('任务名称不能超过 40 字');

    const period = ['daily', 'weekly', 'monthly'].includes(input.period) ? input.period : '';
    if (!period) throw new Error('周期要填：每天 / 每周 / 每月');

    if (!parseTime(input.time)) throw new Error('时间要写成 09:00 这种格式');

    let weekday = null;
    let day = null;
    if (period === 'weekly') {
      weekday = Number(input.weekday);
      if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) {
        throw new Error('每周任务需要填写星期：一到日');
      }
    }
    if (period === 'monthly') {
      day = Number(input.day);
      if (!Number.isInteger(day) || day < 1 || day > 31) {
        throw new Error('每月任务需要填写日期：1–31');
      }
    }

    const content = String(input.content || '').trim();
    if (content.length > MAX_CONTENT) throw new Error(`内容不能超过 ${MAX_CONTENT} 字`);
    const image = this._sanitizeImage(input.image);
    if (!content && !image) throw new Error('内容和图片至少填写一项');

    const duplicate = this.data.tasks.some(
      (task) => task.id !== excludeId && task.groupOpenid === groupOpenid && task.name === name
    );
    if (duplicate) throw new Error('本群已有同名任务');

    return {
      groupOpenid,
      name,
      period,
      time: String(input.time),
      weekday,
      day,
      content,
      image
    };
  }

  _sanitizeImage(image) {
    if (!image) return null;
    if (image.type === 'url') {
      const url = String(image.url || '').trim();
      if (!/^https?:\/\//i.test(url)) throw new Error('图片链接必须以 http:// 或 https:// 开头');
      return { type: 'url', url };
    }
    if (image.type === 'file') {
      const raw = String(image.path || '').trim().replace(/^qa\//, '');
      if (!isSafeImageName(raw)) throw new Error('图片路径不合法');
      const file = path.join(this.imagesDir, raw);
      if (!fs.existsSync(file)) throw new Error('图片文件不存在，请重新上传');
      return {
        type: 'file',
        path: `qa/${raw}`,
        mime: String(image.mime || 'image/png'),
        name: String(image.name || raw).slice(0, 80)
      };
    }
    throw new Error('图片来源类型不合法');
  }

  save({ backup = false } = {}) {
    if (backup && fs.existsSync(this.file)) this._backup();
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(this.data, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, this.file);
  }

  _backup() {
    try {
      fs.mkdirSync(this.backupsDir, { recursive: true });
      const target = path.join(this.backupsDir, `schedules-${stamp()}.json`);
      fs.copyFileSync(this.file, target);
      const files = fs
        .readdirSync(this.backupsDir)
        .filter((name) => /^schedules-\d{8}-\d{6}\.json$/.test(name))
        .sort();
      while (files.length > MAX_BACKUPS) fs.unlinkSync(path.join(this.backupsDir, files.shift()));
    } catch (err) {
      this.logger.warn('备份 schedules.json 失败', err);
    }
  }
}

module.exports = { ScheduleStore, computeNextRun, parseTime, daysInMonth };
