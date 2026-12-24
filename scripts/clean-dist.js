'use strict';

const fs = require('node:fs');
const path = require('node:path');

const distDir = path.resolve(__dirname, '..', 'dist');
fs.rmSync(distDir, { recursive: true, force: true });
console.log('已清空 dist 目录，准备生成最新安装包');
