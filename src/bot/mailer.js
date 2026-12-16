'use strict';

const { sendMail, resolveSmtpHost } = require('./smtp');
const { normalizeMailFailAfter } = require('./config');

const ERROR_HINTS = {
  535: '授权码不正确，或没有在邮箱设置里开启 POP3/SMTP 服务',
  534: '该邮箱要求使用独立授权码登录，不能用登录密码',
  550: '收件人地址被服务器拒绝',
  553: '发件人地址不合法',
  554: '邮件内容被判定为垃圾邮件',
  ENOTFOUND: '找不到邮件服务器，请检查邮箱后缀是否正确',
  ETIMEDOUT: '连接邮件服务器超时，请检查网络或防火墙',
  ECONNREFUSED: '邮件服务器拒绝连接，请检查 SMTP 端口',
  ECONNRESET: '与邮件服务器的连接被重置',
  EAUTH: '邮箱认证失败，请检查账号与授权码'
};

/** 邮箱前缀只允许常见字符 */
function sanitizeLocal(prefix) {
  return String(prefix || '')
    .trim()
    .replace(/^@+/, '')
    .replace(/[^A-Za-z0-9._%+-]/g, '');
}

/** 前缀 + 域名 → 完整地址；缺任意一半返回空串 */
function buildAddress(prefix, domain) {
  const local = sanitizeLocal(prefix);
  const host = String(domain || '')
    .trim()
    .toLowerCase()
    .replace(/^@+/, '');
  if (!local || !host) return '';
  return `${local}@${host}`;
}

class Mailer {
  /**
   * @param {{config:any, logger:any}} options
   */
  constructor({ config, logger }) {
    this.config = config;
    this.logger = logger;
  }

  get settings() {
    const mail = this.config.get().mail || {};

    return {
      enabled: mail.enabled === true,
      user: mail.user || '',
      domain: mail.domain || '163.com',
      to: mail.to || '',
      toDomain: mail.toDomain || mail.domain || '163.com',
      failAfter: normalizeMailFailAfter(mail.failAfter),
      smtpHost: mail.smtpHost || '',
      smtpPort: Number(mail.smtpPort) || 0,
      smtpSecure: typeof mail.smtpSecure === 'boolean' ? mail.smtpSecure : null
    };
  }

  get from() {
    return buildAddress(this.settings.user, this.settings.domain);
  }

  get recipient() {
    return buildAddress(this.settings.to, this.settings.toDomain);
  }

  /** 必填项是否齐全（不看总开关） */
  missingField() {
    const s = this.settings;
    if (!buildAddress(s.user, s.domain)) return '请填写发件邮箱';
    if (!this.config.getMailAuthCode()) return '请填写邮箱授权码';
    if (!buildAddress(s.to, s.toDomain)) return '请填写收件邮箱';
    return '';
  }

  isEnabled() {
    return this.settings.enabled && !this.missingField();
  }

  resolveSmtp() {
    const s = this.settings;
    const preset = resolveSmtpHost(s.domain);
    if (!s.smtpHost) {
      return {
        host: preset.host,
        port: s.smtpPort || preset.port,
        secure: s.smtpSecure === null ? preset.secure : s.smtpSecure
      };
    }
    return {
      host: s.smtpHost,
      port: s.smtpPort || preset.port,
      secure: s.smtpSecure === null ? true : s.smtpSecure
    };
  }

  _translate(result) {
    if (result.ok) return result;
    const hint = ERROR_HINTS[result.code];
    if (!hint) return result;
    return { ...result, message: `${hint}（${result.message}）` };
  }

  /**
   * 发送一封通知邮件；永不抛异常
   * @param {{subject:string, text:string}} payload
   */
  async send({ subject, text }) {
    if (!this.settings.enabled) {
      return { ok: false, skipped: true, message: '邮件通知未开启' };
    }
    const missing = this.missingField();
    if (missing) return { ok: false, skipped: true, message: missing };

    const from = this.from;
    const to = this.recipient;
    const smtp = this.resolveSmtp();
    const result = await sendMail({
      ...smtp,
      user: from,
      pass: this.config.getMailAuthCode(),
      from,
      to,
      subject,
      text
    });
    const final = this._translate(result);
    if (!final.ok) {
      this.logger.warn(`发送通知邮件失败: ${final.message}`);
    }
    return final;
  }

  /** 设置页的「发送测试邮件」 */
  async sendTest() {
    const missing = this.missingField();
    if (missing) return { ok: false, message: missing };
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp =
      `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ` +
      `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    const result = await this.send({
      subject: '[QQ机器人] 邮件通知测试',
      text: [
        '这是一封测试邮件，说明掉线通知配置已可用。',
        `发件邮箱：${this.from}`,
        `时间：${stamp}`,
        `SMTP：${this.resolveSmtp().host}`
      ].join('\n')
    });
    if (result.skipped) return { ok: false, message: result.message };
    return result;
  }
}

module.exports = { Mailer, buildAddress, sanitizeLocal, ERROR_HINTS };
