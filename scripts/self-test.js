'use strict';

/**
 * 无 QQ / 无 LLBot 环境的本地冒烟测试：
 * 启动 BotService，用假的 OneBot 11 WebSocket 客户端模拟 LLBot，
 * 验证握手、群名称同步、QQ 号目标群管、群管指令扩展和 Web 后台启动。
 */

const assert = require('node:assert');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbot-llbot-test-'));
process.env.QQBOT_DATA_DIR = dataRoot;

const { BotService } = require('../src/bot');
const { WebServer } = require('../src/web/server');
const { formatImageFileName, isSafeImageName } = require('../src/bot/imageUpload');

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(check, label, timeout = 8000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeout) {
    const value = await check();
    if (value) return value;
    await sleep(40);
  }
  throw new Error(`等待超时: ${label}`);
}

function extractText(segments) {
  return (Array.isArray(segments) ? segments : [])
    .filter((segment) => segment && segment.type === 'text')
    .map((segment) => String((segment.data && segment.data.text) || ''))
    .join('');
}

async function main() {
  const onebotPort = await freePort();
  const webPort = await freePort();
  const token = 'smoke-token';

  const service = new BotService({ dataRoot });
  service.config.update({
    onebot: {
      mode: 'reverse',
      host: '127.0.0.1',
      port: onebotPort,
      path: '/onebot/v11/ws',
      token,
      url: 'ws://127.0.0.1:3001'
    },
    web: { host: '127.0.0.1', port: webPort }
  });

  const sent = [];
  const actions = [];
  const groupInfo = { group_id: 123456, group_name: '测试群', member_count: 6, max_member_count: 200 };
  const members = new Map([
    [100010, { user_id: 100010, nickname: '测试小号', card: '测试小号', role: 'admin', join_time: 1700000000 }],
    [200020, { user_id: 200020, nickname: '阿伞', card: '阿伞', role: 'member', join_time: 1700000100 }],
    [300030, { user_id: 300030, nickname: '管理员', card: '管理员', role: 'admin', join_time: 1700000200 }],
    [400040, { user_id: 400040, nickname: '群主', card: '群主', role: 'owner', join_time: 1700000300 }],
    [500050, { user_id: 500050, nickname: '管理A', card: '管理A', role: 'admin', join_time: 1700000400 }],
    [600060, { user_id: 600060, nickname: '管理B', card: '管理B', role: 'admin', join_time: 1700000500 }]
  ]);

  await service.start();
  assert.ok(service.getStatus().configured, '默认配置应有效');

  const ws = new WebSocket(`ws://127.0.0.1:${onebotPort}/onebot/v11/ws`, {
    headers: { Authorization: `Bearer ${token}` }
  });

  function respond(echo, data) {
    ws.send(JSON.stringify({ status: 'ok', retcode: 0, data, echo }));
  }

  ws.on('message', (raw) => {
    const message = JSON.parse(raw.toString());
    if (!message || !message.action) return;
    const { action, params = {}, echo } = message;
    actions.push({ action, params });

    if (action === 'get_login_info') {
      respond(echo, { user_id: 100010, nickname: '测试小号' });
      return;
    }
    if (action === 'get_group_list') {
      respond(echo, [groupInfo]);
      return;
    }
    if (action === 'get_group_info') {
      respond(echo, groupInfo);
      return;
    }
    if (action === 'get_group_member_list') {
      respond(echo, [...members.values()]);
      return;
    }
    if (action === 'get_group_member_info') {
      const member = members.get(Number(params.user_id));
      respond(echo, member || { user_id: Number(params.user_id), nickname: String(params.user_id), role: 'member' });
      return;
    }
    if (action === 'set_group_admin') {
      const member = members.get(Number(params.user_id));
      if (member) member.role = params.enable ? 'admin' : 'member';
      respond(echo, {});
      return;
    }
    if (action === 'set_group_name') {
      groupInfo.group_name = String(params.group_name || '');
      respond(echo, {});
      return;
    }
    if (action === 'set_group_card') {
      const member = members.get(Number(params.user_id));
      if (member) member.card = String(params.card || '');
      respond(echo, {});
      return;
    }
    if (action === 'send_group_msg') {
      sent.push({ type: 'group', params });
      respond(echo, { message_id: 9000 + sent.length });
      return;
    }
    if (action === 'send_private_msg') {
      sent.push({ type: 'private', params });
      respond(echo, { message_id: 9100 + sent.length });
      return;
    }
    respond(echo, {});
  });

  await waitFor(() => service.getStatus().state === 'online', 'OneBot 上线');
  const onlineStatus = service.getStatus();
  assert.strictEqual(onlineStatus.selfId, '100010');
  assert.strictEqual(onlineStatus.nickname, '测试小号');
  assert.strictEqual(await service.adminActions.getBotRole('123456'), 'admin');

  // 1. 上线后自动同步群名称
  await waitFor(() => {
    const group = service.groupStore.get('123456');
    return group && group.groupName === '测试群';
  }, '群列表同步群名称');

  let messageId = 1;
  function sendGroup(userId, content, segments) {
    const sender = members.get(userId) || { user_id: userId, nickname: String(userId), role: 'member' };
    const id = messageId;
    messageId += 1;
    ws.send(
      JSON.stringify({
        post_type: 'message',
        message_type: 'group',
        sub_type: 'normal',
        message_id: id,
        group_id: 123456,
        user_id: userId,
        time: Math.floor(Date.now() / 1000),
        sender: { user_id: sender.user_id, nickname: sender.nickname, card: sender.card, role: sender.role },
        message: segments || [{ type: 'text', data: { text: content } }],
        raw_message: content || ''
      })
    );
  }

  async function waitReply(includes, label) {
    return waitFor(
      () => sent.some((item) => item.type === 'group' && extractText(item.params.message).includes(includes)),
      label
    );
  }

  // 2. 群内免 @ 菜单
  sendGroup(200020, '菜单');
  await waitReply('指令菜单', '群聊菜单回复');

  // 3. 用 QQ 号执行禁言（不 @，直接写 QQ 号，自动回填昵称）
  sendGroup(300030, '禁言 200020 30');
  const muteAction = await waitFor(
    () => actions.find((item) => item.action === 'set_group_ban' && item.params.user_id === 200020),
    '禁言 OneBot 调用'
  );
  assert.strictEqual(muteAction.params.group_id, 123456);
  assert.strictEqual(muteAction.params.duration, 1800);
  await waitReply('已禁言 阿伞 30 分钟', '禁言成功回复');

  // 4. 添加 / 删除 QQ 群管理员
  sendGroup(400040, '添加管理员 200020');
  const addAdmin = await waitFor(
    () => actions.find((item) => item.action === 'set_group_admin' && item.params.user_id === 200020 && item.params.enable === true),
    '添加管理员 OneBot 调用'
  );
  assert.strictEqual(addAdmin.params.group_id, 123456);
  await waitReply('设为 QQ 群管理员', '添加管理员回复');

  sendGroup(400040, '删除管理员 200020');
  const removeAdmin = await waitFor(
    () => actions.find((item) => item.action === 'set_group_admin' && item.params.user_id === 200020 && item.params.enable === false),
    '删除管理员 OneBot 调用'
  );
  assert.strictEqual(removeAdmin.params.group_id, 123456);
  await waitReply('的 QQ 群管理员', '删除管理员回复');

  // 5. 全体禁言 / 解除全体禁言
  sendGroup(300030, '全体禁言');
  await waitFor(
    () => actions.find((item) => item.action === 'set_group_whole_ban' && item.params.enable === true),
    '开启全体禁言'
  );
  await waitReply('已开启全体禁言', '全体禁言回复');

  sendGroup(300030, '解除全体禁言');
  await waitFor(
    () => actions.find((item) => item.action === 'set_group_whole_ban' && item.params.enable === false),
    '关闭全体禁言'
  );
  await waitReply('已关闭全体禁言', '解除全体禁言回复');

  // 6. 改名片
  sendGroup(500050, '改名片 200020 新名片');
  const cardAction = await waitFor(
    () => actions.find((item) => item.action === 'set_group_card' && item.params.user_id === 200020),
    '改名片 OneBot 调用'
  );
  assert.strictEqual(cardAction.params.card, '新名片');
  await waitReply('群名片修改为「新名片」', '改名片回复');

  // 7. 改群名并同步本地群名称
  sendGroup(500050, '改群名 测试群改名');
  const renameAction = await waitFor(() => actions.find((item) => item.action === 'set_group_name'), '改群名 OneBot 调用');
  assert.strictEqual(renameAction.params.group_name, '测试群改名');
  await waitReply('群名修改为「测试群改名」', '改群名回复');
  assert.strictEqual(service.groupStore.get('123456').groupName, '测试群改名');

  // 8. 群公告 / 设置头衔
  sendGroup(500050, '群公告 大家好');
  const noticeAction = await waitFor(
    () => actions.find((item) => item.action === 'send_group_notice'),
    '群公告 OneBot 调用'
  );
  assert.strictEqual(noticeAction.params.content, '大家好');
  await waitReply('群公告已发送', '群公告回复');

  sendGroup(600060, '设置头衔 200020 头衔');
  const titleAction = await waitFor(
    () => actions.find((item) => item.action === 'set_group_special_title' && item.params.user_id === 200020),
    '设置头衔 OneBot 调用'
  );
  assert.strictEqual(titleAction.params.special_title, '头衔');
  await waitReply('的头衔设置为「头衔」', '设置头衔回复');

  // 9. 查成员 / 管理列表 / 群信息
  sendGroup(200020, '查成员 200020');
  await waitReply('QQ：200020', '查成员回复');
  sendGroup(200020, '管理列表');
  await waitReply('群主：群主（400040）', '管理列表回复');
  sendGroup(200020, '群信息');
  await waitReply('群名称：测试群改名', '群信息回复');

  // 10. 私聊菜单
  ws.send(
    JSON.stringify({
      post_type: 'message',
      message_type: 'private',
      sub_type: 'friend',
      message_id: 900,
      user_id: 300030,
      time: Math.floor(Date.now() / 1000),
      sender: { user_id: 300030, nickname: '管理员' },
      message: [{ type: 'text', data: { text: '菜单' } }],
      raw_message: '菜单'
    })
  );
  await waitFor(() => sent.some((item) => item.type === 'private'), '私聊菜单回复');
  const privateReply = sent.find((item) => item.type === 'private');
  assert.strictEqual(privateReply.params.user_id, 300030);
  assert.ok(extractText(privateReply.params.message).includes('指令菜单'));

  // 11. 入群欢迎
  ws.send(
    JSON.stringify({
      post_type: 'notice',
      notice_type: 'group_increase',
      sub_type: 'invite',
      group_id: 654321,
      user_id: 100010,
      operator_id: 400040,
      time: Math.floor(Date.now() / 1000)
    })
  );
  await waitFor(
    () =>
      sent.some(
        (item) => item.type === 'group' && item.params.group_id === 654321 && extractText(item.params.message).includes('已接入本群')
      ),
    '入群欢迎语'
  );

  // 12. 问答图文
  service.qaStore.create({
    groupOpenid: '123456',
    question: '看照片',
    matchType: 'exact',
    replyText: '这是你要的照片',
    image: { type: 'url', url: 'https://example.com/a.png' },
    enabled: true
  });
  sendGroup(200020, '看照片');
  await waitFor(
    () =>
      sent.some((item) => {
        if (item.type !== 'group') return false;
        const segments = item.params.message || [];
        return (
          extractText(segments).includes('这是你要的照片') &&
          segments.some((seg) => seg.type === 'image' && seg.data && seg.data.file === 'https://example.com/a.png')
        );
      }),
    '问答图文回复'
  );

  // 13. 群授权到期自动关闭，仅关闭授权不删除群数据
  service.groupStore.update('123456', {
    authorization: { enabled: true, expireAt: new Date(Date.now() - 60000).toISOString() }
  });
  assert.strictEqual(service.expireAuthorizations(), 1);
  const expiredGroup = service.groupStore.get('123456');
  assert.strictEqual(expiredGroup.authorization.enabled, false);
  assert.ok(expiredGroup.authorization.expireAt, '到期关闭后保留到期时间记录');
  assert.ok(expiredGroup.features && expiredGroup.features.qa !== false, '到期关闭不删除群配置');
  assert.ok(service.qaStore.listByGroup('123456').length > 0, '到期关闭不删除问答数据');

  service.groupStore.update('123456', {
    authorization: { enabled: true, expireAt: new Date(Date.now() + 30 * 86400000).toISOString() }
  });
  assert.strictEqual(service.expireAuthorizations(), 0);

  // 14. Web 管理后台
  const formattedImage = formatImageFileName('我的 照片 (1).PNG', 'image/webp', new Date(2026, 11, 16, 13, 5, 6));
  assert.match(formattedImage, /^20261216-130506-我的-照片-1-[0-9a-f]{4}\.webp$/);
  assert.strictEqual(isSafeImageName(formattedImage), true);
  assert.strictEqual(isSafeImageName('../evil.png'), false);

  const webServer = new WebServer({ service, logger: service.logger });
  const started = await webServer.start();
  assert.strictEqual(started.port, webPort);
  const sessionRes = await fetch(`http://127.0.0.1:${webPort}/api/session`);
  const sessionJson = await sessionRes.json();
  assert.strictEqual(sessionJson.ok, true);
  assert.strictEqual(sessionJson.data.setupRequired, true);
  const overviewRes = await fetch(`http://127.0.0.1:${webPort}/api/overview`);
  assert.strictEqual(overviewRes.status, 401);

  // 15. 群配置导出/导入附带本地图片（换电脑/换群后图片仍可用）
  const imageName = '20261224-120000-测试图片-abcd.png';
  fs.mkdirSync(service.paths.qaImagesDir, { recursive: true });
  fs.writeFileSync(path.join(service.paths.qaImagesDir, imageName), Buffer.from('fake-png-bytes'));
  service.qaStore.create({
    groupOpenid: '123456',
    question: '看本地图',
    matchType: 'exact',
    replyText: '本地图片',
    image: { type: 'file', path: `qa/${imageName}`, mime: 'image/png', name: imageName },
    enabled: true
  });
  const exportedQa = service.qaStore.exportGroup('123456');
  const bundle = webServer.api._collectGroupImages(exportedQa);
  assert.ok(bundle[imageName], '导出应附带本地图片');
  assert.strictEqual(Buffer.from(bundle[imageName], 'base64').toString(), 'fake-png-bytes');

  const otherDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbot-llbot-import-'));
  const importLogger = { warn() {}, info() {}, error() {} };
  const { QaStore } = require('../src/bot/qaStore');
  const { WebApi } = require('../src/web/api');
  const importedQa = new QaStore({
    file: path.join(otherDir, 'qa.json'),
    backupsDir: path.join(otherDir, 'backups'),
    imagesDir: otherDir,
    logger: importLogger
  });
  const importApi = new WebApi({
    service: { paths: { qaImagesDir: otherDir } },
    logger: importLogger,
    server: null
  });
  // 未还原图片时文件缺失，带图问答会被跳过
  const withoutImage = importedQa.replaceGroup('999000', exportedQa);
  assert.strictEqual(withoutImage.skipped, 1);
  assert.strictEqual(importApi._restoreGroupImages(bundle), 1);
  const imported = importedQa.replaceGroup('999888', exportedQa);
  assert.strictEqual(imported.imported, exportedQa.length);
  assert.strictEqual(imported.skipped, 0);
  assert.ok(fs.existsSync(path.join(otherDir, imageName)), '导入后图片文件应写入本地');
  fs.rmSync(otherDir, { recursive: true, force: true });

  // 16. 换图/删条目后自动清理未被引用的旧图片
  const oldTime = new Date(Date.now() - 60 * 60 * 1000);
  const oldImage = path.join(service.paths.qaImagesDir, '20261224-110000-旧图-0001.png');
  const freshImage = path.join(service.paths.qaImagesDir, '20261224-120000-新传-0002.png');
  fs.writeFileSync(oldImage, Buffer.from('old-image'));
  fs.utimesSync(oldImage, oldTime, oldTime);
  fs.writeFileSync(freshImage, Buffer.from('fresh-image'));
  const editEntry = service.qaStore.create({
    groupOpenid: '123456',
    question: '换图测试',
    matchType: 'exact',
    replyText: '旧图',
    image: { type: 'file', path: 'qa/20261224-110000-旧图-0001.png', mime: 'image/png', name: '旧图' },
    enabled: true
  });
  // 改条目换成另一张图后，旧图不再被引用
  service.qaStore.update(editEntry.id, {
    replyText: '新图',
    image: { type: 'file', path: `qa/${imageName}`, mime: 'image/png', name: imageName }
  });
  assert.ok(fs.existsSync(oldImage), '替换时不会直接删文件');
  const cleanupOld = service.cleanupQaImages();
  assert.ok(cleanupOld.removed >= 1, '应清理未被引用的旧图片');
  assert.ok(!fs.existsSync(oldImage), '换图前的旧图应被删除');
  assert.ok(fs.existsSync(path.join(service.paths.qaImagesDir, imageName)), '仍在使用的图片不能被删除');
  assert.ok(fs.existsSync(freshImage), '宽限期内的新上传图片不能被删除');
  assert.ok(service.qaStore.get(editEntry.id), '问答条目不受清理影响');
  fs.rmSync(freshImage, { force: true });

  webServer.stop();
  ws.close();
  service.shutdown();
  await sleep(150);
  try {
    fs.rmSync(dataRoot, { recursive: true, force: true });
  } catch {
    /* Windows 下文件句柄释放有延迟，不影响测试结果 */
  }
  console.log('self-test passed');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
  setTimeout(() => process.exit(1), 50);
});
