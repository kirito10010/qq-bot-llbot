'use strict';

/**
 * QQ 机器人自动更新：发布源探测与平台账号检测。
 *
 * 更新源：
 *   1. 发布平台 http://49.235.142.253/api/release/public/qq-bot-llbot（国内可访问）
 *   2. GitHub Releases https://github.com/kirito10010/qq-bot-llbot/releases/latest/download
 *
 * 平台账号检测：复用后台「功能配置 → 火影数据」里保存的站点账号，
 * 登录 /api/auth/login 后读取 qq-bot-llbot 项目的最新版本和更新说明。
 */

const http = require('node:http');
const https = require('node:https');

const DEFAULT_API_BASE = process.env.QQBOT_PLATFORM_BASE || 'http://49.235.142.253/api';
const DEFAULT_SLUG = 'qq-bot-llbot';
const DEFAULT_GITHUB_FEED =
  process.env.QQBOT_GITHUB_FEED || 'https://github.com/kirito10010/qq-bot-llbot/releases/latest/download';
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_REDIRECTS = 5;

function normalizeUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

function platformFeedUrl(baseUrl, slug) {
  const base = normalizeUrl(baseUrl || DEFAULT_API_BASE);
  const name = String(slug || DEFAULT_SLUG);
  return `${base}/release/public/${name}`;
}

function defaultFeeds() {
  const base = normalizeUrl(DEFAULT_API_BASE);
  const slug = DEFAULT_SLUG;
  const platform = platformFeedUrl(base, slug);
  const github = normalizeUrl(DEFAULT_GITHUB_FEED);
  return [
    { name: '发布平台', url: platform },
    { name: 'GitHub 直连', url: github }
  ];
}

function request(url, options, redirects = 0) {
  const opts = options || {};
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      resolve({ ok: false, status: 0, error: 'URL 无效' });
      return;
    }
    const lib = parsed.protocol === 'https:' ? https : http;
    const method = String(opts.method || 'GET').toUpperCase();
    const headers = Object.assign({ Accept: '*/*' }, opts.headers || {});
    let payload = null;
    if (opts.body !== undefined && opts.body !== null) {
      payload = Buffer.from(typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body), 'utf8');
      headers['Content-Type'] = opts.json === false ? 'text/plain;charset=UTF-8' : 'application/json';
      headers['Content-Length'] = payload.length;
    } else if (opts.json) {
      headers['Content-Type'] = 'application/json';
    }

    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    let req;
    try {
      req = lib.request(
        {
          protocol: parsed.protocol,
          hostname: parsed.hostname,
          port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
          path: parsed.pathname + parsed.search,
          method,
          headers
        },
        (res) => {
          const status = res.statusCode || 0;
          const loc = res.headers && res.headers.location;
          if ([301, 302, 303, 307, 308].includes(status) && loc && redirects < MAX_REDIRECTS) {
            res.resume();
            let next;
            try {
              next = new URL(loc, url).toString();
            } catch {
              done({ ok: false, status, error: '重定向地址无效' });
              return;
            }
            request(next, opts, redirects + 1).then(done);
            return;
          }
          const chunks = [];
          let size = 0;
          res.on('data', (chunk) => {
            size += chunk.length;
            if (size > MAX_RESPONSE_BYTES) {
              try { req.destroy(); } catch { /* ignore */ }
              done({ ok: false, status, error: '响应内容过大' });
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let json = null;
            try { json = JSON.parse(text); } catch { /* 不是 JSON */ }
            done({ ok: status >= 200 && status < 300, status, text, json });
          });
          res.on('error', (err) => done({ ok: false, status, error: err.message }));
        }
      );
      req.on('error', (err) => done({ ok: false, status: 0, error: err.message }));
      req.setTimeout(Number(opts.timeoutMs) || 6000, () => {
        try { req.destroy(); } catch { /* ignore */ }
        done({ ok: false, status: 0, error: '请求超时' });
      });
      if (payload) req.write(payload);
      req.end();
    } catch (err) {
      done({ ok: false, status: 0, error: err.message });
    }
  });
}

function parseVersionFromYml(text) {
  const m = /^version:\s*["']?v?([^"'\s]+)["']?\s*$/m.exec(String(text || ''));
  const version = m ? m[1].trim() : '';
  return /^\d+(\.\d+){0,3}$/.test(version) ? version : '';
}

function compareVersions(a, b) {
  const pa = String(a || '').split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b || '').split('.').map((x) => parseInt(x, 10) || 0);
  const n = Math.max(pa.length, pb.length);
  for (let i = 0; i < n; i += 1) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

async function probeFeed(feed, timeoutMs = 5000) {
  const url = `${normalizeUrl(feed.url)}/latest.yml`;
  const start = Date.now();
  const res = await request(url, { timeoutMs, headers: { Accept: 'text/yaml,text/plain,*/*' } });
  if (!res.ok || !res.text) return null;
  const version = parseVersionFromYml(res.text);
  if (!version) return null;
  return { feed, version, ms: Date.now() - start };
}

/**
 * 并发探测所有更新源，取版本号最高的；版本相同按 feeds 顺序优先（平台在前）。
 * @returns {Promise<null|{feed:{name:string,url:string}, version:string, candidates:Array}>}
 */
async function selectFeed(feeds, { timeoutMs = 5000 } = {}) {
  const list = Array.isArray(feeds) && feeds.length ? feeds : defaultFeeds();
  const probed = await Promise.all(list.map((feed) => probeFeed(feed, timeoutMs)));
  const available = probed
    .map((item, index) => (item ? { ...item, index } : null))
    .filter(Boolean);
  if (!available.length) return null;
  available.sort((a, b) => {
    const cmp = compareVersions(b.version, a.version);
    if (cmp !== 0) return cmp;
    return a.index - b.index;
  });
  const best = available[0];
  return {
    feed: best.feed,
    version: best.version,
    candidates: available.map((x) => x.feed)
  };
}

function unwrapData(res) {
  if (!res || !res.ok || !res.json || typeof res.json !== 'object') return null;
  const body = res.json;
  if (body.code !== undefined && body.code !== null && Number(body.code) !== 200 && Number(body.code) !== 0) {
    return null;
  }
  return body.data !== undefined ? body.data : body;
}

function errorMessage(res, fallback) {
  if (res && res.json && typeof res.json === 'object' && res.json.message) return String(res.json.message);
  if (res && res.error) return String(res.error);
  if (res && res.status) return `HTTP ${res.status}`;
  return fallback;
}

/**
 * 用平台账号登录并读取 qq-bot-llbot 最新已发布版本与更新说明。
 * @param {{account:string, password:string, slug?:string, baseUrl?:string, timeoutMs?:number}} opts
 */
async function fetchPlatformRelease(opts) {
  const o = opts || {};
  const account = String(o.account || o.username || '').trim();
  const password = String(o.password || '');
  if (!account || !password) return null;
  const base = normalizeUrl(o.baseUrl || DEFAULT_API_BASE);
  const slug = String(o.slug || DEFAULT_SLUG);
  const timeoutMs = Number(o.timeoutMs) || 6000;

  const loginRes = await request(`${base}/auth/login`, {
    method: 'POST',
    body: { username: account, password },
    timeoutMs
  });
  const loginData = unwrapData(loginRes);
  const token = loginData && loginData.accessToken ? String(loginData.accessToken) : '';
  if (!loginRes.ok || !token) {
    throw new Error(`平台登录失败：${errorMessage(loginRes, '未返回登录令牌')}`);
  }
  const auth = { Authorization: `Bearer ${token}` };

  const projectRes = await request(`${base}/admin/release/project/list`, {
    method: 'GET',
    headers: auth,
    timeoutMs
  });
  const projects = unwrapData(projectRes);
  if (!projectRes.ok || !Array.isArray(projects)) {
    throw new Error(`读取平台项目列表失败：${errorMessage(projectRes, '返回格式异常')}`);
  }
  let project = projects.find((p) => p && String(p.slug) === slug);
  if (!project) {
    project = projects.find((p) => p && String(p.slug || '').toLowerCase() === slug.toLowerCase());
  }
  if (!project) throw new Error(`平台未找到项目 ${slug}`);

  const listUrl =
    `${base}/admin/release/list?projectId=${encodeURIComponent(project.id)}` +
    '&page=1&size=20&status=1&sort=latest';
  const listRes = await request(listUrl, { method: 'GET', headers: auth, timeoutMs });
  const pageData = unwrapData(listRes);
  const records =
    pageData && Array.isArray(pageData.records)
      ? pageData.records
      : Array.isArray(pageData)
        ? pageData
        : [];
  if (!listRes.ok || !records.length) {
    const latestTag = String(project.latestTag || '').replace(/^v/i, '');
    if (/^\d+(\.\d+){0,3}$/.test(latestTag)) {
      return {
        version: latestTag,
        notes: '',
        title: '',
        tag: String(project.latestTag || ''),
        project: String(project.slug || slug),
        publishedAt: String(project.latestPublishedAt || '')
      };
    }
    throw new Error(`平台项目暂无已发布版本：${errorMessage(listRes, '空列表')}`);
  }

  let selected =
    records.find((r) => r && r.latest && Number(r.status) === 1) ||
    records.find((r) => r && Number(r.status) === 1) ||
    records[0];
  const projectTag = String(project.latestTag || '').replace(/^v/i, '');
  if (projectTag) {
    const byTag = records.find((r) => r && String(r.tag || '').replace(/^v/i, '') === projectTag);
    if (byTag) selected = byTag;
  }

  let detail = selected;
  try {
    const detailRes = await request(`${base}/admin/release/${encodeURIComponent(selected.id)}`, {
      method: 'GET',
      headers: auth,
      timeoutMs
    });
    const detailData = unwrapData(detailRes);
    if (detailRes.ok && detailData && typeof detailData === 'object') detail = detailData;
  } catch {
    /* 详情读取失败时使用列表摘要 */
  }

  const version = String(detail.tag || selected.tag || project.latestTag || '').replace(/^v/i, '').trim();
  if (!/^\d+(\.\d+){0,3}$/.test(version)) throw new Error('平台最新版本号无效');

  return {
    version,
    notes: String(detail.notes || selected.summary || ''),
    title: String(detail.title || selected.title || ''),
    tag: String(detail.tag || selected.tag || ''),
    project: String(project.slug || slug),
    publishedAt: String(detail.publishedAt || selected.publishedAt || '')
  };
}

module.exports = {
  DEFAULT_API_BASE,
  DEFAULT_SLUG,
  DEFAULT_GITHUB_FEED,
  normalizeUrl,
  platformFeedUrl,
  defaultFeeds,
  request,
  parseVersionFromYml,
  compareVersions,
  probeFeed,
  selectFeed,
  fetchPlatformRelease
};
