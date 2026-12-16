'use strict';

const { ipcMain } = require('electron');

/**
 * @param {{service:any, app:any, shell:any, applyAutoLaunch:(v:boolean)=>void}} deps
 */
function registerIpc({ service, app, shell, applyAutoLaunch }) {
  ipcMain.handle('bot:status', () => service.getStatus());

  ipcMain.handle('bot:start', async () => {
    await service.start();
    return service.getStatus();
  });

  ipcMain.handle('bot:stop', () => {
    service.stop();
    return service.getStatus();
  });

  ipcMain.handle('config:get', () => service.config.redacted());

  ipcMain.handle('config:save', async (_event, patch) => {
    const config = await service.updateConfig(patch || {});
    return { config, status: service.getStatus() };
  });

  ipcMain.handle('groups:list', () => service.listGroups());

  ipcMain.handle('groups:update', (_event, { openid, patch }) => {
    if (!openid) throw new Error('缺少 groupOpenid');
    service.updateGroup(openid, patch || {});
    return service.listGroups();
  });

  ipcMain.handle('logs:tail', (_event, lines) => service.tailLogs(Number(lines) || 200));

  ipcMain.handle('app:openDataDir', () => shell.openPath(service.dataRoot));

  ipcMain.handle('app:setAutoLaunch', (_event, enabled) => {
    applyAutoLaunch(enabled);
    service.config.update({ app: { autoLaunch: Boolean(enabled) } });
    return Boolean(app.getLoginItemSettings().openAtLogin);
  });

  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    dataDir: service.dataRoot
  }));
}

module.exports = { registerIpc };
