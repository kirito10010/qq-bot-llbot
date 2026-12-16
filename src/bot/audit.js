'use strict';

const MAX_RECORDS = 200;

function nowIso() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const offset = -d.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}` +
    `${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`
  );
}

class AuditLog {
  constructor({ groupStore, logger }) {
    this.groupStore = groupStore;
    this.logger = logger;
  }

  record({ groupOpenid, operator, operatorName, operatorLevel, action, target, result, source = 'group' }) {
    const entry = {
      at: nowIso(),
      operator: operator || '',
      operatorName: operatorName || '',
      operatorLevel: operatorLevel ?? 0,
      action: action || '',
      target: target || '',
      result: result || '',
      source
    };

    if (groupOpenid) {
      const group = this.groupStore.ensure(groupOpenid);
      const list = Array.isArray(group.audit) ? group.audit.slice() : [];
      list.unshift(entry);
      while (list.length > MAX_RECORDS) list.pop();
      this.groupStore.update(groupOpenid, { audit: list });
    }

    this.logger.info(
      `[审计] ${entry.operatorName || entry.operator}(${entry.operatorLevel}) ${entry.action} -> ${entry.target} | ${entry.result}`
    );
    return entry;
  }
}

module.exports = { AuditLog, MAX_RECORDS };
