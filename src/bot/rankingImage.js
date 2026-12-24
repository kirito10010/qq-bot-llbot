'use strict';

const { renderHtmlToPng } = require('./htmlImage');

const WIDTH = 480;
const MAX_HEIGHT = 20000;
const RENDER_CACHE_TTL_MS = 30_000;
const renderCache = new Map();

function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
  });
}

function buildHtml(data) {
  const rows = data.rows || [];
  const max = Math.max(1, ...rows.map((row) => row.count));
  const rankColors = ['#f59e0b', '#9ca3af', '#b45309'];
  const body = rows
    .map((row, index) => {
      const width = Math.max(6, Math.round((row.count / max) * 100));
      const color = rankColors[index] || '#e5e7eb';
      const badge = index < 3
        ? `<span class="rank" style="background:${color}">${index + 1}</span>`
        : `<span class="rank plain">${index + 1}</span>`;
      return `<div class="row">
        ${badge}
        <div class="main">
          <div class="line">
            <span class="name">${esc(row.name)}</span>
            <span class="count">${row.count} 条</span>
          </div>
          <div class="bar"><i style="width:${width}%"></i></div>
        </div>
      </div>`;
    })
    .join('');

  return `<!DOCTYPE html><html><head><meta charset="utf-8" />
  <style>
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; overflow: hidden; background: #ffffff; }
    body {
      width: ${WIDTH}px;
      font-family: "Microsoft YaHei", "PingFang SC", sans-serif;
      color: #111827; -webkit-font-smoothing: antialiased;
    }
    #wrap { width: ${WIDTH}px; }
    .head { padding: 18px 18px 10px; display: flex; align-items: baseline; justify-content: space-between; }
    .title { font-size: 20px; font-weight: 700; letter-spacing: 0.3px; }
    .sub { margin-top: 4px; font-size: 12px; color: #9ca3af; }
    .brand { font-size: 11px; color: #9ca3af; }
    .list { padding: 0 18px; }
    .row { display: flex; align-items: center; gap: 10px; padding: 7px 0; border-bottom: 1px solid #f3f4f6; }
    .rank {
      width: 18px; height: 18px; border-radius: 4px; flex: 0 0 18px;
      display: flex; align-items: center; justify-content: center;
      font-size: 11px; font-weight: 700; color: #ffffff;
    }
    .rank.plain { background: transparent; color: #9ca3af; font-weight: 500; font-size: 12px; }
    .main { flex: 1; min-width: 0; }
    .line { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 4px; }
    .name { font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .count { font-size: 12.5px; font-weight: 600; color: #111827; font-variant-numeric: tabular-nums; }
    .bar { height: 4px; background: #f3f4f6; border-radius: 99px; overflow: hidden; }
    .bar i { display: block; height: 100%; border-radius: 99px; background: linear-gradient(90deg, #93c5fd, #2563eb); }
    .foot {
      padding: 10px 18px 14px; display: flex; justify-content: space-between;
      font-size: 10.5px; color: #d1d5db;
    }
  </style></head><body>
    <div id="wrap">
      <div class="head">
        <div>
          <div class="title">${esc(data.title || '发言榜')}</div>
          <div class="sub">${esc(data.rangeLabel || '')}</div>
        </div>
        <div class="brand">TOP ${rows.length}</div>
      </div>
      <div class="list">${body || '<div style="color:#9ca3af;padding:24px 0;text-align:center">暂无发言记录</div>'}</div>
      <div class="foot"><span>按群内发言条数统计</span><span>QQ 非官方指令机器人</span></div>
    </div>
  </body></html>`;
}

/**
 * 用 Electron 隐藏窗口把榜单渲染成 PNG（走通用长图渲染器，人多也不会被裁）。
 * 无界面模式返回 null，由调用方回退文字榜。
 */
async function renderRankingImage(data) {
  if (!process.versions.electron) return null;
  let cacheKey = '';
  try {
    cacheKey = JSON.stringify(data);
  } catch {
    cacheKey = '';
  }
  if (cacheKey) {
    const cached = renderCache.get(cacheKey);
    if (cached && cached.until > Date.now()) {
      renderCache.delete(cacheKey);
      renderCache.set(cacheKey, cached);
      return cached.png;
    }
  }
  const png = await renderHtmlToPng({ html: buildHtml(data), width: WIDTH, maxHeight: MAX_HEIGHT, settleMs: 50 });
  if (png && cacheKey) {
    const now = Date.now();
    for (const [key, entry] of renderCache) if (entry.until <= now) renderCache.delete(key);
    while (renderCache.size >= 8) renderCache.delete(renderCache.keys().next().value);
    renderCache.set(cacheKey, { png, until: now + RENDER_CACHE_TTL_MS });
  }
  return png;
}

module.exports = { renderRankingImage, buildHtml, WIDTH };
