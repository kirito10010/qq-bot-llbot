'use strict';

const http = require('node:http');
const { EventEmitter } = require('node:events');
const WebSocket = require('ws');
const { WebSocketServer } = WebSocket;

const { ApiError, toId } = require('./api');
const { buildCompatEvent, buildNoticeEvent } = require('./onebotProtocol');

const PING_INTERVAL_MS = 20000;
const WAIT_FAIL_INTERVAL_MS = 30000;
const MAX_BACKOFF_MS = 30000;
const MEMBER_CACHE_TTL_MS = 5 * 60 * 1000;

function isLocalHost(host) {
  const value = String(host || '').trim().toLowerCase();
  return value === '127.0.0.1' || value === 'localhost' || value === '::1' || value === '[::1]';
}

class Gateway extends EventEmitter {
  /**
   * @param {{api:any, config:any, logger:any, hooks?:{onReconnect?:(info:{attempt:number, delay:number, reason:string})=>void}}} options
   */
  constructor({ api, config, logger, hooks = null }) {
    super();
    this.api = api;
    this.config = config;
    this.logger = logger;
    this.hooks = hooks;
    this.state = 'stopped';
    this.detail = '';
    this.mode = 'reverse';
    this.ws = null;
    this.forwardSocket = null;
    this.connection = null;
    this.server = null;
    this.wss = null;
    this.httpServer = null;
    this.pingTimer = null;
    this.reconnectTimer = null;
    this.waitTimer = null;
    this.waitReason = '';
    this.attempts = 0;
    this.lastClose = null;
    this.lastErrorAt = 0;
    this.connectedAt = 0;
    this.hasReady = false;
    this.recovering = false;
    this.stopped = true;
    this.selfId = '';
    this.nickname = '';
    this.memberCache = new Map();
    this.groupCache = new Map();
    this.refreshingGroups = new Map();
  }

  _onebotConfig() {
    return this.config.get().onebot || {};
  }

  endpointText() {
    const ob = this._onebotConfig();
    if ((ob.mode || 'reverse') === 'forward') {
      return `正向 WS ${ob.url || 'ws://127.0.0.1:3001'}`;
    }
    const host = ob.host || '127.0.0.1';
    const port = Number(ob.port) || 38412;
    const pathname = ob.path || '/onebot/v11/ws';
    return `反向 WS ws://${isLocalHost(host) ? host : host}:${port}${pathname}`;
  }

  getStatus() {
    return {
      state: this.state,
      detail: this.detail,
      connectedAt: this.connectedAt,
      hasSession: Boolean(this.ws),
      attempts: this.attempts,
      lastClose: this.lastClose,
      lastErrorAt: this.lastErrorAt,
      selfId: this.selfId,
      nickname: this.nickname
    };
  }

  describeClose(close = this.lastClose) {
    if (!close) return '';
    if (close.reason) return String(close.reason);
    return `关闭码 ${close.code}`;
  }

  _setState(state, detail = '') {
    const changed = this.state !== state || this.detail !== detail;
    this.state = state;
    this.detail = detail;
    if (state === 'error') this.lastErrorAt = Date.now();
    if (changed) this.emit('state', { state, detail, connectedAt: this.connectedAt });
  }

  _recordClose({ code = '', reason = '', bySelf = false } = {}) {
    const wasOnline = this.connection ? this.connection.online : false;
    this.lastClose = {
      code,
      reason: String(reason || ''),
      at: Date.now(),
      uptimeMs: this.connectedAt ? Date.now() - this.connectedAt : 0,
      bySelf: Boolean(bySelf)
    };
    if (wasOnline || this.connectedAt) {
      this.logger.warn(`OneBot 连接已断开：${this.describeClose()}`);
    } else {
      this.logger.debug(`OneBot 连接尝试结束：${this.describeClose()}`);
    }
  }

  start() {
    if (!this.stopped) return Promise.resolve();
    this.stopped = false;
    this.attempts = 0;
    const ob = this._onebotConfig();
    this.mode = ob.mode === 'forward' ? 'forward' : 'reverse';
    if (this.mode === 'forward') {
      this._connectForward();
      return Promise.resolve();
    }
    return this._startReverse();
  }

  stop() {
    this.stopped = true;
    this._clearTimers();
    if (this.forwardSocket) {
      try {
        this.forwardSocket.terminate();
      } catch {
        /* ignore */
      }
      this.forwardSocket = null;
    }
    const ws = this.ws;
    this.ws = null;
    this.connection = null;
    if (ws) {
      try {
        ws.terminate();
      } catch {
        /* ignore */
      }
    }
    this.api.clearTransport();
    if (this.wss) {
      try {
        for (const client of this.wss.clients) client.terminate();
      } catch {
        /* ignore */
      }
      try {
        this.wss.close();
      } catch {
        /* ignore */
      }
      this.wss = null;
    }
    if (this.httpServer) {
      try {
        this.httpServer.close();
      } catch {
        /* ignore */
      }
      this.httpServer = null;
    }
    this.server = null;
    this.hasReady = false;
    this.recovering = false;
    this.connectedAt = 0;
    this.memberCache.clear();
    this.groupCache.clear();
    this._setState('stopped');
  }

  _clearPing() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  _clearWaitTimer() {
    if (this.waitTimer) {
      clearInterval(this.waitTimer);
      this.waitTimer = null;
    }
  }

  _clearTimers() {
    this._clearPing();
    this._clearWaitTimer();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  _startPing(ws) {
    this._clearPing();
    ws.isAlive = true;
    this.pingTimer = setInterval(() => {
      if (this.ws !== ws || ws.readyState !== WebSocket.OPEN) {
        this._clearPing();
        return;
      }
      if (ws.isAlive === false) {
        this.logger.warn('OneBot WebSocket 心跳超时，主动断开重连');
        try {
          ws.terminate();
        } catch {
          /* ignore */
        }
        return;
      }
      ws.isAlive = false;
      try {
        ws.ping();
      } catch {
        /* ignore */
      }
    }, PING_INTERVAL_MS);
    if (typeof this.pingTimer.unref === 'function') this.pingTimer.unref();
  }

  _startReverse() {
    const ob = this._onebotConfig();
    const host = ob.host || '127.0.0.1';
    const port = Number(ob.port) || 38412;
    const pathname = ob.path || '/onebot/v11/ws';
    const detail = `等待 LLBot 反向 WebSocket 接入：ws://${host}:${port}${pathname}`;

    return new Promise((resolve) => {
      if (this.httpServer) {
        resolve();
        return;
      }
      const server = http.createServer((req, res) => {
        res.writeHead(426, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('OneBot 11 WebSocket only');
      });
      const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 128 * 1024 * 1024 });
      server.on('upgrade', (req, socket, head) => {
        let pathOk = false;
        let url = null;
        try {
          url = new URL(req.url || '/', 'http://localhost');
          const expected = String(pathname || '/onebot/v11/ws');
          const actual = url.pathname || '/';
          pathOk =
            expected === '/' ||
            actual === expected ||
            actual === `${expected.replace(/\/$/, '')}/` ||
            actual === '/';
        } catch {
          pathOk = false;
        }
        if (!pathOk) {
          socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }
        const token = String(this._onebotConfig().token || '');
        if (token) {
          const auth = String(req.headers.authorization || '');
          const headerToken = /^Bearer\s+/i.test(auth) ? auth.replace(/^Bearer\s+/i, '').trim() : '';
          const queryToken = url ? String(url.searchParams.get('access_token') || '') : '';
          if (headerToken !== token && queryToken !== token) {
            this.logger.warn('OneBot 反向 WebSocket 连接 Token 校验失败，已拒绝');
            socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
            socket.destroy();
            return;
          }
        }
        wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
      });
      wss.on('connection', (ws, req) => {
        const remote = req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : '';
        this._attach(ws, { mode: 'reverse', remote });
      });

      const onError = (err) => {
        server.removeListener('listening', onListening);
        this.logger.error(`OneBot 反向 WebSocket 监听 ${host}:${port} 失败：${err.message}`);
        this._setState('error', `OneBot 端口 ${port} 启动失败：${err.message}`);
        if (this.wss === wss) this.wss = null;
        try {
          wss.close();
        } catch {
          /* ignore */
        }
        resolve();
      };
      const onListening = () => {
        server.removeListener('error', onError);
        server.on('error', (err) => this.logger.warn(`OneBot 监听错误: ${err.message}`));
        this.httpServer = server;
        this.wss = wss;
        this.server = server;
        this.logger.info(`OneBot 11 反向 WebSocket 服务已启动：ws://${host}:${port}${pathname}`);
        this._setState('connecting', detail);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    });
  }

  _connectForward() {
    if (this.stopped || this.ws || this.forwardSocket) return;
    const ob = this._onebotConfig();
    const url = String(ob.url || 'ws://127.0.0.1:3001').trim();
    this._setState(
      this.attempts === 0 ? 'connecting' : 'reconnecting',
      `正在连接 LLBot 正向 WebSocket：${url}`
    );
    let ws;
    try {
      const headers = {};
      if (ob.token) headers.Authorization = `Bearer ${ob.token}`;
      ws = new WebSocket(url, {
        headers,
        handshakeTimeout: 10000,
        perMessageDeflate: false,
        maxPayload: 128 * 1024 * 1024
      });
    } catch (err) {
      this._setState('error', `LLBot 地址无效：${err.message}`);
      this._scheduleForwardReconnect();
      return;
    }
    this.forwardSocket = ws;
    let opened = false;
    ws.on('open', () => {
      opened = true;
      if (this.forwardSocket === ws) this.forwardSocket = null;
      if (this.stopped) {
        try {
          ws.terminate();
        } catch {
          /* ignore */
        }
        return;
      }
      this._attach(ws, { mode: 'forward' });
    });
    ws.on('error', (err) => this.logger.debug(`OneBot 正向 WebSocket 错误: ${err.message}`));
    ws.on('close', (code) => {
      if (this.forwardSocket === ws) this.forwardSocket = null;
      if (opened || this.stopped) return;
      const reasonText = `连接 LLBot 失败（${code || '连接被拒绝'}）`;
      this._recordClose({ code, reason: reasonText });
      const close = { ...this.lastClose, reason: this.describeClose() };
      if (this.recovering) this.emit('recoveryFailed', close);
      this._scheduleForwardReconnect();
    });
  }

  _scheduleForwardReconnect() {
    if (this.stopped || this.reconnectTimer || this.ws) return;
    this.attempts += 1;
    const exp = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.min(this.attempts - 1, 5));
    const delay = Math.round(exp * (1 + Math.random() * 0.2));
    this._setState('reconnecting', `第 ${this.attempts} 次重连，${delay}ms 后连接 LLBot`);
    if (this.hooks && typeof this.hooks.onReconnect === 'function') {
      try {
        this.hooks.onReconnect({
          attempt: this.attempts,
          delay,
          reason: this.describeClose() || '等待 LLBot 连接'
        });
      } catch {
        /* ignore */
      }
    }
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this._connectForward();
    }, delay);
    if (typeof this.reconnectTimer.unref === 'function') this.reconnectTimer.unref();
  }

  _startWaitFailures(reason) {
    this._clearWaitTimer();
    this.waitReason = reason || '等待 LLBot 重新接入';
    const tick = () => {
      if (this.stopped || this.ws) {
        this._clearWaitTimer();
        return;
      }
      if (!this.recovering) return;
      this.attempts += 1;
      const delay = WAIT_FAIL_INTERVAL_MS;
      if (this.hooks && typeof this.hooks.onReconnect === 'function') {
        try {
          this.hooks.onReconnect({ attempt: this.attempts, delay, reason: this.waitReason });
        } catch {
          /* ignore */
        }
      }
      const close = { ...(this.lastClose || {}), reason: this.waitReason };
      this.emit('recoveryFailed', close);
    };
    this.waitTimer = setInterval(tick, WAIT_FAIL_INTERVAL_MS);
    if (typeof this.waitTimer.unref === 'function') this.waitTimer.unref();
  }

  _attach(ws, meta = {}) {
    if (this.stopped) {
      try {
        ws.close(1001, 'stopped');
      } catch {
        /* ignore */
      }
      return;
    }
    const previous = this.ws;
    const connection = { online: false, mode: meta.mode || this.mode, at: Date.now(), remote: meta.remote || '' };
    this.ws = ws;
    this.connection = connection;
    this.hasReady = false;
    this._clearWaitTimer();
    this.api.setTransport({
      send: (payload) => {
        if (ws.readyState !== WebSocket.OPEN) return false;
        ws.send(JSON.stringify(payload));
        return true;
      }
    });
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });
    ws.on('message', (raw) => {
      if (this.ws !== ws) return;
      ws.isAlive = true;
      this._onMessage(ws, raw);
    });
    ws.on('close', (code, reason) => this._onSocketClose(ws, code, reason));
    ws.on('error', (err) => this.logger.debug(`OneBot WebSocket 错误: ${err.message}`));
    if (previous && previous !== ws) {
      try {
        previous.close(1000, 'replaced');
      } catch {
        /* ignore */
      }
    }
    this._startPing(ws);
    this._setState('connecting', 'LLBot 已接入，正在获取登录信息...');
    this._authenticate(ws, connection);
  }

  async _authenticate(ws, connection) {
    try {
      const info = await this.api.getLoginInfo();
      if (this.ws !== ws || this.stopped) return;
      const selfId = String(info.user_id || '');
      const nickname = String(info.nickname || '');
      this.selfId = selfId;
      this.nickname = nickname;
      this.api.selfId = selfId;
      connection.online = true;
      this.hasReady = true;
      this.connectedAt = Date.now();
      const attempts = this.attempts;
      this.attempts = 0;
      this.recovering = false;
      this.emit('online', { attempts, at: this.connectedAt });
      this._setState('online');
      this.logger.info(`LLBot 已连接：QQ ${selfId || '-'}（${nickname || '未命名'}）`);
      this.emit('dispatch', 'READY', { user: { id: selfId, username: nickname } });
      this._syncGroupList().catch(() => {});
    } catch (err) {
      if (this.ws !== ws || this.stopped) return;
      const message = err instanceof ApiError ? err.message : String((err && err.message) || err);
      this.logger.warn(`OneBot 握手失败：${message}`);
      this._recordClose({ code: 'auth', reason: `OneBot 握手失败：${message}`, bySelf: true });
      try {
        ws.close(1011, 'handshake failed');
      } catch {
        /* ignore */
      }
    }
  }

  _onMessage(ws, raw) {
    let message;
    try {
      message = JSON.parse(raw.toString());
    } catch {
      this.logger.debug('忽略非 JSON 的 OneBot 消息');
      return;
    }
    if (!message || typeof message !== 'object') return;

    if (Object.prototype.hasOwnProperty.call(message, 'echo')) {
      this.api.handleResponse(message);
      return;
    }

    if (message.post_type === 'meta_event') {
      return;
    }

    if (message.post_type === 'message_sent') return;
    if (message.post_type === 'message') {
      if (message.user_id !== undefined && String(message.user_id) === String(this.selfId)) return;
      this._handleMessageEvent(message);
      return;
    }

    if (message.post_type === 'notice') {
      const notice = buildNoticeEvent(message, { selfId: this.selfId });
      if (notice) this.emit('dispatch', notice.eventType, notice.data);
    }
  }

  async _syncGroupList() {
    try {
      const list = await this.api.getGroupList();
      if (!Array.isArray(list)) return;
      for (const item of list) {
        if (!item || item.group_id === undefined) continue;
        const name = String(item.group_name || '').trim();
        if (name) {
          this.groupCache.set(String(item.group_id), { name, at: Date.now() });
        }
      }
      if (!this.stopped && this.ws) this.emit('dispatch', 'GROUP_LIST_SYNC', list);
    } catch (err) {
      this.logger.debug(`同步群列表失败: ${err.message}`);
    }
  }

  setGroupNameCache(groupId, name) {
    const value = String(name || '').trim();
    if (!value) return;
    this.groupCache.set(String(groupId), { name: value, at: Date.now() });
  }

  async _groupName(groupId) {
    const key = String(groupId);
    const cached = this.groupCache.get(key);
    if (cached && cached.name && Date.now() - cached.at < MEMBER_CACHE_TTL_MS) return cached.name;
    try {
      const data = await this.api.call('get_group_info', { group_id: toId(groupId), no_cache: false }, 3000);
      const name = String((data && data.group_name) || '').trim();
      if (name) this.groupCache.set(key, { name, at: Date.now() });
      return name || (cached ? cached.name : '');
    } catch {
      return cached ? cached.name : '';
    }
  }

  _refreshGroupMeta(groupId) {
    const key = String(groupId);
    if (this.refreshingGroups.has(key)) return;
    const pending = this._groupName(key)
      .then((name) => {
        if (name && !this.stopped) {
          this.emit('dispatch', 'GROUP_META', { group_id: key, group_name: name });
        }
      })
      .catch(() => {})
      .finally(() => {
        this.refreshingGroups.delete(key);
      });
    this.refreshingGroups.set(key, pending);
  }

  _handleMessageEvent(message) {
    const normalized = buildCompatEvent(message, {
      selfId: this.selfId,
      botNickname: this.nickname
    });
    if (!normalized) return;

    const data = normalized.data;
    if (normalized.eventType === 'GROUP_MESSAGE_CREATE') {
      const groupId = data.group_openid;
      const key = String(groupId);
      const cached = this.groupCache.get(key);
      // 缓存里的群名立即带上，不阻塞消息分发
      if (cached?.name) data.group_name = cached.name;
      if (!cached?.name || Date.now() - cached.at >= MEMBER_CACHE_TTL_MS) {
        this._refreshGroupMeta(groupId);
      }
      const mentions = data.mentions || [];
      for (const mention of mentions) {
        if (!mention) continue;
        if (mention.is_you) {
          if (!mention.nickname) mention.nickname = this.nickname || mention.member_openid;
          continue;
        }
        if (mention.nickname && mention.nickname !== mention.member_openid) continue;
        this._memberName(groupId, mention.member_openid)
          .then((name) => {
            mention.nickname = name;
          })
          .catch(() => {});
      }
    }

    if (this.stopped) return;
    this.emit('dispatch', normalized.eventType, data);
  }

  async _memberName(groupId, userId) {
    const key = `${groupId}:${userId}`;
    const cached = this.memberCache.get(key);
    if (cached && Date.now() - cached.at < MEMBER_CACHE_TTL_MS) {
      try {
        return await cached.promise;
      } catch {
        /* fallthrough */
      }
    }
    const promise = this.api
      .call(
        'get_group_member_info',
        { group_id: toId(groupId), user_id: toId(userId), no_cache: false },
        3000
      )
      .then((data) => String((data && (data.card || data.nickname)) || userId))
      .catch(() => String(userId));
    this.memberCache.set(key, { at: Date.now(), promise });
    if (this.memberCache.size > 2000) {
      const first = this.memberCache.keys().next().value;
      this.memberCache.delete(first);
    }
    return promise;
  }

  _onSocketClose(ws, code, reason) {
    if (this.ws !== ws) return;
    const connection = this.connection;
    const wasOnline = Boolean(connection && connection.online);
    this.ws = null;
    this.connection = null;
    this.api.clearTransport();
    this._clearPing();
    this.connectedAt = 0;
    this.hasReady = false;

    const text = reason && reason.length ? reason.toString() : '';
    const reasonText = text || (code === 1006 ? '连接异常断开' : `关闭码 ${code}`);
    this._recordClose({ code, reason: reasonText });
    const close = { ...this.lastClose, reason: this.describeClose() };

    if (wasOnline) {
      this.recovering = true;
      this.emit('drop', close);
    } else if (this.recovering) {
      this.emit('recoveryFailed', close);
    }
    if (this.stopped) {
      this._setState('stopped');
      return;
    }

    if (this.mode === 'forward') {
      this._scheduleForwardReconnect();
      return;
    }

    const detail = `等待 LLBot 反向 WebSocket 接入：${this.endpointText().replace(/^反向 WS\s*/, '')}`;
    this._setState('connecting', detail);
    if (this.recovering) this._startWaitFailures(`LLBot 已断开（${this.describeClose()}），等待重新接入`);
  }
}

module.exports = { Gateway, PING_INTERVAL_MS, WAIT_FAIL_INTERVAL_MS };
