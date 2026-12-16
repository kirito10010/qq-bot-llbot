'use strict';

const fs = require('node:fs');
const path = require('node:path');

function dayKey(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
}

function monthKey(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}`;
}

function weekStart(date = new Date()) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const offset = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - offset);
  return d;
}

class StatsStore {
  constructor({ file, logger }) {
    this.file = file;
    this.logger = logger;
    this.data = { version: 1, groups: {} };
    this.timer = null;
    this.load();
  }

  load() {
    try {
      if (!fs.existsSync(this.file)) {
        this.save();
        return;
      }
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.data = { version: 1, groups: parsed.groups || {} };
      this.prune();
    } catch (err) {
      this.logger.error('读取 stats.json 失败，已重建', err);
      try {
        fs.renameSync(this.file, `${this.file}.broken`);
      } catch {
        /* ignore */
      }
      this.data = { version: 1, groups: {} };
      this.save();
    }
  }

  record(groupOpenid, openid, name) {
    if (!groupOpenid || !openid) return;
    const group = (this.data.groups[groupOpenid] = this.data.groups[groupOpenid] || { dates: {} });
    const key = dayKey();
    const date = (group.dates[key] = group.dates[key] || {});
    const item = (date[openid] = date[openid] || { name: '', count: 0 });
    item.name = name || item.name || '成员';
    item.count += 1;
    this._scheduleSave();
  }

  _periodFilter(period, now = new Date()) {
    const today = dayKey(now);
    if (period === 'today') {
      return { label: today, match: (key) => key === today };
    }
    if (period === 'week') {
      const start = dayKey(weekStart(now));
      return { label: `${start} ~ ${today}`, match: (key) => key >= start && key <= today };
    }
    if (period === 'month') {
      const prefix = monthKey(now);
      return { label: prefix, match: (key) => key.startsWith(prefix) };
    }
    return { label: '全部时间', match: () => true };
  }

  query(groupOpenid, period = 'month', limit = 10) {
    const group = this.data.groups[groupOpenid];
    if (!group || !group.dates) return { rows: [], rangeLabel: this._periodFilter(period).label };
    const filter = this._periodFilter(period);
    const totals = new Map();
    const latestName = new Map();

    const dates = Object.keys(group.dates).sort();
    for (const date of dates) {
      if (!filter.match(date)) continue;
      for (const [openid, item] of Object.entries(group.dates[date])) {
        totals.set(openid, (totals.get(openid) || 0) + (Number(item.count) || 0));
        const name = item.name || openid.slice(-8);
        const prev = latestName.get(openid);
        if (!prev || date >= prev.date) latestName.set(openid, { date, name });
      }
    }

    const rows = [...totals.entries()]
      .map(([openid, count]) => ({
        openid,
        count,
        name: (latestName.get(openid) || {}).name || openid.slice(-8)
      }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      .slice(0, limit);

    return { rows, rangeLabel: filter.label };
  }

  prune(now = new Date()) {
    const cutoff = new Date(now.getFullYear(), now.getMonth() - 5, 1);
    const cutoffKey = monthKey(cutoff);
    let changed = false;
    for (const group of Object.values(this.data.groups)) {
      if (!group || !group.dates) continue;
      for (const key of Object.keys(group.dates)) {
        if (key.slice(0, 7) < cutoffKey) {
          delete group.dates[key];
          changed = true;
        }
      }
    }
    if (changed) this._scheduleSave();
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(this.data, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, this.file);
  }

  _scheduleSave() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      try {
        this.save();
      } catch (err) {
        this.logger.warn('保存 stats.json 失败', err);
      }
    }, 2000);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  flush() {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = null;
    try {
      this.save();
    } catch (err) {
      this.logger.warn('保存 stats.json 失败', err);
    }
  }
}

module.exports = { StatsStore, dayKey, monthKey, weekStart };
