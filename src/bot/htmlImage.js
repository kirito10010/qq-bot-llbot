'use strict';

const os = require('node:os');

/**
 * HTML → PNG 渲染器。
 *
 * 关键限制：Electron 的 capturePage 只能截「窗口可视区」，而窗口高度会被系统
 * 压到屏幕工作区高度（1080p 机器上约 1040px）。所以这里不用「把窗口拉高再截整页」，
 * 而是固定一个小取景框，把页面内容按段上移、逐段截图，最后在页面内用 canvas 拼接成一张长图。
 * 这样图片高度只受内存限制，与屏幕分辨率无关。
 *
 * 性能优化：
 * - 复用一个隐藏 BrowserWindow，避免每次出图都重新创建窗口；
 * - 所有渲染进入同一个串行队列，避免并发截图互相干扰；
 * - 支持提前预热窗口，第一条图片指令无需再等窗口初始化。
 */

/** 取景框高度：小于任何常见工作区高度 */
const VIEWPORT_HEIGHT = 900;
const DEFAULT_WIDTH = 760;
const DEFAULT_MAX_HEIGHT = 20000;
const DEFAULT_SETTLE_MS = 70;
// 低内存机器更早释放隐藏渲染窗口，普通电脑保留更久以提升连续出图速度
const SHARED_IDLE_MS = os.totalmem() <= 3 * 1024 ** 3 ? 10_000 : 30_000;

let sharedWin = null;
let sharedIdleTimer = null;
let renderQueue = Promise.resolve();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clearIdleTimer() {
  if (sharedIdleTimer) {
    clearTimeout(sharedIdleTimer);
    sharedIdleTimer = null;
  }
}

function destroySharedWindow() {
  clearIdleTimer();
  if (sharedWin) {
    try {
      if (!sharedWin.isDestroyed()) sharedWin.destroy();
    } catch {
      /* ignore */
    }
    sharedWin = null;
  }
}

function scheduleIdleDestroy() {
  clearIdleTimer();
  sharedIdleTimer = setTimeout(() => {
    sharedIdleTimer = null;
    destroySharedWindow();
  }, SHARED_IDLE_MS);
  if (typeof sharedIdleTimer.unref === 'function') sharedIdleTimer.unref();
}

function getSharedWindow(width) {
  clearIdleTimer();
  // eslint-disable-next-line global-require
  const { BrowserWindow } = require('electron');
  if (sharedWin && !sharedWin.isDestroyed()) {
    try {
      const [currentWidth, currentHeight] = sharedWin.getContentSize();
      if (currentWidth !== width || currentHeight !== VIEWPORT_HEIGHT) {
        sharedWin.setContentSize(width, VIEWPORT_HEIGHT);
      }
    } catch {
      /* ignore resize error */
    }
    return sharedWin;
  }
  const win = new BrowserWindow({
    width,
    height: VIEWPORT_HEIGHT,
    show: false,
    frame: false,
    backgroundColor: '#ffffff',
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      backgroundThrottling: false
    }
  });
  win.webContents.setAudioMuted(true);
  win.on('closed', () => {
    if (sharedWin === win) sharedWin = null;
  });
  sharedWin = win;
  return win;
}

function enqueueRender(task) {
  const run = renderQueue.then(task, task);
  renderQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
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

async function renderWithSharedWindow({
  html,
  width = DEFAULT_WIDTH,
  maxHeight = DEFAULT_MAX_HEIGHT,
  requireComplete = false,
  settleMs = DEFAULT_SETTLE_MS,
  prepare = ''
} = {}) {
  const win = getSharedWindow(width);
  try {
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
      // 等待页面完成两帧绘制，避免隐藏窗口在宽表格下截到上一帧导致拼接错位
      await win.webContents.executeJavaScript(
        'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(1))))'
      );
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
  }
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
async function renderHtmlToPng({ html, ...options } = {}) {
  if (!process.versions.electron) return null;
  if (!html) return null;
  try {
    return await enqueueRender(() => renderWithSharedWindow({ html, ...options }));
  } finally {
    scheduleIdleDestroy();
  }
}

/** 提前创建并加载隐藏渲染窗口，减少第一次出图等待 */
async function prewarmHtmlRenderer({ width = DEFAULT_WIDTH } = {}) {
  if (!process.versions.electron) return false;
  try {
    return await enqueueRender(async () => {
      try {
        const win = getSharedWindow(width);
        const url = win.webContents.getURL();
        if (url && url.startsWith('data:text/html')) return true;
        await win.loadURL(
          `data:text/html;charset=utf-8,${encodeURIComponent('<!DOCTYPE html><html><body style="margin:0;background:#fff"></body></html>')}`
        );
        return true;
      } catch {
        return false;
      }
    });
  } finally {
    scheduleIdleDestroy();
  }
}

module.exports = {
  renderHtmlToPng,
  prewarmHtmlRenderer,
  DEFAULT_WIDTH,
  DEFAULT_MAX_HEIGHT,
  VIEWPORT_HEIGHT
};
