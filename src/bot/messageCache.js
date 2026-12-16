'use strict';

const MAX_PER_GROUP = 50;

class MessageCache {
  constructor({ maxPerGroup = MAX_PER_GROUP } = {}) {
    this.maxPerGroup = maxPerGroup;
    this.byGroup = new Map();
  }

  push(groupOpenid, message) {
    if (!groupOpenid || !message || !message.id) return;
    const list = this.byGroup.get(groupOpenid) || [];
    list.push(message);
    while (list.length > this.maxPerGroup) list.shift();
    this.byGroup.set(groupOpenid, list);
  }

  /** 1 = 最近一条 */
  getByIndex(groupOpenid, index) {
    const list = this.byGroup.get(groupOpenid) || [];
    const target = list[list.length - index];
    return target || null;
  }

  getLatestByAuthor(groupOpenid, openid) {
    const list = this.byGroup.get(groupOpenid) || [];
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (list[i].authorOpenid === openid) return list[i];
    }
    return null;
  }

  size(groupOpenid) {
    return (this.byGroup.get(groupOpenid) || []).length;
  }
}

module.exports = { MessageCache, MAX_PER_GROUP };
