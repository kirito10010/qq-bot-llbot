'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const { WebApi } = require('./api');
const { SessionStore } = require('./session');
const { isSafeImageName } = require('../bot/imageUpload');

const STATIC_DIR = path.join(__dirname, 'static');
const MAX_BODY = 1024 * 1024;
const PORT_ATTEMPTS = 3;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function normalizeIp(ip) {
  const value = String(ip || '');
  return value.startsWith('::ffff:') ? value.slice(7) : value;
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    if (key) out[key] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return out;
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(text);
}

function readJson(req, maxBytes = MAX_BODY, { respondOnLimit = false, strictUtf8 = false } = {}) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      if (size > maxBytes) return;
      size += chunk.length;
      if (size > maxBytes) {
        chunks.length = 0;
        reject(Object.assign(new Error('请求体过大'), { status: 413 }));
        if (!respondOnLimit) req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const body = Buffer.concat(chunks);
        resolve(JSON.parse(strictUtf8 ? new TextDecoder('utf-8', { fatal: true }).decode(body) : body.toString('utf8')));
      } catch (err) {
        reject(Object.assign(new Error('JSON 格式错误'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

class WebServer {
  constructor({ service, logger, onOpenDataDir = null, onRestart = null }) {
    this.service = service;
    this.logger = logger;
    this.onOpenDataDir = onOpenDataDir;
    this.onRestart = onRestart;
    this.sessions = new SessionStore();
    this.server = null;
    this.port = 0;
    this.host = '0.0.0.0';
    this.restartTimer = null;
    this.api = new WebApi({ service, logger, server: this });
  }

  get url() {
    return `http://127.0.0.1:${this.port}`;
  }

  _listen(port, host) {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        this._handle(req, res).catch((err) => {
          this.logger.error('Web 请求处理失败', err);
          if (!res.headersSent) sendJson(res, 500, { ok: false, message: '服务器内部错误' });
          else res.end();
        });
      });
      server.on('error', reject);
      server.listen(port, host, () => {
        server.removeListener('error', reject);
        resolve(server);
      });
    });
  }

  async start() {
    const config = this.service.config.get().web || {};
    const host = config.host || '0.0.0.0';
    const basePort = Number(config.port) || 38411;
    let lastError = null;

    for (let offset = 0; offset < PORT_ATTEMPTS; offset += 1) {
      // 以 10 为步长跳过 38412（OneBot 反向 WebSocket 默认端口）
      const port = basePort + offset * 10;
      try {
        this.server = await this._listen(port, host);
        this.port = port;
        this.host = host;
        this.service.webPort = port;
        this.logger.info(`Web 管理后台已启动: http://${host}:${port}`);
        return { host, port };
      } catch (err) {
        lastError = err;
        if (err.code !== 'EADDRINUSE') break;
        this.logger.warn(`端口 ${port} 被占用，尝试 ${port + 10}`);
      }
    }

    this.logger.error(`Web 管理后台启动失败: ${lastError ? lastError.message : '未知错误'}`);
    return { host, port: 0 };
  }

  stop() {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.server) {
      try {
        this.server.close();
      } catch {
        /* ignore */
      }
      this.server = null;
    }
  }

  scheduleRestart() {
    if (this.restartTimer) return;
    this.restartTimer = setTimeout(async () => {
      this.restartTimer = null;
      this.stop();
      const started = await this.start();
      if (started.port && this.onRestart) {
        try {
          this.onRestart(`http://127.0.0.1:${started.port}`);
        } catch (err) {
          this.logger.warn('后台重启后回调失败', err);
        }
      }
    }, 800);
    if (typeof this.restartTimer.unref === 'function') this.restartTimer.unref();
  }

  _setSessionCookies(res, created) {
    const maxAge = Math.floor(created.ttlMs / 1000);
    res.setHeader('Set-Cookie', [
      `qqbot_session=${created.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`,
      `qqbot_csrf=${created.csrf}; Path=/; SameSite=Lax; Max-Age=${maxAge}`
    ]);
  }

  _clearSessionCookies(res) {
    res.setHeader('Set-Cookie', [
      'qqbot_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0',
      'qqbot_csrf=; Path=/; SameSite=Lax; Max-Age=0'
    ]);
  }

  _clientAllowed(ip) {
    const whitelist = this.service.config.get().web.ipWhitelist || [];
    if (!whitelist.length) return true;
    return whitelist.includes(ip);
  }

  async _handle(req, res) {
    const ip = normalizeIp(req.socket.remoteAddress);
    if (!this._clientAllowed(ip)) {
      sendJson(res, 403, { ok: false, message: '当前 IP 不在白名单内' });
      return;
    }

    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      sendJson(res, 400, { ok: false, message: '路径不合法' });
      return;
    }

    const cookies = parseCookies(req.headers.cookie);
    const session = this.sessions.get(cookies.qqbot_session);

    if (pathname.startsWith('/api/')) {
      let result;
      try {
        result = await this.api.handle({
          req,
          res,
          pathname,
          session,
          ip,
          readJson: (maxBytes, options) => readJson(req, maxBytes || MAX_BODY, options),
          setSessionCookies: (created) => this._setSessionCookies(res, created),
          clearSessionCookies: () => this._clearSessionCookies(res)
        });
      } catch (err) {
        result = {
          status: err.status || 500,
          body: { ok: false, message: err.message || '请求失败' }
        };
      }
      sendJson(res, result.status, result.body);
      return;
    }

    if (pathname.startsWith('/assets/qa/')) {
      this._serveQaAsset(req, res, pathname);
      return;
    }

    this._serveStatic(req, res, pathname);
  }

  _serveQaAsset(req, res, pathname) {
    const name = path.basename(pathname);
    if (!isSafeImageName(name)) {
      sendJson(res, 400, { ok: false, message: '文件名不合法' });
      return;
    }
    const root = path.resolve(this.service.paths.qaImagesDir);
    const file = path.resolve(root, name);
    if (!file.startsWith(root + path.sep)) {
      sendJson(res, 403, { ok: false, message: '禁止访问' });
      return;
    }

    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      sendJson(res, 404, { ok: false, message: '图片不存在' });
      return;
    }

    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'private, max-age=300',
      'X-Content-Type-Options': 'nosniff'
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(file).pipe(res);
  }

  _serveStatic(req, res, pathname) {
    let rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    if (!path.extname(rel)) rel = 'index.html';

    const file = path.join(STATIC_DIR, rel);
    if (!file.startsWith(STATIC_DIR)) {
      sendJson(res, 403, { ok: false, message: '禁止访问' });
      return;
    }

    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      sendJson(res, 404, { ok: false, message: '页面不存在' });
      return;
    }
    if (!stat.isFile()) {
      sendJson(res, 404, { ok: false, message: '页面不存在' });
      return;
    }

    const type = MIME[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': stat.size,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer'
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(file).pipe(res);
  }
}

module.exports = { WebServer, normalizeIp, parseCookies, STATIC_DIR };
