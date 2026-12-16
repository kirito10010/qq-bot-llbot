'use strict';

const { BotService } = require('./index');
const { WebServer } = require('../web/server');

const service = new BotService();
let webServer = null;

service.on('status', (status) => {
  console.log(
    `[status] ${status.state}` +
      (status.detail ? ` | ${status.detail}` : '') +
      ` | 群: ${status.groupCount} | 指令: ${status.commandCount}`
  );
});

let closing = false;
let keepAliveTimer = null;

async function main() {
  console.log(`数据目录: ${service.dataRoot}`);

  if (!service.config.isConfigured()) {
    console.log('OneBot 配置无效，请检查 config.json 的 onebot 段。');
    console.log(`配置文件: ${service.config.file}`);
    console.log('也可以直接运行 Electron 控制台，在 Web 管理后台填写配置。');
  }

  await service.start();

  webServer = new WebServer({ service, logger: service.logger });
  const started = await webServer.start();
  if (started.port) {
    console.log(`Web 管理后台: http://127.0.0.1:${started.port}（局域网可用本机 IP 访问）`);
  }

  // 保持进程存活（未配置时没有网关连接，避免直接退出）
  keepAliveTimer = setInterval(() => {}, 6 * 60 * 60 * 1000);

  if (!service.config.isConfigured()) {
    console.log('Web 管理后台已启动，请打开后台修正 OneBot 配置。');
  }
}

function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.log(`\n收到 ${signal}，正在退出...`);
  if (keepAliveTimer) clearInterval(keepAliveTimer);
  if (webServer) webServer.stop();
  service.shutdown();
  setTimeout(() => process.exit(0), 200);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', (err) => {
  service.logger.error('未捕获异常', err);
});
process.on('unhandledRejection', (err) => {
  service.logger.error('未处理的 Promise 拒绝', err instanceof Error ? err : new Error(String(err)));
});

main().catch((err) => {
  service.logger.error('启动失败', err);
  process.exitCode = 1;
});
