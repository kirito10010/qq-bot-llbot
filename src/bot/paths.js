'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * 解析数据根目录。
 * 优先级：QQBOT_DATA_DIR > Electron userData > ProgramData/AppData
 * @param {import('electron').App|null} electronApp
 * @returns {string}
 */
function resolveDataRoot(electronApp) {
  if (process.env.QQBOT_DATA_DIR) {
    return path.resolve(process.env.QQBOT_DATA_DIR);
  }
  if (electronApp && typeof electronApp.getPath === 'function') {
    return electronApp.getPath('userData');
  }
  const base = process.env.ProgramData || process.env.APPDATA || process.cwd();
  return path.join(base, 'qq-bot-llbot');
}

/**
 * 生成数据目录下各路径。
 * @param {string} root
 */
function createPaths(root) {
  return {
    root,
    configFile: path.join(root, 'config.json'),
    groupsDir: path.join(root, 'groups'),
    groupIndexFile: path.join(root, 'groups', '_index.json'),
    logsDir: path.join(root, 'logs'),
    backupsDir: path.join(root, 'backups'),
    assetsDir: path.join(root, 'assets'),
    qaFile: path.join(root, 'qa.json'),
    qaMediaFile: path.join(root, 'qa-media.json'),
    qaImagesDir: path.join(root, 'assets', 'qa'),
    statsFile: path.join(root, 'stats.json'),
    schedulesFile: path.join(root, 'schedules.json')
  };
}

/**
 * 确保目录存在。
 * @param {{root:string,groupsDir:string,logsDir:string,backupsDir:string,assetsDir:string}} paths
 */
function ensureDirs(paths) {
  for (const dir of [paths.root, paths.groupsDir, paths.logsDir, paths.backupsDir, paths.assetsDir, paths.qaImagesDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return paths;
}

module.exports = { resolveDataRoot, createPaths, ensureDirs };
