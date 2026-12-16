'use strict';

const https = require('node:https');
const ORIGIN = 'https://udonwiki.net';
const TIMEOUT_MS = 8_000;

function requestJson(path, { maxBytes = 2 * 1024 * 1024, signal, timeoutMs = TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, ORIGIN);
    if (url.origin !== ORIGIN || url.username || url.password) throw new Error('乌冬图鉴来源无效');
    const req = https.get(url, { signal, headers: { Accept: 'application/json' } }, (res) => {
      if (res.statusCode !== 200) {
        res.destroy();
        reject(new Error('乌冬图鉴请求失败'));
        return;
      }
      let size = 0;
      const chunks = [];
      res.on('error', reject);
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) req.destroy(new Error('乌冬图鉴响应过大'));
        else chunks.push(chunk);
      });
      res.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          reject(new Error('乌冬图鉴响应格式异常'));
        }
      });
    });
    const timer = setTimeout(() => req.destroy(new Error('乌冬图鉴请求超时')), timeoutMs);
    req.on('error', reject);
    req.on('close', () => clearTimeout(timer));
  });
}

module.exports = { requestJson };
