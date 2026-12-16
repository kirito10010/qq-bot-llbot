'use strict';

const { stamp, durationText } = require('./connectionLog');
const REPEAT_GAP_MS = 30_000;

class AlertService {
  constructor({ logger, mailer, connectionLog = null, now = Date.now }) {
    this.logger = logger;
    this.mailer = mailer;
    this.connectionLog = connectionLog;
    this.now = now;
    this.outage = null;
    this.lastSentAt = -Infinity;
  }

  drop({ at = this.now(), reason, uptimeMs } = {}) {
    if (this.outage) return;
    this.outage = { startedAt: at, failed: 0, notified: false };
    this.connectionLog?.drop({ reason, uptimeMs });
  }

  async recoveryFailed({ reason } = {}) {
    const outage = this.outage;
    if (!outage) return;
    outage.failed += 1;
    if (outage.notified || outage.failed < this.mailer.settings.failAfter) return;
    outage.notified = true;
    const attempts = outage.failed;
    this.connectionLog?.fail({ attempts, reason });
    const now = this.now();
    if (!this.mailer.isEnabled() || now - this.lastSentAt < REPEAT_GAP_MS) return;
    this.lastSentAt = now;
    try {
      const result = await this.mailer.send({
        subject: `[QQ机器人] 重连失败（已失败 ${attempts} 次）`,
        text: [
          '机器人掉线后连续多次自动重连失败，仍在继续尝试。',
          `掉线时间：${stamp(new Date(outage.startedAt))}`,
          `已中断：${durationText(now - outage.startedAt)}`,
          `连续失败：${attempts} 次`,
          `最近原因：${reason || '未知'}`,
          '建议：查看后台掉线日志，检查网络、QQ 网关权限和机器人凭据配置。'
        ].join('\n')
      });
      if (result.ok) this.logger.info('已发送重连失败通知邮件');
      else if (!result.skipped) this.logger.warn('重连失败通知邮件未送达，请检查邮箱设置');
    } catch {
      this.logger.warn('重连失败通知邮件未送达，请检查邮箱设置');
    }
  }

  online({ attempts, at = this.now() } = {}) {
    const outage = this.outage;
    this.reset();
    if (outage) this.connectionLog?.ok({ attempts, outageMs: at - outage.startedAt });
  }

  reset() {
    this.outage = null;
  }
}

module.exports = { AlertService };
