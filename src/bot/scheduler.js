'use strict';

const TICK_MS = 10000;
const LATE_TOLERANCE = 2 * 60 * 1000;

class Scheduler {
  constructor({ store, groupStore, reply, qaImage, logger }) {
    this.store = store;
    this.groupStore = groupStore;
    this.reply = reply;
    this.qaImage = qaImage;
    this.logger = logger;
    this.timer = null;
    this.initialTimer = null;
    this.running = new Set();
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), TICK_MS);
    if (typeof this.timer.unref === 'function') this.timer.unref();
    this.initialTimer = setTimeout(() => {
      this.initialTimer = null;
      this.tick();
    }, 1000);
    if (typeof this.initialTimer.unref === 'function') this.initialTimer.unref();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.initialTimer) {
      clearTimeout(this.initialTimer);
      this.initialTimer = null;
    }
  }

  async runTask(task) {
    const ctx = { chatType: 'group', groupOpenid: task.groupOpenid };
    try {
      const group = this.groupStore.ensure(task.groupOpenid);
      if (group.features && group.features.cron === false) {
        return { ok: false, message: '本群已关闭定时任务' };
      }
      if (task.content) {
        await this.reply.sendActive(ctx, task.content);
      }
      if (task.image) {
        const info = await this.qaImage.ensureFileInfo(ctx, task.image);
        if (!info.ok) throw new Error(info.message || '图片上传失败');
        await this.reply.sendActiveImage(ctx, info.fileInfo);
      }
      this.store.recordRun(task.id, '');
      this.logger.info(`定时任务已执行: ${task.groupOpenid} ${task.name}`);
      return { ok: true };
    } catch (err) {
      this.store.recordRun(task.id, err.message || '发送失败');
      this.logger.warn(`定时任务执行失败 ${task.name}: ${err.message}`);
      return { ok: false, message: err.message || '发送失败' };
    }
  }

  tick() {
    const now = Date.now();
    for (const task of this.store.list()) {
      if (!task.enabled || !task.nextRunAt) continue;
      const due = new Date(task.nextRunAt).getTime();
      if (!Number.isFinite(due) || due > now) continue;

      const group = this.groupStore.ensure(task.groupOpenid);
      if (group.features && group.features.cron === false) {
        this.store.reschedule(task.id, now + 1000);
        continue;
      }

      if (now - due > LATE_TOLERANCE) {
        this.store.reschedule(task.id, now + 1000);
        continue;
      }

      if (this.running.has(task.id)) continue;
      this.running.add(task.id);
      this.runTask(task)
        .catch((err) => this.logger.warn(`定时任务异常: ${task.name}`, err))
        .finally(() => this.running.delete(task.id));
    }
  }
}

module.exports = { Scheduler, TICK_MS, LATE_TOLERANCE };
