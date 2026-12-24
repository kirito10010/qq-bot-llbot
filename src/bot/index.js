'use strict';

const path = require('node:path');
const { EventEmitter } = require('node:events');

const { resolveDataRoot, createPaths, ensureDirs } = require('./paths');
const { Logger } = require('./logger');
const { ConfigStore } = require('./config');
const { GroupStore } = require('./groupStore');
const { Api } = require('./api');
const { Gateway } = require('./gateway');
const { loadCommands } = require('./commands');
const { Router } = require('./router');
const { ReplyService } = require('./reply');
const { Dispatcher } = require('./dispatcher');
const { MessageCache } = require('./messageCache');
const { ConfirmService } = require('./confirm');
const { RateLimiter } = require('./rateLimit');
const { AuditLog } = require('./audit');
const { AdminActions } = require('./adminActions');
const { QaStore } = require('./qaStore');
const { QaService } = require('./qaService');
const { QaImage } = require('./qaImage');
const { collectReferencedImages, cleanupOrphanImages } = require('./qaMedia');
const { StatsStore } = require('./stats');
const { ScheduleStore } = require('./scheduleStore');
const { Scheduler } = require('./scheduler');
const { Mailer } = require('./mailer');
const { AlertService } = require('./alerts');
const { NarutoService } = require('./narutoService');
const { UdonRankings } = require('./udonRankings');
const { UdonNinjas } = require('./udonNinjas');
const { prewarmHtmlRenderer } = require('./htmlImage');
const { ConnectionLog } = require('./connectionLog');

function dayKey(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function readVersion() {
  try {
    // eslint-disable-next-line import/no-dynamic-require, global-require
    return require(path.resolve(__dirname, '../../package.json')).version || '1.0.13';
  } catch {
    return '1.0.13';
  }
}

class BotService extends EventEmitter {
  /**
   * @param {{electronApp?:any, safeStorage?:any, dataRoot?:string}} [options]
   */
  constructor({ electronApp = null, safeStorage = null, dataRoot = null } = {}) {
    super();
    this.electronApp = electronApp;
    this.safeStorage = safeStorage;
    this.dataRoot = dataRoot || resolveDataRoot(electronApp);
    this.paths = ensureDirs(createPaths(this.dataRoot));

    this.logger = new Logger({ dir: this.paths.logsDir });
    this.config = new ConfigStore({
      file: this.paths.configFile,
      backupsDir: this.paths.backupsDir,
      logger: this.logger,
      safeStorage
    });
    this.config.load();
    this.logger.setLevel(this.config.get().log.level);


    this.groupStore = new GroupStore({
      dir: this.paths.groupsDir,
      indexFile: this.paths.groupIndexFile,
      logger: this.logger,
      cipher: {
        available: () => Boolean(this.safeStorage && this.safeStorage.isEncryptionAvailable()),
        seal: (plain) => this.safeStorage.encryptString(plain).toString('base64'),
        unseal: (enc) => this.safeStorage.decryptString(Buffer.from(enc, 'base64'))
      },
      getDefaults: () => {
        const cfg = this.config.get();
        return {
          prefix: cfg.command.prefix,
          groupEnabled: cfg.defaults.groupEnabled,
          allowActiveMessage: cfg.defaults.allowActiveMessage
        };
      }
    });

    this.registry = loadCommands(undefined, {
      onError: (file, err) => this.logger.error(`加载指令 ${file} 失败`, err)
    });

    this.messageCache = new MessageCache();
    this.confirm = new ConfirmService();
    this.rateLimit = new RateLimiter();
    this.audit = new AuditLog({ groupStore: this.groupStore, logger: this.logger });
    this.adminActions = new AdminActions({ getApi: () => this.api, logger: this.logger });

    this.qaStore = new QaStore({
      file: this.paths.qaFile,
      backupsDir: this.paths.backupsDir,
      imagesDir: this.paths.qaImagesDir,
      logger: this.logger
    });
    try {
      this.qaStore.migrateLegacy(this.groupStore.list());
    } catch (err) {
      this.logger.warn('迁移旧版问答数据失败', err);
    }
    this.qaService = new QaService({ store: this.qaStore, logger: this.logger });
    this.qaImage = new QaImage({ getApi: () => this.api, logger: this.logger, paths: this.paths });

    this.stats = new StatsStore({ file: this.paths.statsFile, logger: this.logger });
    this.naruto = new NarutoService({ groupStore: this.groupStore, logger: this.logger });
    this.udonRankings = new UdonRankings();
    this.udonNinjas = new UdonNinjas();
    this.scheduleStore = new ScheduleStore({
      file: this.paths.schedulesFile,
      backupsDir: this.paths.backupsDir,
      imagesDir: this.paths.qaImagesDir,
      logger: this.logger
    });
    this.scheduler = null;

    this.mailer = new Mailer({ config: this.config, logger: this.logger });
    this.connectionLog = new ConnectionLog({ dir: this.paths.logsDir, logger: this.logger });
    this.alerts = new AlertService({ logger: this.logger, mailer: this.mailer, connectionLog: this.connectionLog });
    this._cleanupLogs();
    this._logCleanupTimer = setInterval(() => this._cleanupLogs(), 6 * 60 * 60 * 1000);
    this._logCleanupTimer.unref();
    this._imageCleanupTimer = setInterval(() => {
      try {
        this.cleanupQaImages();
      } catch (err) {
        this.logger.warn('清理未使用问答图片失败', err);
      }
    }, 60 * 60 * 1000);
    if (typeof this._imageCleanupTimer.unref === 'function') this._imageCleanupTimer.unref();
    this._authTimer = setInterval(() => {
      try {
        this.expireAuthorizations();
      } catch (err) {
        this.logger.warn('检查过期群授权失败', err);
      }
    }, 30 * 1000);
    if (typeof this._authTimer.unref === 'function') this._authTimer.unref();

    this.services = {
      config: this.config,
      groupStore: this.groupStore,
      admin: this.adminActions,
      cache: this.messageCache,
      confirm: this.confirm,
      rateLimit: this.rateLimit,
      audit: this.audit,
      qa: this.qaService,
      qaStore: this.qaStore,
      qaImage: this.qaImage,
      speakerStats: this.stats,
      schedules: this.scheduleStore,
      naruto: this.naruto,
      udonRankings: this.udonRankings,
      udonNinjas: this.udonNinjas,
      getScheduler: () => this.scheduler,
      mailer: this.mailer,
      stats: { recordCommand: () => this.recordCommand() },
      ownerBind: (openid, code) => this.bindMaster(openid, code),
      updateGroupName: (openid, name) => this.updateGroupName(openid, name),
      getWebPort: () => this.webPort,
      getStatus: () => this.getStatus()
    };

    this.nickname = this.config.get().bot.nickname || '';
    this.selfId = this.config.get().bot.selfId || '';
    this.webPort = 0;
    this._statsTimer = null;
    this._prewarmTimer = null;

    this.api = null;
    this.gateway = null;
    this.router = null;
    this.replyService = null;
    this.dispatcher = null;
    this.state = 'stopped';
    this.detail = '';
    this.startedAt = 0;
  }

  getStatus() {
    const gatewayStatus = this.gateway
      ? this.gateway.getStatus()
      : { state: 'stopped', detail: '', connectedAt: 0, hasSession: false, attempts: 0, lastClose: null };

    const state = this.state === 'unconfigured' ? 'unconfigured' : gatewayStatus.state;
    return {
      state,
      detail: state === 'unconfigured' ? this.detail : this.detail || gatewayStatus.detail,
      selfId: gatewayStatus.selfId || this.selfId || '',
      configured: this.config.isConfigured(),
      groupCount: this.groupStore.count(),
      dataDir: this.dataRoot,
      startedAt: this.startedAt,
      connectedAt: gatewayStatus.connectedAt,
      commandCount: this.registry.all().length,
      version: readVersion(),
      nickname: this.nickname,
      webPort: this.webPort,
      onebotEndpoint: this.gateway && this.gateway.endpointText ? this.gateway.endpointText() : '',
      attempts: Number(gatewayStatus.attempts) || 0,
      lastClose: gatewayStatus.lastClose || null,
      lastCloseText: this.gateway ? this.gateway.describeClose() : '',
      lastErrorAt: Number(gatewayStatus.lastErrorAt) || 0
    };
  }

  async start() {
    const action = this.startedAt ? '重连网关' : '启动';
    this.connectionLog.manual({ action });
    const validation = this.config.validate();
    if (!validation.ok) {
      if (this.gateway || this.scheduler) this.stop();
      this.alerts.reset();
      this.state = 'unconfigured';
      this.detail = validation.message;
      this.logger.warn(`暂不连接：${validation.message}`);
      this.emit('status', this.getStatus());
      return this.getStatus();
    }

    if (this.scheduler) {
      this.scheduler.stop();
      this.scheduler = null;
    }
    this._disposeConnection();

    this.logger.info(`启动机器人服务，数据目录: ${this.dataRoot}`);
    this.api = new Api({ config: this.config, logger: this.logger });
    this.replyService = new ReplyService({ api: this.api, config: this.config, logger: this.logger });
    this.router = new Router({
      config: this.config,
      groupStore: this.groupStore,
      registry: this.registry,
      logger: this.logger,
      services: this.services
    });

    const botContext = {
      getStatus: () => this.getStatus(),
      appInfo: {
        dataDir: this.dataRoot,
        version: readVersion(),
        mode: this.electronApp ? 'electron' : 'headless'
      }
    };

    this.dispatcher = new Dispatcher({
      config: this.config,
      groupStore: this.groupStore,
      router: this.router,
      reply: this.replyService,
      logger: this.logger,
      botContext,
      admin: this.adminActions,
      cache: this.messageCache,
      audit: this.audit,
      qaStore: this.qaStore,
      qaImage: this.qaImage,
      speakerStats: this.stats
    });

    this.gateway = new Gateway({
      api: this.api,
      config: this.config,
      logger: this.logger,
      hooks: {
        onReconnect: info => this.connectionLog.retry(info)
      }
    });
    this.gateway.on('drop', close => this.alerts.drop(close));
    this.gateway.on('online', info => {
      this.alerts.online(info);
      this.connectionLog.resetRetry();
      this.adminActions.clearCache();
      this.warmQaMedia();
      try {
        this.cleanupQaImages();
      } catch (err) {
        this.logger.warn('清理未使用问答图片失败', err);
      }
    });
    this.gateway.on('recoveryFailed', close => {
      this.alerts.recoveryFailed(close).catch(() => this.logger.warn('重连失败告警处理异常'));
    });
    this.gateway.on('state', (status) => {
      this.state = status.state;
      this.detail = status.detail || '';
      this.emit('status', this.getStatus());
    });
    this.gateway.on('dispatch', (eventType, data) => {
      if (eventType === 'GROUP_LIST_SYNC') {
        this.handleGroupList(data);
        return;
      }
      if (eventType === 'GROUP_META') {
        if (data && data.group_id && data.group_name) {
          this.updateGroupName(String(data.group_id), data.group_name);
        }
        return;
      }
      if (eventType === 'READY' && data && data.user) {
        const nickname = String(data.user.username || '');
        const selfId = data.user.id ? String(data.user.id) : this.selfId;
        const patchBot = {};
        if (nickname && nickname !== this.nickname) {
          this.nickname = nickname;
          patchBot.nickname = nickname;
        }
        if (selfId && selfId !== this.selfId) {
          this.selfId = selfId;
          patchBot.selfId = selfId;
        }
        if (Object.keys(patchBot).length) {
          try {
            this.config.update({ bot: patchBot });
          } catch (err) {
            this.logger.warn('保存机器人信息失败', err);
          }
          this.emit('status', this.getStatus());
        }
      }
      const dispatcher = this.dispatcher;
      const gateway = this.gateway;
      const connection = gateway?.connection;
      const isCurrent = () => Boolean(connection && this.dispatcher === dispatcher &&
        this.gateway === gateway && gateway.connection === connection && gateway.state === 'online');
      dispatcher.handle(eventType, data, isCurrent).catch((err) => {
        this.logger.error(`事件处理未捕获异常: ${eventType}`, err);
      });
    });

    this.state = 'connecting';
    this.detail = '';
    this.startedAt = Date.now();
    this.scheduler = new Scheduler({
      store: this.scheduleStore,
      groupStore: this.groupStore,
      reply: this.replyService,
      qaImage: this.qaImage,
      logger: this.logger
    });
    this.scheduler.start();
    this.emit('status', this.getStatus());
    const started = this.gateway.start();
    if (started && typeof started.catch === 'function') {
      started.catch((err) => this.logger.error('启动 OneBot 网关失败', err));
    }
    if (this.electronApp) this._warmRuntimeCaches();
    return this.getStatus();
  }

  /** 预热出图窗口、榜单合区列表和忍者目录，减少首条指令等待 */
  _warmRuntimeCaches() {
    if (this._prewarmTimer) {
      clearTimeout(this._prewarmTimer);
      this._prewarmTimer = null;
    }
    Promise.resolve()
      .then(() => prewarmHtmlRenderer({ width: 760 }))
      .catch(() => {});
    if (this.udonRankings && typeof this.udonRankings.prewarm === 'function') {
      Promise.resolve()
        .then(() => this.udonRankings.prewarm())
        .catch(() => {});
    }
    this._prewarmTimer = setTimeout(() => {
      this._prewarmTimer = null;
      if (this.udonNinjas && typeof this.udonNinjas.prewarm === 'function') {
        Promise.resolve()
          .then(() => this.udonNinjas.prewarm())
          .catch(() => {});
      }
    }, 4000);
    if (typeof this._prewarmTimer.unref === 'function') this._prewarmTimer.unref();
  }

  stop() {
    this.connectionLog.manual({ action: '停止' });
    if (this.scheduler) {
      this.scheduler.stop();
      this.scheduler = null;
    }
    this._disposeConnection();
    if (this._statsTimer) {
      clearTimeout(this._statsTimer);
      this._statsTimer = null;
      try {
        this.config.save({ backup: false });
      } catch {
        /* ignore */
      }
    }
    try {
      this.groupStore.flush();
    } catch (err) {
      this.logger.warn('保存群配置失败', err);
    }
    try {
      this.qaStore.flush();
    } catch (err) {
      this.logger.warn('保存问答数据失败', err);
    }
    try {
      this.stats.flush();
    } catch (err) {
      this.logger.warn('保存发言统计失败', err);
    }
    this.state = 'stopped';
    this.detail = '';
    this.emit('status', this.getStatus());
  }

  _disposeConnection() {
    this.alerts.reset();
    this.connectionLog.resetRetry();
    if (this._prewarmTimer) {
      clearTimeout(this._prewarmTimer);
      this._prewarmTimer = null;
    }
    if (this.gateway) {
      try {
        this.gateway.removeAllListeners();
        this.gateway.stop();
      } catch {
        /* ignore */
      }
    }
    this.gateway = null;
    this.dispatcher = null;
    this.router = null;
    this.replyService = null;
    this.api = null;
  }

  async updateConfig(patch) {
    this.config.update(patch || {});
    const level = this.config.get().log && this.config.get().log.level;
    if (level) this.logger.setLevel(level);

    if (this.config.isConfigured()) {
      this.logger.info('配置已更新，重新连接');
      await this.start();
    } else {
      this.stop();
    }
    return this.config.redacted();
  }

  updateGroup(openid, patch) {
    return this.groupStore.update(openid, patch);
  }

  /**
   * 到期后只关闭授权，不删除群配置、问答、定时任务、榜单等任何数据。
   * @param {number} now
   * @returns {number} 本次关闭的群数量
   */
  expireAuthorizations(now = Date.now()) {
    let changed = 0;
    for (const summary of this.groupStore.list()) {
      const auth = summary.authorization || {};
      if (auth.enabled === false || !auth.expireAt) continue;
      const expireAt = new Date(auth.expireAt).getTime();
      if (!Number.isFinite(expireAt) || expireAt > now) continue;
      const current = this.groupStore.ensure(summary.groupOpenid);
      this.groupStore.update(summary.groupOpenid, {
        authorization: { ...(current.authorization || {}), enabled: false }
      });
      changed += 1;
    }
    if (changed) this.logger.info(`已自动关闭 ${changed} 个到期群授权（群数据保留）`);
    return changed;
  }

  updateGroupName(openid, name) {
    const value = String(name || '').trim();
    if (!openid || !value) return;
    const group = this.groupStore.ensure(openid);
    if (group.groupName !== value) this.groupStore.update(openid, { groupName: value });
    if (this.gateway && typeof this.gateway.setGroupNameCache === 'function') {
      this.gateway.setGroupNameCache(openid, value);
    }
  }

  handleGroupList(list) {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (!item || item.group_id === undefined) continue;
      const id = String(item.group_id);
      this.groupStore.ensure(id);
      const name = String(item.group_name || '').trim();
      if (name) this.updateGroupName(id, name);
    }
  }

  listGroups() {
    return this.groupStore.list();
  }

  /** OneBot 11 直接发送图片 URL / base64，不需要提前上传素材 */
  warmQaMedia() {
    /* noop */
  }

  recordCommand() {
    const stats = this.config.get().stats;
    stats.totalCommands = (stats.totalCommands || 0) + 1;
    const key = dayKey();
    stats.daily = stats.daily || {};
    stats.daily[key] = (stats.daily[key] || 0) + 1;

    if (this._statsTimer) return;
    this._statsTimer = setTimeout(() => {
      this._statsTimer = null;
      try {
        this.config.save({ backup: false });
      } catch (err) {
        this.logger.warn('保存统计失败', err);
      }
    }, 2000);
    if (typeof this._statsTimer.unref === 'function') this._statsTimer.unref();
  }

  generateBindCode({ ttlMinutes = 30 } = {}) {
    const code = String(Math.floor(100000 + Math.random() * 900000));
    const expireAt = new Date(Date.now() + ttlMinutes * 60000).toISOString();
    this.config.update({
      master: { ...this.config.get().master, bindCode: code, bindCodeExpireAt: expireAt }
    });
    return { code, expireAt };
  }

  unbindMaster() {
    this.config.update({
      master: { openid: '', boundAt: '', bindCode: '', bindCodeExpireAt: '' }
    });
    return this.config.redacted();
  }

  /** 校验绑定码；成功返回 { ok, message } */
  bindMaster(openid, code) {
    const master = this.config.get().master || {};
    if (!master.bindCode) return { ok: false, message: '请先在 Web 后台「连接设置」生成主人绑定码' };
    const expireAt = new Date(master.bindCodeExpireAt || 0).getTime();
    if (!Number.isFinite(expireAt) || expireAt < Date.now()) {
      return { ok: false, message: '绑定码已过期，请在 Web 后台重新生成' };
    }
    if (String(code) !== String(master.bindCode)) {
      return { ok: false, message: '绑定码错误或已过期，请在 Web 后台重新生成' };
    }
    this.config.update({
      master: {
        openid,
        boundAt: new Date().toISOString(),
        bindCode: '',
        bindCodeExpireAt: ''
      }
    });
    return { ok: true, message: '绑定成功，你已成为主人（L1）。' };
  }

  getOverview() {
    this.expireAuthorizations();
    const config = this.config.get();
    const groups = this.groupStore.list();
    let valid = 0;
    let expired = 0;
    for (const group of groups) {
      const auth = group.authorization || {};
      if (auth.enabled === false) continue;
      if (!auth.expireAt) valid += 1;
      else if (new Date(auth.expireAt).getTime() > Date.now()) valid += 1;
      else expired += 1;
    }

    const status = this.getStatus();
    const daily = (config.stats && config.stats.daily) || {};
    return {
      status: status.state,
      detail: status.detail,
      selfId: status.selfId,
      nickname: this.nickname || '-',
      version: status.version,
      startedAt: status.startedAt,
      uptimeMs: this.startedAt ? Date.now() - this.startedAt : 0,
      groupsValid: valid,
      groupsExpired: expired,
      todayCommands: daily[dayKey()] || 0,
      totalCommands: (config.stats && config.stats.totalCommands) || 0,
      webPort: this.webPort,
      gateway: status.onebotEndpoint || 'OneBot 11',
      runtime: `Node ${process.versions.node} / Electron ${process.versions.electron || '-'}`,
      masterOpenid: (config.master && config.master.openid) || '',
      lastClose: status.lastClose,
      lastCloseText: status.lastCloseText,
      reconnectAttempts: status.attempts,
      mailEnabled: this.mailer.isEnabled()
    };
  }

  tailLogs(lines = 200) {
    return this.logger.tail(lines);
  }

  _cleanupLogs() {
    const keepDays = this.config.get().log?.keepDays;
    this.logger.keepDays = Number.isInteger(keepDays) && keepDays >= 0 ? keepDays : 14;
    this.logger.cleanup();
    this.connectionLog.cleanup();
  }

  /** 删除不再被任何问答/定时任务引用的本地图片，避免换图或删条目后旧图一直残留 */
  cleanupQaImages(options = {}) {
    const referenced = collectReferencedImages(this.qaStore.list(), this.scheduleStore.list());
    const result = cleanupOrphanImages(this.paths.qaImagesDir, referenced, options);
    if (result.removed > 0) {
      this.logger.info(`清理未使用问答图片 ${result.removed} 张，释放 ${Math.round(result.bytes / 1024)}KB`);
    }
    return result;
  }

  shutdown() {
    clearInterval(this._logCleanupTimer);
    this._logCleanupTimer = null;
    clearInterval(this._authTimer);
    this._authTimer = null;
    clearInterval(this._imageCleanupTimer);
    this._imageCleanupTimer = null;
    this.stop();
  }
}

module.exports = { BotService, readVersion };
