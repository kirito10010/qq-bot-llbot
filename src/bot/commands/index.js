'use strict';

const fs = require('node:fs');
const path = require('node:path');

const PERMISSION_RANK = { member: 0, admin: 1 };

function requiredLevel(cmd) {
  if (Number.isFinite(cmd.minLevel)) return Number(cmd.minLevel);
  return cmd.permission === 'admin' ? 40 : 0;
}

function createRegistry(commands) {
  const byName = new Map();
  for (const cmd of commands) {
    for (const key of [cmd.name, ...(cmd.aliases || [])]) {
      const normalized = String(key).toLowerCase();
      if (!byName.has(normalized)) byName.set(normalized, cmd);
    }
  }

  const categories = [];
  const categoryMap = new Map();
  for (const cmd of commands) {
    const name = cmd.category || '其他';
    if (!categoryMap.has(name)) {
      const entry = { name, commands: [] };
      categoryMap.set(name, entry);
      categories.push(entry);
    }
    categoryMap.get(name).commands.push(cmd);
  }

  return {
    all: () => commands,
    find: (name) => byName.get(String(name || '').toLowerCase()) || null,
    getCategories: () => categories,
    listByCategory: (name) => (categoryMap.get(name) || { commands: [] }).commands,
    requiredLevel,
    hasPermission: (cmd, level) => Number(level || 0) >= requiredLevel(cmd)
  };
}

/**
 * 扫描目录加载指令模块（新增文件即生效）
 * @param {string} dir
 * @param {{onError?:(file:string, err:Error)=>void}} [options]
 */
function loadCommands(dir = __dirname, { onError } = {}) {
  const files = fs
    .readdirSync(dir)
    .filter((file) => file.endsWith('.js') && file !== 'index.js')
    .sort();

  const commands = [];
  for (const file of files) {
    try {
      // eslint-disable-next-line global-require, import/no-dynamic-require
      const mod = require(path.join(dir, file));
      if (!mod || !mod.name || typeof mod.run !== 'function') continue;
      commands.push({
        aliases: [],
        category: '基础',
        description: '',
        usage: mod.name,
        permission: 'member',
        ...mod,
        file
      });
    } catch (err) {
      if (onError) onError(file, err);
      else console.error(`[commands] 加载 ${file} 失败`, err);
    }
  }

  commands.sort((a, b) => (a.order ?? 999) - (b.order ?? 999));

  return createRegistry(commands);
}

module.exports = { loadCommands, createRegistry, PERMISSION_RANK };
