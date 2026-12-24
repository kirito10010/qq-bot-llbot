'use strict';

/**
 * 后台自动更新（Electron 主进程）。
 *
 * - 启动后和每 10 分钟检测一次；
 * - 更新源：发布平台（qq-bot-llbot）+ GitHub 直链，选择版本号更高的源；
 * - 平台账号：复用后台「火影数据」里保存的站点账号，登录平台读取最新版本与说明；
 * - 发现新版本后自动下载、静默安装并重启，不弹确认框；
 * - 下载失败时自动切换到另一个更新源重试。
 */

const { app } = require('electron');
const { autoUpdater } = require('electron-updater');
const platform = require('./platformRelease');

const PROBE_TIMEOUT = 5000;
const DOWNLOAD_RETRY_LIMIT = 2;
const INSTALL_DELAY = 1200;

let logger = { info() {}, warn() {}, error() {} };
let getPlatformCredentials = () => null;
let initialized = false;
let initialTimer = null;
let intervalTimer = null;

let checking = false;
let downloading = false;
let installing = false;
let operationErrorHandled = false;
let feedOrder = [];
let feedIndex = 0;
let currentFeed = null;
let retryCount = 0;
let installTimer = null;

function log(level, message, meta) {
  try {
    const fn = logger && typeof logger[level] === 'function' ? logger[level] : logger && logger.info;
    if (typeof fn === 'function') fn.call(logger, message, meta);
  } catch {
    /* ignore logging errors */
  }
}

function errText(err) {
  return err && err.message ? err.message : String(err || '未知错误');
}

function applyFeed(feed) {
  autoUpdater.setFeedURL({ provider: 'generic', url: feed.url });
}

async function fetchPlatformInfo() {
  let credentials = null;
  try {
    credentials = typeof getPlatformCredentials === 'function' ? getPlatformCredentials() : null;
  } catch (err) {
    log('warn', `[update] 读取平台账号失败: ${errText(err)}`);
    credentials = null;
  }
  if (!credentials || !credentials.username || !credentials.password) {
    log('info', '[update] 未配置发布平台账号，跳过平台账号检测');
    return null;
  }
  try {
    const info = await platform.fetchPlatformRelease({
      account: credentials.username,
      password: credentials.password,
      timeoutMs: PROBE_TIMEOUT
    });
    if (info && info.version) {
      const from = credentials.groupOpenid ? `（群 ${credentials.groupOpenid}）` : '';
      log(
        'info',
        `[update] 平台账号检测${from}: v${info.version}${info.notes ? '（含更新说明）' : ''}`
      );
    }
    return info;
  } catch (err) {
    log('warn', `[update] 平台账号检测失败: ${errText(err)}`);
    return null;
  }
}

async function switchFeedAndRetry(reason) {
  if (retryCount >= DOWNLOAD_RETRY_LIMIT) return false;
  if (!feedOrder.length || feedIndex >= feedOrder.length - 1) return false;
  retryCount += 1;
  feedIndex += 1;
  currentFeed = feedOrder[feedIndex];
  log('warn', `[update] ${reason}，切换更新源重试 → ${currentFeed.name}`);
  operationErrorHandled = false;
  applyFeed(currentFeed);
  try {
    await autoUpdater.checkForUpdates();
  } catch (err) {
    handleError(err);
  }
  return true;
}

function handleError(err) {
  if (operationErrorHandled || installing) return;
  operationErrorHandled = true;
  const message = errText(err);
  const canRetry = retryCount < DOWNLOAD_RETRY_LIMIT && feedIndex < feedOrder.length - 1;
  if (downloading) {
    downloading = false;
    if (canRetry) {
      // 延后一拍再重置闸门，避免同一个失败的 error 事件 + Promise reject 触发两次重试
      setTimeout(() => {
        operationErrorHandled = false;
        void switchFeedAndRetry(`下载失败（${message}）`);
      }, 0);
      return;
    }
    log('warn', `[update] 后台自动更新失败，下次检测重试: ${message}`);
    operationErrorHandled = false;
    return;
  }
  if (canRetry) {
    setTimeout(() => {
      operationErrorHandled = false;
      void switchFeedAndRetry(`检查更新失败（${message}）`);
    }, 0);
    return;
  }
  log('warn', `[update] 检查更新失败: ${message}`);
  operationErrorHandled = false;
}

async function runCheck() {
  if (checking || downloading || installing) return;
  checking = true;
  operationErrorHandled = false;
  retryCount = 0;
  void fetchPlatformInfo();
  try {
    const feeds = platform.defaultFeeds();
    const selection = await platform.selectFeed(feeds, { timeoutMs: PROBE_TIMEOUT });
    if (!selection) {
      log('warn', '[update] 所有更新源均不可用，本次跳过更新检查');
      return;
    }
    currentFeed = selection.feed;
    feedOrder = [selection.feed].concat(
      feeds.filter((feed) => feed.url !== selection.feed.url)
    );
    feedIndex = 0;
    applyFeed(currentFeed);
    log('info', `[update] 选中更新源: ${currentFeed.name}（v${selection.version}）`);
    await autoUpdater.checkForUpdates();
  } catch (err) {
    handleError(err);
  } finally {
    checking = false;
  }
}

function onUpdateAvailable(info) {
  if (downloading || installing) return;
  downloading = true;
  operationErrorHandled = false;
  const latest = info && info.version ? info.version : '';
  log('info', `[update] 发现新版本 v${latest}（当前 v${app.getVersion()}），开始后台下载`);
  autoUpdater.downloadUpdate().catch((err) => handleError(err));
}

function onUpdateDownloaded(info) {
  downloading = false;
  installing = true;
  operationErrorHandled = false;
  const latest = info && info.version ? info.version : '';
  log('info', `[update] 更新包下载完成 v${latest}，自动安装并重启`);
  if (installTimer) {
    clearTimeout(installTimer);
    installTimer = null;
  }
  installTimer = setTimeout(() => {
    installTimer = null;
    try {
      autoUpdater.quitAndInstall(true, true);
    } catch (err) {
      log('warn', `[update] 静默安装失败，尝试普通安装: ${errText(err)}`);
      try {
        autoUpdater.quitAndInstall(false, true);
      } catch (err2) {
        log('error', `[update] 自动安装失败: ${errText(err2)}`);
        installing = false;
      }
    }
  }, INSTALL_DELAY);
  if (installTimer && typeof installTimer.unref === 'function') installTimer.unref();
}

function bindEvents() {
  autoUpdater.on('checking-for-update', () => log('info', '[update] 正在检查更新...'));
  autoUpdater.on('update-not-available', () => {
    downloading = false;
    log('info', '[update] 当前已是最新版本');
  });
  autoUpdater.on('update-available', onUpdateAvailable);
  autoUpdater.on('update-downloaded', onUpdateDownloaded);
  autoUpdater.on('error', handleError);
}

function init(opts = {}) {
  logger = opts.logger || logger;
  getPlatformCredentials = opts.getPlatformCredentials || getPlatformCredentials;

  const testMode = process.env.QQBOT_UPDATE_TEST === '1';
  if (!app.isPackaged && !testMode) {
    log('info', '[update] 开发模式，跳过自动更新检查');
    return;
  }
  if (!initialized) {
    bindEvents();
    initialized = true;
  }
  if (testMode) {
    try {
      autoUpdater.forceDevUpdateConfig = true;
    } catch {
      /* ignore */
    }
  }
  autoUpdater.autoDownload = false;
  autoUpdater.disableWebInstaller = true;

  const initialDelay =
    Number(process.env.QQBOT_UPDATE_INITIAL_MS) > 0
      ? Number(process.env.QQBOT_UPDATE_INITIAL_MS)
      : 6000;
  const interval =
    Number(process.env.QQBOT_UPDATE_INTERVAL_MS) > 0
      ? Number(process.env.QQBOT_UPDATE_INTERVAL_MS)
      : 10 * 60 * 1000;

  if (initialTimer) clearTimeout(initialTimer);
  initialTimer = setTimeout(() => {
    initialTimer = null;
    runCheck();
  }, initialDelay);
  if (initialTimer && typeof initialTimer.unref === 'function') initialTimer.unref();

  if (intervalTimer) clearInterval(intervalTimer);
  intervalTimer = setInterval(() => {
    runCheck();
  }, interval);
  if (intervalTimer && typeof intervalTimer.unref === 'function') intervalTimer.unref();
}

function stop() {
  if (initialTimer) clearTimeout(initialTimer);
  if (intervalTimer) clearInterval(intervalTimer);
  if (installTimer) clearTimeout(installTimer);
  initialTimer = null;
  intervalTimer = null;
  installTimer = null;
}

module.exports = { init, checkNow: runCheck, stop };
