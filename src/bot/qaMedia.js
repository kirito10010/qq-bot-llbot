'use strict';

const fs = require('node:fs');
const path = require('node:path');

const { isSafeImageName, IMAGE_MIME_EXT } = require('./imageUpload');

const IMAGE_EXTENSIONS = new Set(Object.values(IMAGE_MIME_EXT));
const DEFAULT_CLEANUP_GRACE_MS = 10 * 60 * 1000;

/** 收集问答与定时任务里引用到的本地图片文件名（不带 qa/ 前缀） */
function collectReferencedImages(qaEntries, tasks) {
  const names = new Set();
  for (const item of [...(Array.isArray(qaEntries) ? qaEntries : []), ...(Array.isArray(tasks) ? tasks : [])]) {
    const image = item && item.image;
    if (!image || image.type !== 'file') continue;
    const raw = String(image.path || '').replace(/^qa\//, '');
    if (raw) names.add(raw);
  }
  return names;
}

/**
 * 删除 qaImagesDir 下没有被任何问答/定时任务引用的图片文件。
 * graceMs 内的新文件保留，避免误删刚上传但还没保存进条目的图片。
 */
function cleanupOrphanImages(imagesDir, referenced, { graceMs = DEFAULT_CLEANUP_GRACE_MS, now = Date.now() } = {}) {
  let removed = 0;
  let bytes = 0;
  let entries;
  try {
    entries = fs.readdirSync(imagesDir, { withFileTypes: true });
  } catch {
    return { removed, bytes };
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const name = entry.name;
    if (!isSafeImageName(name)) continue;
    if (!IMAGE_EXTENSIONS.has(path.extname(name).toLowerCase())) continue;
    if (referenced.has(name)) continue;
    const file = path.join(imagesDir, name);
    try {
      const stat = fs.statSync(file);
      if (now - stat.mtimeMs < graceMs) continue;
      fs.unlinkSync(file);
      removed += 1;
      bytes += stat.size;
    } catch {
      /* 文件可能已被删除或无权限，跳过 */
    }
  }
  return { removed, bytes };
}

module.exports = { IMAGE_EXTENSIONS, DEFAULT_CLEANUP_GRACE_MS, collectReferencedImages, cleanupOrphanImages };
