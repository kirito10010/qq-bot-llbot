'use strict';

const USAGE = [
  '添加任务的格式（把下面几行一起发给我）：',
  '',
  '名称：每日提醒',
  '周期：每天',
  '时间：09:00',
  '内容：记得签到',
  '照片：https://example.com/a.png',
  '',
  '周期填 每天 / 每周 / 每月；每周加「星期：一」，每月加「日期：15」。'
].join('\n');

const WEEKDAYS = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 };

function parseLabeled(raw) {
  const labels = ['名称', '周期', '时间', '星期', '日期', '内容', '照片'];
  const re = new RegExp(`(${labels.join('|')})\\s*[:：]\\s*`, 'g');
  const hits = [];
  let match;
  while ((match = re.exec(raw))) {
    hits.push({ label: match[1], start: match.index, end: re.lastIndex });
  }
  const fields = {};
  hits.forEach((hit, index) => {
    const next = hits[index + 1];
    fields[hit.label] = raw.slice(hit.end, next ? next.start : raw.length).trim();
  });
  return fields;
}

function attachmentImage(ctx) {
  const raw = ctx.raw || {};
  const list = Array.isArray(raw.attachments) ? raw.attachments : [];
  for (const item of list) {
    if (!item) continue;
    const url = item.url || item.src || '';
    const type = String(item.content_type || item.contentType || '');
    if (url && (!type || type.startsWith('image/'))) return url;
  }
  return '';
}

function parsePeriod(text) {
  if (/每天|每日|daily/i.test(text)) return 'daily';
  if (/每周|weekly/i.test(text)) return 'weekly';
  if (/每月|monthly/i.test(text)) return 'monthly';
  return '';
}

module.exports = {
  name: '添加任务',
  aliases: ['新增任务'],
  category: '定时任务',
  featureExempt: true,
  description: '添加本群定时任务',
  usage: '添加任务（按格式填写名称/周期/时间/内容）',
  minLevel: 60,
  groupOnly: true,

  async run(ctx) {
    const raw = (ctx.args || []).join(' ').trim();
    if (!raw) return { text: USAGE };

    const fields = parseLabeled(raw);
    const name = fields['名称'] || '';
    const period = parsePeriod(fields['周期'] || '');
    const time = fields['时间'] || '';
    const content = fields['内容'] || '';
    let photo = fields['照片'] || '';

    if (!name) return { text: `请填写「名称」和「周期」。\n\n${USAGE}` };
    if (!period) return { text: '周期要填：每天 / 每周 / 每月' };
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return { text: '时间要写成 09:00 这种格式' };

    let weekday = null;
    let day = null;
    if (period === 'weekly') {
      const value = fields['星期'] || '';
      weekday = WEEKDAYS[value] || Number(value);
      if (!weekday || weekday < 1 || weekday > 7) return { text: '每周任务要写「星期：一」到「星期：日」' };
    }
    if (period === 'monthly') {
      day = Number(fields['日期'] || '');
      if (!Number.isInteger(day) || day < 1 || day > 31) return { text: '每月任务要写「日期：15」（1–31）' };
    }

    if (!photo) photo = attachmentImage(ctx);
    if (photo && !/^https?:\/\//i.test(photo)) {
      return { text: '照片需要填 http/https 图片链接，或直接带一张图片发送' };
    }
    if (!content && !photo) return { text: '「内容」和「照片」至少填写一项' };

    try {
      const task = ctx.services.schedules.create({
        groupOpenid: ctx.groupOpenid,
        name,
        period,
        time,
        weekday,
        day,
        content,
        image: photo ? { type: 'url', url: photo } : null,
        enabled: true
      });
      const when =
        period === 'daily'
          ? `每天 ${task.time}`
          : period === 'weekly'
            ? `每周${Object.keys(WEEKDAYS).find((k) => WEEKDAYS[k] === task.weekday) || task.weekday} ${task.time}`
            : `每月 ${task.day} 日 ${task.time}`;
      return { text: `已添加任务：${task.name}（${when}）` };
    } catch (err) {
      return { text: `添加失败：${err.message}` };
    }
  }
};
