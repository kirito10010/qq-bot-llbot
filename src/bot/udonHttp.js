'use strict';

const https = require('node:https');
const zlib = require('node:zlib');

const ORIGIN = 'https://udonwiki.net';
const TIMEOUT_MS = 8_000;
// 复用 TLS 连接，避免每次查榜/查忍者都重新握手
const agent = new https.Agent({
  keepAlive: true,
  maxSockets: 8,
  maxFreeSockets: 4,
  keepAliveMsecs: 30_000
});

function requestJson(path, { maxBytes = 2 * 1024 * 1024, signal, timeoutMs = TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, ORIGIN);
    if (url.origin !== ORIGIN || url.username || url.password) throw new Error('乌冬图鉴来源无效');

    const req = https.get(
      url,
      {
        agent,
        signal,
        headers: {
          Accept: 'application/json',
          'Accept-Encoding': 'gzip, deflate, br'
        }
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          res.destroy();
          reject(new Error('乌冬图鉴请求失败'));
          return;
        }

        const encoding = String(res.headers['content-encoding'] || '').trim().toLowerCase();
        let stream = res;
        if (encoding === 'gzip') stream = res.pipe(zlib.createGunzip());
        else if (encoding === 'deflate') stream = res.pipe(zlib.createInflate());
        else if (encoding === 'br') stream = res.pipe(zlib.createBrotliDecompress());

        let size = 0;
        const chunks = [];
        let settled = false;
        const fail = (err) => {
          if (settled) return;
          settled = true;
          try {
            req.destroy(err);
          } catch {
            /* ignore */
          }
          reject(err);
        };

        res.on('error', fail);
        stream.on('error', fail);
        stream.on('data', (chunk) => {
          size += chunk.length;
          if (size > maxBytes) fail(new Error('乌冬图鉴响应过大'));
          else chunks.push(chunk);
        });
        stream.on('end', () => {
          if (settled) return;
          settled = true;
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch {
            reject(new Error('乌冬图鉴响应格式异常'));
          }
        });
      }
    );
    const timer = setTimeout(() => req.destroy(new Error('乌冬图鉴请求超时')), timeoutMs);
    req.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    req.on('close', () => clearTimeout(timer));
  });
}

module.exports = { requestJson };
