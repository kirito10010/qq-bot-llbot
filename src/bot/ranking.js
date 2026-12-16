'use strict';

const PERIODS = {
  month: '本月',
  week: '本周',
  today: '今日',
  all: '总榜'
};

function build(stats, groupOpenid, period = 'month', limit = 10) {
  const value = PERIODS[period] ? period : 'month';
  const result = stats.query(groupOpenid, value, limit);
  return {
    period: value,
    title: `${PERIODS[value]}发言榜`,
    rangeLabel: result.rangeLabel,
    rows: result.rows
  };
}

function renderText(data) {
  if (!data || !data.rows.length) {
    return `${data ? data.title : '发言榜'}还没有记录`;
  }
  const lines = [`——${data.title}——`];
  data.rows.forEach((row, index) => {
    lines.push(`${index + 1}. ${row.name}  ${row.count} 条`);
  });
  lines.push('', `统计时间：${data.rangeLabel}`);
  return lines.join('\n');
}

module.exports = { build, renderText, PERIODS };
