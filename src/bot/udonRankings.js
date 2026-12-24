'use strict';

const { requestJson } = require('./udonHttp');
const BASE = '/api/v1/rankings';
const LIMIT = '200';
const OPTIONS_CACHE_MS = 10 * 60_000;
const BOARD_CACHE_MS = 2 * 60_000;
const SELECTION_MS = 5 * 60_000;

const PLAYER_COLUMNS = ['排名', '角色名', '战力', '先攻', '服务器'];
const BOARDS = {
  power: { name: '战力排行榜', columns: PLAYER_COLUMNS },
  initiative: { name: '先攻排行榜', columns: PLAYER_COLUMNS },
  ninja: { name: '忍者排行榜', columns: ['排名', '角色名', '忍者数', '服务器'] },
  guild: { name: '组织排行榜', columns: ['排名', '组织名', '等级', '人数', '总战力', '首领'] }
};


function parseOptions(data) {
  if (!Array.isArray(data?.groups) || !Array.isArray(data.cross_servers)) throw new Error('合区数据格式异常');
  const ids = new Map(data.groups.map(({ name, query_id: id }) => [name, id]));
  const official = new Map(data.groups.map(({ name, official_groups: ranges }) => [name, Array.isArray(ranges) ? ranges : []]));
  const names = [...new Set(data.cross_servers.flatMap(({ groups }) => {
    if (!Array.isArray(groups)) throw new Error('跨服区间数据格式异常');
    return groups.map((group) => group?.name).filter((name) => typeof name === 'string' && name.trim());
  }))];
  if (!names.length || names.some((name) => !Number.isSafeInteger(ids.get(name)) || ids.get(name) <= 0)) {
    throw new Error('合区缺少有效查询编号');
  }
  const weight = (name) => (name.includes('不删档') ? 0 : name.includes('联盟') ? 1 : 2) * 100_000
    + Number(name.match(/\d+/)?.[0] || 0);
  return [{ name: '全服', id: null }, ...names.sort((a, b) => weight(a) - weight(b))
    .map((name) => ({ name, id: ids.get(name), ranges: official.get(name).map(serverRange).filter(Boolean) }))];
}

function serverRange(value) {
  if (typeof value !== 'string') return null;
  const match = /^(不删档|公测|联盟)?\s*(\d{1,5})(?:\s*[-–—~～]\s*(\d{1,5}))?\s*区$/u.exec(value.normalize('NFKC').trim());
  if (!match) return null;
  const start = Number(match[2]);
  const end = Number(match[3] || match[2]);
  return start > 0 && end >= start ? { prefix: match[1] || '', start, end } : null;
}

function originalServer(value) {
  const range = serverRange(display(value).match(/^(?:不删档|公测|联盟)?\s*\d{1,5}\s*区/u)?.[0]);
  return range ? `${range.prefix || '不删档'}${range.start}区` : '';
}

function rankTimestamp(value) {
  return Number.isFinite(value) && value > 0 && value <= 8.64e12 ? value : null;
}

function projectPower(item, timestamp) {
  return { name: display(item?.role_name), server: originalServer(item?.server_name), power: number(item?.combat_power),
    rank: Number.isSafeInteger(item?.rank) && item.rank > 0 ? item.rank : null, timestamp };
}

function rankPath(kind, { id, name }) {
  let endpoint = '';
  let params;
  if (kind === 'ninja' || kind === 'initiative') {
    endpoint = `/${kind}`;
    params = { svr_id: id === null ? '' : id, limit: LIMIT };
  } else if (id === null) {
    endpoint = '/all';
    params = { kind, limit: LIMIT };
  } else if (kind === 'guild') {
    endpoint = '/guilds';
    params = { group_name: name, rank_type: 0, limit: LIMIT };
  } else {
    params = { svr_id: id, rank_type: 1, role_cat: 0, merged: 1 };
  }
  return `${BASE}${endpoint}?${new URLSearchParams(params)}`;
}

function display(value) {
  return typeof value === 'string' ? value.trim() || '—' : '—';
}

function number(value) {
  return Number.isFinite(value) ? value.toLocaleString('zh-CN') : '—';
}

function projectRow(kind, item, all) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('榜单记录格式异常');
  const rank = kind === 'power' && !all ? item.rank
    : kind === 'ninja' || kind === 'guild' ? item.grank || item.rank : item.grank;
  if (!Number.isSafeInteger(rank) || rank < 1) throw new Error('榜单缺少有效排名');
  if (kind === 'guild') {
    return [String(rank), display(item.guild_name), number(item.guild_level),
      `${number(item.member_count)}/${number(item.max_member_count)}`, number(item.guild_power), display(item.chief_name)];
  }
  const server = display(item.server_name).split(/\s+/u)[0];
  const player = [String(rank), display(item.role_name)];
  return kind === 'ninja' ? [...player, number(item.ninja_num), server]
    : [...player, number(item.combat_power), number(item.max_initiative), server];
}

class UdonRankings {
  constructor({ request = requestJson, now = Date.now } = {}) {
    this.request = request;
    this.now = now;
    this.options = null;
    this.optionsUntil = 0;
    this.loadingOptions = null;
    this.selections = new Map();
    this.originalServers = null;
    this.loadingOriginalServers = null;
    this.originalBoards = new Map();
    this.boardCache = new Map();
    this.loadingBoards = new Map();
  }

  selectionKey(ctx) {
    return JSON.stringify([ctx.groupOpenid, ctx.userOpenid]);
  }

  findSelection(ctx, body) {
    if (!ctx.groupOpenid || !ctx.userOpenid || !/^[0-9０-９]+$/u.test(body)) return null;
    const key = this.selectionKey(ctx);
    const session = this.selections.get(key);
    if (!session?.options || session.expires <= this.now()) return null;
    const index = Number(body.replace(/[０-９]/g, (ch) => String(ch.charCodeAt(0) - 0xff10)));
    return { key, session, index, commandName: BOARDS[session.kind].name };
  }

  async openSelection(kind, ctx) {
    if (!ctx.userOpenid) return { text: '无法识别发起人，请重新发送指令' };
    const key = this.selectionKey(ctx);
    const now = this.now();
    for (const [id, session] of this.selections) {
      if (session.expires <= now) this.selections.delete(id);
    }
    const session = { kind, expires: now + SELECTION_MS };
    this.selections.set(key, session);
    const isCurrent = () => this.selections.get(key) === session;
    const onFailure = () => { if (isCurrent()) this.selections.delete(key); };
    try {
      const options = await this.getOptions();
      if (!isCurrent()) return null;
      session.options = options;
      session.expires = this.now() + SELECTION_MS;
      const example = ctx.groupConfig.requirePrefix === false ? '1' : `${ctx.prefix}1`;
      const view = { name: BOARDS[kind].name, options: options.map((option) => option.name), example };
      // 用户在挑编号的时候后台预热各合区榜单，选完后可直接命中缓存
      this._prefetchBoards(kind, options);
      return { text: '', narutoImage: { kind: 'udonOptions', view, isCurrent, onFailure } };
    } catch {
      if (!isCurrent()) return null;
      onFailure();
      return { text: '暂时无法获取乌冬图鉴的合区列表，请稍后重试' };
    }
  }

  async select({ key, session, index }) {
    const isCurrent = () => this.selections.get(key) === session;
    if (!isCurrent() || session.expires <= this.now()) return null;
    const option = session.options[index - 1];
    if (!option) return { text: `请输入图中的序号（1–${session.options.length}）` };
    if (session.busy) return null;
    session.busy = true;
    try {
      const view = await this.getBoard(session.kind, option);
      if (!isCurrent()) return null;
      this.selections.delete(key);
      if (session.expires <= this.now()) return null;
      if (!view.rows.length) return { text: `「${view.group}」暂无${view.name}记录` };
      return { text: '', narutoImage: { kind: 'udonBoard', view } };
    } catch {
      if (!isCurrent() || session.expires <= this.now()) return null;
      session.busy = false;
      return { text: '暂时无法获取乌冬图鉴榜单，可以重新回复序号重试' };
    }
  }

  _refreshOptions() {
    if (!this.loadingOptions) {
      this.loadingOptions = Promise.resolve()
        .then(() => this.request(`${BASE}/groups`))
        .then((data) => {
          const options = parseOptions(data);
          this.options = options;
          this.optionsUntil = this.now() + OPTIONS_CACHE_MS;
          return options;
        })
        .finally(() => {
          this.loadingOptions = null;
        });
    }
    return this.loadingOptions;
  }

  async getOptions() {
    if (this.options && this.now() < this.optionsUntil) return this.options;
    // 有旧列表时先返回旧列表，后台刷新，避免用户每次都要等网络
    if (this.options) {
      this._refreshOptions().catch(() => {});
      return this.options;
    }
    return this._refreshOptions();
  }

  /** 启动后预热合区列表，打开选择页不再等待第一次网络请求 */
  async prewarm() {
    try {
      await this.getOptions();
      return true;
    } catch {
      return false;
    }
  }

  async resolveOriginalServer(value) {
    const range = serverRange(value);
    if (!range || range.start !== range.end) return {};
    if (!this.originalServers || this.originalServers.until <= this.now()) {
      this.loadingOriginalServers ??= Promise.resolve().then(() => this.request('/api/v1/fullrank/servers')).then((data) => {
        if (data?.ok !== true || !Array.isArray(data.items) || data.items.length > 10000) throw new Error('原区目录格式异常');
        const index = new Map();
        for (const row of data.items) {
          const name = originalServer(row?.name);
          if (!name || !Number.isSafeInteger(row?.svr_id) || row.svr_id <= 0) continue;
          const number = serverRange(name).start;
          if (!index.has(number)) index.set(number, new Map());
          index.get(number).set(row.svr_id, { id: row.svr_id, name });
        }
        if (data.items.length && !index.size) throw new Error('原区目录没有可识别区服');
        this.originalServers = { index, until: this.now() + 300_000 };
      }).finally(() => { this.loadingOriginalServers = null; });
      await this.loadingOriginalServers;
    }
    const matches = [...(this.originalServers.index.get(range.start)?.values() || [])]
      .filter(({ name }) => !range.prefix || name.startsWith(range.prefix));
    return matches.length === 1 ? { option: matches[0] }
      : matches.length ? { choices: matches.map(({ name }) => name) } : {};
  }

  async getOriginalPower(option, count, signal) {
    if (!Number.isSafeInteger(option?.id) || !Number.isInteger(count) || count < 1 || count > 200) throw new Error('原区榜参数异常');
    const limit = Math.min(count + 1, 200);
    const key = `${option.id}:${limit}`;
    const cached = this.originalBoards.get(key);
    let view = cached?.until > this.now() ? cached.view : null;
    if (!view) {
      const params = new URLSearchParams({ svr_id: String(option.id), sort: 'power', limit: String(limit), offset: '0' });
      const data = await this.request(`/api/v1/fullrank?${params}`, { signal });
      if (data?.ok !== true || !Number.isSafeInteger(data.total) || data.total < 0 || data.limit !== limit || data.offset !== 0 ||
          !Array.isArray(data.items) || data.items.length !== Math.min(data.total, limit)) throw new Error('原区榜响应格式异常');
      let prior;
      const rows = data.items.map((item) => {
        const rank = item?.rank;
        const power = item?.combat_power;
        if (item?.svr_id !== option.id || originalServer(item.svr_name) !== option.name) throw new Error('原区榜返回了其他区的数据');
        if (!Number.isSafeInteger(rank) || rank < 1 || !Number.isSafeInteger(power) || power < 0 ||
            typeof item.role_name !== 'string' || !item.role_name.trim()) throw new Error('原区榜记录字段异常');
        if (prior && (power > prior.power || rank < prior.rank || (rank === prior.rank && power !== prior.power))) {
          throw new Error('原区榜排序异常');
        }
        prior = { name: item.role_name.trim(), server: option.name, rank, power };
        return prior;
      });
      view = { rows, total: data.total, timestamp: rankTimestamp(data.ts) };
      for (const [id, entry] of this.originalBoards) if (entry.until <= this.now()) this.originalBoards.delete(id);
      if (this.originalBoards.size >= 128) this.originalBoards.delete(this.originalBoards.keys().next().value);
      this.originalBoards.set(key, { view, until: this.now() + 30_000 });
    }
    const lastPower = view.rows[count - 1]?.power;
    const tied = lastPower !== undefined && view.rows[count]?.power === lastPower;
    const rows = view.rows.slice(0, count + (tied ? 1 : 0));
    return { rows, total: view.total, timestamp: view.timestamp, tied, truncated: rows.length < view.total,
      missingFirst: rows.length > 0 && rows[0].rank !== 1 };
  }

  async resolveServer(value) {
    const options = await this.getOptions();
    const query = value.normalize('NFKC').trim();
    const range = serverRange(query);
    const named = options.find((option) => option.name.normalize('NFKC') === query);
    if (named && (!range || range.start !== range.end)) return { option: named, server: '' };
    if (!range) return {};
    const matches = new Map();
    for (const option of options) {
      for (const r of option.ranges || []) {
        if ((!range.prefix || range.prefix === r.prefix) && range.start >= r.start && range.end <= r.end) {
          const server = `${r.prefix || '不删档'}${range.start}区`;
          if (range.start === range.end) matches.set(`${server}:${option.id}`, { option, server });
          else if (range.start === r.start && range.end === r.end) matches.set(String(option.id), { option, server: '' });
        }
      }
    }
    if (!matches.size && named) return { option: named, server: originalServer(query) };
    if (matches.size === 1) return matches.values().next().value;
    if (matches.size > 1) return { choices: [...new Set([...matches.values()].map(({ option, server }) =>
      server ? `${server}（${option.name}）` : option.name))].slice(0, 6) };
    return {};
  }

  async findPower(scope, name, signal) {
    const { option, server } = scope;
    const key = name.normalize('NFKC').trim().toLowerCase();
    const normalizeName = (value) => value.normalize('NFKC').trim().toLowerCase();
    const sameName = (item) => item.name !== '—' && normalizeName(item.name).includes(key);
    const preferExact = (items) => {
      const exact = items.filter((item) => normalizeName(item.name) === key);
      return exact.length ? exact : items;
    };
    const project = (data, max) => {
      if (!Array.isArray(data?.items) || data.items.length > max) throw new Error('乌冬战力数据格式异常');
      return data.items.map((item) => projectPower(item, rankTimestamp(item?.ts) || rankTimestamp(data.ts))).filter(sameName);
    };
    const board = await this.request(rankPath('power', option), { signal });
    const boardHits = project(board, Number(LIMIT));
    const inScope = (items) => items.filter((item) => !server || item.server === server);
    const boardMatches = preferExact(inScope(boardHits));
    if (boardMatches.length) return { matches: boardMatches, nearby: [], partial: false };

    const params = new URLSearchParams({ q: name, limit: '100' });
    const data = await this.request(`${BASE}/search?${params}`, { signal });
    if (!Array.isArray(data?.items) || data.items.length > 100) throw new Error('乌冬玩家搜索数据格式异常');
    const searchHits = project({ ...data, items: data.items.filter((item) =>
      option.id === null || item?.group_name === option.name) }, 100);
    const matches = preferExact(inScope(searchHits));
    const nearby = matches.length ? [] : preferExact(searchHits.length ? searchHits : boardHits).filter((item) => item.server);
    return { matches, nearby, partial: data.items.length === 100 || data.total > data.items.length };
  }

  _boardKey(kind, option) {
    return `${kind}:${option.id === null ? 'all' : option.id}:${option.name}`;
  }

  _prefetchBoards(kind, options) {
    if (this.prefetching) return;
    const pending = [];
    for (const option of options || []) {
      const key = this._boardKey(kind, option);
      const cached = this.boardCache.get(key);
      if ((cached && cached.until > this.now()) || this.loadingBoards.has(key)) continue;
      pending.push(option);
    }
    if (!pending.length) return;
    let cursor = 0;
    let failures = 0;
    const worker = async () => {
      while (cursor < pending.length && failures < 3) {
        const option = pending[cursor];
        cursor += 1;
        try {
          await this.getBoard(kind, option);
        } catch {
          failures += 1;
        }
      }
    };
    this.prefetching = Promise.all([worker(), worker()]).finally(() => {
      this.prefetching = null;
    });
  }

  async getBoard(kind, option, signal) {
    const key = this._boardKey(kind, option);
    const cached = this.boardCache.get(key);
    if (cached && cached.until > this.now()) return cached.view;
    if (this.loadingBoards.has(key)) return this.loadingBoards.get(key);

    const pending = (async () => {
      const data = await this.request(rankPath(kind, option), signal ? { signal } : undefined);
      if (!Array.isArray(data?.items) || data.items.length > Number(LIMIT)) throw new Error('榜单数据格式异常');
      const timestamp = Number.isFinite(data.ts) && data.ts > 0 && data.ts <= 8.64e12 ? data.ts : null;
      const view = {
        ...BOARDS[kind],
        group: option.name,
        timestamp,
        rows: data.items.map((item) => projectRow(kind, item, option.id === null))
      };
      const now = this.now();
      for (const [id, entry] of this.boardCache) if (entry.until <= now) this.boardCache.delete(id);
      if (this.boardCache.size >= 64) this.boardCache.delete(this.boardCache.keys().next().value);
      this.boardCache.set(key, { view, until: now + BOARD_CACHE_MS });
      return view;
    })().finally(() => {
      this.loadingBoards.delete(key);
    });
    this.loadingBoards.set(key, pending);
    return pending;
  }
}

function rankCommand(kind, order) {
  const { name } = BOARDS[kind];
  return {
    name, order, category: '火影菜单', feature: 'naruto', groupOnly: true,
    description: '按合区查询乌冬图鉴榜单（图片）', usage: name,
    run(ctx) {
      const service = ctx.services.udonRankings;
      if (!service) return { text: '火影榜单暂不可用，请稍后重试' };
      return ctx.udonSelection ? service.select(ctx.udonSelection) : service.openSelection(kind, ctx);
    }
  };
}

module.exports = { UdonRankings, rankCommand };
