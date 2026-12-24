'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEBOUNCE_MS = 500;
/** 加密字段前缀：enc:v1 系统加密，enc:b64 系统加密不可用时的退化存储 */
const ENC_PREFIX = 'enc:v1:';
const B64_PREFIX = 'enc:b64:';

function nowIso() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const offset = -d.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const hours = pad(Math.floor(Math.abs(offset) / 60));
  const minutes = pad(Math.abs(offset) % 60);
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${hours}:${minutes}`
  );
}

function safeName(openid) {
  return String(openid).replace(/[^A-Za-z0-9_-]/g, '_');
}

class GroupStore {
  /**
   * @param {{dir:string, indexFile:string, logger:any, getDefaults:() => any, cipher?:{seal:(s:string)=>string, unseal:(s:string)=>string, available:()=>boolean}}} options
   */
  constructor({ dir, indexFile, logger, getDefaults, cipher = null }) {
    this.dir = dir;
    this.indexFile = indexFile;
    this.logger = logger;
    this.getDefaults = getDefaults;
    this.cipher = cipher;
    this.cache = new Map();
    this.timers = new Map();
    this.index = this._loadIndex();
    this.indexTimer = null;
    fs.mkdirSync(dir, { recursive: true });
  }

  /** 加密写入一个机密字段 */
  _seal(value) {
    if (!value) return '';
    const usable = Boolean(this.cipher && this.cipher.available && this.cipher.available());
    if (usable) {
      try {
        return `${ENC_PREFIX}${this.cipher.seal(String(value))}`;
      } catch (err) {
        this.logger.warn('群机密字段加密失败，改用可逆编码保存', err);
      }
    } else {
      this.logger.warn('系统加密不可用，群机密字段将以可逆编码保存在本机');
    }
    return `${B64_PREFIX}${Buffer.from(String(value), 'utf8').toString('base64')}`;
  }

  /** 读取一个机密字段 */
  _unseal(value) {
    if (!value) return '';
    const text = String(value);
    if (text.startsWith(B64_PREFIX)) {
      try {
        return Buffer.from(text.slice(B64_PREFIX.length), 'base64').toString('utf8');
      } catch {
        return '';
      }
    }
    if (!text.startsWith(ENC_PREFIX)) return text;
    if (!this.cipher || !this.cipher.unseal) return '';
    try {
      return this.cipher.unseal(text.slice(ENC_PREFIX.length));
    } catch (err) {
      this.logger.error('群机密字段解密失败，请重新填写', err);
      return '';
    }
  }

  _loadIndex() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.indexFile, 'utf8'));
      if (parsed && typeof parsed.groups === 'object' && parsed.groups) {
        return { version: 1, groups: parsed.groups };
      }
    } catch {
      /* 首次运行或文件损坏，重建 */
    }
    return { version: 1, groups: {} };
  }

  fileFor(openid) {
    return path.join(this.dir, `${safeName(openid)}.json`);
  }

  _buildDefault(openid) {
    const d = this.getDefaults();
    const ts = nowIso();
    return {
      version: 8,
      groupOpenid: openid,
      enabled: d.groupEnabled !== false,
      prefix: d.prefix || '#',
      // 群里固定免前缀：不再继承全局开关，避免新群开门就「发了没反应」
      requirePrefix: false,
      allowActiveMessage: d.allowActiveMessage !== false,
      disabledCommands: [],
      admins: [],
      alias: '',
      groupName: '',
      authorization: { enabled: true, expireAt: '' },
      features: {
        groupAdmin: true,
        qa: true,
        qaCooldown: 5,
        cron: true,
        ranking: true,
        replyMode: 'text',
        naruto: true,
        rank: false,
        risk: false
      },
      naruto: {
        username: '',
        passwordEnc: '',
        organizationId: 0,
        organizationName: '',
        weekDate: ''
      },
      blacklist: [],
      mutes: [],
      audit: [],
      removed: false,
      removedAt: '',
      stats: { messages: 0, commands: 0 },
      firstSeenAt: ts,
      lastActiveAt: ts
    };
  }

  ensure(openid) {
    const key = String(openid);
    if (this.cache.has(key)) {
      const cached = this.cache.get(key);
      if (!fs.existsSync(this.fileFor(key))) this._scheduleSave(key);
      return cached;
    }

    const file = this.fileFor(key);
    let config;
    if (fs.existsSync(file)) {
      try {
        config = JSON.parse(fs.readFileSync(file, 'utf8'));
        const fromVersion = Number(config.version) || 1;
        const defaults = this._buildDefault(key);
        config = { ...defaults, ...config };
        config.features = { ...defaults.features, ...(config.features || {}) };
        config.authorization = { ...defaults.authorization, ...(config.authorization || {}) };
        if (fromVersion < 2) {
          config.requirePrefix = false;
        }
        if (fromVersion < 3) {
          config.features.cron = true;
        }
        if (fromVersion < 4) {
          // 老群统一改为免前缀，避免「配置了前缀但用户不知道」导致静默不响应
          config.requirePrefix = false;
        }
        if (fromVersion < 5) {
          // 回复模式收敛为 文字 / 图片，原来的「图文」按图片模式处理
          const mode = config.features.replyMode;
          config.features.replyMode = mode === 'image' || mode === 'both' ? 'image' : 'text';
        }
        if (fromVersion < 6) {
          // 火影数据改为默认开启，并补齐账号配置段
          config.features.naruto = true;
        }
        config.naruto = { ...defaults.naruto, ...(config.naruto || {}) };
        if (fromVersion < 8) {
          // 8：移除本地「机器人管理」概念，改为 QQ 群主/管理员 + 群名称
          delete config.botAdmin;
          config.groupName = config.groupName || '';
          delete config.features.ai;
          delete config.features.persona;
        }
        config.version = 8;
      } catch (err) {
        this.logger.warn(`群配置损坏，已重建: ${key}`, err);
        config = this._buildDefault(key);
      }
    } else {
      config = this._buildDefault(key);
      this.logger.info(`发现新群，已创建配置: ${key}`);
    }

    this.cache.set(key, config);
    this._scheduleSave(key);
    this._indexEnsure(key, config.firstSeenAt);
    return config;
  }

  get(openid) {
    return this.cache.get(String(openid)) || null;
  }

  update(openid, patch) {
    const key = String(openid);
    const current = this.ensure(key);
    const next = { ...current, ...patch };
    if (patch && typeof patch.stats === 'object' && patch.stats) {
      next.stats = { ...current.stats, ...patch.stats };
    }
    this.cache.set(key, next);
    this._scheduleSave(key);
    return next;
  }

  touch(openid) {
    const key = String(openid);
    const config = this.ensure(key);
    config.stats.messages = (config.stats.messages || 0) + 1;
    config.lastActiveAt = nowIso();
    this._indexTouch(key);
    this._scheduleSave(key);
    return config;
  }

  markCommand(openid) {
    const config = this.ensure(openid);
    config.stats.commands = (config.stats.commands || 0) + 1;
    this._scheduleSave(String(openid));
  }

  markRemoved(openid) {
    return this.update(openid, { removed: true });
  }

  /** 火影账号（脱敏，不含密码） */
  narutoAccount(openid) {
    const config = this.ensure(openid);
    const naruto = config.naruto || {};
    return {
      username: naruto.username || '',
      passwordSet: Boolean(naruto.passwordEnc),
      organizationId: Number(naruto.organizationId) || 0,
      organizationName: naruto.organizationName || '',
      weekDate: naruto.weekDate || ''
    };
  }

  getNarutoPassword(openid) {
    const config = this.ensure(openid);
    return this._unseal((config.naruto || {}).passwordEnc);
  }

  /**
   * 取一个已配置的火影站点账号，用于发布平台更新检测。
   * 优先使用未移除、启用中的群配置，密码只在内存中返回。
   * @returns {{username:string, password:string, groupOpenid:string}|null}
   */
  getNarutoCredentials() {
    const groups = this.list().slice().sort((a, b) => {
      const ar = a.removed ? 1 : 0;
      const br = b.removed ? 1 : 0;
      if (ar !== br) return ar - br;
      const ae = a.enabled === false ? 1 : 0;
      const be = b.enabled === false ? 1 : 0;
      return ae - be;
    });
    for (const group of groups) {
      const naruto = group.naruto || {};
      if (!naruto.username || !naruto.passwordSet) continue;
      const password = this.getNarutoPassword(group.groupOpenid);
      if (password) {
        return {
          username: String(naruto.username).trim(),
          password,
          groupOpenid: group.groupOpenid
        };
      }
    }
    return null;
  }

  /**
   * 保存火影账号；password 传空则保留原密码
   * @param {string} openid
   * @param {{username?:string, password?:string, organizationId?:number, organizationName?:string}} patch
   */
  setNarutoAccount(openid, patch = {}) {
    const config = this.ensure(openid);
    const next = { ...(config.naruto || {}) };
    if (patch.username !== undefined) next.username = String(patch.username || '').trim();
    if (patch.password !== undefined && String(patch.password) !== '') {
      next.passwordEnc = this._seal(patch.password);
    }
    if (patch.organizationId !== undefined) next.organizationId = Number(patch.organizationId) || 0;
    if (patch.organizationName !== undefined) {
      next.organizationName = String(patch.organizationName || '').slice(0, 60);
    }
    return this.update(openid, { naruto: next });
  }


  remove(openid) {
    const key = String(openid);
    this.cache.delete(key);
    const timer = this.timers.get(key);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(key);
    }
    try {
      fs.unlinkSync(this.fileFor(key));
    } catch {
      /* ignore */
    }
    delete this.index.groups[key];
    this._scheduleIndexSave();
  }

  /** 确保索引里有这个群，不改变消息计数（建配置不算收到消息） */
  _indexEnsure(openid, firstSeenAt) {
    if (this.index.groups[openid]) return;
    this.index.groups[openid] = {
      firstSeenAt: firstSeenAt || nowIso(),
      lastActiveAt: firstSeenAt || nowIso(),
      messages: 0
    };
    this._scheduleIndexSave();
  }

  /** 真正收到一条群消息时调用 */
  _indexTouch(openid) {
    const entry = this.index.groups[openid] || { firstSeenAt: nowIso(), messages: 0 };
    entry.lastActiveAt = nowIso();
    entry.messages = (entry.messages || 0) + 1;
    this.index.groups[openid] = entry;
    this._scheduleIndexSave();
  }

  list() {
    return Object.entries(this.index.groups)
      .map(([openid, meta]) => {
        let config = this.cache.get(openid);
        if (!config) {
          try {
            config = JSON.parse(fs.readFileSync(this.fileFor(openid), 'utf8'));
          } catch {
            config = null;
          }
        }
        const naruto = (config && config.naruto) || {};
        return {
          groupOpenid: openid,
          alias: (config && config.alias) || '',
          groupName: (config && config.groupName) || '',
          enabled: config ? config.enabled !== false : true,
          removed: config ? Boolean(config.removed) : false,
          removedAt: (config && config.removedAt) || '',
          authorization: (config && config.authorization) || { enabled: true, expireAt: '' },
          features: (config && config.features) || null,
          // 火影账号只回脱敏信息，密码永不外泄
          naruto: {
            username: naruto.username || '',
            passwordSet: Boolean(naruto.passwordEnc),
            organizationId: Number(naruto.organizationId) || 0,
            organizationName: naruto.organizationName || '',
            weekDate: naruto.weekDate || ''
          },
          blacklistCount: config && Array.isArray(config.blacklist) ? config.blacklist.length : 0,
          messages: meta.messages || 0,
          firstSeenAt: meta.firstSeenAt || '',
          lastActiveAt: meta.lastActiveAt || ''
        };
      })
      .sort((a, b) => String(b.lastActiveAt).localeCompare(String(a.lastActiveAt)));
  }

  count() {
    return Object.keys(this.index.groups).length;
  }

  _scheduleSave(openid) {
    if (this.timers.has(openid)) return;
    const timer = setTimeout(() => {
      this.timers.delete(openid);
      this._writeGroup(openid);
    }, DEBOUNCE_MS);
    if (typeof timer.unref === 'function') timer.unref();
    this.timers.set(openid, timer);
  }

  _writeGroup(openid) {
    const config = this.cache.get(openid);
    if (!config) return;
    try {
      const file = this.fileFor(openid);
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
      fs.renameSync(tmp, file);
    } catch (err) {
      this.logger.error(`写入群配置失败: ${openid}`, err);
    }
  }

  _scheduleIndexSave() {
    if (this.indexTimer) return;
    const timer = setTimeout(() => {
      this.indexTimer = null;
      this._writeIndex();
    }, DEBOUNCE_MS);
    if (typeof timer.unref === 'function') timer.unref();
    this.indexTimer = timer;
  }

  _writeIndex() {
    try {
      const tmp = `${this.indexFile}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify(this.index, null, 2)}\n`, 'utf8');
      fs.renameSync(tmp, this.indexFile);
    } catch (err) {
      this.logger.error('写入群索引失败', err);
    }
  }

  flush() {
    for (const [openid, timer] of this.timers.entries()) {
      clearTimeout(timer);
      this.timers.delete(openid);
      this._writeGroup(openid);
    }
    if (this.indexTimer) {
      clearTimeout(this.indexTimer);
      this.indexTimer = null;
    }
    this._writeIndex();
  }
}

module.exports = { GroupStore };
