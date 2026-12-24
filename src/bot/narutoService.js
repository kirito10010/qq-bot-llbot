'use strict';

const { NarutoClient, NarutoError, translateError } = require('./narutoClient');

const CACHE_MS = 60 * 1000;

function toNumber(value) {
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
}

function toNumberOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function round2(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100) / 100;
}

function formatPoints(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '-';
  return num.toFixed(5);
}

function hasPackage(row) {
  const name = row && row.rewardPackageName;
  if (!name) return false;
  const text = String(name).trim();
  return Boolean(text) && text !== '-';
}

/** 礼包档位天然顺序：传说 > 英雄 > 精英 > 其他 */
function packageOrder(name) {
  const text = String(name || '');
  if (text.includes('传说')) return 0;
  if (text.includes('英雄')) return 1;
  if (text.includes('精英')) return 2;
  return 3;
}

/** 去掉同名礼包里的「本服- / 跨服-」前缀冲突：保留原样，只用于展示 */
function packageTitle(name) {
  return String(name || '').trim() || '未命名礼包';
}

class NarutoService {
  /**
   * @param {{groupStore:any, logger:any, client?:NarutoClient, baseUrl?:string}} options
   */
  constructor({ groupStore, logger, client = null, baseUrl }) {
    this.groupStore = groupStore;
    this.logger = logger;
    this.client = client || new NarutoClient({ baseUrl, logger });
    /** @type {Map<string, {at:number, value:any}>} */
    this.cache = new Map();
  }

  clearCache() {
    this.cache.clear();
  }

  _cached(key) {
    const item = this.cache.get(key);
    if (!item) return null;
    if (Date.now() - item.at > CACHE_MS) {
      this.cache.delete(key);
      return null;
    }
    return item.value;
  }

  _store(key, value) {
    this.cache.set(key, { at: Date.now(), value });
    if (this.cache.size > 200) {
      const now = Date.now();
      for (const [key2, item] of this.cache) {
        if (now - item.at > CACHE_MS) this.cache.delete(key2);
      }
    }
    return value;
  }

  /** 取本群火影配置（含明文密码，仅在内存中流转，不落日志） */
  accountOf(groupOpenid) {
    const config = this.groupStore.ensure(groupOpenid);
    const naruto = config.naruto || {};
    const password = this.groupStore.getNarutoPassword
      ? this.groupStore.getNarutoPassword(groupOpenid)
      : '';
    return {
      username: naruto.username || '',
      password,
      organizationId: Number(naruto.organizationId) || 0,
      organizationName: naruto.organizationName || '',
      weekDate: naruto.weekDate || ''
    };
  }

  _requireAccount(groupOpenid) {
    const account = this.accountOf(groupOpenid);
    if (!account.username || !account.password) {
      throw new NarutoError(
        '本群还没配置火影账号，请让管理员在后台「功能配置 → 火影数据」里填写',
        { kind: 'config' }
      );
    }
    if (!account.organizationId) {
      throw new NarutoError('本群还没选择火影组织，请让管理员在后台配置', { kind: 'config' });
    }
    return account;
  }

  async _token(groupOpenid, account) {
    const key = `token:${account.username}`;
    const cached = this._cached(key);
    if (cached) return cached;
    const token = await this.client.login(account.username, account.password);
    return this._store(key, token);
  }

  async _weeks(groupOpenid, account) {
    const key = `${groupOpenid}:weeks:${account.organizationId}`;
    const cached = this._cached(key);
    if (cached) return cached;
    const token = await this._token(groupOpenid, account);
    const weeks = await this.client.weeks(token, account.organizationId);
    return this._store(key, weeks);
  }

  async _records(groupOpenid, account, weekDate) {
    const key = `${groupOpenid}:records:${account.organizationId}:${weekDate}`;
    const cached = this._cached(key);
    if (cached) return cached;
    const token = await this._token(groupOpenid, account);
    const records = await this.client.records(token, account.organizationId, weekDate);
    return this._store(key, records);
  }

  /**
   * 组织积分视图：最新一周，按总积分降序
   * @returns {Promise<{organizationName:string, weekDate:string, total:number, rows:Array}>}
   */
  async buildOrgPoints(groupOpenid) {
    const account = this._requireAccount(groupOpenid);
    const weeks = await this._weeks(groupOpenid, account);
    if (!weeks.length) {
      throw new NarutoError('该组织还没有周记录', { kind: 'empty' });
    }
    const weekDate = weeks[0];
    const records = await this._records(groupOpenid, account, weekDate);

    const rows = records
      .map((row) => ({
        name: String(row.memberName || '未知玩家'),
        position: String(row.position || ''),
        battleCount: toNumberOrNull(row.ninjaBattleCount),
        totalPower: toNumberOrNull(row.totalPower),
        powerIncrease: toNumberOrNull(row.powerIncrease),
        copperContribution: toNumberOrNull(row.copperContribution),
        beastSacrifice: toNumberOrNull(row.beastSacrifice),
        renegadeCount: toNumberOrNull(row.renegadeCount),
        isRenegadeLeader: toNumberOrNull(row.isRenegadeLeader),
        lastWeekPoints: toNumberOrNull(row.lastWeekPoints),
        thisWeekPoints: toNumberOrNull(row.thisWeekPoints),
        totalPoints: toNumberOrNull(row.totalPoints),
        rewardPackageName: String(row.rewardPackageName || '').trim(),
        pointsAfterDeduction: toNumberOrNull(row.pointsAfterDeduction)
      }))
      .sort((a, b) => (b.totalPoints ?? -Infinity) - (a.totalPoints ?? -Infinity))
      .map((row, index) => ({ ...row, rank: index + 1 }));

    return {
      organizationName: account.organizationName || `组织 ${account.organizationId}`,
      weekDate,
      total: rows.length,
      rows
    };
  }

  /**
   * 分包名单视图：最新周优先；最新周没有分包时回退到最近有分包的周
   * @returns {Promise<{organizationName:string, weekDate:string, fallbackFrom:string, groups:Array, total:number}>}
   */
  async buildSubcontract(groupOpenid) {
    const account = this._requireAccount(groupOpenid);
    const weeks = await this._weeks(groupOpenid, account);
    if (!weeks.length) {
      throw new NarutoError('该组织还没有周记录', { kind: 'empty' });
    }

    const candidates = weeks.slice(0, 4);
    let chosen = null;
    for (const weekDate of candidates) {
      const records = await this._records(groupOpenid, account, weekDate);
      const packed = records.filter(hasPackage);
      if (packed.length) {
        chosen = { weekDate, records, packed };
        break;
      }
    }

    if (!chosen) {
      throw new NarutoError('最近几周都没有分包记录', { kind: 'empty' });
    }

    const latest = weeks[0];
    const groups = new Map();
    for (const row of chosen.packed) {
      const title = packageTitle(row.rewardPackageName);
      if (!groups.has(title)) {
        groups.set(title, {
          name: title,
          ratio: round2(toNumber(row.deductionRatio) * 100),
          rows: []
        });
      }
      groups.get(title).rows.push({
        name: String(row.memberName || '未知玩家'),
        totalPoints: round2(row.totalPoints),
        afterPoints: round2(row.pointsAfterDeduction)
      });
    }

    const list = [...groups.values()]
      .sort((a, b) => packageOrder(a.name) - packageOrder(b.name))
      .map((group) => {
        const rows = group.rows
          .sort((a, b) => b.totalPoints - a.totalPoints)
          .map((row, index) => ({ ...row, rank: index + 1 }));
        return {
          name: group.name,
          ratio: group.ratio,
          rows,
          totalPoints: round2(rows.reduce((sum, row) => sum + row.totalPoints, 0)),
          afterPoints: round2(rows.reduce((sum, row) => sum + row.afterPoints, 0))
        };
      });

    const total = list.reduce((sum, group) => sum + group.rows.length, 0);
    return {
      organizationName: account.organizationName || `组织 ${account.organizationId}`,
      weekDate: chosen.weekDate,
      fallbackFrom: chosen.weekDate === latest ? '' : latest,
      groups: list,
      total
    };
  }

  /** 后台「读取组织」：用账号密码登录并返回组织列表 */
  async listOrganizations({ username, password }) {
    const token = await this.client.login(username, password);
    const list = await this.client.organizations(token);
    return list.map((item) => ({
      id: Number(item.id) || 0,
      name: String(item.name || ''),
      ownerId: Number(item.ownerId) || 0,
      memberCount: Number(item.memberCount) || 0
    }));
  }

  /** 后台「测试连接」 */
  async testAccount({ username, password, organizationId }) {
    const token = await this.client.login(username, password);
    if (!organizationId) return { ok: true, message: '登录成功，但还没有选择组织', weekDate: '' };
    const weeks = await this.client.weeks(token, organizationId);
    const weekDate = weeks.length ? weeks[0] : '';
    this.clearCache();
    return {
      ok: true,
      weekDate,
      message: weekDate ? `连接正常，最新数据 ${weekDate}` : '连接正常，但该组织还没有周记录'
    };
  }
}

module.exports = {
  NarutoService,
  translateError,
  hasPackage,
  packageOrder,
  formatPoints,
  round2,
  CACHE_MS
};
