'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MAX_BACKUPS = 5;

const DEFAULTS = {
  version: 4,
  bot: {
    nickname: '',
    selfId: ''
  },
  // LLBot / OneBot 11 连接配置
  onebot: {
    mode: 'reverse', // reverse：本程序监听等待 LLBot 接入；forward：本程序连接 LLBot 的 WS
    host: '127.0.0.1',
    port: 38412,
    path: '/onebot/v11/ws',
    token: '',
    url: 'ws://127.0.0.1:3001'
  },
  command: {
    prefix: '#',
    requirePrefixInGroup: false,
    allowPrefixlessInC2C: true,
    maxReplyChars: 1500,
    disabled: []
  },
  defaults: {
    groupEnabled: true,
    allowActiveMessage: true
  },
  log: { level: 'info', keepDays: 14 },
  app: { autoLaunch: false },
  master: { openid: '', boundAt: '', bindCode: '', bindCodeExpireAt: '' },
  mail: {
    enabled: false,
    user: '',
    domain: '163.com',
    authCode: '',
    authCodeEncrypted: false,
    to: '',
    toDomain: '163.com',

    failAfter: 3,
    smtpHost: '',
    smtpPort: 0,
    smtpSecure: null
  },
  groupAdmin: {
    defaultMuteMinutes: 10,
    maxMuteMinutes: 43200,
    maxTargetsPerCommand: 5,
    requireConfirm: false,
    requireAuthorization: false
  },
  web: {
    host: '0.0.0.0',
    port: 38411,
    passwordHash: '',
    sessionHours: 24,
    ipWhitelist: [],
    loginFailLimit: 5,
    loginLockMinutes: 10
  },
  stats: { totalCommands: 0, daily: {} }
};

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function deepMerge(base, patch) {
  if (!isPlainObject(base) || !isPlainObject(patch)) {
    return patch === undefined ? base : patch;
  }
  const out = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    out[key] = deepMerge(base[key], value);
  }
  return out;
}

function writeJsonAtomic(file, data) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

function normalizeMailFailAfter(value) {
  const count = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
  return Number.isInteger(count) && count >= 1 && count <= 20 ? count : 3;
}

function isLoopbackHost(host) {
  const value = String(host || '').trim().toLowerCase();
  return value === '127.0.0.1' || value === 'localhost' || value === '::1' || value === '[::1]';
}

class ConfigStore {
  /**
   * @param {{file:string, backupsDir:string, logger:any, safeStorage?:any}} options
   */
  constructor({ file, backupsDir, logger, safeStorage = null }) {
    this.file = file;
    this.backupsDir = backupsDir;
    this.logger = logger;
    this.safeStorage = safeStorage;
    this.data = clone(DEFAULTS);
    this.degraded = false;
  }

  load() {
    try {
      if (!fs.existsSync(this.file)) {
        this.save({ backup: false });
        return this.data;
      }
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const fromVersion = Number(parsed.version) || 1;
      this.data = deepMerge(clone(DEFAULTS), parsed);
      this.degraded = false;

      if (fromVersion < 4) {
        // 4：新版 OneBot 11 配置；保留已有 Web 端口以外的默认值
        if (!parsed.onebot) this.data.onebot = clone(DEFAULTS.onebot);
        if (!parsed.web || parsed.web.port === undefined) {
          this.data.web.port = DEFAULTS.web.port;
        }
        if (!parsed.web || Number(parsed.web.port) === 38410) {
          this.data.web.port = DEFAULTS.web.port;
        }
        this.data.version = 4;
        this.save({ backup: false });
      }
    } catch (err) {
      this.logger.error('读取 config.json 失败，已回退默认配置，请重新检查', err);
      this.degraded = true;
      this.data = clone(DEFAULTS);
      try {
        fs.renameSync(this.file, `${this.file}.broken`);
      } catch {
        /* ignore */
      }
    }
    return this.data;
  }

  get() {
    return this.data;
  }

  isConfigured() {
    return this.validate().ok;
  }

  getMailAuthCode() {
    const value = (this.data.mail && this.data.mail.authCode) || '';
    if (!value) return '';
    if (!String(value).startsWith('enc:v1:')) return value;
    if (!this.safeStorage) return '';
    try {
      return this.safeStorage.decryptString(Buffer.from(String(value).slice(7), 'base64'));
    } catch (err) {
      this.logger.error('邮箱授权码解密失败，请重新填写', err);
      return '';
    }
  }

  setMailAuthCode(plain) {
    const value = String(plain || '');
    if (!value) {
      this.data.mail.authCode = '';
      this.data.mail.authCodeEncrypted = false;
      return;
    }
    if (this.safeStorage && this.safeStorage.isEncryptionAvailable()) {
      const encrypted = this.safeStorage.encryptString(value).toString('base64');
      this.data.mail.authCode = `enc:v1:${encrypted}`;
      this.data.mail.authCodeEncrypted = true;
    } else {
      this.data.mail.authCode = value;
      this.data.mail.authCodeEncrypted = false;
    }
  }

  update(patch) {
    const next = deepMerge(this.data, patch || {});
    if (patch && patch.mail && Object.prototype.hasOwnProperty.call(patch.mail, 'authCode')) {
      const authCode = String(patch.mail.authCode || '');
      const saved = clone(this.data.mail || {});
      this.setMailAuthCode(authCode);
      next.mail.authCode = this.data.mail.authCode;
      next.mail.authCodeEncrypted = this.data.mail.authCodeEncrypted;
      void saved;
    }
    this.data = next;
    this.save();
    return this.data;
  }

  save({ backup = true } = {}) {
    if (backup && fs.existsSync(this.file)) this._backup();
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    writeJsonAtomic(this.file, this.data);
  }

  _backup() {
    try {
      fs.mkdirSync(this.backupsDir, { recursive: true });
      const d = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      const name =
        `config-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-` +
        `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.json`;
      fs.copyFileSync(this.file, path.join(this.backupsDir, name));
      const files = fs
        .readdirSync(this.backupsDir)
        .filter((f) => /^config-\d{8}-\d{6}\.json$/.test(f))
        .sort();
      while (files.length > MAX_BACKUPS) {
        fs.unlinkSync(path.join(this.backupsDir, files.shift()));
      }
    } catch (err) {
      this.logger.warn('备份配置文件失败', err);
    }
  }

  validate() {
    const ob = this.data.onebot || {};
    if (ob.mode === 'forward') {
      if (!/^wss?:\/\/\S+$/i.test(String(ob.url || '').trim())) {
        return { ok: false, message: '请填写正确的 LLBot 正向 WebSocket 地址（ws:// 或 wss://）' };
      }
      return { ok: true, message: '' };
    }
    const port = Number(ob.port);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      return { ok: false, message: 'OneBot 监听端口需在 1024–65535 之间' };
    }
    if (!isLoopbackHost(ob.host) && !String(ob.token || '').trim()) {
      return { ok: false, message: '监听非本机地址时必须设置 OneBot Token' };
    }
    return { ok: true, message: '' };
  }

  /** 供 UI 读取，去除密码等敏感字段 */
  redacted() {
    const copy = clone(this.data);
    if (copy.web) {
      copy.web.passwordSet = Boolean(copy.web.passwordHash);
      delete copy.web.passwordHash;
    }
    if (copy.mail) {
      copy.mail.authCodeSet = Boolean(copy.mail.authCode);
      delete copy.mail.authCode;
      copy.mail.failAfter = normalizeMailFailAfter(copy.mail.failAfter);
    }
    return copy;
  }
}

module.exports = {
  ConfigStore,
  DEFAULTS,
  deepMerge,
  normalizeMailFailAfter,
  isLoopbackHost
};
