'use strict';

/**
 * EverNox（火影组织积分）站点客户端。
 * 接口：POST /api/auth/login、GET /api/org/points/{organizations|weeks|records}
 * 统一响应 { code, message, data }，code === 200 视为成功。
 */

const DEFAULT_BASE_URL = 'http://49.235.142.253/api';
const REQUEST_TIMEOUT = 10000;
/** token 提前这么多秒视为过期 */
const TOKEN_SAFETY_SECONDS = 60;

const LOGIN_HINTS = {
  1005: '火影账号或密码不正确，请在后台重新填写',
  1007: '火影站点登录失败，请稍后再试',
  1008: '火影站点登录失败，请稍后再试',
  401: '火影账号未登录或登录已过期',
  403: '火影账号无权访问该组织'
};

class NarutoError extends Error {
  constructor(message, { code, kind = 'api' } = {}) {
    super(message);
    this.name = 'NarutoError';
    this.code = code;
    this.kind = kind;
  }
}

function normalizeBaseUrl(value) {
  const text = String(value || DEFAULT_BASE_URL).trim();
  return text.replace(/\/+$/, '');
}

/** 业务错误 → 给群友看的一句话 */
function translateError(err) {
  if (!err) return '火影数据获取失败，请稍后再试';
  const message = String(err.message || '');
  if (message.includes('无权限访问该组织')) return '该账号还不是这个组织的成员，请先在站点申请加入';
  if (message.includes('未加入') || message.includes('申请加入')) return message;
  const hint = LOGIN_HINTS[err.code];
  if (hint) return hint;
  if (err.kind === 'network') return '火影站点连接失败，请稍后再试';
  return message || '火影数据获取失败，请稍后再试';
}

class NarutoClient {
  /**
   * @param {{baseUrl?:string, logger?:any, fetchImpl?:Function}} [options]
   */
  constructor({ baseUrl = DEFAULT_BASE_URL, logger = null, fetchImpl = null } = {}) {
    this.baseUrl = normalizeBaseUrl(baseUrl);
    this.logger = logger;
    this.fetchImpl = fetchImpl || globalThis.fetch;
    /** @type {Map<string, {token:string, expiresAt:number}>} */
    this.tokens = new Map();
  }

  async _raw(pathname, { method = 'GET', token = '', body = null, retry = 1 } = {}) {
    const url = `${this.baseUrl}${pathname}`;
    const headers = { Accept: 'application/json' };
    if (body !== null) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;

    let lastError = null;
    for (let attempt = 0; attempt <= retry; attempt += 1) {
      let res;
      try {
        res = await this.fetchImpl(url, {
          method,
          headers,
          body: body === null ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT)
        });
      } catch (err) {
        lastError = new NarutoError(`请求火影站点失败：${err.message}`, { kind: 'network' });
        continue;
      }

      let payload = null;
      try {
        payload = await res.json();
      } catch {
        payload = null;
      }

      if (!payload || typeof payload !== 'object') {
        lastError = new NarutoError(`火影站点返回异常（HTTP ${res.status}）`, { kind: 'api' });
        continue;
      }
      return payload;
    }
    throw lastError || new NarutoError('请求火影站点失败', { kind: 'network' });
  }

  _unwrap(payload, { login = false } = {}) {
    const code = Number(payload.code);
    if (code === 200) return payload.data;
    const message = String(payload.message || '火影站点返回错误');
    const hint = login ? LOGIN_HINTS[code] : '';
    throw new NarutoError(hint || message, { code });
  }

  /** 登录并缓存 token（同一账号复用） */
  async login(username, password) {
    const name = String(username || '').trim();
    if (!name) throw new NarutoError('请先在后台填写火影账号', { kind: 'config' });
    if (!password) throw new NarutoError('请先在后台填写火影密码', { kind: 'config' });

    const cached = this.tokens.get(name);
    if (cached && cached.expiresAt > Date.now()) return cached.token;

    const payload = await this._raw('/auth/login', {
      method: 'POST',
      body: { username: name, password: String(password) }
    });
    const data = this._unwrap(payload, { login: true }) || {};
    const token = String(data.accessToken || '');
    if (!token) throw new NarutoError('火影站点没有返回登录令牌', { kind: 'api' });

    const expiresIn = Number(data.expiresIn) || 7200;
    const ttl = Math.max(60, expiresIn - TOKEN_SAFETY_SECONDS) * 1000;
    this.tokens.set(name, { token, expiresAt: Date.now() + ttl });
    return token;
  }

  forget(username) {
    this.tokens.delete(String(username || '').trim());
  }

  async organizations(token) {
    const payload = await this._raw('/org/points/organizations', { token });
    const data = this._unwrap(payload);
    return Array.isArray(data) ? data : [];
  }

  async weeks(token, organizationId) {
    const id = Number(organizationId) || 0;
    if (!id) throw new NarutoError('请先在后台选择火影组织', { kind: 'config' });
    const payload = await this._raw(`/org/points/weeks?organizationId=${id}`, { token });
    const data = this._unwrap(payload);
    return Array.isArray(data) ? data.map((item) => String(item)) : [];
  }

  async records(token, organizationId, weekDate) {
    const id = Number(organizationId) || 0;
    const date = String(weekDate || '').trim();
    if (!id) throw new NarutoError('请先在后台选择火影组织', { kind: 'config' });
    if (!date) throw new NarutoError('缺少数据日期', { kind: 'config' });
    const payload = await this._raw(
      `/org/points/records?organizationId=${id}&weekDate=${encodeURIComponent(date)}`,
      { token }
    );
    const data = this._unwrap(payload);
    return Array.isArray(data) ? data : [];
  }
}

module.exports = { NarutoClient, NarutoError, translateError, DEFAULT_BASE_URL, normalizeBaseUrl };
