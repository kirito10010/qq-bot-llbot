'use strict';

const net = require('node:net');
const tls = require('node:tls');

const DEFAULT_TIMEOUT = 20000;

/** 常见邮箱服务商的 SMTP 端点；未收录的用 smtp.<domain>:465 兜底 */
const SMTP_HOSTS = {
  '163.com': { host: 'smtp.163.com', port: 465, secure: true },
  '126.com': { host: 'smtp.126.com', port: 465, secure: true },
  'yeah.net': { host: 'smtp.yeah.net', port: 465, secure: true },
  '188.com': { host: 'smtp.188.com', port: 465, secure: true },
  'qq.com': { host: 'smtp.qq.com', port: 465, secure: true },
  'foxmail.com': { host: 'smtp.qq.com', port: 465, secure: true },
  'sina.com': { host: 'smtp.sina.com', port: 465, secure: true },
  '139.com': { host: 'smtp.139.com', port: 465, secure: true },
  'aliyun.com': { host: 'smtp.aliyun.com', port: 465, secure: true },
  'gmail.com': { host: 'smtp.gmail.com', port: 587, secure: false },
  'outlook.com': { host: 'smtp-mail.outlook.com', port: 587, secure: false },
  'hotmail.com': { host: 'smtp-mail.outlook.com', port: 587, secure: false },
  'icloud.com': { host: 'smtp.mail.me.com', port: 587, secure: false }
};

class SmtpError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'SmtpError';
    this.code = code;
  }
}

function resolveSmtpHost(domain) {
  const key = String(domain || '').toLowerCase().trim();
  const preset = SMTP_HOSTS[key];
  if (preset) return { ...preset };
  return { host: `smtp.${key || 'localhost'}`, port: 465, secure: true };
}

/** RFC 2047 编码（中文主题必需） */
function encodeHeader(value) {
  return `=?UTF-8?B?${Buffer.from(String(value == null ? '' : value), 'utf8').toString('base64')}?=`;
}

function wrapBase64(encoded, width = 76) {
  const lines = [];
  for (let i = 0; i < encoded.length; i += width) lines.push(encoded.slice(i, i + width));
  return lines.join('\r\n');
}

/**
 * 组装一封纯文本邮件（主题 RFC2047，正文 base64）
 * @param {{from:string, to:string, subject:string, text:string, fromName?:string, date?:Date}} options
 */
function composeMessage({ from, to, subject, text, fromName = '', date = new Date() }) {
  const headers = [
    `From: ${fromName ? `${encodeHeader(fromName)} ` : ''}<${from}>`,
    `To: <${to}>`,
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${date.toUTCString()}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64'
  ];
  const body = wrapBase64(Buffer.from(String(text || ''), 'utf8').toString('base64'));
  return `${headers.join('\r\n')}\r\n\r\n${body}`;
}

/** SMTP 正文里的行首点需要转义（base64 不会出现，保留以兼容纯文本） */
function dotStuff(raw) {
  return raw.replace(/(^|\r\n)\./g, '$1..');
}

class LineReader {
  constructor(socket) {
    this.buffer = '';
    this.lines = [];
    this.waiter = null;
    this.error = null;
    this.closed = false;
    this.socket = socket;
    this.onData = (chunk) => {
      this.buffer += chunk.toString('utf8');
      this._drain();
    };
    this.onError = (err) => {
      this.error = err;
      this._wake();
    };
    this.onClose = () => {
      this.closed = true;
      this._wake();
    };
    socket.on('data', this.onData);
    socket.on('error', this.onError);
    socket.on('close', this.onClose);
  }

  detach() {
    this.socket.removeListener('data', this.onData);
    this.socket.removeListener('error', this.onError);
    this.socket.removeListener('close', this.onClose);
  }

  _drain() {
    let index;
    while ((index = this.buffer.indexOf('\r\n')) >= 0) {
      this.lines.push(this.buffer.slice(0, index));
      this.buffer = this.buffer.slice(index + 2);
    }
    this._wake();
  }

  _wake() {
    if (!this.waiter) return;
    const resolve = this.waiter;
    this.waiter = null;
    resolve();
  }

  async readLine(timeout) {
    if (this.lines.length) return this.lines.shift();
    if (this.error) throw new SmtpError(this.error.message, this.error.code);
    if (this.closed) throw new SmtpError('SMTP 连接已被服务器关闭');
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiter = null;
        reject(new SmtpError('SMTP 响应超时', 'ETIMEDOUT'));
      }, timeout);
      this.waiter = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    if (this.lines.length) return this.lines.shift();
    if (this.error) throw new SmtpError(this.error.message, this.error.code);
    throw new SmtpError('SMTP 连接已被服务器关闭');
  }

  /** 读一条完整回复（支持 250-xxx 多行） */
  async readReply(timeout) {
    const lines = [];
    for (;;) {
      const line = await this.readLine(timeout);
      lines.push(line);
      if (/^\d{3}(?: |$)/.test(line)) {
        const code = Number(line.slice(0, 3));
        return { code, lines, text: lines.map((item) => item.slice(4)).join(' ') };
      }
    }
  }
}

function openSocket({ host, port, secure, timeout }) {
  return new Promise((resolve, reject) => {
    const onError = (err) => reject(new SmtpError(`连接邮件服务器失败: ${err.message}`, err.code));
    const socket = secure
      ? tls.connect({ host, port, servername: host }, () => {
          socket.removeListener('error', onError);
          resolve(socket);
        })
      : net.connect({ host, port }, () => {
          socket.removeListener('error', onError);
          resolve(socket);
        });
    socket.setTimeout(timeout, () => {
      socket.destroy();
      reject(new SmtpError('连接邮件服务器超时', 'ETIMEDOUT'));
    });
    socket.once('error', onError);
  });
}

class SmtpConnection {
  constructor({ host, port, secure, timeout = DEFAULT_TIMEOUT }) {
    this.host = host;
    this.port = port;
    this.secure = secure;
    this.timeout = timeout;
    this.socket = null;
    this.reader = null;
  }

  static expect(reply, codes, label) {
    if (codes.includes(reply.code)) return reply;
    throw new SmtpError(`${label}失败：${reply.code} ${reply.text}`.trim(), reply.code);
  }

  async connect() {
    this.socket = await openSocket({
      host: this.host,
      port: this.port,
      secure: this.secure,
      timeout: this.timeout
    });
    this.reader = new LineReader(this.socket);
    // 连上后去掉连接超时，改由每次读写自己计时
    this.socket.setTimeout(0);
    const greeting = await this.reader.readReply(this.timeout);
    SmtpConnection.expect(greeting, [220], '连接');
    return this;
  }

  _write(line) {
    this.socket.write(`${line}\r\n`);
  }

  async command(line, codes, label) {
    this._write(line);
    const reply = await this.reader.readReply(this.timeout);
    return SmtpConnection.expect(reply, codes, label);
  }

  async _startTls() {
    this.reader.detach();
    const plain = this.socket;
    this.socket = await new Promise((resolve, reject) => {
      const secured = tls.connect({ socket: plain, servername: this.host }, () => {
        secured.removeListener('error', reject);
        resolve(secured);
      });
      secured.once('error', reject);
    });
    this.reader = new LineReader(this.socket);
    this.socket.setTimeout(0);
  }

  async auth(user, pass) {
    const ehlo = await this.command('EHLO qqbot', [250], 'EHLO');
    const caps = ehlo.lines.join('\n').toUpperCase();

    if (!this.secure && caps.includes('STARTTLS')) {
      await this.command('STARTTLS', [220], 'STARTTLS');
      await this._startTls();
      await this.command('EHLO qqbot', [250], 'EHLO');
    }

    await this.command('AUTH LOGIN', [334], 'AUTH LOGIN');
    await this.command(Buffer.from(user, 'utf8').toString('base64'), [334], '邮箱账号');
    await this.command(Buffer.from(pass, 'utf8').toString('base64'), [235], '授权码');
  }

  async sendMessage(from, to, raw) {
    await this.command(`MAIL FROM:<${from}>`, [250], 'MAIL FROM');
    await this.command(`RCPT TO:<${to}>`, [250, 251], 'RCPT TO');
    this._write('DATA');
    const ready = await this.reader.readReply(this.timeout);
    SmtpConnection.expect(ready, [354], 'DATA');
    this.socket.write(`${dotStuff(raw)}\r\n.\r\n`);
    const done = await this.reader.readReply(this.timeout);
    SmtpConnection.expect(done, [250], '发送正文');
  }

  quit() {
    try {
      this.socket.write('QUIT\r\n');
    } catch {
      /* ignore */
    }
    setTimeout(() => this.destroy(), 200);
  }

  destroy() {
    try {
      this.socket.destroy();
    } catch {
      /* ignore */
    }
  }
}

/**
 * 发送一封纯文本邮件。永不抛异常。
 * @returns {Promise<{ok:boolean, code?:number|string, message:string}>}
 */
async function sendMail({
  host,
  port = 465,
  secure = true,
  user,
  pass,
  from,
  to,
  subject,
  text,
  fromName = '',
  timeout = DEFAULT_TIMEOUT
}) {
  if (!host) return { ok: false, message: '未配置 SMTP 服务器' };
  if (!user || !pass) return { ok: false, message: '未配置邮箱账号或授权码' };
  if (!from || !to) return { ok: false, message: '发件人或收件人为空' };

  const connection = new SmtpConnection({ host, port, secure, timeout });
  try {
    await connection.connect();
    await connection.auth(user, pass);
    const raw = composeMessage({ from, to, subject, text, fromName });
    await connection.sendMessage(from, to, raw);
    connection.quit();
    return { ok: true, message: '发送成功' };
  } catch (err) {
    connection.destroy();
    return {
      ok: false,
      code: err.code,
      message: err.message || '发送失败'
    };
  }
}

module.exports = {
  sendMail,
  composeMessage,
  encodeHeader,
  wrapBase64,
  resolveSmtpHost,
  SmtpError,
  SMTP_HOSTS,
  DEFAULT_TIMEOUT
};
