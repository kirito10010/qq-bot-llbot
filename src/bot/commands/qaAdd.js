'use strict';

const USAGE = [
  '添加问答的格式（把下面几行一起发给我）：',
  '',
  '触发词：查看照片',
  '匹配：精准',
  '回复：这是你要的照片',
  '照片：https://example.com/a.png',
  '',
  '「匹配」填 精准 或 模糊；「照片」可以省略，也可以直接带一张图片。'
].join('\n');

function parseLabeled(raw) {
  const labels = ['触发词', '匹配', '回复', '照片'];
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

module.exports = {
  name: '添加问答',
  aliases: ['新增问答'],
  category: '问答管理',
  order: 1,
  description: '添加本群问答',
  usage: '添加问答（按格式填写触发词/匹配/回复/照片）',
  minLevel: 40,
  groupOnly: true,

  async run(ctx) {
    const raw = (ctx.args || []).join(' ').trim();
    if (!raw) return { text: USAGE };

    const fields = parseLabeled(raw);
    let question = fields['触发词'] || '';
    let matchText = fields['匹配'] || '';
    let replyText = fields['回复'] || '';
    let photo = fields['照片'] || '';

    // 兼容旧写法：添加问答 精准 问题 | 回复
    if (!question) {
      const parts = raw.split(/[|｜]/);
      const legacy = /^(精准|模糊|exact|fuzzy)\s+([\s\S]+)$/i.exec(parts[0].trim());
      if (parts.length >= 2 && legacy) {
        question = legacy[2].trim();
        matchText = legacy[1];
        replyText = parts.slice(1).join('|').trim();
      }
    }

    if (!question) {
      return { text: `请按格式填写，至少要有「触发词」和「回复」。\n\n${USAGE}` };
    }

    const matchType = /模糊|fuzzy/i.test(matchText) ? 'fuzzy' : 'exact';
    if (!replyText && !photo) {
      return { text: '「回复」和「照片」至少填写一项' };
    }
    if (!photo) photo = attachmentImage(ctx);
    if (photo && !/^https?:\/\//i.test(photo)) {
      return { text: '照片需要填 http/https 图片链接，或直接带一张图片发送' };
    }

    try {
      const entry = ctx.services.qaStore.create({
        groupOpenid: ctx.groupOpenid,
        question,
        matchType,
        replyText,
        image: photo ? { type: 'url', url: photo } : null,
        enabled: true
      });
      const imageText = entry.image ? '，含图片' : '';
      return {
        text: `已添加问答：${entry.question}（${entry.matchType === 'exact' ? '精准' : '模糊'}${imageText}）`
      };
    } catch (err) {
      return { text: `添加失败：${err.message}` };
    }
  }
};
