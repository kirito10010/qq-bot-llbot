'use strict';

const { renderHtmlToPng } = require('./htmlImage');

const CARD_WIDTH = 480;
const MAX_HEIGHT = 20000;
const IMAGE_WAIT_MS = 3000;
const QA_IMAGE_MAX_WIDTH = 160;
const QA_IMAGE_MAX_HEIGHT = 240;

function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
  });
}

/**
 * @param {{text:string, image?:{url?:string,dataUri?:string}|null, brand?:string}} options
 */
function buildTextHtml({ text = '', image = null, brand = 'QQ 非官方指令机器人' }) {
  const source = image && (image.dataUri || image.url);
  const body = source ? `<div class="pic"><img id="pic" src="${esc(source)}" alt="" /></div>` : '';
  return `<!DOCTYPE html><html><head><meta charset="utf-8" /><style>
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; overflow: hidden; background: #ffffff; }
    body {
      width: ${CARD_WIDTH}px;
      font-family: "Microsoft YaHei", "PingFang SC", "Segoe UI", sans-serif;
      color: #111827; -webkit-font-smoothing: antialiased;
    }
    #wrap { width: ${CARD_WIDTH}px; }
    .bar {
      display: flex; align-items: center; gap: 6px;
      padding: 14px 18px 8px; font-size: 11px; color: #9ca3af;
    }
    .bar i { width: 6px; height: 6px; border-radius: 50%; background: #2563eb; display: block; }
    .body { padding: 0 18px; }
    .text {
      margin: 0; font-size: 14px; line-height: 1.72; white-space: pre-wrap;
      word-break: break-word; color: #111827;
    }
    .pic { margin-top: 10px; }
    .pic img { max-width: 100%; border-radius: 6px; display: block; }
    .foot {
      margin-top: 12px; padding: 9px 18px 14px; border-top: 1px solid #f3f4f6;
      display: flex; justify-content: space-between; font-size: 10.5px; color: #d1d5db;
    }
  </style></head><body>
    <div id="wrap">
      <div class="bar"><i></i>${esc(brand)}</div>
      <div class="body"><div class="text">${esc(text)}</div>${body}</div>
      <div class="foot">
        <span>QQ 非官方指令机器人</span>
        <span>${new Date().toLocaleString('zh-CN', { hour12: false })}</span>
      </div>
    </div>
  </body></html>`;
}

/** 等配图解码完成；失败时直接移除图片，不影响文字 */
function imageWaitScript() {
  return `new Promise((resolve) => {
    const pic = document.getElementById('pic');
    if (!pic) return resolve(true);
    if (pic.complete && pic.naturalWidth > 0) return resolve(true);
    const done = () => resolve(true);
    pic.addEventListener('load', done);
    pic.addEventListener('error', () => { pic.parentNode.removeChild(pic); resolve(true); });
    setTimeout(done, ${IMAGE_WAIT_MS});
  })`;
}

/** 把文字里的 http(s) 链接转成 Markdown 链接，保证在 QQ Markdown 消息里可点击 */
function linkifyMarkdown(text) {
  const raw = String(text || '');
  const re = /https?:\/\/[^\s<>"'，。；！？、）】》]+/gi;
  let out = '';
  let last = 0;
  let match;
  while ((match = re.exec(raw))) {
    out += raw.slice(last, match.index);
    const url = match[0];
    const label = url.replace(/[[\]]/g, '\\$&');
    out += `[${label}](${url})`;
    last = match.index + url.length;
  }
  out += raw.slice(last);
  return out;
}

/**
 * 生成问答图文 Markdown：图片在上、文字在下，QQ 客户端原生渲染成一条消息。
 * QQ Markdown 图片必须带 `#宽px #高px`，否则客户端只显示 alt 文本。
 * @param {{text?:string, imageUrl?:string, width?:number, height?:number}} options
 */
function buildQaMarkdown({ text = '', imageUrl = '', width = 0, height = 0 } = {}) {
  const url = String(imageUrl || '').trim();
  const raw = String(text || '').trim().replace(/\r\n/g, '\n');
  const body = linkifyMarkdown(raw).replace(/\n/g, '  \n');
  if (!url) return body;
  let w = Math.round(Number(width) || 0);
  let h = Math.round(Number(height) || 0);
  if (w > 0 && h > 0) {
    const scale = Math.min(1, QA_IMAGE_MAX_WIDTH / w, QA_IMAGE_MAX_HEIGHT / h);
    w = Math.max(1, Math.round(w * scale));
    h = Math.max(1, Math.round(h * scale));
  }
  const alt = w > 0 && h > 0 ? `图片 #${w}px #${h}px` : '图片';
  // 图片单独成段，文字在下一段；这样客户端一定把文字排到图片下方
  return `![${alt}](${url})\n\n${body}`;
}

/**
 * 把一段文字（可选带一张配图）渲染成 PNG。
 * @returns {Promise<Buffer|null>}
 */
async function renderTextImage({ text = '', image = null, brand = 'QQ 非官方指令机器人' } = {}) {
  const source = image && (image.dataUri || image.url);
  if (!String(text || '').trim() && !source) return null;
  return renderHtmlToPng({
    html: buildTextHtml({ text, image, brand }),
    width: CARD_WIDTH,
    maxHeight: MAX_HEIGHT,
    prepare: source ? imageWaitScript() : '',
    settleMs: 70
  });
}

module.exports = {
  renderTextImage,
  buildTextHtml,
  buildQaMarkdown,
  renderHtmlToPng,
  CARD_WIDTH,
  MAX_HEIGHT
};
