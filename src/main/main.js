'use strict';

const os = require('node:os');
const path = require('node:path');
const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  nativeImage,
  safeStorage,
  shell,
  clipboard
} = require('electron');

const { BotService } = require('../bot');
const { WebServer } = require('../web/server');
const { registerIpc } = require('./ipc');
const updater = require('./updater');

// 固定数据目录，避免 productName 变化导致路径漂移
app.setPath('userData', path.join(app.getPath('appData'), 'qq-bot-llbot'));

// 低内存机器（云服务器等）关闭硬件加速，减少 GPU 进程内存占用
const LOW_MEMORY = process.env.QQBOT_LOW_MEMORY === '1' || os.totalmem() <= 3 * 1024 ** 3;
if (LOW_MEMORY) {
  try {
    app.disableHardwareAcceleration();
    app.commandLine.appendSwitch('disable-gpu');
  } catch {
    /* ignore */
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

let mainWindow = null;
let windowDestroyTimer = null;
let tray = null;
let service = null;
let webServer = null;
let quitting = false;

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (windowDestroyTimer) {
    clearTimeout(windowDestroyTimer);
    windowDestroyTimer = null;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 900,
    minHeight: 600,
    show: false,
    autoHideMenuBar: true,
    title: 'QQ 非官方指令机器人',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  if (webServer && webServer.port) {
    mainWindow.loadURL(webServer.url);
  } else {
    mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  }

  mainWindow.once('ready-to-show', () => mainWindow.show());

  mainWindow.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      mainWindow.hide();
      // 隐藏后延迟销毁窗口，释放后台渲染进程内存；再次打开控制台时自动重建
      if (windowDestroyTimer) clearTimeout(windowDestroyTimer);
      windowDestroyTimer = setTimeout(() => {
        windowDestroyTimer = null;
        if (!quitting && mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
          mainWindow.destroy();
          mainWindow = null;
        }
      }, 800);
      if (typeof windowDestroyTimer.unref === 'function') windowDestroyTimer.unref();
    }
  });

  mainWindow.on('closed', () => {
    if (windowDestroyTimer) {
      clearTimeout(windowDestroyTimer);
      windowDestroyTimer = null;
    }
    mainWindow = null;
  });
}

function createTray() {
  if (tray) return;

  const iconPath = path.join(__dirname, '..', 'assets', 'tray.png');
  let icon = nativeImage.createFromPath(iconPath);
  if (icon.isEmpty()) {
    icon = nativeImage.createFromPath(path.join(__dirname, '..', 'assets', 'icon.png'));
  }

  try {
    tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon.resize({ width: 16, height: 16 }));
  } catch (err) {
    service.logger.warn('创建托盘失败，程序仍会在后台运行', err);
    return;
  }

  tray.setToolTip(`QQ 非官方指令机器人 - ${service.getStatus().state}`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '显示控制台', click: showWindow },
      {
        label: '复制后台地址',
        click: () => {
          if (webServer && webServer.port) {
            clipboard.writeText(webServer.url);
            service.logger.info(`已复制后台地址: ${webServer.url}`);
          }
        }
      },
      {
        label: '打开数据目录',
        click: () => {
          shell.openPath(service.dataRoot);
        }
      },
      { type: 'separator' },
      {
        label: '退出',
        click: () => {
          quitting = true;
          app.quit();
        }
      }
    ])
  );
  tray.on('double-click', showWindow);
}

function applyAutoLaunch(enabled) {
  try {
    app.setLoginItemSettings({ openAtLogin: Boolean(enabled) });
  } catch (err) {
    service.logger.warn('设置开机自启失败', err);
  }
}

function pushStatus(status) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('bot:status', status);
  }
  if (tray) {
    tray.setToolTip(`QQ 非官方指令机器人 - ${status.state}`);
  }
}

async function bootstrap() {
  app.setAppUserModelId('com.qqbot.llbot.command');

  service = new BotService({ electronApp: app, safeStorage });
  service.on('status', pushStatus);

  webServer = new WebServer({
    service,
    logger: service.logger,
    onOpenDataDir: () => shell.openPath(service.dataRoot),
    onRestart: (url) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.loadURL(url);
    }
  });
  await webServer.start();

  registerIpc({ service, app, shell, applyAutoLaunch });
  createWindow();
  createTray();

  const config = service.config.get();
  applyAutoLaunch(config.app && config.app.autoLaunch);

  await service.start();

  updater.init({
    logger: service.logger,
    getPlatformCredentials: () => service.groupStore.getNarutoCredentials()
  });
}

app.on('second-instance', showWindow);

app.whenReady().then(bootstrap).catch((err) => {
  console.error('启动失败', err);
  app.quit();
});

app.on('activate', () => {
  if (!mainWindow) createWindow();
  else showWindow();
});

// 关闭窗口后驻留托盘，不退出
app.on('window-all-closed', () => {
  /* 保持后台运行 */
});

app.on('before-quit', () => {
  quitting = true;
  if (windowDestroyTimer) {
    clearTimeout(windowDestroyTimer);
    windowDestroyTimer = null;
  }
  updater.stop();
  if (webServer) webServer.stop();
  if (service) service.shutdown();
});
