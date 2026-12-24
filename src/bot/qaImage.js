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
    this._bufferB64 = new WeakMap();
    this._cacheLimitBytes = 12 * 1024 * 1024;
    this._cacheLimitFileBytes = 3 * 1024 * 1024;
  }

  _entryBytes(entry) {
    return (entry.buffer ? entry.buffer.length : 0) + (entry.b64 ? entry.b64.length : 0);
  }

  _trimFileCache() {
    while (this._fileCacheBytes > this._cacheLimitBytes && this._fileCache.size > 1) {
      const oldest = this._fileCache.keys().next().value;
      const old = this._fileCache.get(oldest);
      this._fileCache.delete(oldest);
      this._fileCacheBytes -= old ? this._entryBytes(old) : 0;
    }
  }

  _readFileEntry(file) {
    const stat = fs.statSync(file);
    const key = `${stat.mtimeMs}:${stat.size}`;
    const cached = this._fileCache.get(file);
    if (cached && cached.key === key) return cached;
    const buffer = fs.readFileSync(file);
    const entry = { key, buffer, b64: '' };
    if (buffer.length <= this._cacheLimitFileBytes) {
      if (cached) {
        this._fileCache.delete(file);
        this._fileCacheBytes -= this._entryBytes(cached);
      }
      this._fileCache.set(file, entry);
      this._fileCacheBytes += this._entryBytes(entry);
      this._trimFileCache();
    }
    return entry;
  }

  _readFile(file) {
    return this._readFileEntry(file).buffer;
  }

  _readBase64(file) {
    const entry = this._readFileEntry(file);
    if (!entry.b64) {
      entry.b64 = entry.buffer.toString('base64');
      if (this._fileCache.get(file) === entry) {
        this._fileCacheBytes += entry.b64.length;
        this._trimFileCache();
      }
    }
    return entry.b64;
  }

  _base64OfBuffer(buffer) {
    let value = this._bufferB64.get(buffer);
    if (!value) {
      value = buffer.toString('base64');
      this._bufferB64.set(buffer, value);
    }
    return value;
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
    if (!file) return null;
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
      return { dataUri: `data:${mime};base64,${this._readBase64(file)}` };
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
        data: { file: `base64://${this._base64OfBuffer(buffer)}` }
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
      if (!file) return { ok: false, message: '图片文件不存在' };
      let entry;
      try {
        entry = this._readFileEntry(file);
      } catch (err) {
        if (err && err.code === 'ENOENT') return { ok: false, message: '图片文件不存在' };
        throw err;
      }
      if (!entry.buffer.length) return { ok: false, message: '图片内容为空' };
      if (!entry.b64) {
        entry.b64 = entry.buffer.toString('base64');
        if (this._fileCache.get(file) === entry) {
          this._fileCacheBytes += entry.b64.length;
          this._trimFileCache();
        }
      }
      return {
        ok: true,
        fileInfo: {
          type: 'image',
          data: { file: `base64://${entry.b64}` }
        }
      };
    } catch (err) {
      this.logger.warn(`读取问答图片失败: ${err.message}`);
      return { ok: false, message: err.message || '图片读取失败' };
    }
  }
}

module.exports = { QaImage };
