'use strict';

const crypto = require('node:crypto');
const { renderHtmlToPng } = require('./htmlImage');
const { formatPoints } = require('./narutoService');

/** 组织积分全列宽表（控制在 1200 内，避免超出屏幕导致截图窗口被压缩） */
const ORG_WIDTH = 1200;
const SUB_WIDTH = 560;
const MAX_HEIGHT = 20000;
const RENDER_CACHE_TTL_MS = 60_000;
const RENDER_CACHE_MAX = 8;
const RENDER_CACHE_MAX_BYTES = 12 * 1024 * 1024;
const renderCache = new Map();
let renderCacheBytes = 0;

function trimRenderCache(now = Date.now()) {
  for (const [id, entry] of renderCache) {
    if (entry.until <= now) {
      renderCache.delete(id);
      renderCacheBytes -= entry.png.length;
    }
  }
  while (renderCache.size > RENDER_CACHE_MAX || renderCacheBytes > RENDER_CACHE_MAX_BYTES) {
    const oldest = renderCache.keys().next().value;
    const entry = renderCache.get(oldest);
    renderCache.delete(oldest);
    renderCacheBytes -= entry ? entry.png.length : 0;
  }
}
setInterval(() => trimRenderCache(), 30_000).unref?.();

function renderCacheKey(kind, view, index) {
  try {
    return crypto
      .createHash('sha1')
      .update(`${kind}|${index}|${JSON.stringify(view)}`)
      .digest('hex');
  } catch {
    return '';
  }
}

function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
  });
}

function clip(value, max) {
  const text = String(value == null ? '' : value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function display(value) {
  const text = String(value == null ? '' : value).trim();
  return text && text !== '-' ? text : '-';
}

function baseStyle(width) {
  return `
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; overflow: hidden; background: #ffffff; }
  body {
    width: ${width}px;
    font-family: "Microsoft YaHei", "PingFang SC", "Segoe UI", sans-serif;
    color: #111827; -webkit-font-smoothing: antialiased;
  }
  #wrap { width: ${width}px; }
  .head { padding: 18px 18px 10px; }
  .line1 { display: flex; align-items: baseline; justify-content: space-between; }
  .title { font-size: 20px; font-weight: 700; letter-spacing: 0.3px; }
  .count { font-size: 12px; color: #9ca3af; }
  .meta { margin-top: 5px; font-size: 12px; color: #9ca3af; }
  .warn {
    margin: 2px 18px 6px; padding: 7px 9px; font-size: 11.5px;
    color: #b45309; background: #fffbeb; border-left: 2px solid #f59e0b;
  }
  table { width: 100%; border-collapse: collapse; }
  thead th {
    padding: 6px 8px; font-size: 11px; font-weight: 500; color: #9ca3af;
    text-align: left; letter-spacing: 0.4px; border-bottom: 1px solid #e5e7eb;
  }
  tbody td { padding: 6px 8px; font-size: 13px; border-bottom: 1px solid #f3f4f6; }
  .idx { width: 40px; text-align: center; }
  .plain { color: #9ca3af; font-size: 12px; }
  .medal {
    display: inline-flex; width: 16px; height: 16px; border-radius: 4px;
    align-items: center; justify-content: center;
    font-size: 10px; font-weight: 700; color: #ffffff;
  }
  .medal.g1 { background: #f59e0b; }
  .medal.g2 { background: #9ca3af; }
  .medal.g3 { background: #b45309; }
  .name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .num {
    width: 100px; text-align: right; font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .num.soft { width: 96px; color: #6b7280; font-weight: 500; }
  tr.grp td {
    padding: 7px 8px; font-size: 12.5px; font-weight: 600; color: #374151;
    background: #f9fafb; border-top: 1px solid #f3f4f6;
  }
  tr.grp .right { float: right; font-weight: 400; font-size: 11.5px; color: #9ca3af; }
  .org-table-wrap { padding: 0 12px; }
  .org-table { width: 100%; table-layout: fixed; }
  .org-table thead th { padding: 5px 4px; font-size: 10px; background: #f8fafc; white-space: nowrap; }
  .org-table tbody td { padding: 4px 4px; font-size: 11.5px; line-height: 1.45; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .org-table tbody tr:nth-child(even) td { background: #fafbfc; }
  .org-table .idx { width: auto; }
  .org-table .center { text-align: center; }
  .org-table .num { width: auto; font-weight: 500; }
  .org-table .num.total { font-weight: 700; color: #111827; }
  .org-table .text { color: #4b5563; }
  .foot {
    padding: 10px 18px 14px; display: flex; justify-content: space-between;
    font-size: 10.5px; color: #d1d5db;
  }
`;
}

function wrap(width, body) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8" /><style>${baseStyle(width)}</style></head>
  <body><div id="wrap">${body}</div></body></html>`;
}

function rankCell(rank) {
  if (rank <= 3) return `<span class="medal g${rank}">${rank}</span>`;
  return `<span class="plain">${rank}</span>`;
}

function pointCell(value) {
  if (value === null || value === undefined || value === '') return '-';
  const num = Number(value);
  if (!Number.isFinite(num)) return '-';
  const sign = num < 0 ? -1 : 1;
  const rounded = (sign * Math.round((Math.abs(num) + Number.EPSILON) * 100)) / 100;
  return rounded.toFixed(2);
}

function intCell(value) {
  if (value === null || value === undefined || value === '') return '-';
  const num = Number(value);
  if (!Number.isFinite(num)) return '-';
  return String(num);
}

/** 组织积分表（全量成员、全部列） */
function buildOrgPointsHtml(view) {
  const rows = view.rows || [];
  const columns = [
    { label: '#', width: 34, render: (row) => rankCell(row.rank), cls: 'idx' },
    { label: '玩家名', width: 170, render: (row) => esc(clip(display(row.name), 16)), cls: 'name' },
    { label: '职务', width: 62, render: (row) => esc(clip(display(row.position), 8)), cls: 'text' },
    { label: '忍战次数', width: 52, render: (row) => intCell(row.battleCount), cls: 'num' },
    { label: '总战力', width: 72, render: (row) => intCell(row.totalPower), cls: 'num' },
    { label: '战力增幅', width: 72, render: (row) => intCell(row.powerIncrease), cls: 'num' },
    { label: '铜币', width: 60, render: (row) => intCell(row.copperContribution), cls: 'num' },
    { label: '通灵兽', width: 58, render: (row) => intCell(row.beastSacrifice), cls: 'num' },
    { label: '叛忍', width: 46, render: (row) => intCell(row.renegadeCount), cls: 'num' },
    { label: '车头', width: 42, render: (row) => (row.isRenegadeLeader === 1 ? '是' : ''), cls: 'center' },
    { label: '上周剩余', width: 88, render: (row) => pointCell(row.lastWeekPoints), cls: 'num' },
    { label: '本周积分', width: 86, render: (row) => pointCell(row.thisWeekPoints), cls: 'num' },
    { label: '总积分', width: 88, render: (row) => pointCell(row.totalPoints), cls: 'num total' },
    { label: '奖励礼包', width: 148, render: (row) => esc(clip(display(row.rewardPackageName), 14)), cls: 'text' },
    { label: '扣除后积分', width: 98, render: (row) => pointCell(row.pointsAfterDeduction), cls: 'num' }
  ];
  const colgroup = `<colgroup>${columns.map((col) => `<col style="width:${col.width}px" />`).join('')}</colgroup>`;
  const thead = `<thead><tr>${columns
    .map((col) => {
      const cls = col.cls === 'idx' ? 'idx' : col.cls === 'center' ? 'center' : col.cls.includes('num') ? 'num' : '';
      const align = col.cls === 'idx' || col.cls === 'center' ? 'center' : col.cls.includes('num') ? 'right' : 'left';
      return `<th class="${cls}" style="text-align:${align}">${esc(col.label)}</th>`;
    })
    .join('')}</tr></thead>`;
  const body = rows
    .map(
      (row) =>
        `<tr>${columns
          .map((col) => `<td class="${col.cls}">${col.render(row)}</td>`)
          .join('')}</tr>`
    )
    .join('');

  return wrap(
    ORG_WIDTH,
    `
    <div class="head">
      <div class="line1">
        <div class="title">组织积分</div>
        <div class="count">共 ${view.total} 人</div>
      </div>
      <div class="meta">${esc(clip(view.organizationName, 22))} · ${esc(display(view.weekDate))}</div>
    </div>
    <div class="org-table-wrap">
      <table class="org-table">
        ${colgroup}
        ${thead}
        <tbody>${rows.length ? body : `<tr><td colspan="${columns.length}" style="text-align:center;color:#9ca3af;padding:24px">暂无数据</td></tr>`}</tbody>
      </table>
    </div>
    <div class="foot"><span>数据来源：火影组织积分看板</span><span>QQ 非官方指令机器人</span></div>
  `
  );
}

/** 分包名单表（按档位分区，560 宽四列） */
function buildSubcontractHtml(view) {
  const groups = view.groups || [];
  const rows = groups
    .map((group) => {
      const head = `<tr class="grp"><td colspan="4">${esc(clip(group.name, 24))}<span class="right">扣 ${group.ratio || 0}% · ${group.rows.length} 人</span></td></tr>`;
      const items = group.rows
        .map(
          (row) => `<tr>
            <td class="idx">${rankCell(row.rank)}</td>
            <td class="name">${esc(clip(display(row.name), 22))}</td>
            <td class="num">${formatPoints(row.totalPoints)}</td>
            <td class="num soft">${formatPoints(row.afterPoints)}</td>
          </tr>`
        )
        .join('');
      return head + items;
    })
    .join('');

  const warn = view.fallbackFrom
    ? `<div class="warn">最新 ${esc(view.fallbackFrom)} 没有分包记录，下面显示最近一次分包 ${esc(view.weekDate)} 的数据</div>`
    : '';

  return wrap(
    SUB_WIDTH,
    `
    <div class="head">
      <div class="line1">
        <div class="title">分包名单</div>
        <div class="count">共 ${view.total} 人</div>
      </div>
      <div class="meta">${esc(clip(view.organizationName, 20))} · ${esc(display(view.weekDate))} · ${groups.length} 档</div>
    </div>
    ${warn}
    <table>
      <thead><tr><th class="idx">#</th><th>玩家名</th><th class="num">总积分</th><th class="num soft">扣除后</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="4" style="text-align:center;color:#9ca3af;padding:24px">暂无分包记录</td></tr>'}</tbody>
    </table>
    <div class="foot"><span>按总积分排名分发，忍战次数为 0 不参与</span><span>QQ 非官方指令机器人</span></div>
  `
  );
}

const UDON_WIDTH = 740;


function buildUdonOptionsHtml(view) {
  const options = view.options.map((name, i) =>
    `<li style="break-inside:avoid;padding:4px 0">${i + 1}. ${esc(name)}</li>`).join('');
  return wrap(UDON_WIDTH, `<div class="head"><div class="title">${esc(view.name)} · 选择合区</div>
    <div class="meta">回复序号，例如：${esc(view.example)}（5 分钟内有效）</div></div>
    <ol style="columns:2;column-gap:20px;list-style:none;margin:0;padding:6px 18px 18px;font-size:15px;line-height:1.5;overflow-wrap:anywhere">
      ${options}
    </ol>`);
}

function buildUdonBoardHtml(view) {
  const numeric = new Set(['排名', '战力', '先攻', '忍者数', '等级', '人数', '总战力']);
  const alignment = name => numeric.has(name) ? ' style="text-align:right;font-variant-numeric:tabular-nums"' : '';
  const headers = view.columns.map((name) => `<th scope="col"${alignment(name)}>${esc(name)}</th>`).join('');
  const rows = view.rows.map((row, index) =>
    `<tr${index % 2 ? ' style="background:#f8fafc"' : ''}>${row.map((value, i) =>
      `<td${alignment(view.columns[i])}>${esc(value)}</td>`).join('')}</tr>`).join('');
  const date = view.timestamp === null ? '' : ` · 数据时间：${new Date(view.timestamp * 1000).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}`;
  return wrap(UDON_WIDTH, `<div class="head"><div class="title">${esc(view.name)} · ${esc(view.group)}</div>
    <div class="meta">来源：乌冬图鉴${esc(date)} · 共 ${view.rows.length} 条</div></div>
    <table style="table-layout:fixed;overflow-wrap:anywhere"><thead style="background:#eef2ff"><tr>${headers}</tr></thead><tbody>${rows}</tbody></table>`);
}

/**
 * 渲染成 PNG（长图，不受屏幕高度限制）
 * @param {'orgPoints'|'subcontract'|'udonOptions'|'udonBoard'|'udonNinjaDetail'} kind
 * @param {any} view
 * @returns {Promise<Buffer|null>}
 */
async function renderNarutoImage(kind, view, index = 0) {
  if (!view) return null;
  const cacheKey = renderCacheKey(kind, view, index);
  if (cacheKey) {
    const cached = renderCache.get(cacheKey);
    if (cached && cached.until > Date.now()) {
      renderCache.delete(cacheKey);
      renderCache.set(cacheKey, cached);
      return cached.png;
    }
  }

  let png = null;
  if (kind === 'udonNinjaDetail') {
    const html = buildUdonNinjaDetailHtml(view, index);
    png = await renderHtmlToPng({ html, width: UDON_WIDTH, maxHeight: MAX_HEIGHT, settleMs: 60, requireComplete: true });
  } else if (kind === 'udonOptions' || kind === 'udonBoard') {
    const html = kind === 'udonOptions' ? buildUdonOptionsHtml(view) : buildUdonBoardHtml(view);
    png = await renderHtmlToPng({ html, width: UDON_WIDTH, maxHeight: MAX_HEIGHT, settleMs: 60,
      requireComplete: kind === 'udonBoard' });
  } else {
    const isSub = kind === 'subcontract';
    const html = isSub ? buildSubcontractHtml(view) : buildOrgPointsHtml(view);
    png = await renderHtmlToPng({
      html,
      width: isSub ? SUB_WIDTH : ORG_WIDTH,
      maxHeight: MAX_HEIGHT,
      settleMs: isSub ? 60 : 120
    });
  }

  if (png && cacheKey && png.length <= 4 * 1024 * 1024) {
    const now = Date.now();
    trimRenderCache(now);
    while (renderCache.size >= RENDER_CACHE_MAX || renderCacheBytes + png.length > RENDER_CACHE_MAX_BYTES) {
      const oldest = renderCache.keys().next().value;
      if (!oldest) break;
      const entry = renderCache.get(oldest);
      renderCache.delete(oldest);
      renderCacheBytes -= entry ? entry.png.length : 0;
    }
    renderCache.set(cacheKey, { png, until: now + RENDER_CACHE_TTL_MS });
    renderCacheBytes += png.length;
  }
  return png;
}

function buildUdonNinjaDetailHtml(view, index) {
  const section = view.sections[index];
  if (!section) return '';
  const meta = index === 0 ? [view.element && `属性：${view.element}`, view.level > 0 && `星级：${view.level} 星`,
    view.tags.join(' / '), view.releaseDate && `上线：${view.releaseDate}`,
    view.breakthroughDate && `突破：${view.breakthroughDate}`, view.breakthroughType].filter(Boolean) : [];
  const content = card => {
    const tags = [card.type, ...card.tags].filter(Boolean).join(' · ');
    return `<div style="color:#31588b;font-size:12px;margin:3px 0">${esc(tags)}</div>
      <div style="white-space:pre-wrap;line-height:1.5">${esc(card.desc)}</div>
      ${card.notes.map(note => `<div style="white-space:pre-wrap;margin-top:6px;color:#475569">${esc(note)}</div>`).join('')}`;
  };
  const panel = 'background:#f3f6fa;border-radius:8px;padding:9px 12px;min-width:0';
  let body;
  if (section.kind === 'breakthrough') {
    body = section.families.map(family => `<article style="margin:0 0 13px">
      <h2 style="font-size:16px;margin:0 0 6px">${esc(family.name)} · ${esc(family.type)}</h2>
      <div style="display:grid;grid-template-columns:repeat(${Math.min(family.stages.length, 4)},minmax(0,1fr));gap:7px">
      ${family.stages.map(card => `<div style="${panel}"><b>${esc(card.stage)}</b>
        ${card.name !== family.name ? `<div>${esc(card.name)}</div>` : ''}${content(card)}</div>`).join('')}
      </div></article>`).join('');
  } else {
    const groups = new Map();
    for (const card of section.cards) {
      const key = JSON.stringify([card.name, card.type]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(card);
    }
    body = Array.from(groups.values(), cards => `<article style="${panel};margin-bottom:8px">
      <h2 style="font-size:16px;margin:0">${esc(cards[0].name)}</h2>
      ${cards.map((card, i) => `<div${i ? ' style="border-top:1px solid #d8e0eb;padding-top:5px;margin-top:7px"' : ''}>
        ${card.stage ? `<b>${esc(card.stage)}</b>` : ''}${content(card)}</div>`).join('')}</article>`).join('');
  }
  return wrap(UDON_WIDTH, `<div class="head" style="overflow-wrap:anywhere"><div class="title">${esc(view.name)} · ${esc(section.title)}</div>
    <div class="meta">来源：乌冬图鉴</div>
    ${meta.length ? `<div class="meta">${esc(meta.join(' · '))}</div>` : ''}</div>
    ${(section.warning || []).map(value => `<div class="warn">${esc(value)}</div>`).join('')}
    <div style="padding:4px 18px 12px;overflow-wrap:anywhere;font-size:14px">${body || esc(section.empty)}</div>
    <div class="foot">资料可能与游戏存在出入，请以游戏内为准。</div>`);
}

/** 出图失败时的文字兜底（同样输出全量） */
function renderNarutoText(kind, view) {
  if (!view) return '';
  if (kind === 'subcontract') {
    const lines = [`——分包名单 · ${view.organizationName}——`, `数据日期：${view.weekDate}`];
    if (view.fallbackFrom) lines.push(`（最新 ${view.fallbackFrom} 无分包，显示 ${view.weekDate}）`);
    for (const group of view.groups || []) {
      lines.push('', `${group.name}（扣 ${group.ratio || 0}% · ${group.rows.length} 人）`);
      for (const row of group.rows) {
        lines.push(`${row.rank}. ${display(row.name)}  ${formatPoints(row.totalPoints)} → ${formatPoints(row.afterPoints)}`);
      }
    }
    return lines.join('\n');
  }

  const lines = [`——组织积分 · ${view.organizationName}——`, `数据日期：${view.weekDate} ｜ 共 ${view.total} 人`];
  for (const row of view.rows || []) {
    lines.push(
      `${row.rank}. ${display(row.name)}  职务：${display(row.position)}  忍战：${intCell(row.battleCount)}  总战力：${intCell(row.totalPower)}  战力增幅：${intCell(row.powerIncrease)}  铜币：${intCell(row.copperContribution)}  通灵兽：${intCell(row.beastSacrifice)}  叛忍：${intCell(row.renegadeCount)}  车头：${row.isRenegadeLeader === 1 ? '是' : '-'}  上周剩余：${pointCell(row.lastWeekPoints)}  本周积分：${pointCell(row.thisWeekPoints)}  总积分：${pointCell(row.totalPoints)}  奖励礼包：${display(row.rewardPackageName)}  扣除后积分：${pointCell(row.pointsAfterDeduction)}`
    );
  }
  return lines.join('\n');
}

module.exports = {
  renderNarutoImage,
  renderNarutoText,
  buildOrgPointsHtml,
  buildSubcontractHtml,
  buildUdonOptionsHtml,
  buildUdonBoardHtml,


  buildUdonNinjaDetailHtml,
  ORG_WIDTH,
  SUB_WIDTH,
  MAX_HEIGHT
};
