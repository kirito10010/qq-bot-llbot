'use strict';

const { requestJson } = require('./udonHttp');

const WIKI = '/api/v1/wiki';
const CACHE_MS = 5 * 60_000;
const DIRECTORY_PAGES = 10;
const DIRECTORY_LIMIT = 5000;
const DIRECTORY_BYTES = 4 * 1024 * 1024;

function ninjaId(value) {
  const id = String(value ?? '');
  return /^\d{1,16}$/.test(id) ? id : '';
}

function displayName(value) {
  return typeof value === 'string' ? value.replace(/[【［]/g, '[').replace(/[】］]/g, ']')
    .replace(/\s+/g, ' ').replace(/\s*([\[\]])\s*/g, '$1').trim() : '';
}

function releaseDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : '';
}

const TYPES = ['奥义', '普攻', '追打', '被动'];
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function plain(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/<\/?(?:br|p|div|li)\b[^>]*>/gi, '\n').replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (match, entity) => {
      const key = entity.toLowerCase();
      if (key[0] !== '#') return ENTITIES[key];
      const code = key[1] === 'x' ? Number.parseInt(key.slice(2), 16) : Number(key.slice(1));
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : match;
    }).replace(/\r\n?/g, '\n').trim();
}

function sortSkills(cards) {
  const rank = card => TYPES.includes(card.type) ? TYPES.indexOf(card.type) : TYPES.length;
  return cards.sort((a, b) => rank(a) - rank(b));
}

function skillCard(skill, subsBySkill = {}) {
  const id = ninjaId(skill.id);
  const rawType = plain(skill.type);
  const type = TYPES.find(value => rawType.includes(value)) || rawType || '技能';
  const tags = [plain(skill.damageType), (Array.isArray(skill.elements) ? skill.elements.map(plain).filter(Boolean).join('+') : '')];
  if (type === '奥义') {
    for (const [key, label] of [['enterCd', '进场冷却'], ['cd', '冷却时间'], ['mp', '查克拉消耗']]) {
      const value = skill[key];
      if ((typeof value === 'number' || typeof value === 'string' && value.trim()) && Number.isFinite(Number(value))) {
        tags.push(`${label}：${Number(value)}`);
      }
    }
    if (skill.isImmediately === true || Number(skill.isImmediately) === 1) tags.push('瞬发');
  }
  if (Array.isArray(skill.tags)) tags.push(...skill.tags.map(plain));
  const subs = Array.isArray(skill.subs) && skill.subs.length ? skill.subs : subsBySkill[id];
  const notes = [...new Set((Array.isArray(subs) ? subs : []).filter(Boolean).map(sub => {
    const desc = plain(sub.desc);
    const name = plain(sub.name || sub.label);
    return desc && name && !desc.startsWith(name) ? `${name}：${desc}` : desc;
  }).filter(Boolean))];
  return { name: plain(skill.name) || '未命名技能', type, tags: [...new Set(tags.filter(Boolean))],
    desc: plain(skill.desc) || '暂无技能描述', notes, stage: plain(skill.stageLabel) };
}

function skillBodyKey(card) {
  return JSON.stringify([card.name, card.type, card.desc]);
}

function sameContent(card, known) {
  return skillBodyKey(card) === skillBodyKey(known) &&
    card.tags.every(tag => known.tags.includes(tag)) && card.notes.every(note => known.notes.includes(note));
}

function distinctSkills(cards) {
  const unique = new Map();
  const seenNotes = new Set();
  for (const card of cards) {
    if (!card.stage) seenNotes.add(`${card.name}：${card.desc}`);
    const key = JSON.stringify([skillBodyKey(card), card.stage, [...card.tags].sort()]);
    const existing = unique.get(key);
    if (existing) existing.notes = [...new Set([...existing.notes, ...card.notes])];
    else unique.set(key, { ...card });
  }
  return sortSkills([...unique.values()]).map(card => ({ ...card, notes: card.notes.filter(note => {
    if (seenNotes.has(note)) return false;
    seenNotes.add(note);
    return true;
  }) }));
}

function breakthroughCards(records, subs, skillCards) {
  const families = new Map();
  for (const record of records) {
    const key = record.family || record.iconId || record.id;
    if (!families.has(key)) families.set(key, []);
    families.get(key).push(record);
  }
  const groups = [...families].map(([key, group]) => {
    const stages = group.sort((a, b) => (a.stage ?? 99) - (b.stage ?? 99)).map(record => {
      const card = skillCard(record, subs);
      const base = card.stage === '基础' || record.stage === 0;
      const same = base && skillCards.find(skill => !skill.stage && skillBodyKey(skill) === skillBodyKey(card) &&
        !['暂无技能描述', '技能描述暂未取得'].includes(card.desc));
      const notes = same ? card.notes.filter(note => !skillCards.some(skill => skill.notes.includes(note) ||
        !skill.stage && note === `${skill.name}：${skill.desc}`)) : card.notes;
      return { ...card, notes, desc: same ? '见本形态技能组' : card.desc,
        stage: card.stage || (base ? '基础' : '阶段未标注') };
    });
    const first = stages[0];
    return { key, type: first.type, name: first.name, stages };
  });
  return sortSkills(groups);
}

class UdonNinjas {
  constructor({ request = requestJson, now = Date.now } = {}) {
    this.request = request;
    this.now = now;
    this.cache = new Map();
    this.detailCache = new Map();
  }

  async prewarm() {
    try {
      await this.cached('directory', () => this.loadDirectory());
      return true;
    } catch {
      return false;
    }
  }

  async cached(key, load) {
    const existing = this.cache.get(key);
    if (existing?.pending) return existing.pending;
    if (existing && existing.until > this.now()) return existing.value;
    const pending = Promise.resolve().then(load);
    this.cache.set(key, { pending });
    try {
      const value = await pending;
      this.cache.set(key, { value, until: this.now() + CACHE_MS });
      return value;
    } catch (error) {
      this.cache.delete(key);
      throw error;
    }
  }

  async loadDirectory() {
    // One deadline belongs to the shared load, not to its individual waiters.
    const signal = AbortSignal.timeout(25_000);
    const entries = new Map();
    const fetchPage = (page) => this.request(
      `${WIKI}/ninjas?size=1000&lite=1&page=${page}`,
      { maxBytes: DIRECTORY_BYTES, signal, timeoutMs: 23_000 }
    ).then((data) => ({ page, data }));

    const ingest = (data, page, total) => {
      if (!Array.isArray(data?.items) || data.items.length === 0 ||
          data.total !== total || (data.page != null && Number(data.page) !== page)) {
        throw new Error('忍者目录数据异常');
      }
      const before = entries.size;
      for (const item of data.items) {
        const id = ninjaId(item?.id);
        const name = displayName(item?.display_zh || item?.nameDisplay || item?.name);
        if (!id || !name) throw new Error('忍者目录条目异常');
        const key = name.toLowerCase();
        const explicitGroup = displayName(item.evo_merge).toLowerCase();
        const entry = { id, name, key, explicitGroup, group: explicitGroup || key,
          level: Number(item.level) || 0, chain: Array.isArray(item.evoIdArr) ? item.evoIdArr.map(ninjaId) : [],
          baseName: displayName(plain(item.zh_name)) || plain(name).replace(/\[[^\[\]]+\]$/u, '').trim(),
          wikiGroup: item.evo_merge || String(item.display_zh || item.name || name).trim(),
          releaseDate: releaseDate(item.release?.date) };
        if (entries.has(id)) {
          const previous = entries.get(id);
          if (entry.key !== previous.key || entry.explicitGroup !== previous.explicitGroup || entry.baseName !== previous.baseName ||
              entry.level !== previous.level || entry.releaseDate !== previous.releaseDate ||
              JSON.stringify([...new Set(entry.chain)].sort()) !== JSON.stringify([...new Set(previous.chain)].sort())) throw new Error('忍者目录有冲突的重复条目');
        } else entries.set(id, entry);
      }
      return entries.size > before;
    };

    const first = await fetchPage(1);
    signal.throwIfAborted();
    const { total } = first.data || {};
    if (!Number.isInteger(total) || total < 1 || total > DIRECTORY_LIMIT) throw new Error('忍者目录数据异常');
    ingest(first.data, 1, total);
    if (entries.size > total) throw new Error('忍者目录不完整');
    if (entries.size === total) return entries;

    const perPage = first.data.items.length;
    const pageCount = Math.min(DIRECTORY_PAGES, Math.max(2, Math.ceil(total / Math.max(1, perPage))));
    let page = 2;
    while (page <= pageCount && entries.size < total) {
      const batch = [];
      for (let p = page; p < Math.min(page + 4, pageCount + 1); p += 1) batch.push(fetchPage(p));
      const results = await Promise.all(batch);
      for (const result of results) {
        signal.throwIfAborted();
        const grew = ingest(result.data, result.page, total);
        if (entries.size === total) return entries;
        if (!grew || entries.size > total) throw new Error('忍者目录不完整');
      }
      page += batch.length;
    }
    if (entries.size === total) return entries;
    throw new Error('忍者目录不完整');
  }

  async getDetail(entry, signal) {
    const id = ninjaId(entry?.id);
    if (!id) throw new Error('忍者 ID 无效');
    const cached = this.detailCache.get(id);
    if (cached && cached.until > this.now()) {
      signal?.throwIfAborted();
      return cached.value;
    }
    const data = await this.request(`${WIKI}/ninja/${id}`, signal ? { signal } : undefined);
    if (ninjaId(data?.id) !== id || !Array.isArray(data.skill_refs)) throw new Error('忍者详情数据异常');
    const refs = new Map();
    for (const ref of data.skill_refs) {
      const skillId = ninjaId(ref?.skill_id);
      if (skillId && (!refs.has(skillId) || !refs.get(skillId)._sk && ref._sk)) refs.set(skillId, ref);
    }
    const subs = data.subs_by_skill || {};
    const base = [];
    const entries = [...refs];
    const transformed = (Array.isArray(data.transformation?.skills) ? data.transformation.skills : [])
      .filter(record => ninjaId(record?.id));
    const warning = [];
    const mapRequest = transformed.length ? this.cached('transformation', async () => {
      const mapping = await this.request('/static/data/trans_bt_map.json');
      if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) throw new Error('变身映射格式异常');
      return mapping;
    }).catch(() => {
      warning.push('变身阶段资料暂未取得');
      return {};
    }) : {};
    for (let i = 0; i < entries.length; i += 4) {
      signal?.throwIfAborted();
      base.push(...await Promise.all(entries.slice(i, i + 4).map(async ([skillId, ref]) => {
        let detail = ref._sk;
        if (!detail) {
          try {
            detail = await this.request(`${WIKI}/skill/${skillId}`, signal ? { signal } : undefined);
            if (ninjaId(detail?.id) !== skillId) throw new Error('技能 ID 不一致');
          } catch {
            return skillCard({ id: skillId, name: ref.name, type: ref.slot || ref.type,
              tags: ref.tags, desc: '技能描述暂未取得', subs: ref.subs }, subs);
          }
        }
        return skillCard({ ...detail, id: skillId, name: detail.zh_name || detail.pt_name || ref.name,
          type: ref.slot || detail.skill_type || ref.type, desc: detail.zh_desc || detail.pt_desc,
          tags: detail.combo_tags || ref.tags, subs: ref.subs || detail.subs }, subs);
      })));
    }
    const mapping = (await mapRequest)[id] || {};
    const after = [];
    const afterBreak = [];
    const known = [];
    const unknown = [];
    for (const record of transformed) {
      const meta = mapping[ninjaId(record.id)];
      if (!meta || (!meta.stageLabel && !Number.isInteger(meta.stage))) {
        unknown.push(skillCard(record, subs));
        continue;
      }
      const skill = { ...record, family: meta.family, stage: meta.stage, stageLabel: meta.stageLabel,
        type: meta.type || record.type, name: meta.disp || record.name, desc: meta.desc || record.desc };
      const card = skillCard({ ...skill, stageLabel: '' }, subs);
      known.push(skillCard(record, subs), card);
      if (meta.stageLabel === '基础' || meta.stage === 0) after.push(card);
      afterBreak.push(skill);
    }
    for (const card of unknown) {
      if (!known.some(existing => sameContent(card, existing))) after.push({ ...card, stage: '阶段未标注' });
    }
    const beforeBreak = (Array.isArray(data.breakthrough) ? data.breakthrough : []).filter(record => ninjaId(record?.id));
    const hasTransform = transformed.length > 0;
    const hasAfterBreak = afterBreak.some(skill => Number(skill.stage) > 0 || skill.stageLabel && skill.stageLabel !== '基础');
    const beforeCards = distinctSkills(base);
    const afterCards = distinctSkills(after);
    const sections = [];
    if (beforeCards.length) sections.push({ kind: 'skills', form: 'before', title: hasTransform ? '变身前技能组' : '技能', cards: beforeCards });
    if (afterCards.length || warning.length) sections.push({ kind: 'skills', form: 'after', title: '变身后技能组',
      cards: afterCards, warning });
    if (beforeBreak.length) sections.push({ kind: 'breakthrough', form: 'before', title: hasTransform ? '变身前突破' : '突破',
      families: breakthroughCards(beforeBreak, subs, beforeCards) });
    if (hasAfterBreak) sections.push({ kind: 'breakthrough', form: 'after', title: '变身后突破',
      families: breakthroughCards(afterBreak, subs, afterCards) });
    if (!sections.length) sections.push({ kind: 'skills', form: 'before', title: '技能', cards: [], empty: '暂无技能或突破资料' });
    const view = { name: entry.name, element: plain(data.element?.name), level: entry.level,
      tags: Array.isArray(data.otags) ? data.otags.map(plain).filter(Boolean) : [],
      releaseDate: plain(data.release?.date), breakthroughDate: plain(data.btRelease?.date),
      breakthroughType: plain(data.bttype), warning, sections };
    const now = this.now();
    for (const [key, value] of this.detailCache) if (value.until <= now) this.detailCache.delete(key);
    if (this.detailCache.size >= 16) this.detailCache.delete(this.detailCache.keys().next().value);
    this.detailCache.set(id, { value: view, until: now + CACHE_MS });
    return view;
  }

  mentionedCards(question) {
    const cache = this.cache.get('directory');
    if (!(cache?.until > this.now())) return [];
    const found = new Set();
    for (const { name } of cache.value.values()) {
      const label = name.normalize('NFKC').replace(/\s+/gu, '');
      if (label.includes('[') && question.startsWith(label)) found.add(name);
      if (found.size > 1) break;
    }
    return [...found];
  }

  async listReleases(year, month = null) {
    const directory = await this.cached('directory', () => this.loadDirectory());
    const groups = new Map();
    for (const entry of directory.values()) {
      if (!groups.has(entry.wikiGroup)) groups.set(entry.wikiGroup, []);
      groups.get(entry.wikiGroup).push(entry);
    }
    const prefix = month === null ? `${year}-` : `${year}-${String(month).padStart(2, '0')}-`;
    const items = [];
    let dated = 0;
    for (const entries of groups.values()) {
      let chain = [];
      for (const entry of entries) {
        const unique = [...new Set(entry.chain.filter(Boolean))];
        if (unique.length > chain.length) chain = unique;
      }
      const ordered = entries.slice().sort((a, b) => chain.indexOf(a.id) - chain.indexOf(b.id));
      const leader = ordered.reduce((best, entry) => entry.level > best.level ? entry : best);
      if (!leader.releaseDate) continue;
      dated += 1;
      if (leader.releaseDate.startsWith(prefix)) items.push({ name: leader.name, date: leader.releaseDate });
    }
    items.sort((a, b) => a.date.localeCompare(b.date));
    return { items, dated, total: groups.size };
  }

  async listForms(query, includeMecha, signal) {
    const key = displayName(query).toLowerCase();
    const target = key === '漩涡鸣人' ? '鸣人' : key;
    const directory = await this.cached('directory', () => this.loadDirectory());
    signal?.throwIfAborted();
    const { groups } = this.cardGroups(directory);
    const cards = [];
    const related = [];
    let conflict = false;
    for (const group of groups.values()) {
      const { bases, leader } = group;
      const own = bases.has(target);
      const mecha = target === '鸣人' && bases.has('机甲鸣人');
      if (!own && !mecha) continue;
      if (group.uncertain) { conflict = true; continue; }
      if (own || includeMecha) cards.push(plain(leader.name));
      else related.push(plain(leader.name));
    }
    return { cards, related, conflict };
  }

  cardGroups(directory) {
    const parents = new Map();
    const root = (id) => {
      while (parents.has(id)) {
        const parent = parents.get(id);
        if (parents.has(parent)) parents.set(id, parents.get(parent));
        id = parents.get(id);
      }
      return id;
    };
    const join = (a, b) => {
      const x = root(a);
      const y = root(b);
      if (x !== y) parents.set(x, y);
    };
    const named = new Map();
    const linked = new Set();
    const incomplete = new Set();
    const chained = new Set();
    for (const entry of directory.values()) {
      for (const id of entry.chain) {
        if (!directory.has(id)) incomplete.add(entry.id);
        else if (id !== entry.id) {
          join(entry.id, id);
          chained.add(entry.id);
          chained.add(id);
        }
      }
      if (entry.explicitGroup) {
        if (!named.has(entry.explicitGroup)) named.set(entry.explicitGroup, []);
        named.get(entry.explicitGroup).push(entry.id);
      }
    }
    for (const id of chained) linked.add(id);
    const roots = new Map([...chained].map((id) => [id, root(id)]));
    for (const ids of named.values()) {
      const chains = new Set(ids.map((id) => roots.get(id)).filter(Boolean));
      if (chains.size > 1) for (const id of ids) incomplete.add(id);
      for (const id of ids) {
        join(ids[0], id);
        linked.add(id);
      }
    }
    const linkedNames = new Set([...linked].map((id) => directory.get(id).key));
    const groups = new Map();
    const byId = new Map();
    for (const entry of directory.values()) {
      const hasLink = linked.has(entry.id);
      const key = hasLink ? `id:${root(entry.id)}` : `name:${entry.key}`;
      let group = groups.get(key);
      if (!group) groups.set(key, group = { bases: new Set(), labels: new Set(), levels: new Set(), leader: entry, uncertain: false });
      group.bases.add(entry.baseName.toLowerCase());
      if (entry.explicitGroup) group.labels.add(entry.explicitGroup);
      if (incomplete.has(entry.id) || (!hasLink && (linkedNames.has(entry.key) || group.levels.has(entry.level))) ||
          group.bases.size !== 1 || group.labels.size > 1) group.uncertain = true;
      group.levels.add(entry.level);
      if (entry.level > group.leader.level) group.leader = entry;
      byId.set(entry.id, group);
    }
    return { groups, byId };
  }

  async find(query, signal, { exactOnly = false } = {}) {
    const key = displayName(query).toLowerCase();
    if (!key) return { kind: 'none' };
    const directory = await this.cached('directory', () => this.loadDirectory());
    signal?.throwIfAborted();
    if (exactOnly) {
      const matches = [...directory.values()].filter((entry) => entry.key === key);
      if (!matches.length) return { kind: 'none' };
      const { byId } = this.cardGroups(directory);
      const groups = new Set(matches.map((entry) => byId.get(entry.id)));
      if (groups.size !== 1 || groups.values().next().value.uncertain) return { kind: 'ambiguous' };
      return { kind: 'exact', entry: matches.reduce((best, entry) => entry.level > best.level ? entry : best) };
    }
    const exact = new Map();
    const groups = new Map();
    for (const entry of directory.values()) {
      if (!groups.has(entry.group)) groups.set(entry.group, []);
      groups.get(entry.group).push(entry);
      if (entry.key === key && (!exact.has(entry.group) || exact.get(entry.group).level < entry.level)) {
        exact.set(entry.group, entry);
      }
    }
    if (exact.size === 1) return { kind: 'exact', entry: exact.values().next().value };
    if (exact.size > 1) return { kind: 'ambiguous' };
    signal?.throwIfAborted();

    const params = new URLSearchParams({ q: key.replace(/\[/g, ' [') });
    const data = await this.request(`${WIKI}/search?${params}`, signal ? { signal } : undefined);
    if (!Array.isArray(data?.items) || !Number.isInteger(data.total) || data.total < data.items.length) {
      throw new Error('忍者搜索数据异常');
    }
    const hits = new Set();
    for (const item of data.items) {
      const entry = directory.get(ninjaId(item?.id));
      if (!entry) throw new Error('忍者搜索与目录不一致');
      hits.add(entry.group);
    }
    const leaders = new Set();
    for (const group of hits) {
      const members = groups.get(group);
      const chain = members.reduce((longest, entry) => entry.chain.length > longest.length ? entry.chain : longest, []);
      const ordered = members.slice().sort((a, b) => chain.indexOf(a.id) - chain.indexOf(b.id));
      const leader = ordered.reduce((best, entry) => entry.level > best.level ? entry : best);
      leaders.add(leader.id);
    }
    const names = [...new Set([...directory.values()].filter(entry => leaders.has(entry.id)).map(entry => entry.name))];
    if (!names.length && data.total) throw new Error('忍者搜索结果不完整');
    return names.length ? { kind: 'candidates', names: names.slice(0, 10), more: names.length > 10 || data.total > data.items.length }
      : { kind: 'none' };
  }
}

module.exports = { UdonNinjas };
