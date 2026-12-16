'use strict';

const api = window.qqbot;
const $ = (selector) => document.querySelector(selector);

const STATE_LABEL = {
  online: '运行中',
  connecting: '连接中',
  reconnecting: '重连中',
  error: '异常',
  stopped: '已停止',
  unconfigured: '未配置'
};

let currentStatus = null;
let logTimer = null;

function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '-';
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h} 小时 ${m} 分`;
  if (m > 0) return `${m} 分 ${s} 秒`;
  return `${s} 秒`;
}

function renderStatus(status) {
  currentStatus = status;
  const label = STATE_LABEL[status.state] || status.state || '未知';

  $('#statusText').textContent = label;
  $('#statusHeadline').textContent = label;
  $('#statusDetail').textContent = status.detail || (status.configured ? '等待 LLBot 通过 OneBot 11 接入' : 'OneBot 配置无效');

  for (const el of [$('#statusDot'), $('#statusDotBig')]) {
    el.className = el.classList.contains('big') ? `dot big ${status.state}` : `dot ${status.state}`;
  }

  $('#infoAppId').textContent = status.selfId || '未连接';
  $('#infoUptime').textContent = status.connectedAt
    ? formatDuration(Date.now() - status.connectedAt)
    : '-';
  $('#infoGroups').textContent = String(status.groupCount ?? 0);
  $('#infoCommands').textContent = String(status.commandCount ?? 0);
  $('#infoDataDir').textContent = status.dataDir || '-';
}

function updateUptime() {
  if (!currentStatus || !currentStatus.connectedAt) return;
  if (currentStatus.state !== 'online') return;
  $('#infoUptime').textContent = formatDuration(Date.now() - currentStatus.connectedAt);
}

async function refreshStatus() {
  try {
    renderStatus(await api.getStatus());
  } catch (err) {
    $('#statusDetail').textContent = `读取状态失败：${err.message}`;
  }
}

async function loadConfig() {
  const config = await api.getConfig();
  $('#inputOnebotPort').value = (config.onebot && config.onebot.port) || 38412;
  $('#inputPrefix').value = config.command.prefix || '#';
  $('#inputRequirePrefix').checked = config.command.requirePrefixInGroup !== false;
  $('#inputMaxChars').value = config.command.maxReplyChars || 1500;
  $('#inputAutoLaunch').checked = Boolean(config.app && config.app.autoLaunch);
  $('#secretState').textContent = `连接模式：${(config.onebot && config.onebot.mode) === 'forward' ? '正向 WebSocket' : '反向 WebSocket'}`;
}

async function saveConfig(event) {
  event.preventDefault();
  const hint = $('#saveHint');
  hint.className = 'save-hint';

  const patch = {
    onebot: { port: Number($('#inputOnebotPort').value) || 38412 },
    command: {
      prefix: $('#inputPrefix').value.trim() || '#',
      requirePrefixInGroup: $('#inputRequirePrefix').checked,
      maxReplyChars: Number($('#inputMaxChars').value) || 1500
    }
  };

  try {
    hint.textContent = '保存中...';
    const result = await api.saveConfig(patch);
    renderStatus(result.status);
    await loadConfig();
    hint.textContent = '已保存';
  } catch (err) {
    hint.className = 'save-hint error';
    hint.textContent = `保存失败：${err.message}`;
  }
}

async function loadGroups() {
  const tbody = $('#groupTable');
  let groups = [];
  try {
    groups = await api.getGroups();
  } catch {
    groups = [];
  }

  if (!groups.length) {
    tbody.innerHTML = '<tr><td colspan="4" class="muted center">暂无数据，机器人收到群消息后会出现在这里</td></tr>';
    return;
  }

  tbody.textContent = '';
  for (const group of groups) {
    const tr = document.createElement('tr');

    const openid = document.createElement('td');
    openid.textContent = group.groupOpenid;
    openid.title = group.groupOpenid;

    const messages = document.createElement('td');
    messages.textContent = String(group.messages ?? 0);

    const lastActive = document.createElement('td');
    lastActive.textContent = (group.lastActiveAt || '').replace('T', ' ').slice(0, 19);

    const enabledCell = document.createElement('td');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = group.enabled !== false;
    checkbox.addEventListener('change', async () => {
      try {
        await api.updateGroup(group.groupOpenid, { enabled: checkbox.checked });
        await loadGroups();
      } catch (err) {
        checkbox.checked = !checkbox.checked;
        window.alert(`更新失败：${err.message}`);
      }
    });
    enabledCell.appendChild(checkbox);

    tr.append(openid, messages, lastActive, enabledCell);
    tbody.appendChild(tr);
  }
}

async function loadLogs() {
  try {
    const lines = await api.getLogs(200);
    const box = $('#logBox');
    box.textContent = lines.length ? lines.join('\n') : '暂无日志';
    box.scrollTop = box.scrollHeight;
  } catch (err) {
    $('#logBox').textContent = `读取日志失败：${err.message}`;
  }
}

function switchTab(name) {
  document.querySelectorAll('.tab').forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.tab === name);
  });
  document.querySelectorAll('.panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `panel-${name}`);
  });

  if (name === 'groups') {
    loadGroups();
    loadLogs();
    if (!logTimer) logTimer = setInterval(loadLogs, 2000);
  } else if (logTimer) {
    clearInterval(logTimer);
    logTimer = null;
  }
}

function bindEvents() {
  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => switchTab(tab.dataset.tab));
  });

  $('#btnStart').addEventListener('click', async () => {
    renderStatus(await api.start());
  });

  $('#btnStop').addEventListener('click', async () => {
    renderStatus(await api.stop());
  });

  $('#btnOpenDir').addEventListener('click', () => api.openDataDir());
  $('#btnRefreshLogs').addEventListener('click', loadLogs);
  $('#configForm').addEventListener('submit', saveConfig);

  $('#inputAutoLaunch').addEventListener('change', async (event) => {
    try {
      await api.setAutoLaunch(event.target.checked);
    } catch (err) {
      event.target.checked = !event.target.checked;
      window.alert(`设置开机自启失败：${err.message}`);
    }
  });

  api.onStatus(renderStatus);
  setInterval(updateUptime, 1000);
}

async function init() {
  bindEvents();
  await refreshStatus();
  await loadConfig();
  await loadGroups();
  await loadLogs();
}

init().catch((err) => {
  console.error(err);
  $('#statusDetail').textContent = `初始化失败：${err.message}`;
});
