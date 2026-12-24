'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { normalize } = require('./qaService');
const { isSafeImageName } = require('./imageUpload');

const MAX_BACKUPS = 5;
const MAX_QUESTION = 100;
const MAX_REPLY = 1500;

const DEFAULTS = {
  version: 1,
  settings: { enabled: true, cooldownSeconds: 5 },
  entries: []
};

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function nowIso() {
  return new Date().toISOString();
}

function sameImage(a, b) {
  const left = a || null;
  const right = b || null;
  if (!left && !right) return true;
  if (!left || !right) return false;
  if (left.type !== right.type) return false;
  if (left.type === 'url') return String(left.url || '') === String(right.url || '');
  return String(left.path || '') === String(right.path || '');
}

function sameEntry(target, clean, enabled) {
  return (
    (target.matchType === 'fuzzy' ? 'fuzzy' : 'exact') === clean.matchType &&
    normalize(target.question) === normalize(clean.question) &&
    String(target.replyText || '') === String(clean.replyText || '') &&
    sameImage(target.image, clean.image) &&
    (target.enabled !== false) === Boolean(enabled)
  );
}

class QaStore {
  /**
   * @param {{file:string, backupsDir:string, imagesDir:string, logger:any}} options
   */
  constructor({ file, backupsDir, imagesDir, logger }) {
    this.file = file;
    this.backupsDir = backupsDir;
    this.imagesDir = imagesDir;
    this.logger = logger;
    this.data = clone(DEFAULTS);
    this.timer = null;
    this.revision = 0;
    this.load();
  }

  _markRevision() {
    this.revision += 1;
  }

  load() {
    try {
      if (!fs.existsSync(this.file)) {
        this.save({ backup: false });
        this._markRevision();
        return;
      }
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.data = {
        version: 1,
        settings: { ...DEFAULTS.settings, ...(parsed.settings || {}) },
        entries: Array.isArray(parsed.entries) ? parsed.entries : []
      };
      this._markRevision();
    } catch (err) {
      this.logger.error('读取 qa.json 失败，已重建空库', err);
      try {
        fs.renameSync(this.file, `${this.file}.broken`);
      } catch {
        /* ignore */
      }
      this.data = clone(DEFAULTS);
      this._markRevision();
      this.save({ backup: false });
    }
  }

  getSettings() {
    return { ...this.data.settings };
  }

  setSettings(patch) {
    const next = { ...this.data.settings };
    if (patch.enabled !== undefined) next.enabled = Boolean(patch.enabled);
    if (patch.cooldownSeconds !== undefined) {
      const seconds = Number(patch.cooldownSeconds);
      if (!Number.isFinite(seconds) || seconds < 0 || seconds > 3600) {
        throw new Error('冷却时间需在 0–3600 秒之间');
      }
      next.cooldownSeconds = Math.floor(seconds);
    }
    this.data.settings = next;
    this._markRevision();
    this.save({ backup: true });
    return this.getSettings();
  }

  list() {
    return this.data.entries.map((entry) => ({ ...entry, groups: [...(entry.groups || [])] }));
  }

  listByGroup(groupOpenid) {
    return this.data.entries
      .filter((entry) => entry.groupOpenid === groupOpenid)
      .map((entry) => ({ ...entry }));
  }

  exportGroup(groupOpenid) {
    return this.listByGroup(groupOpenid).map((entry) => ({ ...entry }));
  }

  /** 用导入数据覆盖某个群的问答，返回导入/跳过数量 */
  replaceGroup(groupOpenid, entries = []) {
    if (!groupOpenid) throw new Error('缺少群标识');
    this.data.entries = this.data.entries.filter((entry) => entry.groupOpenid !== groupOpenid);
    let imported = 0;
    let skipped = 0;
    for (const input of Array.isArray(entries) ? entries : []) {
      try {
        const clean = this._sanitize({ ...input, groupOpenid }, null, groupOpenid);
        this.data.entries.push({
          id: `q_${crypto.randomBytes(6).toString('hex')}`,
          ...clean,
          hits: 0,
          lastHitAt: '',
          lastError: '',
          createdAt: nowIso(),
          updatedAt: nowIso()
        });
        imported += 1;
      } catch {
        skipped += 1;
      }
    }
    this._markRevision();
    this.save({ backup: true });
    return { imported, skipped };
  }

  /** 把旧版「全局/多群」条目迁移为按群条目 */
  migrateLegacy(groups = []) {
    const known = groups.map((g) => (typeof g === 'string' ? g : g.groupOpenid)).filter(Boolean);
    const next = [];
    let changed = false;

    for (const entry of this.data.entries) {
      if (entry.groupOpenid) {
        next.push(entry);
        continue;
      }
      const targets = Array.isArray(entry.groups) && entry.groups.length ? entry.groups : known;
      if (!targets.length) {
        next.push({ ...entry, groupOpenid: '' });
        continue;
      }
      for (const groupOpenid of targets) {
        next.push({
          ...entry,
          id: `q_${crypto.randomBytes(6).toString('hex')}`,
          groupOpenid,
          groups: undefined
        });
      }
      changed = true;
    }

    if (changed) {
      this.data.entries = next;
      this._markRevision();
      this.save({ backup: true });
      this.logger.info(`问答数据已迁移为按群配置，共 ${next.length} 条`);
    }
    return changed;
  }

  get(id) {
    const entry = this.data.entries.find((item) => item.id === id);
    return entry ? { ...entry, groups: [...(entry.groups || [])] } : null;
  }

  create(input) {
    const clean = this._sanitize(input, null);
    const entry = {
      id: `q_${crypto.randomBytes(6).toString('hex')}`,
      ...clean,
      hits: 0,
      lastHitAt: '',
      lastError: '',
      createdAt: nowIso(),
      updatedAt: nowIso()
    };
    this.data.entries.push(entry);
    this._markRevision();
    this.save({ backup: true });
    return this.get(entry.id);
  }

  update(id, patch) {
    const index = this.data.entries.findIndex((item) => item.id === id);
    if (index < 0) throw new Error('问答不存在');
    const current = this.data.entries[index];
    const merged = {
      question: patch.question !== undefined ? patch.question : current.question,
      matchType: patch.matchType !== undefined ? patch.matchType : current.matchType,
      replyText: patch.replyText !== undefined ? patch.replyText : current.replyText,
      image: patch.image !== undefined ? patch.image : current.image,
      enabled: patch.enabled !== undefined ? patch.enabled : current.enabled
    };
    const clean = this._sanitize(merged, id, current.groupOpenid);
    this.data.entries[index] = { ...current, ...clean, updatedAt: nowIso() };
    this._markRevision();
    this.save({ backup: true });
    return this.get(id);
  }

  /** 把来源群选中的问答复制到目标群：问题+匹配方式相同则覆盖，完全一致则跳过 */
  copyEntries({ fromGroup, toGroup, entryIds } = {}) {
    const sourceGroup = String(fromGroup || '').trim();
    const targetGroup = String(toGroup || '').trim();
    if (!sourceGroup || !targetGroup) throw new Error('缺少群标识');
    if (sourceGroup === targetGroup) throw new Error('来源群和目标群不能相同');
    const ids = [...new Set((Array.isArray(entryIds) ? entryIds : []).map((id) => String(id || '')).filter(Boolean))];
    if (!ids.length) throw new Error('请选择要复制的问答');
    const sourceEntries = ids
      .map((id) => this.data.entries.find((entry) => entry.id === id && entry.groupOpenid === sourceGroup))
      .filter(Boolean);
    if (!sourceEntries.length) throw new Error('来源群没有可复制的问答');

    let copied = 0;
    let overwritten = 0;
    let skipped = 0;
    let invalid = 0;
    let changed = false;
    for (const source of sourceEntries) {
      const key = `${source.matchType === 'fuzzy' ? 'fuzzy' : 'exact'}|${normalize(source.question)}`;
      const targetIndex = this.data.entries.findIndex(
        (entry) =>
          entry.groupOpenid === targetGroup &&
          `${entry.matchType === 'fuzzy' ? 'fuzzy' : 'exact'}|${normalize(entry.question)}` === key
      );
      const target = targetIndex >= 0 ? this.data.entries[targetIndex] : null;
      let clean;
      try {
        clean = this._sanitize(
          {
            groupOpenid: targetGroup,
            question: source.question,
            matchType: source.matchType,
            replyText: source.replyText,
            image: source.image
          },
          target ? target.id : null,
          targetGroup
        );
      } catch {
        invalid += 1;
        continue;
      }
      const enabled = source.enabled !== false;
      if (target && sameEntry(target, clean, enabled)) {
        skipped += 1;
        continue;
      }
      if (target) {
        this.data.entries[targetIndex] = { ...target, ...clean, enabled, updatedAt: nowIso() };
        overwritten += 1;
      } else {
        const entry = {
          id: `q_${crypto.randomBytes(6).toString('hex')}`,
          ...clean,
          enabled,
          hits: 0,
          lastHitAt: '',
          lastError: '',
          createdAt: nowIso(),
          updatedAt: nowIso()
        };
        this.data.entries.push(entry);
        copied += 1;
      }
      changed = true;
    }
    if (changed) {
      this._markRevision();
      this.save({ backup: true });
    }
    return { copied, overwritten, skipped, invalid };
  }

  remove(id) {
    const index = this.data.entries.findIndex((item) => item.id === id);
    if (index < 0) throw new Error('问答不存在');
    const [removed] = this.data.entries.splice(index, 1);
    this._markRevision();
    this.save({ backup: true });
    return removed;
  }

  toggle(id, enabled) {
    return this.update(id, { enabled: Boolean(enabled) });
  }

  recordHit(id, error) {
    const entry = this.data.entries.find((item) => item.id === id);
    if (!entry) return;
    entry.hits = (Number(entry.hits) || 0) + 1;
    entry.lastHitAt = nowIso();
    entry.lastError = error ? String(error).slice(0, 300) : '';
    this._scheduleSave();
  }

  setLastError(id, message) {
    const entry = this.data.entries.find((item) => item.id === id);
    if (!entry) return;
    entry.lastError = String(message || '').slice(0, 300);
    this._scheduleSave();
  }

  _sanitize(input, excludeId, fixedGroupOpenid) {
    const groupOpenid = String(fixedGroupOpenid || input.groupOpenid || '').trim();
    if (!groupOpenid) throw new Error('缺少群标识，问答按群独立配置');

    const question = String(input.question == null ? '' : input.question).trim();
    if (!question) throw new Error('问题不能为空');
    if (question.length > MAX_QUESTION) throw new Error(`问题不能超过 ${MAX_QUESTION} 字`);

    const matchType = input.matchType === 'fuzzy' ? 'fuzzy' : 'exact';
    const replyText = String(input.replyText == null ? '' : input.replyText).trim();
    if (replyText.length > MAX_REPLY) throw new Error(`回复文字不能超过 ${MAX_REPLY} 字`);

    const image = this._sanitizeImage(input.image);
    if (!replyText && !image) throw new Error('回复文字和图片至少填写一项');

    const duplicate = this.data.entries.some(
      (entry) =>
        entry.id !== excludeId &&
        entry.groupOpenid === groupOpenid &&
        entry.matchType === matchType &&
        normalize(entry.question) === normalize(question)
    );
    if (duplicate) throw new Error('本群已存在相同问题和匹配方式的问答');

    return {
      groupOpenid,
      question,
      matchType,
      replyText,
      image,
      enabled: input.enabled !== false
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
      const target = path.join(this.backupsDir, `qa-${stamp()}.json`);
      fs.copyFileSync(this.file, target);
      const files = fs
        .readdirSync(this.backupsDir)
        .filter((name) => /^qa-\d{8}-\d{6}\.json$/.test(name))
        .sort();
      while (files.length > MAX_BACKUPS) {
        fs.unlinkSync(path.join(this.backupsDir, files.shift()));
      }
    } catch (err) {
      this.logger.warn('备份 qa.json 失败', err);
    }
  }

  _scheduleSave() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      try {
        this.save({ backup: false });
      } catch (err) {
        this.logger.warn('保存 qa.json 失败', err);
      }
    }, 2000);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  flush() {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = null;
    try {
      this.save({ backup: false });
    } catch (err) {
      this.logger.warn('保存 qa.json 失败', err);
    }
  }
}

module.exports = { QaStore, DEFAULTS, MAX_QUESTION, MAX_REPLY };
