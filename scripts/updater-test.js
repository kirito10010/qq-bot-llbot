'use strict';

/**
 * 自动更新回归测试（离线）：
 *  - 发布平台账号检测（slug = qq-bot-llbot）
 *  - 平台 / GitHub 更新源探测与版本选择
 *  - 群配置火影账号复用为平台更新检测账号
 *  - 后台自动下载、静默安装并重启的完整流程
 */

const assert = require('assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { EventEmitter } = require('node:events');

const results = [];
function ok(name, pass, detail) {
  results.push((pass ? 'PASS' : 'FAIL') + ' ' + name + (detail ? ` [${detail}]` : ''));
}

function startMockServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => { raw += chunk; });
      req.on('end', () => {
        const json = (status, obj) => {
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(obj));
        };
        const text = (status, body) => {
          res.writeHead(status, { 'Content-Type': 'text/yaml' });
          res.end(body);
        };
        if (req.url === '/api/release/public/qq-bot-llbot/latest.yml') {
          text(200, 'version: 1.0.6\npath: qq-bot-setup-1.0.6.exe\n');
          return;
        }
        if (req.url === '/github/latest.yml') {
          text(200, 'version: 1.0.5\npath: qq-bot-setup-1.0.5.exe\n');
          return;
        }
        if (req.url === '/api/auth/login' && req.method === 'POST') {
          let body = {};
          try { body = JSON.parse(raw || '{}'); } catch { /* ignore */ }
          if (body.username === 'demo' && body.password === 'secret') {
            json(200, { code: 200, data: { accessToken: 'tok-1' } });
          } else {
            json(200, { code: 1005, message: '密码错误', data: null });
          }
          return;
        }
        if (req.url === '/api/admin/release/project/list') {
          if (req.headers.authorization !== 'Bearer tok-1') {
            json(401, { code: 401, message: '未授权' });
            return;
          }
          json(200, {
            code: 200,
            data: [
              { id: 1, slug: 'naruto-launcher', latestTag: 'v9.0.0' },
              { id: 2, slug: 'qq-bot-llbot', latestTag: 'v1.0.6' }
            ]
          });
          return;
        }
        if (req.url && req.url.indexOf('/api/admin/release/list') === 0) {
          if (req.headers.authorization !== 'Bearer tok-1') {
            json(401, { code: 401, message: '未授权' });
            return;
          }
          json(200, {
            code: 200,
            data: {
              records: [{ id: 100, tag: 'v1.0.6', title: 'Version 1.0.6', status: 1, latest: true }]
            }
          });
          return;
        }
        if (req.url === '/api/admin/release/100') {
          if (req.headers.authorization !== 'Bearer tok-1') {
            json(401, { code: 401, message: '未授权' });
            return;
          }
          json(200, {
            code: 200,
            data: { id: 100, tag: 'v1.0.6', notes: 'QQ机器人更新说明：自动更新测试' }
          });
          return;
        }
        json(404, { code: 404, message: 'not found' });
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

let quitCalls = [];
let feedUrls = [];
let fakeUpdater = null;

const electronStub = {
  app: {
    isPackaged: true,
    getVersion: () => '1.0.5'
  }
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return electronStub;
  if (request === 'electron-updater') return { autoUpdater: fakeUpdater };
  return originalLoad.apply(this, arguments);
};

async function main() {
  const mock = await startMockServer();
  const base = `http://127.0.0.1:${mock.port}`;
  process.env.QQBOT_PLATFORM_BASE = `${base}/api`;
  process.env.QQBOT_GITHUB_FEED = `${base}/github`;
  process.env.QQBOT_UPDATE_TEST = '1';

  const platform = require('../src/main/platformRelease');

  const feeds = platform.defaultFeeds();
  ok(
    '平台更新源使用 qq-bot-llbot，不是 naruto-launcher',
    feeds[0].url === `${base}/api/release/public/qq-bot-llbot` &&
      feeds.some((f) => f.name === 'GitHub 直连'),
    feeds[0].url
  );

  const selection = await platform.selectFeed(feeds, { timeoutMs: 2000 });
  ok('多源探测选择版本更高的发布平台', selection && selection.feed.name === '发布平台' && selection.version === '1.0.6');

  const release = await platform.fetchPlatformRelease({
    account: 'demo',
    password: 'secret',
    timeoutMs: 2000
  });
  ok(
    '平台账号登录读取 qq-bot-llbot 最新版本与说明',
    release && release.version === '1.0.6' && release.project === 'qq-bot-llbot' && /自动更新测试/.test(release.notes),
    release && `${release.project} v${release.version}`
  );

  let badError = '';
  try {
    await platform.fetchPlatformRelease({ account: 'demo', password: 'bad', timeoutMs: 2000 });
  } catch (err) {
    badError = err.message;
  }
  ok('平台密码错误返回可读原因', /平台登录失败/.test(badError) && /密码错误/.test(badError), badError);

  // 火影数据里保存的站点账号可复用给更新检测
  const { GroupStore } = require('../src/bot/groupStore');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbot-updater-test-'));
  try {
    const store = new GroupStore({
      dir: path.join(tmpDir, 'groups'),
      indexFile: path.join(tmpDir, 'groups.json'),
      logger: { info() {}, warn() {}, error() {} },
      getDefaults: () => ({ groupEnabled: true, allowActiveMessage: true, prefix: '#' }),
      cipher: null
    });
    store.setNarutoAccount('123456', { username: 'demo', password: 'secret', organizationId: 1 });
    const creds = store.getNarutoCredentials();
    ok(
      '复用后台火影站点账号作为平台检测账号',
      creds && creds.username === 'demo' && creds.password === 'secret' && creds.groupOpenid === '123456'
    );
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  // 自动更新流程（桩 electron-updater）
  fakeUpdater = new EventEmitter();
  fakeUpdater.autoDownload = true;
  fakeUpdater.disableWebInstaller = false;
  fakeUpdater.forceDevUpdateConfig = false;
  fakeUpdater.setFeedURL = (opts) => { feedUrls.push(opts && opts.url); };
  fakeUpdater.checkForUpdates = async () => {
    setImmediate(() => fakeUpdater.emit('update-available', { version: '1.0.6' }));
    return { isUpdateAvailable: true };
  };
  fakeUpdater.downloadUpdate = async () => {
    setTimeout(() => fakeUpdater.emit('update-downloaded', { version: '1.0.6' }), 20);
  };
  fakeUpdater.quitAndInstall = (silent, forceRun) => {
    quitCalls.push([silent, forceRun]);
  };

  const updater = require('../src/main/updater');
  const logs = [];
  const logger = {
    info: (m) => logs.push(`INFO ${m}`),
    warn: (m) => logs.push(`WARN ${m}`),
    error: (m) => logs.push(`ERROR ${m}`)
  };
  updater.init({
    logger,
    getPlatformCredentials: () => ({ username: 'demo', password: 'secret', groupOpenid: '123456' })
  });
  await updater.checkNow();
  await new Promise((resolve) => setTimeout(resolve, 1700));
  updater.stop();
  mock.server.close();

  ok('选中发布平台更新源', feedUrls.length > 0 && feedUrls[0] === `${base}/api/release/public/qq-bot-llbot`, JSON.stringify(feedUrls));
  ok(
    '后台自动更新复用平台账号并输出日志',
    logs.some((line) => /平台账号检测（群 123456）: v1\.0\.6（含更新说明）/.test(line)),
    logs.filter((line) => /平台账号检测/.test(line)).join(' | ')
  );
  ok('发现新版本并后台下载', logs.some((line) => /发现新版本 v1\.0\.6/.test(line)) && logs.some((line) => /开始后台下载/.test(line)));
  ok('下载完成后静默安装并重启', quitCalls.length === 1 && quitCalls[0][0] === true && quitCalls[0][1] === true, JSON.stringify(quitCalls));
  ok('自动更新过程无错误', !logs.some((line) => /^ERROR /.test(line)) && !logs.some((line) => /自动更新失败|检查更新失败/.test(line)));
}

main()
  .catch((err) => {
    results.push(`FAIL 测试异常: ${err && err.stack ? err.stack : err}`);
  })
  .then(() => {
    results.forEach((line) => console.log(line));
    const failed = results.filter((line) => line.indexOf('FAIL') === 0).length;
    if (failed) {
      console.log(`FAILED ${failed}`);
      process.exitCode = 1;
    } else {
      console.log(`ALL PASS (${results.length})`);
    }
    process.exit(process.exitCode || 0);
  });
