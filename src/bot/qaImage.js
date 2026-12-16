'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * OneBot 11 图片素材处理。
 * 直接构造 image 消息段：本地 / 动态生成的图片转 base64://，网络图片传 URL 让 LLBot 下载。
 */
class QaImage {
  /**
   * @param {{getApi:()=>any, logger:any, paths:any}} options
   */
  constructor({ getApi, logger, paths }) {
    this.getApi = getApi;
    this.logger = logger;
    this.paths = paths;
    this._fileCache = new Map();
    this._fileCacheBytes = 0;
  }

  _readFile(file) {
    const stat = fs.statSync(file);
    const key = `${stat.mtimeMs}:${stat.size}`;
    const cached = this._fileCache.get(file);
    if (cached && cached.key === key) return cached.buffer;
    const buffer = fs.readFileSync(file);
    if (buffer.length <= 3 * 1024 * 1024) {
      if (cached) this._fileCacheBytes -= cached.buffer.length;
      this._fileCache.delete(file);
      this._fileCache.set(file, { key, buffer });
      this._fileCacheBytes += buffer.length;
      while (this._fileCacheBytes > 32 * 1024 * 1024 && this._fileCache.size > 1) {
        const oldest = this._fileCache.keys().next().value;
        const entry = this._fileCache.get(oldest);
        this._fileCache.delete(oldest);
        this._fileCacheBytes -= entry ? entry.buffer.length : 0;
      }
    }
    return buffer;
  }

  _fileOf(image) {
    const relative = String(image.path || '').replace(/^qa\//, '');
    const file = path.join(this.paths.qaImagesDir, relative);
    const root = path.resolve(this.paths.qaImagesDir);
    if (!path.resolve(file).startsWith(root)) return null;
    return file;
  }

  /**
   * 取配图给渲染器用的来源：远程图返回 url，本地图返回 dataUri。
   * @param {{type?:string,url?:string,path?:string,name?:string}|null} image
   * @returns {{url:string}|{dataUri:string}|null}
   */
  sourceOf(image) {
    if (!image) return null;
    if (image.type === 'url') return image.url ? { url: image.url } : null;
    const file = this._fileOf(image);
    if (!file || !fs.existsSync(file)) return null;
    try {
      const ext = path.extname(file).slice(1).toLowerCase();
      const mime =
        {
          png: 'image/png',
          jpg: 'image/jpeg',
          jpeg: 'image/jpeg',
          gif: 'image/gif',
          webp: 'image/webp',
          bmp: 'image/bmp'
        }[ext] || 'image/png';
      return { dataUri: `data:${mime};base64,${this._readFile(file).toString('base64')}` };
    } catch {
      return null;
    }
  }

  /** 兼容旧调用：素材变化时无需额外清理 */
  invalidate() {}

  /** 直接构造内存图片的 OneBot image 消息段 */
  async ensureBuffer(ctx, buffer, fileName = 'image.png') {
    if (!buffer || !buffer.length) return { ok: false, message: '图片内容为空' };
    const api = this.getApi();
    if (!api) return { ok: false, message: 'LLBot 尚未连接' };
    return {
      ok: true,
      fileInfo: {
        type: 'image',
        data: { file: `base64://${buffer.toString('base64')}` }
      },
      name: fileName
    };
  }

  /**
   * 把问答 / 定时任务配置的图片转成 OneBot image 消息段。
   * @returns {Promise<{ok:boolean, fileInfo?:any, message?:string}>}
   */
  async ensureFileInfo(ctx, image) {
    if (!image) return { ok: false, message: '未配置图片' };
    const api = this.getApi();
    if (!api) return { ok: false, message: 'LLBot 尚未连接' };

    try {
      if (image.type === 'url') {
        const url = String(image.url || '').trim();
        if (!/^https?:\/\//i.test(url)) return { ok: false, message: '图片链接不合法' };
        return { ok: true, fileInfo: { type: 'image', data: { file: url } } };
      }

      const file = this._fileOf(image);
      if (!file || !fs.existsSync(file)) return { ok: false, message: '图片文件不存在' };
      const buffer = this._readFile(file);
      if (!buffer.length) return { ok: false, message: '图片内容为空' };
      return {
        ok: true,
        fileInfo: {
          type: 'image',
          data: { file: `base64://${buffer.toString('base64')}` }
        }
      };
    } catch (err) {
      this.logger.warn(`读取问答图片失败: ${err.message}`);
      return { ok: false, message: err.message || '图片读取失败' };
    }
  }
}

module.exports = { QaImage };
