'use strict';

const crypto = require('node:crypto');
const path = require('node:path');

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_IMAGE_EDGE = 1280;
const JPEG_QUALITY = 84;
const SAFE_IMAGE_NAME = /^[\p{L}\p{N}_-][\p{L}\p{N}._-]*$/u;
const IMAGE_MIME_EXT = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/bmp': '.bmp'
};

function isSafeImageName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 160 && SAFE_IMAGE_NAME.test(name);
}

function sanitizeImageBaseName(name) {
  let base = path.basename(String(name || '').replace(/\\/g, '/'));
  base = base.replace(/\.[A-Za-z0-9]{1,5}$/, '');
  try {
    base = base.normalize('NFKC');
  } catch {
    /* ignore normalize failure */
  }
  base = base
    .replace(/[\s\\/:*?"<>|]+/g, '-')
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  return (base || 'image').slice(0, 40).replace(/-+$/g, '') || 'image';
}

/** 生成统一的图片文件名：时间-原始名称摘要-随机串.扩展名 */
function formatImageFileName(originalName, mime, now = new Date()) {
  const ext = IMAGE_MIME_EXT[mime] || '.png';
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(
    now.getMinutes()
  )}${pad(now.getSeconds())}`;
  const rand = crypto.randomBytes(2).toString('hex');
  return `${stamp}-${sanitizeImageBaseName(originalName)}-${rand}${ext}`;
}

function _getNativeImage() {
  try {
    const electron = require('electron');
    if (electron && electron.nativeImage && typeof electron.nativeImage.createFromBuffer === 'function') {
      return electron.nativeImage;
    }
  } catch {
    /* headless / non-Electron 环境 */
  }
  return null;
}

function _hasAlpha(image) {
  try {
    const bitmap = image.toBitmap();
    if (!bitmap || !bitmap.length) return false;
    for (let i = 3; i < bitmap.length; i += 4) {
      if (bitmap[i] !== 255) return true;
    }
  } catch {
    /* ignore */
  }
  return false;
}

/**
 * 压缩并限制图片尺寸（Electron 环境使用 nativeImage；无环境时保留原图）。
 * GIF 保留原样以免丢失动画。
 * @returns {{buffer: Buffer, mime: string, ext: string, optimized: boolean}}
 */
function optimizeImageBuffer(buffer, mime) {
  const original = { buffer, mime, ext: IMAGE_MIME_EXT[mime] || '.png', optimized: false };
  if (!IMAGE_MIME_EXT[mime] || mime === 'image/gif') return original;

  const nativeImage = _getNativeImage();
  if (!nativeImage) return original;

  let image;
  try {
    image = nativeImage.createFromBuffer(buffer);
  } catch {
    return original;
  }
  if (!image || image.isEmpty()) return original;

  const size = image.getSize();
  const width = Number(size.width) || 0;
  const height = Number(size.height) || 0;
  if (!width || !height) return original;

  const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(width, height));
  if (mime === 'image/webp' && scale === 1 && buffer.length <= 600 * 1024) return original;

  let working = image;
  if (scale < 1) {
    working = image.resize({
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
      quality: 'good'
    });
  }

  let output;
  let outputMime;
  if (_hasAlpha(working)) {
    output = working.toPNG();
    outputMime = 'image/png';
  } else {
    output = working.toJPEG(JPEG_QUALITY);
    outputMime = 'image/jpeg';
  }
  if (!output || !output.length) return original;
  if (scale === 1 && output.length >= buffer.length) return original;

  return {
    buffer: output,
    mime: outputMime,
    ext: IMAGE_MIME_EXT[outputMime] || '.jpg',
    optimized: true
  };
}

module.exports = {
  MAX_IMAGE_BYTES,
  MAX_IMAGE_EDGE,
  IMAGE_MIME_EXT,
  isSafeImageName,
  sanitizeImageBaseName,
  formatImageFileName,
  optimizeImageBuffer
};
