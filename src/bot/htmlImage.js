'use strict';

/**
 * HTML → PNG 渲染器。
 *
 * 关键限制：Electron 的 capturePage 只能截「窗口可视区」，而窗口高度会被系统
 * 压到屏幕工作区高度（1080p 机器上约 1040px）。所以这里不用「把窗口拉高再截整页」，
 * 而是固定一个小取景框，把页面内容按段上移、逐段截图，最后在页面内用 canvas 拼接成一张长图。
 * 这样图片高度只受内存限制，与屏幕分辨率无关。
 */

/** 取景框高度：小于任何常见工作区高度 */
const VIEWPORT_HEIGHT = 900;
const DEFAULT_WIDTH = 760;
const DEFAULT_MAX_HEIGHT = 20000;
const DEFAULT_SETTLE_MS = 70;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildStitchScript(chunks, requireComplete) {
  return `(async () => {
    const chunks = ${JSON.stringify(chunks)};
    if (!chunks.length) return '';
    const width = chunks[0].width;
    const height = chunks.reduce((sum, chunk) => sum + chunk.height, 0);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    let y = 0;
    for (const chunk of chunks) {
      const image = new Image();
      await new Promise((resolve) => {
        image.onload = resolve;
        image.onerror = resolve;
        image.src = chunk.data;
      });
      if (${requireComplete} && (image.naturalWidth !== chunk.width || image.naturalHeight !== chunk.height || chunk.width !== width)) return '';
      if (image.width) ctx.drawImage(image, 0, y, width, chunk.height);
      y += chunk.height;
    }
    return canvas.toDataURL('image/png');
  })()`;
}

/**
 * 把 HTML 渲染成 PNG。非 Electron 环境或渲染失败返回 null；严格模式的超高错误除外。
 *
 * @param {{
 *   html: string,
 *   width?: number,
 *   maxHeight?: number,
 *   requireComplete?: boolean, // 超出高度时抛出 ERR_IMAGE_TOO_TALL，不截断
 *   settleMs?: number,
 *   prepare?: string   // 截图前在页面里执行的 JS 表达式（用于等图片加载）
 * }} options
 * @returns {Promise<Buffer|null>}
 */
async function renderHtmlToPng({
  html,
  width = DEFAULT_WIDTH,
  maxHeight = DEFAULT_MAX_HEIGHT,
  requireComplete = false,
  settleMs = DEFAULT_SETTLE_MS,
  prepare = ''
} = {}) {
  if (!process.versions.electron) return null;
  if (!html) return null;

  let win = null;
  try {
    // eslint-disable-next-line global-require
    const { BrowserWindow } = require('electron');
    win = new BrowserWindow({
      width,
      height: VIEWPORT_HEIGHT,
      show: false,
      frame: false,
      backgroundColor: '#ffffff',
      webPreferences: { sandbox: true, contextIsolation: true }
    });
    win.webContents.setAudioMuted(true);

    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    if (prepare) {
      try {
        await win.webContents.executeJavaScript(prepare);
      } catch {
        /* 预处理失败不影响截图 */
      }
    }
    if (settleMs > 0) await sleep(settleMs);

    // 兜底：任何模板都保证有 #wrap（分块位移依赖它），并禁掉页面滚动条
    await win.webContents.executeJavaScript(`(() => {
      document.documentElement.style.overflow = 'hidden';
      document.body.style.overflow = 'hidden';
      if (document.getElementById('wrap')) return 1;
      const wrap = document.createElement('div');
      wrap.id = 'wrap';
      while (document.body.firstChild) wrap.appendChild(document.body.firstChild);
      document.body.appendChild(wrap);
      return 1;
    })()`);

    const metrics = await win.webContents.executeJavaScript(`(() => {
      const body = document.body;
      const wrap = document.getElementById('wrap');
      const contentHeight = Math.max(
        body ? body.getBoundingClientRect().height : 0,
        wrap ? wrap.getBoundingClientRect().height : 0
      );
      return {
        height: Math.ceil(contentHeight) + 2,
        viewport: Math.floor(window.innerHeight) || ${VIEWPORT_HEIGHT}
      };
    })()`);

    const needed = (Number(metrics.height) || 0) + 6;
    if (requireComplete && needed > maxHeight) {
      throw Object.assign(new Error('图片超过整图高度上限'), { code: 'ERR_IMAGE_TOO_TALL' });
    }
    const total = Math.min(needed, maxHeight);
    if (total <= 0) return null;
    const viewH = Math.max(200, Math.min(Number(metrics.viewport) || VIEWPORT_HEIGHT, VIEWPORT_HEIGHT));

    const completeSlice = (size, height) => size.width > 0 && size.height > 0 &&
      Math.abs(size.height - height * size.width / width) <= 1;

    // 一屏能放下：直接截，省掉拼接往返
    if (total <= viewH) {
      const image = await win.webContents.capturePage({ x: 0, y: 0, width, height: total });
      if (!image || image.isEmpty() || (requireComplete && !completeSlice(image.getSize(), total))) return null;
      return image.toPNG();
    }

    // 分块截图
    const chunks = [];
    let offset = 0;
    while (offset < total) {
      const sliceHeight = Math.min(viewH, total - offset);
      await win.webContents.executeJavaScript(`(() => {
        const wrap = document.getElementById('wrap');
        if (wrap) {
          wrap.style.transform = 'translateY(-${offset}px)';
        } else {
          window.scrollTo(0, ${offset});
        }
        return 1;
      })()`);
      await sleep(settleMs);

      const image = await win.webContents.capturePage({ x: 0, y: 0, width, height: sliceHeight });
      if (!image || image.isEmpty()) return null;
      const size = image.getSize();
      if (requireComplete && !completeSlice(size, sliceHeight)) return null;
      chunks.push({ data: image.toDataURL(), width: size.width, height: size.height });
      offset += sliceHeight;
    }

    if (chunks.length === 1) {
      const single = chunks[0].data.split(',')[1];
      return single ? Buffer.from(single, 'base64') : null;
    }

    const stitched = await win.webContents.executeJavaScript(buildStitchScript(chunks, requireComplete));
    if (!stitched || typeof stitched !== 'string' || !stitched.startsWith('data:image/png')) return null;
    return Buffer.from(stitched.split(',')[1], 'base64');
  } catch (error) {
    if (requireComplete && error?.code === 'ERR_IMAGE_TOO_TALL') throw error;
    return null;
  } finally {
    if (win) {
      try {
        win.destroy();
      } catch {
        /* ignore */
      }
    }
  }
}

module.exports = { renderHtmlToPng, DEFAULT_WIDTH, DEFAULT_MAX_HEIGHT, VIEWPORT_HEIGHT };
