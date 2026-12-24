'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { hashPassword, verifyPassword } = require('./session');
const { build } = require('../bot/ranking');
const { translateError: translateNarutoError } = require('../bot/narutoService');
const { roleLabel } = require('../bot/adminActions');
const { isLoopbackHost } = require('../bot/config');
const {
  MAX_IMAGE_BYTES,
  IMAGE_MIME_EXT,
  formatImageFileName,
  optimizeImageBuffer,
  isSafeImageName
} = require('../bot/imageUpload');

const PAGE_SIZE = 50;
const GROUP_EXPORT_IMAGES_MAX_BYTES = 40 * 1024 * 1024;
const GROUP_IMPORT_BODY_MAX_BYTES = 64 * 1024 * 1024;

function ok(data) {
  return { status: 200, body: { ok: true, data } };
}

function fail(status, message) {
  return { status, body: { ok: false, message } };
}

function todayKey() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function authDays(group) {
  const auth = group.authorization || {};
  if (auth.enabled === false) {
    if (auth.expireAt) {
      const ts = new Date(auth.expireAt).getTime();
      if (Number.isFinite(ts) && ts <= Date.now()) return '已到期关闭（数据保留）';
      return '已关闭授权（数据保留）';
    }
    return '未授权';
  }
  if (!auth.expireAt) return '已授权（长期）';
  const ts = new Date(auth.expireAt).getTime();
  if (!Number.isFinite(ts)) return '已授权（长期）';
  if (ts <= Date.now()) return '已到期';
  const days = Math.ceil((ts - Date.now()) / 86400000);
  return `已授权（剩余 ${days} 天）`;
}

const GROUP_EXPORT_TYPE = 'qqbot-group-config';
const GLOBAL_EXPORT_TYPE = 'qqbot-global-config';

function pickGlobalConfig(config) {
  const out = {};
  const copyKeys = {
    onebot: ['mode', 'host', 'port', 'path', 'url'],
    command: ['prefix', 'requirePrefixInGroup', 'allowPrefixlessInC2C', 'maxReplyChars', 'disabled'],
    defaults: ['groupEnabled', 'allowActiveMessage'],
    log: ['level', 'keepDays'],
    app: ['autoLaunch'],
    groupAdmin: [
      'defaultMuteMinutes',
      'maxMuteMinutes',
      'maxTargetsPerCommand',
      'requireConfirm',
      'requireAuthorization'
    ],
    web: ['host', 'port', 'sessionHours', 'ipWhitelist', 'loginFailLimit', 'loginLockMinutes'],
    mail: [
      'enabled',
      'user',
      'domain',
      'to',
      'toDomain',

      'failAfter',
      'smtpHost',
      'smtpPort',
      'smtpSecure'
    ]
  };
  for (const [section, keys] of Object.entries(copyKeys)) {
    if (!config[section]) continue;
    out[section] = {};
    for (const key of keys) {
      if (config[section][key] !== undefined) out[section][key] = config[section][key];
    }
  }
  return out;
}

class WebApi {
  constructor({ service, logger, server }) {
    this.service = service;
    this.logger = logger;
    this.server = server;
    this.failures = new Map();
  }

  _lockState(ip) {
    const item = this.failures.get(ip);
    if (!item) return { locked: false, count: 0 };
    if (item.lockedUntil && item.lockedUntil > Date.now()) {
      return { locked: true, until: item.lockedUntil, count: item.count };
    }
    if (item.lockedUntil && item.lockedUntil <= Date.now()) {
      this.failures.delete(ip);
      return { locked: false, count: 0 };
    }
    return { locked: false, count: item.count };
  }

  _recordFailure(ip) {
    const cfg = this.service.config.get().web || {};
    const limit = Number(cfg.loginFailLimit) || 5;
    const lockMinutes = Number(cfg.loginLockMinutes) || 10;
    const item = this.failures.get(ip) || { count: 0, lockedUntil: 0 };
    item.count += 1;
    if (item.count >= limit) {
      item.lockedUntil = Date.now() + lockMinutes * 60000;
      item.count = 0;
    }
    this.failures.set(ip, item);
  }

  _resetFailures(ip) {
    this.failures.delete(ip);
  }

  /** 把条目引用的本地图片打成 base64 随群配置一起导出，换电脑/换群导入后仍可显示 */
  _collectGroupImages(items) {
    const imagesDir = this.service.paths.qaImagesDir;
    const names = new Set();
    for (const item of Array.isArray(items) ? items : []) {
      const image = item && item.image;
      if (!image || image.type !== 'file') continue;
      const raw = String(image.path || '').replace(/^qa\//, '');
      if (isSafeImageName(raw)) names.add(raw);
    }
    const bundled = {};
    let total = 0;
    for (const name of names) {
      if (total >= GROUP_EXPORT_IMAGES_MAX_BYTES) {
        this.logger.warn(`群配置导出图片超过 ${Math.round(GROUP_EXPORT_IMAGES_MAX_BYTES / 1024 / 1024)}MB，其余图片未附带`);
        break;
      }
      try {
        const buffer = fs.readFileSync(path.join(imagesDir, name));
        if (!buffer.length || buffer.length > MAX_IMAGE_BYTES) continue;
        if (total + buffer.length > GROUP_EXPORT_IMAGES_MAX_BYTES) continue;
        bundled[name] = buffer.toString('base64');
        total += buffer.length;
      } catch (err) {
        this.logger.warn(`导出群配置时读取图片 ${name} 失败: ${err.message}`);
      }
    }
    return bundled;
  }

  /** 导入群配置时还原随配置导出的本地图片 */
  _restoreGroupImages(images) {
    if (!images || typeof images !== 'object' || Array.isArray(images)) return 0;
    const imagesDir = this.service.paths.qaImagesDir;
    let restored = 0;
    for (const [name, value] of Object.entries(images)) {
      if (!isSafeImageName(name)) continue;
      const data = typeof value === 'string' ? value : value && typeof value.data === 'string' ? value.data : '';
      if (!data) continue;
      let buffer;
      try {
        buffer = Buffer.from(data, 'base64');
      } catch {
        continue;
      }
      if (!buffer.length || buffer.length > MAX_IMAGE_BYTES) continue;
      const file = path.join(imagesDir, name);
      try {
        if (fs.existsSync(file)) continue;
        fs.mkdirSync(imagesDir, { recursive: true });
        fs.writeFileSync(file, buffer);
        restored += 1;
      } catch (err) {
        this.logger.warn(`导入群配置时写入图片 ${name} 失败: ${err.message}`);
      }
    }
    return restored;
  }

  _cleanupQaImages() {
    if (typeof this.service.cleanupQaImages !== 'function') return;
    try {
      this.service.cleanupQaImages();
    } catch (err) {
      this.logger.warn('清理未使用问答图片失败', err);
    }
  }

  async handle({ req, res, pathname, session, ip, readJson, setSessionCookies, clearSessionCookies }) {
    const method = req.method.toUpperCase();
    const route = `${method} ${pathname}`;

    switch (route) {
      case 'GET /api/session': {
        const setupRequired = !this.service.config.get().web.passwordHash;
        return ok({
          authenticated: Boolean(session),
          setupRequired,
          csrf: session ? session.csrf : '',
          rememberDays: 90
        });
      }

      case 'POST /api/setup': {
        if (this.service.config.get().web.passwordHash) return fail(403, '密码已设置，请直接登录');
        const body = await readJson();
        const password = String(body.password || '');
        if (password.length < 8) return fail(400, '密码至少 8 位');
        this.service.config.update({
          web: { ...this.service.config.get().web, passwordHash: hashPassword(password) }
        });
        const created = this.server.sessions.create({
          remember: body.remember !== false,
          hours: this.service.config.get().web.sessionHours
        });
        setSessionCookies(created);
        this.logger.info('Web 后台已完成首次密码注册');
        return ok({ authenticated: true, csrf: created.csrf });
      }

      case 'POST /api/login': {
        const lock = this._lockState(ip);
        if (lock.locked) {
          const minutes = Math.ceil((lock.until - Date.now()) / 60000);
          return fail(429, `密码错误次数过多，请 ${minutes} 分钟后再试`);
        }
        const body = await readJson();
        const stored = this.service.config.get().web.passwordHash;
        if (!stored) return fail(400, '尚未设置密码，请先注册');
        if (!verifyPassword(String(body.password || ''), stored)) {
          this._recordFailure(ip);
          return fail(401, '密码错误');
        }
        this._resetFailures(ip);
        const created = this.server.sessions.create({
          remember: body.remember !== false,
          hours: this.service.config.get().web.sessionHours
        });
        setSessionCookies(created);
        return ok({ authenticated: true, csrf: created.csrf });
      }
    }

    if (!session) return fail(401, '请先登录');

    if (method !== 'GET' && method !== 'HEAD') {
      const token = req.headers['x-csrf-token'];
      if (!token || token !== session.csrf) return fail(403, 'CSRF 校验失败，请刷新页面');
    }

    switch (route) {
      case 'POST /api/logout': {
        this.server.sessions.destroy(session.token);
        clearSessionCookies();
        return ok({ authenticated: false });
      }

      case 'GET /api/overview': {
        const overview = this.service.getOverview();
        const config = this.service.config.get();
        return ok({
          ...overview,
          webPort: this.service.webPort,
          host: config.web.host,
          today: todayKey(),
          gatewayDetail: overview.detail || ''
        });
      }

      case 'GET /api/commands': {
        const disabled = this.service.config.get().command.disabled || [];
        const commands = this.service.registry.all().map((cmd) => ({
          name: cmd.name,
          aliases: cmd.aliases || [],
          category: cmd.category || '基础',
          description: cmd.description || '',
          usage: cmd.usage || cmd.name,
          minLevel: this.service.registry.requiredLevel(cmd),
          groupOnly: Boolean(cmd.groupOnly),
          enabled: !disabled.includes(cmd.name)
        }));
        return ok(commands);
      }

      case 'POST /api/commands/toggle': {
        const body = await readJson();
        const name = String(body.name || '');
        if (!name) return fail(400, '缺少指令名');
        const current = this.service.config.get().command.disabled || [];
        const disabled = current.filter((item) => item !== name);
        if (body.enabled === false) disabled.push(name);
        this.service.config.update({ command: { disabled } });
        return ok({ name, enabled: body.enabled !== false });
      }

      case 'GET /api/groups': {
        this.service.expireAuthorizations();
        const groups = await Promise.all(
          this.service.listGroups().map(async (group) => {
            let botRole = '';
            try {
              botRole = await this.service.adminActions.getBotRole(group.groupOpenid);
            } catch {
              botRole = '';
            }
            return {
              ...group,
              authorizationLabel: authDays(group),
              botRole,
              botRoleLabel: botRole ? roleLabel(botRole) : '未知'
            };
          })
        );
        return ok(groups);
      }

      case 'POST /api/groups/authorize': {
        const body = await readJson();
        const openid = String(body.groupOpenid || '');
        if (!openid) return fail(400, '缺少群号');
        this.service.expireAuthorizations();
        const group = this.service.groupStore.ensure(openid);
        const currentAuth = group.authorization || {};
        const action = String(body.action || 'renew');

        if (action === 'toggle') {
          const enabled = body.enabled !== false;
          const expireAt = enabled
            ? currentAuth.expireAt || new Date(Date.now() + 30 * 86400000).toISOString()
            : currentAuth.expireAt || '';
          const authorization = { ...currentAuth, enabled, expireAt };
          this.service.groupStore.update(openid, { authorization });
          return ok({ groupOpenid: openid, authorization, authorizationLabel: authDays({ authorization }) });
        }
        if (action === 'cancel') {
          // 仅关闭授权，保留群配置、问答、定时任务等数据
          const authorization = { ...currentAuth, enabled: false };
          this.service.groupStore.update(openid, { authorization });
          return ok({
            groupOpenid: openid,
            authorization,
            authorizationLabel: '已关闭授权（数据保留）'
          });
        }
        if (action === 'delete') {
          this.service.groupStore.remove(openid);
          return ok({ groupOpenid: openid, deleted: true });
        }

        const days = Number(body.days);
        if (!Number.isInteger(days) || days < 1 || days > 3650) {
          return fail(400, '授权时长需为 30 / 90 / 365 天');
        }
        const currentExpire = currentAuth.enabled !== false && currentAuth.expireAt
          ? new Date(currentAuth.expireAt).getTime()
          : NaN;
        const base = Math.max(Date.now(), Number.isFinite(currentExpire) ? currentExpire : 0);
        const expireAt = new Date(base + days * 86400000).toISOString();
        const authorization = { ...currentAuth, enabled: true, expireAt };
        this.service.groupStore.update(openid, { authorization });
        return ok({
          groupOpenid: openid,
          authorization,
          authorizationLabel: authDays({ authorization }),
          expireAt
        });
      }

      case 'POST /api/groups/alias': {
        const body = await readJson();
        const openid = String(body.groupOpenid || '');
        if (!openid) return fail(400, '缺少群标识');
        this.service.groupStore.update(openid, { alias: String(body.alias || '').slice(0, 40) });
        return ok({ groupOpenid: openid, alias: String(body.alias || '') });
      }

      case 'GET /api/logs': {
        const url = new URL(req.url, 'http://localhost');
        const action = url.searchParams.get('action') || '';
        const result = url.searchParams.get('result') || '';
        const date = url.searchParams.get('date') || '';
        const page = Math.max(1, Number(url.searchParams.get('page')) || 1);

        const entries = [];
        for (const group of this.service.listGroups()) {
          const config = this.service.groupStore.get(group.groupOpenid) || this.service.groupStore.ensure(group.groupOpenid);
          const audit = Array.isArray(config.audit) ? config.audit : [];
          for (const item of audit) {
            if (action && item.action !== action) continue;
            if (result === 'ok' && item.result !== 'ok') continue;
            if (result === 'fail' && item.result === 'ok') continue;
            if (date && String(item.at || '').slice(0, 10) !== date) continue;
            entries.push({ ...item, groupOpenid: group.groupOpenid, groupAlias: group.alias || '' });
          }
        }
        entries.sort((a, b) => String(b.at).localeCompare(String(a.at)));
        const total = entries.length;
        const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
        const items = entries.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
        return ok({ items, total, page, pageCount });
      }

      case 'POST /api/features/toggle': {
        const body = await readJson();
        const openid = String(body.groupOpenid || '');
        const feature = String(body.feature || '');
        if (!openid) return fail(400, '缺少群标识');
        if (!['groupAdmin', 'qa', 'cron', 'ranking'].includes(feature)) return fail(400, '不支持的功能');
        const group = this.service.groupStore.ensure(openid);
        const features = { ...(group.features || {}), [feature]: body.enabled !== false };
        this.service.groupStore.update(openid, { features });
        return ok({ groupOpenid: openid, features });
      }

      case 'POST /api/features/reply-mode': {
        const body = await readJson();
        const openid = String(body.groupOpenid || '');
        const mode = String(body.mode || '');
        if (!openid) return fail(400, '缺少群标识');
        if (!['text', 'image'].includes(mode)) return fail(400, '回复模式不合法');
        const group = this.service.groupStore.ensure(openid);
        const features = { ...(group.features || {}), replyMode: mode };
        this.service.groupStore.update(openid, { features });
        return ok({ groupOpenid: openid, mode });
      }

      case 'GET /api/schedules': {
        const url = new URL(req.url, 'http://localhost');
        const openid = String(url.searchParams.get('group') || '');
        if (!openid) return fail(400, '缺少群标识');
        const group = this.service.groupStore.ensure(openid);
        return ok({
          groupOpenid: openid,
          enabled: !(group.features && group.features.cron === false),
          tasks: this.service.scheduleStore.listByGroup(openid)
        });
      }

      case 'POST /api/schedules/entry': {
        const body = await readJson();
        try {
          const task = body.id
            ? this.service.scheduleStore.update(String(body.id), body)
            : this.service.scheduleStore.create(body);
          this._cleanupQaImages();
          return ok(task);
        } catch (err) {
          return fail(400, err.message);
        }
      }

      case 'POST /api/schedules/copy': {
        const body = await readJson();
        try {
          const result = this.service.scheduleStore.copyTasks({
            fromGroup: String(body.fromGroup || ''),
            toGroup: String(body.toGroup || ''),
            taskIds: body.taskIds
          });
          this._cleanupQaImages();
          return ok(result);
        } catch (err) {
          return fail(400, err.message);
        }
      }

      case 'POST /api/schedules/delete': {
        const body = await readJson();
        try {
          this.service.scheduleStore.remove(String(body.id || ''));
          this._cleanupQaImages();
          return ok({ deleted: true });
        } catch (err) {
          return fail(400, err.message);
        }
      }

      case 'POST /api/schedules/toggle': {
        const body = await readJson();
        try {
          return ok(this.service.scheduleStore.toggle(String(body.id || ''), body.enabled !== false));
        } catch (err) {
          return fail(400, err.message);
        }
      }

      case 'POST /api/schedules/run': {
        const body = await readJson();
        const task = this.service.scheduleStore.get(String(body.id || ''));
        if (!task) return fail(404, '任务不存在');
        if (!this.service.scheduler) return fail(400, '机器人尚未启动，无法执行');
        const result = await this.service.scheduler.runTask(task);
        return result.ok ? ok({ ok: true }) : fail(400, result.message || '执行失败');
      }

      case 'GET /api/ranking': {
        const url = new URL(req.url, 'http://localhost');
        const groupOpenid = String(url.searchParams.get('group') || '');
        if (!groupOpenid) return fail(400, '缺少群标识');
        const stats = this.service.stats;
        return ok({
          groupOpenid,
          month: build(stats, groupOpenid, 'month', 10),
          week: build(stats, groupOpenid, 'week', 10),
          today: build(stats, groupOpenid, 'today', 10),
          all: build(stats, groupOpenid, 'all', 10)
        });
      }

      case 'GET /api/export/group': {
        const url = new URL(req.url, 'http://localhost');
        const groupOpenid = String(url.searchParams.get('group') || '');
        if (!groupOpenid) return fail(400, '缺少群标识');
        const group = this.service.groupStore.ensure(groupOpenid);
        const qa = this.service.qaStore.exportGroup(groupOpenid);
        const schedules = this.service.scheduleStore.exportGroup(groupOpenid);
        return ok({
          type: GROUP_EXPORT_TYPE,
          version: 2,
          exportedAt: new Date().toISOString(),
          source: { groupOpenid, alias: group.alias || '' },
          config: {
            group: {
              alias: group.alias || '',
              prefix: group.prefix,
              requirePrefix: group.requirePrefix,
              allowActiveMessage: group.allowActiveMessage,
              disabledCommands: group.disabledCommands || [],
              features: group.features || {}
            },
            qa,
            schedules
          },
          images: this._collectGroupImages([...qa, ...schedules])
        });
      }

      case 'POST /api/import/group': {
        const body = await readJson(GROUP_IMPORT_BODY_MAX_BYTES);
        const target = String(body.targetGroup || '');
        if (!target) return fail(400, '请选择要导入的群');
        const payload = body.payload || {};
        if (payload.type && payload.type !== GROUP_EXPORT_TYPE) return fail(400, '不是群配置文件');
        const config = payload.config || payload;
        if (!config || !config.group) return fail(400, '配置文件内容不完整');

        const group = this.service.groupStore.ensure(target);
        const source = config.group || {};
        const allowedFeatures = [
          'groupAdmin',
          'qa',
          'qaCooldown',
          'cron',
          'ranking',
          'replyMode',
          'naruto',
          'rank',

          'risk'
        ];
        const features = { ...(group.features || {}) };
        for (const key of allowedFeatures) {
          if (source.features && source.features[key] !== undefined) features[key] = source.features[key];
        }
        const patch = { features };
        if (source.prefix !== undefined) patch.prefix = source.prefix;
        if (source.requirePrefix !== undefined) patch.requirePrefix = source.requirePrefix;
        if (source.allowActiveMessage !== undefined) patch.allowActiveMessage = source.allowActiveMessage;
        if (Array.isArray(source.disabledCommands)) patch.disabledCommands = source.disabledCommands;
        this.service.groupStore.update(target, patch);

        const images = this._restoreGroupImages(payload.images || config.images);
        const qa = this.service.qaStore.replaceGroup(target, config.qa || []);
        const schedules = this.service.scheduleStore.replaceGroup(target, config.schedules || []);
        if (typeof this.service.warmQaMedia === 'function') this.service.warmQaMedia();
        this._cleanupQaImages();
        return ok({ targetGroup: target, qa, schedules, images });
      }

      case 'GET /api/export/global': {
        const config = pickGlobalConfig(this.service.config.get());
        return ok({
          type: GLOBAL_EXPORT_TYPE,
          version: 1,
          exportedAt: new Date().toISOString(),
          config
        });
      }

      case 'POST /api/import/global': {
        const body = await readJson(2 * 1024 * 1024);
        const payload = body.payload || {};
        if (payload.type && payload.type !== GLOBAL_EXPORT_TYPE) return fail(400, '不是机器人配置文件');
        const source = payload.config || payload;
        const patch = pickGlobalConfig(source);
        if (!Object.keys(patch).length) return fail(400, '配置文件内容为空');

        const currentWeb = this.service.config.get().web || {};
        const restartWeb =
          (patch.web && patch.web.host !== undefined && patch.web.host !== currentWeb.host) ||
          (patch.web && patch.web.port !== undefined && Number(patch.web.port) !== Number(currentWeb.port));
        const config = await this.service.updateConfig(patch);
        if (restartWeb) this.server.scheduleRestart();
        return ok({ config, restartWeb });
      }

      case 'GET /api/config': {
        return ok(this.service.config.redacted());
      }

      case 'POST /api/config': {
        const body = await readJson();
        const patch = {};
        let restartWeb = false;

        if (body.onebot) {
          const current = this.service.config.get().onebot || {};
          patch.onebot = {};
          if (typeof body.onebot.mode === 'string' && ['reverse', 'forward'].includes(body.onebot.mode)) {
            patch.onebot.mode = body.onebot.mode;
          }
          if (typeof body.onebot.host === 'string') {
            patch.onebot.host = body.onebot.host.trim() || '127.0.0.1';
          }
          if (body.onebot.port !== undefined) {
            const port = Number(body.onebot.port);
            if (!Number.isInteger(port) || port < 1024 || port > 65535) {
              return fail(400, 'OneBot 端口需在 1024–65535 之间');
            }
            patch.onebot.port = port;
          }
          if (typeof body.onebot.path === 'string') {
            let pathname = body.onebot.path.trim() || '/onebot/v11/ws';
            if (!pathname.startsWith('/')) pathname = `/${pathname}`;
            patch.onebot.path = pathname;
          }
          if (typeof body.onebot.url === 'string') {
            const url = body.onebot.url.trim() || 'ws://127.0.0.1:3001';
            if (!/^wss?:\/\/\S+$/i.test(url)) {
              return fail(400, '正向 WS 地址必须以 ws:// 或 wss:// 开头');
            }
            patch.onebot.url = url;
          }
          if (typeof body.onebot.token === 'string') {
            patch.onebot.token = body.onebot.token.trim();
          }
          const merged = { ...current, ...patch.onebot };
          if ((merged.mode || 'reverse') === 'reverse' && !isLoopbackHost(merged.host) && !merged.token) {
            return fail(400, '监听非本机地址时必须填写 OneBot Token');
          }
        }

        if (body.groupAdmin) {
          patch.groupAdmin = {};
          for (const key of [
            'defaultMuteMinutes',
            'maxMuteMinutes',
            'maxTargetsPerCommand',
            'requireConfirm',
            'requireAuthorization'
          ]) {
            if (body.groupAdmin[key] !== undefined) patch.groupAdmin[key] = body.groupAdmin[key];
          }
        }

        if (body.web) {
          const current = this.service.config.get().web;
          patch.web = {};
          if (typeof body.web.host === 'string' && body.web.host.trim()) {
            patch.web.host = body.web.host.trim();
            if (body.web.host.trim() !== current.host) restartWeb = true;
          }
          if (body.web.port !== undefined) {
            const port = Number(body.web.port);
            if (!Number.isInteger(port) || port < 1024 || port > 65535) return fail(400, '端口需在 1024–65535 之间');
            patch.web.port = port;
            if (port !== current.port) restartWeb = true;
          }
          if (Array.isArray(body.web.ipWhitelist)) {
            patch.web.ipWhitelist = body.web.ipWhitelist.map((v) => String(v).trim()).filter(Boolean);
          }
          if (typeof body.web.password === 'string' && body.web.password) {
            if (body.web.password.length < 8) return fail(400, '密码至少 8 位');
            patch.web.passwordHash = hashPassword(body.web.password);
          }
        }

        if (body.mail) {
          patch.mail = {};
          if (body.mail.enabled !== undefined) patch.mail.enabled = body.mail.enabled === true;
          if (typeof body.mail.user === 'string') patch.mail.user = body.mail.user.trim();
          if (typeof body.mail.domain === 'string' && body.mail.domain.trim()) {
            patch.mail.domain = body.mail.domain.trim().toLowerCase();
          }
          if (typeof body.mail.to === 'string') patch.mail.to = body.mail.to.trim();
          if (typeof body.mail.toDomain === 'string' && body.mail.toDomain.trim()) {
            patch.mail.toDomain = body.mail.toDomain.trim().toLowerCase();
          }

          if (body.mail.failAfter !== undefined) {
            const raw = body.mail.failAfter;
            const count = typeof raw === 'number' || typeof raw === 'string' ? Number(raw) : NaN;
            if (!Number.isInteger(count) || count < 1 || count > 20) {
              return fail(400, '连续失败次数需在 1–20 之间');
            }
            patch.mail.failAfter = count;
          }
          if (typeof body.mail.smtpHost === 'string') patch.mail.smtpHost = body.mail.smtpHost.trim();
          if (body.mail.smtpPort !== undefined) {
            patch.mail.smtpPort = Number(body.mail.smtpPort) || 0;
          }
          if (typeof body.mail.smtpSecure === 'boolean') patch.mail.smtpSecure = body.mail.smtpSecure;
          if (typeof body.mail.authCode === 'string' && body.mail.authCode.trim()) {
            patch.mail.authCode = body.mail.authCode.trim();
          }
        }

        // 只改邮件配置时不要重连网关，否则保存设置会顺带触发一次「掉线」
        const keys = Object.keys(patch);
        if (keys.length === 1 && keys[0] === 'mail') {
          this.service.config.update(patch);
          return ok({ config: this.service.config.redacted(), restartWeb: false });
        }

        const config = await this.service.updateConfig(patch);
        if (restartWeb) this.server.scheduleRestart();
        return ok({ config, restartWeb });
      }

      case 'POST /api/mail/test': {
        const result = await this.service.mailer.sendTest();
        return result.ok ? ok({ ok: true, message: result.message }) : fail(400, result.message);
      }

      case 'POST /api/naruto/orgs': {
        const body = await readJson();
        const openid = String(body.groupOpenid || '');
        if (!openid) return fail(400, '缺少群标识');
        const saved = this.service.groupStore.narutoAccount(openid);
        const username = String(body.username || '').trim() || saved.username;
        const password = String(body.password || '') || this.service.groupStore.getNarutoPassword(openid);
        if (!username || !password) return fail(400, '请先填写火影账号和密码');
        try {
          const organizations = await this.service.naruto.listOrganizations({ username, password });
          return ok({ organizations });
        } catch (err) {
          return fail(400, translateNarutoError(err));
        }
      }

      case 'POST /api/naruto/account': {
        const body = await readJson();
        const openid = String(body.groupOpenid || '');
        if (!openid) return fail(400, '缺少群标识');
        this.service.groupStore.ensure(openid);
        this.service.groupStore.setNarutoAccount(openid, {
          username: body.username,
          password: typeof body.password === 'string' ? body.password : '',
          organizationId: body.organizationId,
          organizationName: body.organizationName
        });
        this.service.naruto.clearCache();
        const account = this.service.groupStore.narutoAccount(openid);
        if (account.username) this.service.naruto.client.forget(account.username);
        return ok({ groupOpenid: openid, naruto: account });
      }

      case 'POST /api/naruto/test': {
        const body = await readJson();
        const openid = String(body.groupOpenid || '');
        if (!openid) return fail(400, '缺少群标识');
        const saved = this.service.groupStore.narutoAccount(openid);
        const username = String(body.username || '').trim() || saved.username;
        const password = String(body.password || '') || this.service.groupStore.getNarutoPassword(openid);
        const organizationId = Number(body.organizationId) || saved.organizationId;
        if (!username || !password) return fail(400, '请先填写火影账号和密码');
        try {
          const result = await this.service.naruto.testAccount({ username, password, organizationId });
          return ok(result);
        } catch (err) {
          return fail(400, translateNarutoError(err));
        }
      }

      case 'POST /api/master/bindcode': {
        const result = this.service.generateBindCode({ ttlMinutes: 30 });
        return ok(result);
      }

      case 'POST /api/master/unbind': {
        this.service.unbindMaster();
        return ok({ bound: false });
      }

      case 'POST /api/bot/start': {
        await this.service.start();
        return ok(this.service.getStatus());
      }

      case 'POST /api/bot/stop': {
        this.service.stop();
        return ok(this.service.getStatus());
      }

      case 'POST /api/bot/restart': {
        await this.service.start();
        return ok(this.service.getStatus());
      }

      case 'GET /api/logs/tail': {
        const url = new URL(req.url, 'http://localhost');
        const lines = Number(url.searchParams.get('lines')) || 200;
        return ok({ lines: this.service.tailLogs(lines) });
      }

      case 'GET /api/logs/connection': {
        const url = new URL(req.url, 'http://localhost');
        const lines = Number(url.searchParams.get('lines')) || 100;
        return ok({ lines: this.service.connectionLog.tail(lines) });
      }

      case 'GET /api/qa': {
        const url = new URL(req.url, 'http://localhost');
        const groupOpenid = String(url.searchParams.get('group') || '');
        if (!groupOpenid) {
          return ok({
            groupOpenid: '',
            settings: { enabled: false, cooldownSeconds: 5 },
            entries: []
          });
        }
        const group = this.service.groupStore.ensure(groupOpenid);
        const features = group.features || {};
        return ok({
          groupOpenid,
          settings: {
            enabled: features.qa !== false,
            cooldownSeconds:
              features.qaCooldown !== undefined
                ? Number(features.qaCooldown)
                : Number(this.service.qaStore.getSettings().cooldownSeconds) || 5
          },
          entries: this.service.qaStore.listByGroup(groupOpenid)
        });
      }

      case 'POST /api/qa/entry': {
        const body = await readJson();
        try {
          const entry = body.id
            ? this.service.qaStore.update(String(body.id), body)
            : this.service.qaStore.create(body);
          this._cleanupQaImages();
          return ok(entry);
        } catch (err) {
          return fail(400, err.message);
        }
      }

      case 'POST /api/qa/delete': {
        const body = await readJson();
        try {
          this.service.qaStore.remove(String(body.id || ''));
          this._cleanupQaImages();
          return ok({ deleted: true });
        } catch (err) {
          return fail(400, err.message);
        }
      }

      case 'POST /api/qa/toggle': {
        const body = await readJson();
        try {
          return ok(this.service.qaStore.toggle(String(body.id || ''), body.enabled !== false));
        } catch (err) {
          return fail(400, err.message);
        }
      }

      case 'POST /api/qa/settings': {
        const body = await readJson();
        const groupOpenid = String(body.groupOpenid || '');
        if (!groupOpenid) return fail(400, '缺少群标识');
        try {
          const group = this.service.groupStore.ensure(groupOpenid);
          const features = {
            ...(group.features || {}),
            qa: body.enabled !== false,
            qaCooldown:
              body.cooldownSeconds !== undefined
                ? Math.max(0, Math.min(3600, Number(body.cooldownSeconds) || 0))
                : group.features && group.features.qaCooldown !== undefined
                  ? group.features.qaCooldown
                  : 5
          };
          this.service.groupStore.update(groupOpenid, { features });
          return ok({ enabled: features.qa, cooldownSeconds: features.qaCooldown });
        } catch (err) {
          return fail(400, err.message);
        }
      }

      case 'POST /api/qa/copy': {
        const body = await readJson();
        try {
          const result = this.service.qaStore.copyEntries({
            fromGroup: String(body.fromGroup || ''),
            toGroup: String(body.toGroup || ''),
            entryIds: body.entryIds
          });
          if (typeof this.service.warmQaMedia === 'function') this.service.warmQaMedia();
          this._cleanupQaImages();
          return ok(result);
        } catch (err) {
          return fail(400, err.message);
        }
      }

      case 'POST /api/qa/upload': {
        const body = await readJson(10 * 1024 * 1024);
        const raw = String(body.data || '');
        const match = /^data:([^;]+);base64,(.+)$/i.exec(raw);
        const mime = String((match ? match[1] : '') || body.mime || '').toLowerCase();
        const base64 = match ? match[2] : raw;
        if (!IMAGE_MIME_EXT[mime]) return fail(400, '只支持 png/jpg/gif/webp/bmp 图片');
        if (!base64) return fail(400, '图片内容为空');

        let buffer;
        try {
          buffer = Buffer.from(base64, 'base64');
        } catch {
          return fail(400, '图片数据解析失败');
        }
        if (!buffer.length) return fail(400, '图片内容为空');
        if (buffer.length > MAX_IMAGE_BYTES) return fail(400, '图片不能超过 5MB');

        const optimized = optimizeImageBuffer(buffer, mime);
        if (optimized.buffer.length > MAX_IMAGE_BYTES) {
          return fail(400, '图片处理后仍超过 5MB，请更换较小的图片');
        }
        const fileName = formatImageFileName(body.name, optimized.mime);
        const file = path.join(this.service.paths.qaImagesDir, fileName);
        fs.mkdirSync(this.service.paths.qaImagesDir, { recursive: true });
        fs.writeFileSync(file, optimized.buffer);

        return ok({
          path: `qa/${fileName}`,
          url: `/assets/qa/${encodeURIComponent(fileName)}`,
          mime: optimized.mime,
          name: fileName,
          size: optimized.buffer.length
        });
      }

      case 'GET /api/app/export-config': {
        return ok({
          filename: `qqbot-config-${todayKey()}.json`,
          config: this.service.config.redacted()
        });
      }

      case 'POST /api/app/open-data-dir': {
        if (!this.server.onOpenDataDir) return fail(400, '当前模式不支持打开目录');
        await this.server.onOpenDataDir();
        return ok({ opened: true });
      }

      default:
        return fail(404, `接口不存在: ${route}`);
    }
  }
}

module.exports = { WebApi, PAGE_SIZE };
