/* global window, document, fetch, location, Blob, URL, confirm, prompt */

'use strict';

const app = document.getElementById('app');
const toastEl = document.getElementById('toast');

let csrf = '';
let overviewTimer = null;
let activeView = '';

let qaFilter = { type: '', q: '', page: 1 };
let featuresState = { view: null, groupOpenid: '', rankingPeriod: 'month' };

const CATEGORIES = ['群管功能', '问答管理', '定时任务', '火影菜单', '发言榜单', '插件版本'];
const ACTION_LABELS = {
  kick: '踢人',
  'kick-black': '踢黑',
  unblack: '洗白',
  mute: '禁言',
  unmute: '解禁',
  recall: '撤回',
  'add-admin': '添加管理员',
  'remove-admin': '删除管理员',
  'whole-ban': '全体禁言',
  'whole-unban': '解除全体禁言',
  'set-card': '改名片',
  'rename-group': '改群名',
  'group-notice': '群公告',
  'set-title': '设置头衔',
  'blacklist-kick': '黑名单踢出'
};
const LEVEL_LABELS = { 100: '主人', 60: '群主', 40: '群管理员', 0: '普通成员' };

function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
  });
}

function toast(message, bad = false) {
  toastEl.textContent = message;
  toastEl.className = `toast${bad ? ' bad' : ''}`;
  toastEl.hidden = false;
  clearTimeout(toastEl._timer);
  toastEl._timer = setTimeout(() => {
    toastEl.hidden = true;
  }, 3200);
}

async function api(path, options = {}) {
  const method = options.method || 'GET';
  const headers = { 'Content-Type': 'application/json' };
  const requestCsrf = csrf;
  if (requestCsrf) headers['X-CSRF-Token'] = requestCsrf;
  let body;
  if (options.body !== undefined) body = JSON.stringify(options.body);

  const res = await fetch(path, { method, headers, body });
  let payload = null;
  try {
    payload = await res.json();
  } catch {
    payload = { ok: false, message: `响应解析失败（HTTP ${res.status}）` };
  }

  if (res.status === 401 && path !== '/api/login') {
    if (csrf === requestCsrf && !document.getElementById('auth-form')) {
      csrf = '';
      showAuth('login');
    }
    throw new Error('请先登录');
  }
  if (!res.ok || payload.ok === false) {
    throw new Error(payload.message || `请求失败（HTTP ${res.status}）`);
  }
  return payload.data;
}

function stopOverviewTimer() {
  if (overviewTimer) {
    clearInterval(overviewTimer);
    overviewTimer = null;
  }
}

function fmtTime(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '-';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function fmtUptime(ms) {
  const value = Number(ms) || 0;
  const minutes = Math.floor(value / 60000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  return `${days} 天 ${hours} 时 ${minutes % 60} 分`;
}

function stateText(state) {
  return {
    online: '已连接',
    connecting: '连接中',
    reconnecting: '重连中',
    error: '异常',
    stopped: '已停止',
    unconfigured: '未配置'
  }[state] || state;
}

/* ---------------- 登录 / 注册 ---------------- */

function showAuth(mode) {
  activeView = '';
  stopOverviewTimer();
  const isSetup = mode === 'setup';
  app.className = '';
  app.innerHTML = `
    <div class="auth-wrap">
      <form class="auth-card" id="auth-form">
        <div class="auth-logo">Q</div>
        <h1>${isSetup ? '首次使用，设置后台密码' : '登录管理后台'}</h1>
        <p class="sub">${isSetup ? '密码至少 8 位，设置后即可进入后台。' : '请输入管理密码，默认保持登录 90 天。'}</p>
        <div class="field">
          <label for="auth-password">密码</label>
          <input id="auth-password" type="password" name="password" autocomplete="${isSetup ? 'new-password' : 'current-password'}" required />
        </div>
        ${
          isSetup
            ? `<div class="field"><label for="auth-confirm">确认密码</label><input id="auth-confirm" type="password" name="confirm" autocomplete="new-password" required /></div>`
            : ''
        }
        <div class="field">
          <label class="check"><input type="checkbox" name="remember" checked /> 记住我（90 天）</label>
        </div>
        <div class="error" id="auth-error"></div>
        <button class="btn primary block" type="submit">${isSetup ? '设置并进入' : '登录'}</button>
      </form>
    </div>`;

  const form = document.getElementById('auth-form');
  const errorEl = document.getElementById('auth-error');
  form.elements.password.focus({ preventScroll: true });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    errorEl.textContent = '';
    const data = new FormData(form);
    const password = String(data.get('password') || '');
    if (isSetup && password !== String(data.get('confirm') || '')) {
      errorEl.textContent = '两次输入的密码不一致';
      return;
    }
    try {
      const result = await api(isSetup ? '/api/setup' : '/api/login', {
        method: 'POST',
        body: { password, remember: data.get('remember') === 'on' }
      });
      csrf = result.csrf || '';
      await enterShell();
    } catch (err) {
      errorEl.textContent = err.message;
    }
  });
}

/* ---------------- 主框架 ---------------- */

async function enterShell() {
  app.className = '';
  app.innerHTML = `
    <div class="layout">
      <aside class="sidebar">
        <div class="brand">
          <span class="logo">Q</span>
          <div><b>非官方指令机器人</b><span>管理后台</span></div>
        </div>
        <nav class="nav">
          <a href="#/overview" data-nav="overview">概览</a>
          <a href="#/commands" data-nav="commands">指令菜单</a>
          <a href="#/groups" data-nav="groups">群授权</a>
          <a href="#/features" data-nav="features">功能配置</a>
          <a href="#/logs" data-nav="logs">操作日志</a>
          <a href="#/settings" data-nav="settings">设置</a>
        </nav>
        <div class="sidebar-foot">
          <button class="btn small block" id="logout-btn">退出登录</button>
        </div>
      </aside>
      <main class="main">
        <div class="main-inner" id="view"></div>
      </main>
    </div>`;

  document.getElementById('logout-btn').addEventListener('click', async () => {
    try {
      await api('/api/logout', { method: 'POST' });
    } catch {
      /* ignore */
    }
    csrf = '';
    showAuth('login');
  });

  const featuresLink = document.querySelector('[data-nav="features"]');
  featuresLink.addEventListener('click', (event) => {
    if (location.hash === '#/features' && featuresState.view) {
      event.preventDefault();
      featuresState.view = null;
      route();
    } else {
      featuresState.view = null;
    }
  });

  window.addEventListener('hashchange', route);
  route();
}

function route() {
  closeModal('qa-modal');
  closeModal('qa-copy-modal');
  closeModal('cron-modal');
  closeModal('alias-modal');
  const hash = location.hash.replace(/^#\//, '') || 'overview';
  const view = ['overview', 'commands', 'groups', 'features', 'logs', 'settings', 'qa'].includes(hash)
    ? hash
    : 'overview';
  if (view === 'qa') featuresState.view = 'qa';
  else if (view === 'features') featuresState.view = null;
  const navKey = view === 'qa' ? 'features' : view;
  document.querySelectorAll('[data-nav]').forEach((el) => {
    el.classList.toggle('active', el.dataset.nav === navKey);
  });
  activeView = view === 'qa' ? 'features' : view;
  stopOverviewTimer();
  const container = document.getElementById('view');
  if (!container) return;
  if (view === 'overview') renderOverview(container);
  else if (view === 'commands') renderCommands(container);
  else if (view === 'groups') renderGroups(container);
  else if (view === 'features' || view === 'qa') renderFeatures(container);
  else if (view === 'logs') renderLogs(container);
  else if (view === 'settings') renderSettings(container);
}

/* ---------------- 概览 ---------------- */

async function renderOverview(container) {
  stopOverviewTimer();
  try {
    const data = await api('/api/overview');
    if (activeView !== 'overview') return;
    const state = data.status || 'stopped';
    container.innerHTML = `
      <div class="main-head">
        <h2>概览</h2>
        <span class="hint">每 10 秒自动刷新</span>
      </div>
      <div class="banner">当前为 HTTP 明文访问，建议仅在可信网络使用，并设置强密码 + IP 白名单。</div>
      <div class="grid cards">
        ${card('连接状态', `<span class="state-${esc(state)}"><span class="dot" style="background:currentColor"></span>${esc(stateText(state))}</span>`, data.detail || '')}
        ${card('机器人 QQ 号', esc(data.selfId || '-'), '来自 LLBot 登录信息')}
        ${card('昵称', esc(data.nickname || '-'), '来自 LLBot 登录信息')}
        ${card('版本', esc(data.version || '-'), '')}
        ${card('启动时间', esc(data.startedAt ? fmtTime(data.startedAt) : '-'), '')}
        ${card('运行时长', esc(data.startedAt ? fmtUptime(data.uptimeMs) : '-'), '')}
        ${card('授权群（有效/过期）', `${Number(data.groupsValid) || 0} / ${Number(data.groupsExpired) || 0}`, '仅统计本地已发现的群')}
        ${card('今日命令', String(Number(data.todayCommands) || 0), data.today || '')}
        ${card('累计命令', String(Number(data.totalCommands) || 0), '')}
        ${card('后台端口', String(data.webPort || '-'), esc(data.host || ''))}
        ${card('OneBot 接入', esc(data.gateway || '-'), esc(data.gatewayDetail || ''))}
        ${card('运行环境', esc(data.runtime || '-'), '')}
      </div>`;

    overviewTimer = setInterval(async () => {
      if (activeView !== 'overview') return;
      try {
        await renderOverview(container);
      } catch {
        /* ignore */
      }
    }, 10000);
  } catch (err) {
    container.innerHTML = `<div class="empty">${esc(err.message)}</div>`;
  }
}

function card(key, value, sub) {
  return `<div class="card"><div class="k">${esc(key)}</div><div class="v">${value}</div>${
    sub ? `<div class="s">${sub}</div>` : ''
  }</div>`;
}

/* ---------------- 指令菜单 ---------------- */

function openCommandModal(cmd) {
  closeModal('cmd-modal');
  const level = LEVEL_LABELS[cmd.minLevel] || '普通成员';
  const aliases = Array.isArray(cmd.aliases) ? cmd.aliases.filter(Boolean) : [];
  const triggers = [cmd.name, ...aliases];
  document.body.insertAdjacentHTML(
    'beforeend',
    `<div class="modal-backdrop" id="cmd-modal">
      <div class="modal cmd-modal" role="dialog" aria-modal="true">
        <div class="modal-head">
          <h3>指令详情</h3>
          <button class="close" type="button" data-close>×</button>
        </div>
        <div class="modal-body">
          <div class="cmd-detail-top">
            <div>
              <div class="cmd-detail-name">${esc(cmd.name)}</div>
              <div class="cmd-detail-aliases">触发词：${esc(triggers.join(' / '))}</div>
            </div>
            <span class="tag blue">${esc(cmd.category || '基础')}</span>
          </div>
          <div class="cmd-detail-list">
            <div class="cmd-detail-row"><span>说明</span><div>${esc(cmd.description || '-')}</div></div>
            <div class="cmd-detail-row"><span>用法</span><div class="mono">${esc(cmd.usage || cmd.name)}</div></div>
            <div class="cmd-detail-row"><span>所需等级</span><div>${esc(level)}</div></div>
            <div class="cmd-detail-row"><span>使用范围</span><div>${cmd.groupOnly ? '仅群聊' : '群聊 / 私聊'}</div></div>
            <div class="cmd-detail-row"><span>全局状态</span><div>${cmd.enabled ? '已启用' : '已禁用'}</div></div>
          </div>
        </div>
        <div class="modal-foot">
          <button class="btn" type="button" data-close>关闭</button>
        </div>
      </div>
    </div>`
  );

  const backdrop = document.getElementById('cmd-modal');
  const close = () => closeModal('cmd-modal');
  const onKey = (event) => {
    if (event.key === 'Escape') close();
  };
  backdrop._escHandler = onKey;
  document.addEventListener('keydown', onKey);
  backdrop.querySelectorAll('[data-close]').forEach((el) => el.addEventListener('click', close));
  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) close();
  });
}

async function renderCommands(container) {
  try {
    const list = await api('/api/commands');
    if (activeView !== 'commands') return;
    const groups = {};
    for (const cmd of list) {
      (groups[cmd.category] = groups[cmd.category] || []).push(cmd);
    }
    const order = [...CATEGORIES, ...Object.keys(groups).filter((name) => !CATEGORIES.includes(name))];

    const sections = order
      .filter((name) => groups[name] && groups[name].length)
      .map((name) => {
        const cards = groups[name]
          .map((cmd) => {
            const aliases = Array.isArray(cmd.aliases) ? cmd.aliases.filter(Boolean) : [];
            const triggerText = aliases.length ? aliases.join(' / ') : '无其他触发词';
            return `<div class="cmd-card" data-cmd="${esc(cmd.name)}" role="button" tabindex="0" title="点击查看说明、用法和权限">
              <div class="cmd-card-main">
                <div class="cmd-card-name">${esc(cmd.name)}</div>
                <div class="cmd-card-triggers">${esc(triggerText)}</div>
              </div>
              <label class="switch cmd-switch" title="全局启用 / 禁用" data-no-modal>
                <input type="checkbox" data-toggle="${esc(cmd.name)}" ${cmd.enabled ? 'checked' : ''} />
                <span></span>
              </label>
            </div>`;
          })
          .join('');
        return `<div class="section cmd-section">
          <div class="cmd-section-head">
            <h3>${esc(name)}</h3>
            <span class="muted">${groups[name].length} 个指令</span>
          </div>
          <div class="cmd-grid">${cards}</div>
        </div>`;
      })
      .join('');

    container.innerHTML = `<div class="main-head">
      <h2>指令菜单</h2>
      <span class="hint">仅显示指令名、触发词和全局开关；点击卡片查看说明、用法和权限</span>
    </div>${sections}`;

    container.querySelectorAll('[data-toggle]').forEach((input) => {
      input.addEventListener('change', async () => {
        const name = input.dataset.toggle;
        try {
          await api('/api/commands/toggle', { method: 'POST', body: { name, enabled: input.checked } });
          const cmd = list.find((item) => item.name === name);
          if (cmd) cmd.enabled = input.checked;
          toast(`已${input.checked ? '启用' : '禁用'}「${name}」`);
        } catch (err) {
          input.checked = !input.checked;
          toast(err.message, true);
        }
      });
    });

    container.querySelectorAll('.cmd-card').forEach((card) => {
      const open = () => {
        const cmd = list.find((item) => item.name === card.dataset.cmd);
        if (cmd) openCommandModal(cmd);
      };
      card.addEventListener('click', (event) => {
        if (event.target.closest('[data-no-modal]')) return;
        open();
      });
      card.addEventListener('keydown', (event) => {
        if (event.target.closest('[data-no-modal]')) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          open();
        }
      });
    });
  } catch (err) {
    container.innerHTML = `<div class="empty">${esc(err.message)}</div>`;
  }
}

/* ---------------- 群授权 ---------------- */

function authState(group) {
  const auth = group.authorization || {};
  const expireTs = auth.expireAt ? new Date(auth.expireAt).getTime() : NaN;
  const hasExpire = Number.isFinite(expireTs) && expireTs > 0;
  const expired = hasExpire && expireTs <= Date.now();

  if (auth.enabled === false) {
    if (expired) return { active: false, text: '已到期关闭', sub: `到期 ${fmtTime(auth.expireAt)}` };
    if (hasExpire) return { active: false, text: '已关闭授权', sub: `原到期 ${fmtTime(auth.expireAt)}` };
    return { active: false, text: '未授权', sub: '' };
  }
  if (!hasExpire) return { active: true, text: '已授权（长期）', sub: '' };
  if (expired) return { active: false, text: '已到期', sub: `到期 ${fmtTime(auth.expireAt)}` };
  const days = Math.max(1, Math.ceil((expireTs - Date.now()) / 86400000));
  return { active: true, text: `已授权 · 剩余 ${days} 天`, sub: `到期 ${fmtTime(auth.expireAt)}` };
}

async function renderGroups(container) {
  try {
    const groups = await api('/api/groups');
    if (activeView !== 'groups') return;

    const rows = groups.length
      ? groups
          .map((g) => {
            const status = g.removed
              ? `<span class="tag bad" title="${g.removedAt ? `机器人于 ${esc(fmtTime(g.removedAt))} 被移出群` : '机器人已被移出群'}">已被移出群</span>${
                  g.removedAt ? `<div class="muted" style="font-size:11.5px;margin-top:4px">${esc(fmtTime(g.removedAt))}</div>` : ''
                }`
              : '<span class="tag ok">在群中</span>';
            const auth = authState(g);
            const role = String(g.botRole || '');
            const roleTag =
              role === 'owner'
                ? '<span class="tag warn">群主</span>'
                : role === 'admin'
                  ? '<span class="tag ok">管理员</span>'
                  : role === 'member'
                    ? '<span class="tag">成员</span>'
                    : '<span class="muted">未知</span>';
            return `<tr>
              <td><b>${esc(g.groupName || '未命名群')}</b><div class="muted" style="font-size:11.5px">群号：${esc(g.groupOpenid)}</div></td>
              <td>${Number(g.messages) || 0}</td>
              <td>${roleTag}</td>
              <td>${status}</td>
              <td>
                <div class="auth-cell">
                  <span class="auth-status${auth.active ? ' ok' : ''}">${esc(auth.text)}</span>
                  ${auth.sub ? `<span class="auth-sub">${esc(auth.sub)}</span>` : ''}
                </div>
              </td>
              <td>
                <div class="auth-controls" data-auth-group="${esc(g.groupOpenid)}">
                  <select data-auth-days>
                    <option value="30">1 个月</option>
                    <option value="90">1 季（3 个月）</option>
                    <option value="365">1 年</option>
                  </select>
                  <button class="btn small primary" data-auth-grant="${esc(g.groupOpenid)}">${auth.active ? '续期' : '授权'}</button>
                  ${auth.active ? `<button class="btn small" data-auth-cancel="${esc(g.groupOpenid)}">关闭授权</button>` : ''}
                </div>
              </td>
            </tr>`;
          })
          .join('')
      : '<tr><td colspan="6" class="empty">还没有群，把机器人邀请进群后会自动出现</td></tr>';

    container.innerHTML = `
      <div class="main-head">
        <div>
          <h2>群授权</h2>
          <div class="hint" style="margin-top:4px">授权到期后自动关闭授权，不删除群配置、问答、定时任务等数据</div>
        </div>
        <button class="btn small" id="refresh-groups">刷新</button>
      </div>
      <div class="section" style="padding:0;overflow:hidden">
        <div class="table-wrap">
          <table>
            <thead><tr><th>群名称</th><th>消息数</th><th>机器人身份</th><th>群状态</th><th>授权状态</th><th>授权时长</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </div>`;

    document.getElementById('refresh-groups').addEventListener('click', () => renderGroups(container));

    container.querySelectorAll('[data-auth-grant]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const groupOpenid = btn.dataset.authGrant;
        const controls = btn.closest('.auth-controls');
        const select = controls && controls.querySelector('[data-auth-days]');
        const days = Number(select ? select.value : 30);
        const label = days === 30 ? '1 个月' : days === 90 ? '1 季' : '1 年';
        btn.disabled = true;
        try {
          const result = await api('/api/groups/authorize', {
            method: 'POST',
            body: { groupOpenid, action: 'renew', days }
          });
          toast(`已授权 ${label}：${result.authorizationLabel || ''}`);
          renderGroups(container);
        } catch (err) {
          btn.disabled = false;
          toast(err.message, true);
        }
      });
    });

    container.querySelectorAll('[data-auth-cancel]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const groupOpenid = btn.dataset.authCancel;
        btn.disabled = true;
        try {
          await api('/api/groups/authorize', {
            method: 'POST',
            body: { groupOpenid, action: 'cancel' }
          });
          toast('已关闭授权（群数据保留）');
          renderGroups(container);
        } catch (err) {
          btn.disabled = false;
          toast(err.message, true);
        }
      });
    });
  } catch (err) {
    container.innerHTML = `<div class="empty">${esc(err.message)}</div>`;
  }
}

/* ---------------- 功能配置 ---------------- */

function groupLabel(group) {
  if (group.groupName) return group.groupName;
  if (group.alias) return group.alias;
  return `未命名群（${group.groupOpenid}）`;
}

function groupSelectHtml(groups, selected) {
  return `<select class="group-select" id="feature-group">${groups
    .map(
      (g) =>
        `<option value="${esc(g.groupOpenid)}" ${g.groupOpenid === selected ? 'selected' : ''}>${esc(
          groupLabel(g)
        )}</option>`
    )
    .join('')}</select>`;
}

function bindGroupSelect(container) {
  const el = document.getElementById('feature-group');
  if (!el) return;
  el.addEventListener('change', () => {
    featuresState.groupOpenid = el.value;
    renderFeatures(container);
  });
}

async function renderGroupAdminPanel(container, groups, group, config) {
  const ga = config.groupAdmin || {};
  const enabled = !group.features || group.features.groupAdmin !== false;

  container.innerHTML = `
    <div class="main-head">
      <div>
        <a href="#/features" class="hint" id="ga-back" style="text-decoration:none">← 返回功能配置</a>
        <h2 style="margin-top:4px">群管功能</h2>
      </div>
      <div class="head-actions">
        <span class="muted">当前群</span>
        ${groupSelectHtml(groups, group.groupOpenid)}
      </div>
    </div>

    <div class="section">
      <div class="toolbar" style="margin:0 0 16px">
        <div class="row-actions">
          <label class="switch">
            <input type="checkbox" id="ga-group-enabled" ${enabled ? 'checked' : ''} />
            <span></span>
          </label>
          <span class="muted">在本群启用群管功能</span>
        </div>
      </div>
      <form id="ga-form">
        <div class="form-row">
          <div class="field narrow"><label>默认禁言（分钟）</label><input name="defaultMuteMinutes" type="number" min="1" value="${Number(ga.defaultMuteMinutes) || 10}" /></div>
          <div class="field narrow"><label>最大禁言（分钟）</label><input name="maxMuteMinutes" type="number" min="1" value="${Number(ga.maxMuteMinutes) || 43200}" /></div>
          <div class="field narrow"><label>单次最多 @ 人数</label><input name="maxTargetsPerCommand" type="number" min="1" max="10" value="${Number(ga.maxTargetsPerCommand) || 5}" /></div>
        </div>
        <button class="btn primary" type="submit">保存参数</button>
        <span class="muted" style="margin-left:10px;font-size:12.5px">参数对所有已启用群生效</span>
      </form>
    </div>`;

  document.getElementById('ga-back').addEventListener('click', (event) => {
    event.preventDefault();
    featuresState.view = null;
    renderFeatures(container);
  });
  bindGroupSelect(container);

  document.getElementById('ga-group-enabled').addEventListener('change', async (event) => {
    const next = event.target.checked;
    try {
      await api('/api/features/toggle', {
        method: 'POST',
        body: { groupOpenid: group.groupOpenid, feature: 'groupAdmin', enabled: next }
      });
      group.features = { ...(group.features || {}), groupAdmin: next };
      toast(next ? '本群已启用群管功能' : '本群已关闭群管功能');
    } catch (err) {
      event.target.checked = !next;
      toast(err.message, true);
    }
  });

  document.getElementById('ga-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = new FormData(event.target);
    try {
      await api('/api/config', {
        method: 'POST',
        body: {
          groupAdmin: {
            defaultMuteMinutes: Number(data.get('defaultMuteMinutes')),
            maxMuteMinutes: Number(data.get('maxMuteMinutes')),
            maxTargetsPerCommand: Number(data.get('maxTargetsPerCommand'))
          }
        }
      });
      toast('已保存，立即生效');
    } catch (err) {
      toast(err.message, true);
    }
  });
}

function cronPeriodText(task) {
  if (task.period === 'daily') return `每天 ${task.time}`;
  if (task.period === 'weekly') return `每周${'一二三四五六日'[Number(task.weekday) - 1] || ''} ${task.time}`;
  return `每月 ${task.day} 日 ${task.time}`;
}

function openCronModal(task, groupOpenid, onSaved) {
  closeModal('cron-modal');
  const imageState = task && task.image ? task.image : null;

  document.body.insertAdjacentHTML(
    'beforeend',
    `<div class="modal-backdrop" id="cron-modal">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-head">
          <h3>${task && task.id ? '编辑任务' : '添加任务'}</h3>
          <button class="close" type="button" data-close>×</button>
        </div>
        <form id="cron-modal-form">
          <div class="modal-body">
            <div class="form-grid">
              <div class="field span-2">
                <label>任务名称</label>
                <input name="name" maxlength="40" required placeholder="例如：每日提醒" value="${esc(
                  task ? task.name : ''
                )}" />
              </div>
              <div class="field">
                <label>周期</label>
                <select name="period">
                  <option value="daily" ${task && task.period === 'weekly' ? '' : task && task.period === 'monthly' ? '' : 'selected'}>每天</option>
                  <option value="weekly" ${task && task.period === 'weekly' ? 'selected' : ''}>每周</option>
                  <option value="monthly" ${task && task.period === 'monthly' ? 'selected' : ''}>每月</option>
                </select>
              </div>
              <div class="field">
                <label>时间</label>
                <input type="time" name="time" required value="${esc(task ? task.time : '09:00')}" />
              </div>
              <div class="field" id="cm-weekday-box" ${task && task.period === 'weekly' ? '' : 'hidden'}>
                <label>星期</label>
                <select name="weekday">
                  ${['一', '二', '三', '四', '五', '六', '日']
                    .map(
                      (label, index) =>
                        `<option value="${index + 1}" ${
                          task && Number(task.weekday) === index + 1 ? 'selected' : ''
                        }>周${label}</option>`
                    )
                    .join('')}
                </select>
              </div>
              <div class="field" id="cm-day-box" ${task && task.period === 'monthly' ? '' : 'hidden'}>
                <label>日期</label>
                <input type="number" name="day" min="1" max="31" value="${task && task.day ? task.day : 1}" />
              </div>
              <div class="field span-2">
                <label>内容</label>
                <textarea name="content" rows="3" maxlength="1500" placeholder="到点后发送的文字">${esc(
                  task ? task.content || '' : ''
                )}</textarea>
              </div>
              <div class="field span-2">
                <label>照片（可选）</label>
                ${imagePickerHtml('cm', imageState)}
              </div>
              <div class="field span-2">
                <label>状态</label>
                ${switchFieldHtml('enabled', !task || task.enabled !== false, '启用')}
              </div>
            </div>
          </div>
          <div class="modal-foot">
            <button class="btn" type="button" data-close>取消</button>
            <button class="btn primary" type="submit">保存</button>
          </div>
        </form>
      </div>
    </div>`
  );

  const backdrop = document.getElementById('cron-modal');
  const form = document.getElementById('cron-modal-form');
  const periodEl = form.querySelector('select[name="period"]');
  const weekdayBox = document.getElementById('cm-weekday-box');
  const dayBox = document.getElementById('cm-day-box');
  const picker = bindImagePicker('cm', imageState);

  const syncPeriod = () => {
    weekdayBox.hidden = periodEl.value !== 'weekly';
    dayBox.hidden = periodEl.value !== 'monthly';
  };
  syncPeriod();
  periodEl.addEventListener('change', syncPeriod);

  const close = () => closeModal('cron-modal');
  backdrop.querySelectorAll('[data-close]').forEach((el) => el.addEventListener('click', close));
  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) close();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const fd = new FormData(form);
    let image;
    try {
      image = picker.getImage();
    } catch (err) {
      toast(err.message, true);
      return;
    }

    const content = String(fd.get('content') || '').trim();
    if (!content && !image) {
      toast('内容和图片至少填写一项', true);
      return;
    }

    try {
      await api('/api/schedules/entry', {
        method: 'POST',
        body: {
          id: task && task.id,
          groupOpenid,
          name: String(fd.get('name') || '').trim(),
          period: fd.get('period'),
          time: fd.get('time'),
          weekday: fd.get('period') === 'weekly' ? Number(fd.get('weekday')) : null,
          day: fd.get('period') === 'monthly' ? Number(fd.get('day')) : null,
          content,
          image,
          enabled: form.querySelector('input[name="enabled"]').checked
        }
      });
      close();
      toast('已保存');
      if (onSaved) onSaved();
    } catch (err) {
      toast(err.message, true);
    }
  });
}

function openCronCopyModal(groups, currentGroup, onCopied) {
  const others = groups.filter((g) => g.groupOpenid !== currentGroup.groupOpenid && !g.removed);
  if (!others.length) {
    toast('没有其他群可以复制', true);
    return;
  }
  closeModal('cron-copy-modal');
  document.body.insertAdjacentHTML(
    'beforeend',
    `<div class="modal-backdrop" id="cron-copy-modal">
      <div class="modal" role="dialog" aria-modal="true" style="width:760px">
        <div class="modal-head">
          <h3>复制其他群任务</h3>
          <button class="close" type="button" data-close>×</button>
        </div>
        <form id="cron-copy-form">
          <div class="modal-body">
            <div class="field">
              <label>来源群</label>
              <select name="fromGroup">
                ${others.map((g) => `<option value="${esc(g.groupOpenid)}">${esc(groupLabel(g))}</option>`).join('')}
              </select>
            </div>
            <div class="copy-list-head">
              <label class="check"><input type="checkbox" id="cron-copy-all" /> 全选</label>
              <span class="muted" id="cron-copy-count"></span>
            </div>
            <div id="cron-copy-list" class="copy-list"><p class="muted" style="padding:16px">正在读取任务…</p></div>
            <p class="desc" style="margin:10px 0 0">同名任务的内容、周期和图片完全一致会跳过；有任何不同会用来源群任务整体覆盖当前群的同名任务。</p>
          </div>
          <div class="modal-foot">
            <button class="btn" type="button" data-close>取消</button>
            <button class="btn primary" type="submit" id="cron-copy-submit" disabled>复制所选</button>
          </div>
        </form>
      </div>
    </div>`
  );

  const backdrop = document.getElementById('cron-copy-modal');
  const form = document.getElementById('cron-copy-form');
  const select = form.elements.fromGroup;
  const listEl = document.getElementById('cron-copy-list');
  const allEl = document.getElementById('cron-copy-all');
  const countEl = document.getElementById('cron-copy-count');
  const submit = document.getElementById('cron-copy-submit');

  const updateCount = () => {
    const boxes = [...listEl.querySelectorAll('input[name="taskId"]')];
    const checked = boxes.filter((box) => box.checked).length;
    allEl.checked = boxes.length > 0 && checked === boxes.length;
    allEl.indeterminate = checked > 0 && checked < boxes.length;
    allEl.disabled = !boxes.length;
    submit.disabled = checked === 0;
    countEl.textContent = boxes.length ? `共 ${boxes.length} 个任务，已选 ${checked} 个` : '';
  };

  const load = async () => {
    allEl.checked = false;
    allEl.indeterminate = false;
    allEl.disabled = true;
    submit.disabled = true;
    countEl.textContent = '';
    listEl.innerHTML = '<p class="muted" style="padding:16px">正在读取任务…</p>';
    try {
      const data = await api(`/api/schedules?group=${encodeURIComponent(select.value)}`);
      if (!document.getElementById('cron-copy-modal')) return;
      const tasks = data.tasks || [];
      if (!tasks.length) {
        listEl.innerHTML = '<p class="empty" style="padding:18px 0">这个群没有定时任务</p>';
        updateCount();
        return;
      }
      listEl.innerHTML = tasks
        .map((task) => {
          const img = qaImageSrc(task.image);
          return `<label class="copy-item">
            <input type="checkbox" name="taskId" value="${esc(task.id)}" />
            <span class="copy-main">
              <span class="copy-title"><b>${esc(task.name)}</b><span class="tag ${
                task.enabled !== false ? 'ok' : ''
              }">${task.enabled !== false ? '启用' : '停用'}</span></span>
              <span class="copy-meta">${esc(cronPeriodText(task))}</span>
              <span class="copy-content" title="${esc(task.content || '')}">${esc(task.content || '（仅图片）')}</span>
            </span>
            ${img ? `<img class="thumb" src="${esc(img)}" alt="图片" />` : ''}
          </label>`;
        })
        .join('');
      updateCount();
    } catch (err) {
      if (document.getElementById('cron-copy-modal')) {
        listEl.innerHTML = `<p class="empty" style="padding:18px 0">${esc(err.message)}</p>`;
      }
    }
  };

  select.addEventListener('change', () => void load());
  allEl.addEventListener('change', () => {
    listEl.querySelectorAll('input[name="taskId"]').forEach((box) => {
      box.checked = allEl.checked;
    });
    updateCount();
  });
  listEl.addEventListener('change', (event) => {
    if (event.target.name === 'taskId') updateCount();
  });

  const close = () => closeModal('cron-copy-modal');
  backdrop.querySelectorAll('[data-close]').forEach((el) => el.addEventListener('click', close));
  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) close();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const taskIds = [...listEl.querySelectorAll('input[name="taskId"]:checked')].map((box) => box.value);
    if (!taskIds.length) {
      toast('请至少选择一个任务', true);
      return;
    }
    submit.disabled = true;
    try {
      const result = await api('/api/schedules/copy', {
        method: 'POST',
        body: { fromGroup: select.value, toGroup: currentGroup.groupOpenid, taskIds }
      });
      close();
      const parts = [`新增 ${result.copied} 个`];
      if (result.overwritten) parts.push(`覆盖 ${result.overwritten} 个`);
      if (result.skipped) parts.push(`跳过 ${result.skipped} 个相同任务`);
      if (result.invalid) parts.push(`跳过 ${result.invalid} 个无法复制的任务`);
      toast(`复制完成：${parts.join('，')}`);
      if (onCopied) onCopied();
    } catch (err) {
      submit.disabled = false;
      toast(err.message, true);
    }
  });
  void load();
}

async function renderCronPanel(container, groups, group) {
  try {
    const data = await api(`/api/schedules?group=${encodeURIComponent(group.groupOpenid)}`);
    if (activeView !== 'features' || featuresState.view !== 'cron') return;

    const tasks = data.tasks || [];
    const rows = tasks.length
      ? tasks
          .map((task) => {
            const img = qaImageSrc(task.image);
            const period = cronPeriodText(task);
            return `<tr>
              <td class="cron-name" title="${esc(task.name)}"><b>${esc(task.name)}</b>${
                task.lastError ? `<div class="cron-error" title="${esc(task.lastError)}">${esc(task.lastError)}</div>` : ''
              }</td>
              <td title="${esc(period)}">${esc(period)}</td>
              <td class="cron-content" title="${esc(task.content || '')}">${
                task.content ? esc(task.content) : '（仅图片）'
              }</td>
              <td class="cron-image">${img ? `<img class="thumb" src="${esc(img)}" alt="图片" />` : '<span class="muted">-</span>'}</td>
              <td class="cron-next" title="${esc(fmtTime(task.nextRunAt))}">${esc(fmtTime(task.nextRunAt))}</td>
              <td class="cron-status">
                <label class="switch">
                  <input type="checkbox" data-cron-toggle="${esc(task.id)}" ${task.enabled !== false ? 'checked' : ''} />
                  <span></span>
                </label>
              </td>
              <td class="cron-ops">
                <div class="row-actions cron-actions">
                  <button class="btn small" data-cron-run="${esc(task.id)}">执行</button>
                  <button class="btn small" data-cron-edit="${esc(task.id)}">编辑</button>
                  <button class="btn small danger" data-cron-delete="${esc(task.id)}">删除</button>
                </div>
              </td>
            </tr>`;
          })
          .join('')
      : '<tr><td colspan="7" class="empty">本群还没有定时任务</td></tr>';

    container.innerHTML = `
      <div class="main-head">
        <div>
          <a href="#/features" id="cron-back" class="hint" style="text-decoration:none">← 返回功能配置</a>
          <h2 style="margin-top:4px">定时任务</h2>
        </div>
        <div class="head-actions">
          <span class="muted">当前群</span>
          ${groupSelectHtml(groups, group.groupOpenid)}
          <button class="btn" id="cron-copy">复制其他群任务</button>
          <button class="btn primary" id="cron-add">+ 添加任务</button>
        </div>
      </div>

      <div class="section" style="padding:14px 18px">
        <div class="toolbar" style="margin:0">
          <div class="row-actions">
            <label class="switch">
              <input type="checkbox" id="cron-enabled" ${data.enabled ? 'checked' : ''} />
              <span></span>
            </label>
            <span class="muted">本群启用定时任务</span>
          </div>
          <span class="muted" style="font-size:12.5px">定时任务使用主动消息，需要群主开启「机器人可主动在群聊内发言」</span>
        </div>
      </div>

      <div class="section" style="padding:0;overflow:hidden">
        <div class="table-wrap cron-table-wrap">
          <table class="cron-table">
            <colgroup>
              <col style="width:150px" />
              <col style="width:116px" />
              <col />
              <col style="width:66px" />
              <col style="width:142px" />
              <col style="width:62px" />
              <col style="width:184px" />
            </colgroup>
            <thead><tr><th>名称</th><th>周期</th><th>内容</th><th>图片</th><th>下次执行</th><th>状态</th><th>操作</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </div>`;

    bindGroupSelect(container);
    document.getElementById('cron-back').addEventListener('click', (event) => {
      event.preventDefault();
      featuresState.view = null;
      renderFeatures(container);
    });
    document.getElementById('cron-copy').addEventListener('click', () => {
      openCronCopyModal(groups, group, () => renderCronPanel(container, groups, group));
    });
    document.getElementById('cron-add').addEventListener('click', () => {
      openCronModal(null, group.groupOpenid, () => renderCronPanel(container, groups, group));
    });

    document.getElementById('cron-enabled').addEventListener('change', async (event) => {
      try {
        await api('/api/features/toggle', {
          method: 'POST',
          body: { groupOpenid: group.groupOpenid, feature: 'cron', enabled: event.target.checked }
        });
        group.features = { ...(group.features || {}), cron: event.target.checked };
        toast(event.target.checked ? '本群已启用定时任务' : '本群已暂停定时任务');
      } catch (err) {
        event.target.checked = !event.target.checked;
        toast(err.message, true);
      }
    });

    container.querySelectorAll('[data-cron-toggle]').forEach((input) => {
      input.addEventListener('change', async () => {
        try {
          await api('/api/schedules/toggle', {
            method: 'POST',
            body: { id: input.dataset.cronToggle, enabled: input.checked }
          });
          toast(input.checked ? '任务已启用' : '任务已停用');
        } catch (err) {
          input.checked = !input.checked;
          toast(err.message, true);
        }
      });
    });

    container.querySelectorAll('[data-cron-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const task = tasks.find((item) => item.id === btn.dataset.cronEdit);
        if (task) openCronModal(task, group.groupOpenid, () => renderCronPanel(container, groups, group));
      });
    });

    container.querySelectorAll('[data-cron-delete]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('确定删除这个任务？')) return;
        try {
          await api('/api/schedules/delete', { method: 'POST', body: { id: btn.dataset.cronDelete } });
          toast('已删除');
          renderCronPanel(container, groups, group);
        } catch (err) {
          toast(err.message, true);
        }
      });
    });

    container.querySelectorAll('[data-cron-run]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await api('/api/schedules/run', { method: 'POST', body: { id: btn.dataset.cronRun } });
          toast('已执行');
          renderCronPanel(container, groups, group);
        } catch (err) {
          toast(err.message, true);
        }
      });
    });
  } catch (err) {
    container.innerHTML = `<div class="empty">${esc(err.message)}</div>`;
  }
}

async function renderRankingPanel(container, groups, group) {
  try {
    const data = await api(`/api/ranking?group=${encodeURIComponent(group.groupOpenid)}`);
    if (activeView !== 'features' || featuresState.view !== 'ranking') return;

    const periods = [
      { key: 'month', label: '本月' },
      { key: 'week', label: '本周' },
      { key: 'today', label: '今日' },
      { key: 'all', label: '总榜' }
    ];
    const period = periods.some((item) => item.key === featuresState.rankingPeriod)
      ? featuresState.rankingPeriod
      : 'month';
    const current = data[period] || { title: '发言榜', rangeLabel: '', rows: [] };
    const enabled = !group.features || group.features.ranking !== false;

    const rows = current.rows.length
      ? current.rows
          .map(
            (row, index) => `<tr>
              <td style="width:56px"><span class="tag ${index < 3 ? 'blue' : ''}">${index + 1}</span></td>
              <td><b>${esc(row.name)}</b></td>
              <td>${row.count} 条</td>
            </tr>`
          )
          .join('')
      : '<tr><td colspan="3" class="empty">这个时间段还没有发言记录</td></tr>';

    container.innerHTML = `
      <div class="main-head">
        <div>
          <a href="#/features" id="ranking-back" class="hint" style="text-decoration:none">← 返回功能配置</a>
          <h2 style="margin-top:4px">发言榜单</h2>
        </div>
        <div class="head-actions">
          <span class="muted">当前群</span>
          ${groupSelectHtml(groups, group.groupOpenid)}
          <button class="btn small" id="ranking-refresh">刷新</button>
        </div>
      </div>

      <div class="section" style="padding:14px 18px">
        <div class="toolbar" style="margin:0">
          <div class="row-actions">
            <label class="switch">
              <input type="checkbox" id="ranking-enabled" ${enabled ? 'checked' : ''} />
              <span></span>
            </label>
            <span class="muted">在本群启用发言榜单</span>
          </div>
          <span class="muted" style="font-size:12.5px">统计最近 6 个月，默认显示前 10 名</span>
        </div>
      </div>

      <div class="section" style="padding:0;overflow:hidden">
        <div class="toolbar" style="padding:14px 16px 0">
          <div class="row-actions">
            ${periods
              .map(
                (item) =>
                  `<button class="btn small ${item.key === period ? 'primary' : ''}" data-ranking-period="${item.key}">${item.label}</button>`
              )
              .join('')}
          </div>
          <span class="muted" style="font-size:12.5px">${esc(current.title)} · ${esc(current.rangeLabel || '')}</span>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>名次</th><th>成员</th><th>发言</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </div>`;

    bindGroupSelect(container);
    document.getElementById('ranking-back').addEventListener('click', (event) => {
      event.preventDefault();
      featuresState.view = null;
      renderFeatures(container);
    });
    document.getElementById('ranking-refresh').addEventListener('click', () => renderRankingPanel(container, groups, group));

    document.getElementById('ranking-enabled').addEventListener('change', async (event) => {
      try {
        await api('/api/features/toggle', {
          method: 'POST',
          body: { groupOpenid: group.groupOpenid, feature: 'ranking', enabled: event.target.checked }
        });
        group.features = { ...(group.features || {}), ranking: event.target.checked };
        toast(event.target.checked ? '本群已启用发言榜单' : '本群已关闭发言榜单');
      } catch (err) {
        event.target.checked = !event.target.checked;
        toast(err.message, true);
      }
    });

    container.querySelectorAll('[data-ranking-period]').forEach((btn) => {
      btn.addEventListener('click', () => {
        featuresState.rankingPeriod = btn.dataset.rankingPeriod;
        renderRankingPanel(container, groups, group);
      });
    });
  } catch (err) {
    container.innerHTML = `<div class="empty">${esc(err.message)}</div>`;
  }
}

/* ---------------- 火影数据（按群账号） ---------------- */

async function renderNarutoPanel(container, groups, group) {
  const enabled = !group.features || group.features.naruto !== false;
  const naruto = group.naruto || {};

  container.innerHTML = `
    <div class="main-head">
      <div>
        <a href="#/features" id="naruto-back" class="hint" style="text-decoration:none">← 返回功能配置</a>
        <h2 style="margin-top:4px">火影数据</h2>
      </div>
      <div class="head-actions">
        <span class="muted">当前群</span>
        ${groupSelectHtml(groups, group.groupOpenid)}
      </div>
    </div>

    <div class="section" style="padding:14px 18px">
      <div class="toolbar" style="margin:0">
        <div class="row-actions">
          <label class="switch">
            <input type="checkbox" id="naruto-enabled" ${enabled ? 'checked' : ''} />
            <span></span>
          </label>
          <span class="muted">在本群启用火影数据</span>
        </div>
        <span class="muted" style="font-size:12.5px">
          站点：${esc('http://49.235.142.253/naruto/org-points')}（固定）
        </span>
      </div>
    </div>

    <div class="section" style="padding:16px 18px">
      <form id="naruto-form">
        <div class="mail-row">
          <span class="io-label">账号</span>
          <div class="field" style="margin:0;flex:0 0 220px">
            <input name="username" value="${esc(naruto.username || '')}" placeholder="站点登录账号" />
          </div>
          <span class="io-label" style="flex:0 0 auto">密码</span>
          <div class="field" style="margin:0;flex:1 1 220px;max-width:280px">
            <input name="password" type="password" placeholder="${
              naruto.passwordSet ? '已保存，留空不修改' : '站点登录密码'
            }" />
          </div>
        </div>
        <div class="mail-row">
          <span class="io-label">组织</span>
          <div class="field" style="margin:0;flex:0 1 280px">
            <select name="organizationId" id="naruto-org">
              ${
                naruto.organizationId
                  ? `<option value="${naruto.organizationId}" selected>${esc(
                      naruto.organizationName || `组织 ${naruto.organizationId}`
                    )}</option>`
                  : '<option value="">请先点「读取组织」</option>'
              }
            </select>
          </div>
          <button class="btn small" type="button" id="naruto-load-orgs">读取组织</button>
        </div>
        <div class="toolbar" style="margin:14px 0 0">
          <div class="row-actions">
            <button class="btn primary" type="submit">保存</button>
            <button class="btn small" type="button" id="naruto-test">测试连接</button>
          </div>
          <span class="muted" style="font-size:12px">
            需要账号是所看组织的成员；站点是 HTTP 明文，建议使用专用小号
          </span>
        </div>
        <p class="desc" style="margin:10px 0 0">
          ${
            naruto.username
              ? `指令会读取「${esc(naruto.organizationName || '未选择组织')}」的最新数据`
              : '未配置账号时，群里的「组织积分 / 分包名单」会回复未配置'
          }
        </p>
      </form>
    </div>`;

  bindGroupSelect(container);
  document.getElementById('naruto-back').addEventListener('click', (event) => {
    event.preventDefault();
    featuresState.view = null;
    renderFeatures(container);
  });

  const form = document.getElementById('naruto-form');
  const readForm = () => {
    const data = new FormData(form);
    const option = document.getElementById('naruto-org').selectedOptions[0];
    return {
      groupOpenid: group.groupOpenid,
      username: String(data.get('username') || '').trim(),
      password: String(data.get('password') || ''),
      organizationId: Number(data.get('organizationId')) || 0,
      organizationName: option ? option.textContent.trim() : ''
    };
  };

  document.getElementById('naruto-enabled').addEventListener('change', async (event) => {
    try {
      await api('/api/features/toggle', {
        method: 'POST',
        body: { groupOpenid: group.groupOpenid, feature: 'naruto', enabled: event.target.checked }
      });
      group.features = { ...(group.features || {}), naruto: event.target.checked };
      toast(event.target.checked ? '本群已启用火影数据' : '本群已关闭火影数据');
    } catch (err) {
      event.target.checked = !event.target.checked;
      toast(err.message, true);
    }
  });

  document.getElementById('naruto-load-orgs').addEventListener('click', async () => {
    const payload = readForm();
    if (!payload.username) return toast('请先填写账号', true);
    const button = document.getElementById('naruto-load-orgs');
    button.disabled = true;
    try {
      const result = await api('/api/naruto/orgs', {
        method: 'POST',
        body: { groupOpenid: payload.groupOpenid, username: payload.username, password: payload.password }
      });
      const list = result.organizations || [];
      if (!list.length) return toast('这个账号还没有加入任何组织', true);
      const select = document.getElementById('naruto-org');
      const currentId = Number(select.value) || payload.organizationId;
      select.innerHTML = list
        .map(
          (item) =>
            `<option value="${item.id}" ${Number(item.id) === currentId ? 'selected' : ''}>${esc(
              item.name
            )}</option>`
        )
        .join('');
      toast(`读取到 ${list.length} 个组织，请选择后保存`);
    } catch (err) {
      toast(err.message, true);
    } finally {
      button.disabled = false;
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const payload = readForm();
    if (!payload.username) return toast('请先填写账号', true);
    if (!payload.organizationId) return toast('请先选择组织', true);
    try {
      await api('/api/naruto/account', { method: 'POST', body: payload });
      toast('火影账号已保存');
      renderFeatures(container);
    } catch (err) {
      toast(err.message, true);
    }
  });

  document.getElementById('naruto-test').addEventListener('click', async () => {
    const payload = readForm();
    const button = document.getElementById('naruto-test');
    button.disabled = true;
    try {
      const result = await api('/api/naruto/test', {
        method: 'POST',
        body: {
          groupOpenid: payload.groupOpenid,
          username: payload.username,
          password: payload.password,
          organizationId: payload.organizationId
        }
      });
      toast(result.message || '连接正常');
    } catch (err) {
      toast(err.message, true);
    } finally {
      button.disabled = false;
    }
  });
}

function isGroupAuthorized(group) {
  return authState(group).active;
}

async function renderFeatures(container) {
  try {
    const [config, allGroups] = await Promise.all([api('/api/config'), api('/api/groups')]);
    if (activeView !== 'features') return;

    const groups = allGroups.filter(isGroupAuthorized);
    if (!groups.length) {
      container.innerHTML = `
        <div class="main-head"><h2>功能配置</h2></div>
        <div class="section"><div class="empty">暂无已授权的群，请先到 <a href="#/groups">群授权</a> 页面为群授权</div></div>`;
      return;
    }

    if (!featuresState.groupOpenid || !groups.some((g) => g.groupOpenid === featuresState.groupOpenid)) {
      featuresState.groupOpenid = groups[0].groupOpenid;
    }
    const current = groups.find((g) => g.groupOpenid === featuresState.groupOpenid) || groups[0];

    if (featuresState.view === 'qa') {
      await renderQaPanel(container, groups, current);
      return;
    }
    if (featuresState.view === 'groupAdmin') {
      await renderGroupAdminPanel(container, groups, current, config);
      return;
    }
    if (featuresState.view === 'cron') {
      await renderCronPanel(container, groups, current);
      return;
    }
    if (featuresState.view === 'ranking') {
      await renderRankingPanel(container, groups, current);
      return;
    }
    if (featuresState.view === 'naruto') {
      await renderNarutoPanel(container, groups, current);
      return;
    }

    const features = current.features || {};
    const cards = [
      { key: 'groupAdmin', name: '群管功能', desc: '踢人、禁言、黑名单、撤回', drill: true },
      { key: 'qa', name: '问答系统', desc: '精准/模糊问答，回复可带 1 张图片', drill: true },
      { key: 'cron', name: '定时任务', desc: '按天/周/月定时发送', drill: true },
      { key: 'ranking', name: '发言榜单', desc: '本月 / 本周 / 今日 Top 10', drill: true },
      { key: 'replyMode', name: '回复模式', desc: '文字：发文字 / 图片：全部渲染成图' },
      { key: 'naruto', name: '火影数据', desc: '组织积分 / 分包名单（图片）', drill: true },
      { key: 'risk', name: '群风控', desc: '广告与刷屏拦截', disabled: true }
    ];
    const modeLabels = { text: '文字', image: '图片' };

    container.innerHTML = `
      <div class="main-head">
        <h2>功能配置</h2>
        <div class="head-actions">
          <span class="muted">当前群</span>
          ${groupSelectHtml(groups, current.groupOpenid)}
        </div>
      </div>
      <div class="grid cards">
        ${cards
          .map((item) => {
            if (item.disabled) {
              return `<div class="card feature-card disabled">
                <div class="fc-top"><span class="fc-name">${esc(item.name)}</span><span class="tag">未开放</span></div>
                <div class="fc-desc">${esc(item.desc)}</div>
              </div>`;
            }

            if (item.key === 'replyMode') {
              const mode = features.replyMode || 'text';
              return `<div class="card feature-card">
                <div class="fc-top">
                  <span class="fc-name">${esc(item.name)}</span>
                  <span class="tag blue">${modeLabels[mode] || '文字'}</span>
                </div>
                <div class="fc-desc">${esc(item.desc)}</div>
                <div class="fc-foot">
                  <select class="group-select" data-reply-mode style="max-width:none">
                    <option value="text" ${mode === 'text' ? 'selected' : ''}>文字模式</option>
                    <option value="image" ${mode === 'image' ? 'selected' : ''}>图片模式</option>
                  </select>
                </div>
              </div>`;
            }

            const on = features[item.key] !== false;
            return `<div class="card feature-card" ${item.drill ? `data-drill="${item.key}"` : ''}>
              <div class="fc-top">
                <span class="fc-name">${esc(item.name)}</span>
                <span class="tag ${on ? 'ok' : ''}">${on ? '已启用' : '已关闭'}</span>
              </div>
              <div class="fc-desc">${esc(item.desc)}</div>
              <div class="fc-foot">
                <label class="switch" data-no-drill>
                  <input type="checkbox" data-feature-toggle="${item.key}" ${on ? 'checked' : ''} />
                  <span></span>
                </label>
                <span class="muted">本群</span>
                ${item.drill ? '<span class="fc-enter">进入配置 →</span>' : ''}
              </div>
            </div>`;
          })
          .join('')}
      </div>`;

    bindGroupSelect(container);

    container.querySelectorAll('[data-drill]').forEach((card) => {
      card.addEventListener('click', (event) => {
        if (event.target.closest('[data-no-drill]')) return;
        featuresState.view = card.dataset.drill;
        renderFeatures(container);
      });
    });

    container.querySelectorAll('[data-reply-mode]').forEach((select) => {
      select.addEventListener('change', async () => {
        try {
          await api('/api/features/reply-mode', {
            method: 'POST',
            body: { groupOpenid: current.groupOpenid, mode: select.value }
          });
          features.replyMode = select.value;
          const tag = select.closest('.feature-card').querySelector('.tag');
          tag.textContent = modeLabels[select.value] || '文字';
          toast('回复模式已保存');
        } catch (err) {
          toast(err.message, true);
        }
      });
    });

    container.querySelectorAll('[data-feature-toggle]').forEach((input) => {
      input.addEventListener('change', async (event) => {
        event.stopPropagation();
        const key = input.dataset.featureToggle;
        const next = input.checked;
        try {
          await api('/api/features/toggle', {
            method: 'POST',
            body: { groupOpenid: current.groupOpenid, feature: key, enabled: next }
          });
          features[key] = next;
          const tag = input.closest('.feature-card').querySelector('.tag');
          tag.textContent = next ? '已启用' : '已关闭';
          tag.className = `tag ${next ? 'ok' : ''}`;
          toast(next ? '本群已启用' : '本群已关闭');
        } catch (err) {
          input.checked = !next;
          toast(err.message, true);
        }
      });
    });
  } catch (err) {
    container.innerHTML = `<div class="empty">${esc(err.message)}</div>`;
  }
}

/* ---------------- 操作日志 ---------------- */

async function renderLogs(container, filters = {}) {
  try {
    const query = new URLSearchParams();
    if (filters.action) query.set('action', filters.action);
    if (filters.result) query.set('result', filters.result);
    if (filters.date) query.set('date', filters.date);
    query.set('page', String(filters.page || 1));

    const data = await api(`/api/logs?${query.toString()}`);
    if (activeView !== 'logs') return;

    const rows = data.items.length
      ? data.items
          .map(
            (item) => `<tr>
              <td class="mono">${esc(fmtTime(item.at))}</td>
              <td>${esc(item.operatorName || item.operator)}</td>
              <td>${esc(LEVEL_LABELS[item.operatorLevel] || item.operatorLevel)}</td>
              <td>${esc(ACTION_LABELS[item.action] || item.action)}</td>
              <td>${esc(item.target)}</td>
              <td>${item.result === 'ok' ? '<span class="tag ok">成功</span>' : `<span class="tag bad">${esc(item.result)}</span>`}</td>
              <td>${esc(item.source === 'group' ? '群指令' : item.source)}</td>
            </tr>`
          )
          .join('')
      : '<tr><td colspan="7" class="empty">没有记录</td></tr>';

    const actionOptions = Object.entries(ACTION_LABELS)
      .map(([key, label]) => `<option value="${key}" ${filters.action === key ? 'selected' : ''}>${label}</option>`)
      .join('');

    container.innerHTML = `
      <div class="main-head"><h2>操作日志</h2><span class="hint">最近 200 条 / 群</span></div>
      <div class="section">
        <form class="log-filter" id="log-filter">
          <label class="log-filter-item">
            <span>动作</span>
            <select name="action"><option value="">全部</option>${actionOptions}</select>
          </label>
          <label class="log-filter-item">
            <span>结果</span>
            <select name="result">
              <option value="">全部</option>
              <option value="ok" ${filters.result === 'ok' ? 'selected' : ''}>成功</option>
              <option value="fail" ${filters.result === 'fail' ? 'selected' : ''}>失败</option>
            </select>
          </label>
          <label class="log-filter-item">
            <span>日期</span>
            <input type="date" name="date" value="${esc(filters.date || '')}" />
          </label>
          <button class="btn primary" type="submit">筛选</button>
        </form>
        <table style="margin-top:14px">
          <thead><tr><th>时间</th><th>操作人</th><th>等级</th><th>动作</th><th>目标</th><th>结果</th><th>来源</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
        <div class="pager">
          <span class="muted">共 ${data.total} 条 · 第 ${data.page}/${data.pageCount} 页</span>
          <button class="btn small" data-page="${data.page - 1}" ${data.page <= 1 ? 'disabled' : ''}>上一页</button>
          <button class="btn small" data-page="${data.page + 1}" ${data.page >= data.pageCount ? 'disabled' : ''}>下一页</button>
        </div>
      </div>`;

    document.getElementById('log-filter').addEventListener('submit', (event) => {
      event.preventDefault();
      const fd = new FormData(event.target);
      renderLogs(container, {
        action: fd.get('action'),
        result: fd.get('result'),
        date: fd.get('date'),
        page: 1
      });
    });

    container.querySelectorAll('[data-page]').forEach((btn) => {
      btn.addEventListener('click', () => {
        renderLogs(container, { ...filters, page: Number(btn.dataset.page) });
      });
    });
  } catch (err) {
    container.innerHTML = `<div class="empty">${esc(err.message)}</div>`;
  }
}

/* ---------------- 设置 ---------------- */

function downloadJson(filename, data) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

function readJsonFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        resolve(JSON.parse(String(reader.result)));
      } catch {
        reject(new Error('文件不是有效的 JSON'));
      }
    };
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.readAsText(file);
  });
}

/* ---------------- 邮箱后缀下拉 ---------------- */

const MAIL_DOMAINS = [
  '163.com',
  '126.com',
  'yeah.net',
  'qq.com',
  'foxmail.com',
  'sina.com',
  '139.com',
  'aliyun.com',
  'gmail.com',
  'outlook.com',
  'icloud.com'
];

/** 已存的后缀不在列表里时补进去，避免改配置把原值弄丢 */
function mailDomainSelect(name, current) {
  const value = String(current || '163.com').toLowerCase();
  const list = MAIL_DOMAINS.includes(value) ? MAIL_DOMAINS : [value, ...MAIL_DOMAINS];
  const options = list
    .map(
      (domain) =>
        `<option value="${esc(domain)}" ${domain === value ? 'selected' : ''}>@${esc(domain)}</option>`
    )
    .join('');
  return `<select name="${name}">${options}</select>`;
}

async function renderSettings(container) {
  try {
    const [config, overview, groups] = await Promise.all([
      api('/api/config'),
      api('/api/overview'),
      api('/api/groups')
    ]);
    if (activeView !== 'settings') return;
    const master = config.master || {};
    const onebot = config.onebot || {};
    const web = config.web || {};
    const mail = config.mail || {};
    const statusClass = `state-${overview.status || 'stopped'}`;
    const closeInfo = overview.lastClose
      ? `最近掉线 ${fmtTime(overview.lastClose.at)} · ${overview.lastCloseText || '原因未知'}${
          overview.reconnectAttempts ? ` · 重连 ${overview.reconnectAttempts} 次` : ''
        }`
      : '暂无掉线记录';
    const groupOptions = groups
      .map((group) => `<option value="${esc(group.groupOpenid)}">${esc(groupLabel(group))}</option>`)
      .join('');
    const noGroups = groups.length ? '' : 'disabled';

    container.innerHTML = `
      <div class="main-head"><h2>设置</h2></div>

      <div class="section compact">
        <div class="toolbar" style="margin:0">
          <div class="row-actions">
            <span class="${statusClass}" style="font-weight:600">
              <span class="dot" style="background:currentColor"></span>${esc(stateText(overview.status))}
            </span>
            <span class="muted">运行 ${overview.startedAt ? esc(fmtUptime(overview.uptimeMs)) : '-'}</span>
          </div>
          <div class="row-actions">
            <button class="btn small" data-bot="start">启动</button>
            <button class="btn small" data-bot="stop">停止</button>
            <button class="btn small" data-bot="restart">重连网关</button>
            <button class="btn small" id="open-data">打开数据目录</button>
            <button class="btn small" id="view-log">查看日志</button>
          </div>
        </div>
        <div class="muted" style="margin-top:8px;font-size:12.5px">
          机器人 QQ ${esc(overview.selfId || '-')} · 群 ${Number(overview.groupsValid) || 0} · 累计命令 ${Number(overview.totalCommands) || 0} · 后台端口 ${overview.webPort || '-'}
        </div>
        <div class="muted" style="margin-top:4px;font-size:12.5px">
          ${esc(closeInfo)}${overview.mailEnabled ? ' · 邮件通知已开启' : ''}
          <button class="btn small" id="conn-log" style="margin-left:8px">掉线日志</button>
        </div>
        <div class="pre" id="conn-box" hidden style="margin-top:10px"></div>
        <div class="pre" id="log-box" hidden style="margin-top:10px"></div>
      </div>

      <div class="section compact">
        <h3>LLBot / OneBot 11 接入</h3>
        <form id="onebot-form">
          <p class="muted" style="font-size:12.5px;margin:0 0 10px">在 LLBot 的 OneBot 11 插件添加「WebSocket反向」适配器，地址填 <code>ws://127.0.0.1:${Number(onebot.port) || 38412}${esc(onebot.path || '/onebot/v11/ws')}</code>；也可以改用正向 WebSocket 连接。</p>
          <div class="form-row" style="margin-bottom:10px">
            <div class="field narrow" style="flex:0 0 190px"><label>连接模式</label><select name="mode">
              <option value="reverse" ${(onebot.mode || 'reverse') === 'reverse' ? 'selected' : ''}>反向 WebSocket（推荐）</option>
              <option value="forward" ${onebot.mode === 'forward' ? 'selected' : ''}>正向 WebSocket</option>
            </select></div>
            <div class="field narrow" style="flex:0 0 150px"><label>反向监听地址</label><input name="host" value="${esc(onebot.host || '127.0.0.1')}" /></div>
            <div class="field narrow" style="flex:0 0 120px"><label>反向端口</label><input name="port" type="number" min="1024" max="65535" value="${Number(onebot.port) || 38412}" /></div>
            <div class="field"><label>反向路径</label><input name="path" value="${esc(onebot.path || '/onebot/v11/ws')}" /></div>
          </div>
          <div class="form-row" style="margin-bottom:10px">
            <div class="field"><label>正向 WS 地址（正向模式使用）</label><input name="url" value="${esc(onebot.url || 'ws://127.0.0.1:3001')}" placeholder="ws://127.0.0.1:3001" /></div>
            <div class="field narrow" style="flex:0 0 230px"><label>OneBot Token（可留空）</label><input name="token" value="${esc(onebot.token || '')}" autocomplete="off" /></div>
            <button class="btn primary" type="submit" style="flex:0 0 auto">保存并重连</button>
          </div>
        </form>
      </div>

      <div class="settings-grid">
        <div class="section compact">
          <h3>主人</h3>
          <div class="toolbar" style="margin:0">
            <div class="row-actions" style="font-size:13px">
              <span class="dot" style="background:${master.openid ? 'var(--ok)' : '#cbd5e1'}"></span>
              <span>${master.openid ? `已绑定（…${esc(master.openid.slice(-8))}）` : '未绑定'}</span>
            </div>
            <div class="row-actions">
              <button class="btn small" id="gen-code">生成绑定码</button>
              <button class="btn small danger" id="unbind-master">解除绑定</button>
            </div>
          </div>
          <div class="pre" id="code-box" hidden style="margin-top:10px"></div>
        </div>
      </div>

      <div class="section compact">
        <h3>后台</h3>
        <form id="web-form">
          <div class="form-row" style="margin-bottom:10px">
            <div class="field narrow" style="flex:0 0 120px"><label>端口</label><input name="port" type="number" min="1024" max="65535" value="${Number(web.port) || 38411}" /></div>
            <div class="field narrow" style="flex:0 0 150px"><label>绑定地址</label><input name="host" value="${esc(web.host || '0.0.0.0')}" /></div>
            <div class="field"><label>新登录密码（留空不修改）</label><input name="password" type="password" placeholder="至少 8 位" /></div>
            <button class="btn primary" type="submit" style="flex:0 0 auto">保存</button>
          </div>
          <details class="advanced">
            <summary>IP 白名单（可选，留空不限制）</summary>
            <textarea name="ipWhitelist" rows="2" placeholder="每行一个 IP">${esc(
              (web.ipWhitelist || []).join('\n')
            )}</textarea>
          </details>
        </form>
      </div>

      <div class="section compact">
        <h3>掉线通知（邮件）</h3>
        <form id="mail-form">
          <div class="row-actions" style="margin-bottom:12px">
            <label class="switch"><input type="checkbox" name="enabled" ${
              mail.enabled ? 'checked' : ''
            } /><span></span></label>
            <span class="muted" style="font-size:13px">仅在掉线后连续重连失败时发一封邮件；正常恢复只记日志</span>
          </div>
          <div class="mail-row">
            <span class="io-label">发件邮箱</span>
            <div class="field" style="margin:0;flex:0 0 150px"><input name="user" value="${esc(
              mail.user || ''
            )}" placeholder="只填 @ 之前" /></div>
            <div class="field" style="margin:0;flex:0 0 132px">${mailDomainSelect('domain', mail.domain)}</div>
            <span class="io-label" style="flex:0 0 auto">授权码</span>
            <div class="field" style="margin:0;flex:1 1 180px;max-width:260px"><input name="authCode" type="password" placeholder="${
              mail.authCodeSet ? '已保存，留空不修改' : 'POP3/SMTP 授权码'
            }" /></div>
          </div>
          <div class="mail-row">
            <span class="io-label">收件邮箱</span>
            <div class="field" style="margin:0;flex:0 0 150px"><input name="to" value="${esc(
              mail.to || ''
            )}" placeholder="只填 @ 之前" /></div>
            <div class="field" style="margin:0;flex:0 0 132px">${mailDomainSelect(
              'toDomain',
              mail.toDomain
            )}</div>
          </div>
          <div class="mail-row">
            <span class="io-label">告警阈值</span>
            <span class="muted" style="font-size:12.5px">连续失败</span>
            <div class="field" style="margin:0;flex:0 0 68px"><input name="failAfter" type="number" min="1" max="20" value="${
              mail.failAfter || 3
            }" /></div>
            <span class="muted" style="font-size:12.5px">次后发送失败告警</span>
          </div>
          <div class="toolbar" style="margin:12px 0 0">
            <div class="row-actions">
              <button class="btn primary" type="submit">保存</button>
              <button class="btn small" type="button" id="mail-test">发送测试邮件</button>
            </div>
            <span class="muted" style="font-size:12px">授权码在网易邮箱「设置 → POP3/SMTP/IMAP」开启服务后获取</span>
          </div>
        </form>
      </div>

      <div class="section compact">
        <h3>配置导入导出</h3>
        <div class="io-row">
          <span class="io-label">机器人配置</span>
          <div class="row-actions">
            <button class="btn small" id="export-global">导出</button>
            <button class="btn small" id="import-global">导入</button>
          </div>
        </div>
        <div class="io-row">
          <span class="io-label">群配置导出</span>
          <div class="row-actions">
            <select class="group-select" id="export-group-select" ${noGroups}>${groupOptions}</select>
            <button class="btn small" id="export-group" ${noGroups}>导出</button>
          </div>
        </div>
        <div class="io-row">
          <span class="io-label">群配置导入</span>
          <div class="row-actions">
            <select class="group-select" id="import-target" ${noGroups}>${groupOptions}</select>
            <button class="btn small" id="import-group" ${noGroups}>选择文件</button>
          </div>
        </div>
        <p class="desc" style="margin:12px 0 0">不含 OneBot Token 与登录密码；导出会附带问答与定时任务的本地图片；导入群配置会覆盖目标群的问答与定时任务。</p>
        <input type="file" id="import-global-file" hidden accept=".json,application/json" />
        <input type="file" id="import-group-file" hidden accept=".json,application/json" />
      </div>`;

    document.getElementById('onebot-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const data = new FormData(event.target);
      try {
        await api('/api/config', {
          method: 'POST',
          body: {
            onebot: {
              mode: data.get('mode'),
              host: data.get('host'),
              port: Number(data.get('port')),
              path: data.get('path'),
              url: data.get('url'),
              token: data.get('token')
            }
          }
        });
        toast('已保存，正在重连 LLBot');
        renderSettings(container);
      } catch (err) {
        toast(err.message, true);
      }
    });

    document.getElementById('web-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const data = new FormData(event.target);
      const body = {
        web: {
          port: Number(data.get('port')),
          host: data.get('host'),
          ipWhitelist: String(data.get('ipWhitelist') || '')
            .split('\n')
            .map((v) => v.trim())
            .filter(Boolean)
        }
      };
      const password = String(data.get('password') || '');
      if (password) body.web.password = password;
      try {
        const result = await api('/api/config', { method: 'POST', body });
        toast(result.restartWeb ? '已保存，后台正在重启' : '已保存');
      } catch (err) {
        toast(err.message, true);
      }
    });

    const mailForm = document.getElementById('mail-form');
    const saveMail = async () => {
      const data = new FormData(mailForm);
      const body = {
        mail: {
          enabled: data.get('enabled') === 'on',
          user: String(data.get('user') || ''),
          domain: String(data.get('domain') || '163.com'),
          to: String(data.get('to') || ''),
          toDomain: String(data.get('toDomain') || '163.com'),

          failAfter: Number(data.get('failAfter')) || 3
        }
      };
      const authCode = String(data.get('authCode') || '');
      if (authCode) body.mail.authCode = authCode;
      await api('/api/config', { method: 'POST', body });
    };

    mailForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      try {
        await saveMail();
        toast('邮件通知已保存');
        renderSettings(container);
      } catch (err) {
        toast(err.message, true);
      }
    });

    mailForm.querySelector('[name="enabled"]').addEventListener('change', async () => {
      try {
        await saveMail();
        toast('邮件通知设置已更新');
        renderSettings(container);
      } catch (err) {
        toast(err.message, true);
      }
    });

    document.getElementById('mail-test').addEventListener('click', async () => {
      const button = document.getElementById('mail-test');
      button.disabled = true;
      try {
        const result = await api('/api/mail/test', { method: 'POST' });
        toast(result.message || '测试邮件已发送，请查收');
      } catch (err) {
        toast(err.message, true);
      } finally {
        button.disabled = false;
      }
    });

    document.getElementById('gen-code').addEventListener('click', async () => {
      try {
        const result = await api('/api/master/bindcode', { method: 'POST' });
        const box = document.getElementById('code-box');
        box.hidden = false;
        box.textContent = `绑定码：${result.code}\n有效期至：${fmtTime(result.expireAt)}`;
      } catch (err) {
        toast(err.message, true);
      }
    });

    document.getElementById('unbind-master').addEventListener('click', async () => {
      if (!confirm('确定解除当前主人绑定？')) return;
      try {
        await api('/api/master/unbind', { method: 'POST' });
        toast('已解除主人绑定');
        renderSettings(container);
      } catch (err) {
        toast(err.message, true);
      }
    });

    container.querySelectorAll('[data-bot]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await api(`/api/bot/${btn.dataset.bot}`, { method: 'POST' });
          toast('操作完成');
        } catch (err) {
          toast(err.message, true);
        }
      });
    });

    document.getElementById('open-data').addEventListener('click', async () => {
      try {
        await api('/api/app/open-data-dir', { method: 'POST' });
      } catch (err) {
        toast(err.message, true);
      }
    });

    document.getElementById('export-global').addEventListener('click', async () => {
      try {
        const data = await api('/api/export/global');
        downloadJson(`qqbot-global-${new Date().toISOString().slice(0, 10)}.json`, data);
        toast('机器人配置已导出');
      } catch (err) {
        toast(err.message, true);
      }
    });

    document.getElementById('import-global').addEventListener('click', () => {
      document.getElementById('import-global-file').click();
    });

    document.getElementById('import-global-file').addEventListener('change', async (event) => {
      const file = event.target.files && event.target.files[0];
      event.target.value = '';
      if (!file) return;
      try {
        const payload = await readJsonFile(file);
        if (!confirm('导入机器人配置会覆盖当前全局设置（不含 OneBot Token 和登录密码），继续？')) return;
        await api('/api/import/global', { method: 'POST', body: { payload } });
        toast('机器人配置已导入');
        renderSettings(container);
      } catch (err) {
        toast(err.message, true);
      }
    });

    const exportGroupBtn = document.getElementById('export-group');
    if (exportGroupBtn) {
      exportGroupBtn.addEventListener('click', async () => {
        const target = document.getElementById('export-group-select').value;
        if (!target) return toast('请选择要导出的群', true);
        try {
          const data = await api(`/api/export/group?group=${encodeURIComponent(target)}`);
          const group = groups.find((item) => item.groupOpenid === target);
          const alias = (group && group.groupName) || (data.source && data.source.alias) || target.slice(0, 8);
          const safe = String(alias).replace(/[\\/:*?"<>|\s]+/g, '_');
          downloadJson(`qqbot-group-${safe}.json`, data);
          toast('群配置已导出');
        } catch (err) {
          toast(err.message, true);
        }
      });
    }

    const importGroupBtn = document.getElementById('import-group');
    if (importGroupBtn) {
      importGroupBtn.addEventListener('click', () => {
        if (!document.getElementById('import-target').value) return toast('请选择目标群', true);
        document.getElementById('import-group-file').click();
      });
    }

    document.getElementById('import-group-file').addEventListener('change', async (event) => {
      const file = event.target.files && event.target.files[0];
      event.target.value = '';
      if (!file) return;
      const target = document.getElementById('import-target').value;
      const group = groups.find((item) => item.groupOpenid === target);
      const label = group ? groupLabel(group) : target;
      try {
        const payload = await readJsonFile(file);
        if (!confirm(`导入到「${label}」会覆盖该群现有的问答和定时任务，继续？`)) return;
        const result = await api('/api/import/group', {
          method: 'POST',
          body: { targetGroup: target, payload }
        });
        const skipped = (result.qa.skipped || 0) + (result.schedules.skipped || 0);
        toast(
          `已导入：问答 ${result.qa.imported} 条、任务 ${result.schedules.imported} 个、图片 ${result.images || 0} 张${
            skipped ? `（跳过 ${skipped} 项）` : ''
          }`
        );
        renderSettings(container);
      } catch (err) {
        toast(err.message, true);
      }
    });

    document.getElementById('view-log').addEventListener('click', async () => {
      try {
        const result = await api('/api/logs/tail?lines=100');
        const box = document.getElementById('log-box');
        box.hidden = false;
        box.textContent = result.lines.join('\n') || '暂无日志';
      } catch (err) {
        toast(err.message, true);
      }
    });

    document.getElementById('conn-log').addEventListener('click', async () => {
      try {
        const result = await api('/api/logs/connection?lines=100');
        const box = document.getElementById('conn-box');
        box.hidden = false;
        box.textContent = result.lines.join('\n') || '暂无掉线记录';
      } catch (err) {
        toast(err.message, true);
      }
    });
  } catch (err) {
    container.innerHTML = `<div class="empty">${esc(err.message)}</div>`;
  }
}

/* ---------------- 问答系统（按群配置） ---------------- */

function qaImageSrc(image) {
  if (!image) return '';
  if (image.type === 'url') return image.url;
  const name = String(image.path || '').split('/').pop();
  return name ? `/assets/qa/${encodeURIComponent(name)}` : '';
}

function qaSnippet(text) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  if (!value) return '<span class="muted">（仅图片）</span>';
  return esc(value.length > 48 ? `${value.slice(0, 48)}…` : value);
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(value < 10 * 1024 ? 1 : 0)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function readFileDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

function loadImageFromSrc(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片解析失败，请换一张图片'));
    img.src = src;
  });
}

async function fileToImageDataUrl(file, mime) {
  const raw = await readFileDataUrl(file);
  return raw.replace(/^data:[^;,]*/, `data:${mime}`);
}

async function prepareImageUpload(file) {
  const mime =
    String(file.type || '').toLowerCase() ||
    ({
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      gif: 'image/gif',
      webp: 'image/webp',
      bmp: 'image/bmp'
    }[/\.([a-z0-9]+)$/i.exec(file.name || '')?.[1]?.toLowerCase()] || '');
  const allowed = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp'];
  if (!allowed.includes(mime)) throw new Error('只支持 png/jpg/gif/webp/bmp 图片');
  const limit = 5 * 1024 * 1024;

  if (mime === 'image/gif') {
    if (file.size > limit) throw new Error('GIF 图片不能超过 5MB');
    const data = await fileToImageDataUrl(file, 'image/gif');
    return { data, mime: 'image/gif', originalSize: file.size };
  }
  if (file.size > 20 * 1024 * 1024) throw new Error('图片不能超过 20MB');

  const dataUrl = await fileToImageDataUrl(file, mime);
  let img;
  try {
    img = await loadImageFromSrc(dataUrl);
  } catch (err) {
    if (file.size <= limit) {
      return { data: dataUrl, mime, originalSize: file.size };
    }
    throw err;
  }
  const width = img.naturalWidth || img.width;
  const height = img.naturalHeight || img.height;
  if (!width || !height) throw new Error('无法识别这张图片');

  const maxEdge = 2560;
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  // 尺寸和大小都合规时原图直传，不重新编码，避免文字截图变糊
  if (scale === 1 && file.size <= limit - 16 * 1024) {
    return { data: dataUrl, mime, originalSize: file.size };
  }

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('当前环境无法处理图片');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  let data = '';
  let outMime = 'image/webp';
  // PNG（文字截图）优先用无损 PNG，即使需要缩小也保持清晰
  if (mime === 'image/png') {
    const pngData = canvas.toDataURL('image/png');
    if ((pngData.length * 3) / 4 <= limit) {
      data = pngData;
      outMime = 'image/png';
    }
  }
  if (!data) {
    for (const quality of [0.98, 0.96, 0.93, 0.9, 0.85]) {
      const webpData = canvas.toDataURL('image/webp', quality);
      if (webpData.startsWith('data:image/webp')) {
        data = webpData;
        outMime = 'image/webp';
        if ((data.length * 3) / 4 <= limit) break;
      } else {
        data = canvas.toDataURL('image/jpeg', quality);
        outMime = 'image/jpeg';
        if ((data.length * 3) / 4 <= limit) break;
      }
    }
  }
  if ((data.length * 3) / 4 > limit) throw new Error('处理后图片仍超过 5MB，请换一张图片');
  return { data, mime: outMime, originalSize: file.size };
}

function switchFieldHtml(name, checked, text) {
  return `<label class="switch-field">
    <span class="switch"><input type="checkbox" name="${esc(name)}" ${checked ? 'checked' : ''} /><span></span></span>
    <span>${esc(text)}</span>
  </label>`;
}

function imagePickerHtml(prefix, image) {
  const mode = image && image.type === 'url' ? 'url' : 'upload';
  const fileSrc = image && image.type !== 'url' ? qaImageSrc(image) : '';
  const urlValue = image && image.type === 'url' ? image.url : '';
  const fileName = image && image.type !== 'url' ? image.name || String(image.path || '').split('/').pop() || '' : '';
  return `<div class="image-picker" data-image-picker="${prefix}">
    <div class="image-tabs" role="tablist">
      <button type="button" class="image-tab ${mode === 'upload' ? 'active' : ''}" data-image-tab="upload">本地上传</button>
      <button type="button" class="image-tab ${mode === 'url' ? 'active' : ''}" data-image-tab="url">图片链接</button>
    </div>
    <div class="image-panel" data-image-panel="upload" ${mode === 'upload' ? '' : 'hidden'}>
      <input type="file" id="${prefix}-file-input" accept="image/png,image/jpeg,image/gif,image/webp,image/bmp" hidden />
      <div class="image-drop ${fileSrc ? 'has-image' : ''}" id="${prefix}-drop" tabindex="0" role="button" aria-label="选择图片">
        <div class="image-drop-empty" id="${prefix}-empty" ${fileSrc ? 'hidden' : ''}>
          <span class="image-drop-icon">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"></rect><circle cx="9" cy="10" r="1.6"></circle><path d="m21 16-5-5-8 8"></path></svg>
          </span>
          <span class="image-drop-text">
            <b>点击或拖拽上传图片</b>
            <span>不上传则不配图 · 默认保留原图画质，仅超大图自动缩小</span>
          </span>
        </div>
        <div class="image-preview" id="${prefix}-preview" ${fileSrc ? '' : 'hidden'}>
          <img id="${prefix}-preview-img" ${fileSrc ? `src="${esc(fileSrc)}"` : ''} alt="图片预览" />
          <div class="image-preview-info">
            <span class="image-preview-name" id="${prefix}-preview-name">${esc(fileName)}</span>
            <span class="image-preview-sub" id="${prefix}-preview-sub">${fileSrc ? '已选择图片' : ''}</span>
            <div class="image-preview-actions">
              <button type="button" class="btn small" data-image-replace>更换</button>
              <button type="button" class="btn small danger" data-image-remove>移除</button>
            </div>
          </div>
        </div>
        <div class="image-uploading" id="${prefix}-uploading" hidden>正在压缩并上传…</div>
      </div>
    </div>
    <div class="image-panel" data-image-panel="url" ${mode === 'url' ? '' : 'hidden'}>
      <input type="url" name="imageUrl" placeholder="https://example.com/image.png" value="${esc(urlValue)}" />
      <div class="image-url-preview" id="${prefix}-url-preview" ${urlValue ? '' : 'hidden'}>
        <img id="${prefix}-url-img" ${urlValue ? `src="${esc(urlValue)}"` : ''} alt="图片预览" />
        <span>图片链接预览</span>
      </div>
      <div class="image-panel-hint">留空表示不配图；支持 http:// 或 https:// 链接</div>
    </div>
  </div>`;
}

function bindImagePicker(prefix, initialImage) {
  let mode = initialImage && initialImage.type === 'url' ? 'url' : 'upload';
  let fileState = initialImage && initialImage.type !== 'url' ? initialImage : null;
  let busy = false;
  const root = document.querySelector(`[data-image-picker="${prefix}"]`);
  if (!root) return { getImage: () => null };

  const tabs = Array.from(root.querySelectorAll('[data-image-tab]'));
  const panels = Array.from(root.querySelectorAll('[data-image-panel]'));
  const input = document.getElementById(`${prefix}-file-input`);
  const drop = document.getElementById(`${prefix}-drop`);
  const empty = document.getElementById(`${prefix}-empty`);
  const preview = document.getElementById(`${prefix}-preview`);
  const previewImg = document.getElementById(`${prefix}-preview-img`);
  const previewName = document.getElementById(`${prefix}-preview-name`);
  const previewSub = document.getElementById(`${prefix}-preview-sub`);
  const uploading = document.getElementById(`${prefix}-uploading`);
  const urlInput = root.querySelector('input[name="imageUrl"]');
  const urlPreview = document.getElementById(`${prefix}-url-preview`);
  const urlImg = document.getElementById(`${prefix}-url-img`);

  const updateUrlPreview = () => {
    const value = urlInput.value.trim();
    const valid = /^https?:\/\//i.test(value);
    urlPreview.hidden = !valid;
    if (valid) urlImg.src = value;
    else urlImg.removeAttribute('src');
  };

  const setTab = (next) => {
    mode = next === 'url' ? 'url' : 'upload';
    tabs.forEach((tab) => tab.classList.toggle('active', tab.dataset.imageTab === mode));
    panels.forEach((panel) => {
      panel.hidden = panel.dataset.imagePanel !== mode;
    });
    if (mode === 'url') updateUrlPreview();
  };
  tabs.forEach((tab) => tab.addEventListener('click', () => setTab(tab.dataset.imageTab)));

  const updateFilePreview = () => {
    const hasFile = !!(fileState && fileState.path);
    drop.classList.toggle('has-image', hasFile);
    empty.hidden = hasFile;
    preview.hidden = !hasFile;
    if (hasFile) {
      previewImg.src = qaImageSrc(fileState);
      previewImg.alt = fileState.name || '图片预览';
      previewName.textContent = fileState.name || String(fileState.path).split('/').pop() || '图片';
      previewSub.textContent = fileState.size
        ? `${formatBytes(fileState.size)} · 点击「更换」可重新选择`
        : '已选择图片 · 点击「更换」可重新选择';
    } else {
      previewImg.removeAttribute('src');
      previewName.textContent = '';
      previewSub.textContent = '';
    }
  };

  const setBusy = (next) => {
    busy = !!next;
    uploading.hidden = !busy;
    input.disabled = busy;
    root.classList.toggle('is-busy', busy);
  };

  const uploadFile = async (file) => {
    if (!file || busy) return;
    setBusy(true);
    try {
      const prepared = await prepareImageUpload(file);
      const result = await api('/api/qa/upload', {
        method: 'POST',
        body: { name: file.name || 'image', mime: prepared.mime, data: prepared.data }
      });
      fileState = { type: 'file', ...result };
      updateFilePreview();
      const savedText =
        prepared.originalSize && result.size && result.size < prepared.originalSize
          ? `（${formatBytes(prepared.originalSize)} → ${formatBytes(result.size)}）`
          : '';
      toast(`图片已上传${savedText}`);
    } catch (err) {
      toast(err.message, true);
    } finally {
      input.value = '';
      setBusy(false);
    }
  };

  input.addEventListener('change', () => {
    const file = input.files && input.files[0];
    if (file) uploadFile(file);
  });
  drop.addEventListener('click', (event) => {
    if (busy) return;
    if (event.target.closest('[data-image-remove]')) {
      event.stopPropagation();
      fileState = null;
      updateFilePreview();
      return;
    }
    if (event.target.closest('[data-image-replace]')) {
      event.stopPropagation();
      input.click();
      return;
    }
    input.click();
  });
  drop.addEventListener('keydown', (event) => {
    if (event.target !== drop) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!busy) input.click();
    }
  });
  ['dragenter', 'dragover'].forEach((name) => {
    drop.addEventListener(name, (event) => {
      event.preventDefault();
      if (!busy) drop.classList.add('dragging');
    });
  });
  ['dragleave', 'dragend'].forEach((name) => {
    drop.addEventListener(name, () => drop.classList.remove('dragging'));
  });
  drop.addEventListener('drop', (event) => {
    event.preventDefault();
    drop.classList.remove('dragging');
    const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
    if (file) uploadFile(file);
  });

  urlInput.addEventListener('input', updateUrlPreview);
  urlImg.addEventListener('error', () => {
    urlPreview.hidden = true;
  });
  urlImg.addEventListener('load', () => {
    if (/^https?:\/\//i.test(urlInput.value.trim())) urlPreview.hidden = false;
  });

  updateFilePreview();
  updateUrlPreview();
  setTab(mode);

  return {
    getImage() {
      if (busy) throw new Error('图片正在上传，请稍候');
      if (mode === 'url') {
        const url = urlInput.value.trim();
        if (!url) return null;
        if (!/^https?:\/\//i.test(url)) throw new Error('图片链接必须以 http:// 或 https:// 开头');
        return { type: 'url', url };
      }
      if (!fileState || !fileState.path) return null;
      return { type: 'file', path: fileState.path, mime: fileState.mime, name: fileState.name };
    }
  };
}

function closeModal(id) {
  const el = document.getElementById(id);
  if (!el) return;
  if (el._escHandler) document.removeEventListener('keydown', el._escHandler);
  el.remove();
}

function openQaModal(entry, groupOpenid, onSaved) {
  closeModal('qa-modal');

  const imageState = entry && entry.image ? entry.image : null;

  document.body.insertAdjacentHTML(
    'beforeend',
    `<div class="modal-backdrop" id="qa-modal">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-head">
          <h3>${entry && entry.id ? '编辑问答' : '新增问答'}</h3>
          <button class="close" type="button" data-close>×</button>
        </div>
        <form id="qa-modal-form">
          <div class="modal-body">
            <div class="form-grid">
              <div class="field">
                <label>匹配方式</label>
                <select name="matchType">
                  <option value="exact" ${entry && entry.matchType === 'fuzzy' ? '' : 'selected'}>精准匹配</option>
                  <option value="fuzzy" ${entry && entry.matchType === 'fuzzy' ? 'selected' : ''}>模糊匹配</option>
                </select>
              </div>
              <div class="field">
                <label>状态</label>
                ${switchFieldHtml('enabled', !entry || entry.enabled !== false, '启用')}
              </div>

              <div class="field span-2">
                <label>指令 / 问题</label>
                <input name="question" maxlength="100" required placeholder="例如：怎么签到" value="${esc(
                  entry ? entry.question : ''
                )}" />
              </div>

              <div class="field span-2">
                <label>回复内容</label>
                <textarea name="replyText" rows="3" maxlength="1500" placeholder="机器人要回复的文字（可只发图片）">${esc(
                  entry ? entry.replyText || '' : ''
                )}</textarea>
              </div>

              <div class="field span-2">
                <label>照片（可选）</label>
                ${imagePickerHtml('qm', imageState)}
              </div>
            </div>
          </div>
          <div class="modal-foot">
            <button class="btn" type="button" data-close>取消</button>
            <button class="btn primary" type="submit">保存</button>
          </div>
        </form>
      </div>
    </div>`
  );

  const backdrop = document.getElementById('qa-modal');
  const form = document.getElementById('qa-modal-form');
  const picker = bindImagePicker('qm', imageState);

  const close = () => closeModal('qa-modal');
  backdrop.querySelectorAll('[data-close]').forEach((el) => el.addEventListener('click', close));
  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) close();
  });
  const escHandler = (event) => {
    if (event.key === 'Escape') close();
  };
  document.addEventListener('keydown', escHandler);
  backdrop._escHandler = escHandler;

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const fd = new FormData(form);
    const question = String(fd.get('question') || '').trim();
    const replyText = String(fd.get('replyText') || '').trim();

    let image;
    try {
      image = picker.getImage();
    } catch (err) {
      toast(err.message, true);
      return;
    }

    if (!replyText && !image) {
      toast('回复内容和图片至少填写一项', true);
      return;
    }

    try {
      await api('/api/qa/entry', {
        method: 'POST',
        body: {
          id: entry && entry.id,
          groupOpenid,
          question,
          matchType: fd.get('matchType'),
          replyText,
          image,
          enabled: form.querySelector('input[name="enabled"]').checked
        }
      });
      close();
      toast('已保存');
      if (onSaved) onSaved();
    } catch (err) {
      toast(err.message, true);
    }
  });
}

function openCopyModal(groups, currentGroupOpenid, onCopied) {
  const others = groups.filter((g) => g.groupOpenid !== currentGroupOpenid && !g.removed);
  if (!others.length) {
    toast('没有其他群可以复制', true);
    return;
  }
  closeModal('qa-copy-modal');
  document.body.insertAdjacentHTML(
    'beforeend',
    `<div class="modal-backdrop" id="qa-copy-modal">
      <div class="modal" role="dialog" aria-modal="true" style="width:760px">
        <div class="modal-head">
          <h3>从其他群复制问答</h3>
          <button class="close" type="button" data-close>×</button>
        </div>
        <form id="qa-copy-form">
          <div class="modal-body">
            <div class="field">
              <label>来源群</label>
              <select name="fromGroup">
                ${others.map((g) => `<option value="${esc(g.groupOpenid)}">${esc(groupLabel(g))}</option>`).join('')}
              </select>
            </div>
            <div class="copy-list-head">
              <label class="check"><input type="checkbox" id="qa-copy-all" /> 全选</label>
              <span class="muted" id="qa-copy-count"></span>
            </div>
            <div id="qa-copy-list" class="copy-list"><p class="muted" style="padding:16px">正在读取问答…</p></div>
            <p class="desc" style="margin:10px 0 0">问题、匹配方式和内容完全一致会跳过；有任何不同会用来源群问答整体覆盖当前群的同一条问答。</p>
          </div>
          <div class="modal-foot">
            <button class="btn" type="button" data-close>取消</button>
            <button class="btn primary" type="submit" id="qa-copy-submit" disabled>复制所选</button>
          </div>
        </form>
      </div>
    </div>`
  );

  const backdrop = document.getElementById('qa-copy-modal');
  const form = document.getElementById('qa-copy-form');
  const select = form.elements.fromGroup;
  const listEl = document.getElementById('qa-copy-list');
  const allEl = document.getElementById('qa-copy-all');
  const countEl = document.getElementById('qa-copy-count');
  const submit = document.getElementById('qa-copy-submit');

  const updateCount = () => {
    const boxes = [...listEl.querySelectorAll('input[name="entryId"]')];
    const checked = boxes.filter((box) => box.checked).length;
    allEl.checked = boxes.length > 0 && checked === boxes.length;
    allEl.indeterminate = checked > 0 && checked < boxes.length;
    allEl.disabled = !boxes.length;
    submit.disabled = checked === 0;
    countEl.textContent = boxes.length ? `共 ${boxes.length} 条问答，已选 ${checked} 条` : '';
  };

  const load = async () => {
    allEl.checked = false;
    allEl.indeterminate = false;
    allEl.disabled = true;
    submit.disabled = true;
    countEl.textContent = '';
    listEl.innerHTML = '<p class="muted" style="padding:16px">正在读取问答…</p>';
    try {
      const data = await api(`/api/qa?group=${encodeURIComponent(select.value)}`);
      if (!document.getElementById('qa-copy-modal')) return;
      const entries = data.entries || [];
      if (!entries.length) {
        listEl.innerHTML = '<p class="empty" style="padding:18px 0">这个群还没有问答</p>';
        updateCount();
        return;
      }
      listEl.innerHTML = entries
        .map((entry) => {
          const img = qaImageSrc(entry.image);
          const reply = String(entry.replyText || '').replace(/\s+/g, ' ').trim();
          const replyText = reply ? esc(reply.length > 80 ? `${reply.slice(0, 80)}…` : reply) : '（仅图片）';
          return `<label class="copy-item">
            <input type="checkbox" name="entryId" value="${esc(entry.id)}" />
            <span class="copy-main">
              <span class="copy-title"><b>${esc(entry.question)}</b>
                <span class="tag ${entry.matchType === 'exact' ? 'blue' : ''}">${
                  entry.matchType === 'exact' ? '精准' : '模糊'
                }</span>
                <span class="tag ${entry.enabled !== false ? 'ok' : ''}">${entry.enabled !== false ? '启用' : '停用'}</span>
              </span>
              <span class="copy-content" title="${esc(reply)}">${replyText}</span>
            </span>
            ${img ? `<img class="thumb" src="${esc(img)}" alt="图片" />` : ''}
          </label>`;
        })
        .join('');
      updateCount();
    } catch (err) {
      if (document.getElementById('qa-copy-modal')) {
        listEl.innerHTML = `<p class="empty" style="padding:18px 0">${esc(err.message)}</p>`;
      }
    }
  };

  select.addEventListener('change', () => void load());
  allEl.addEventListener('change', () => {
    listEl.querySelectorAll('input[name="entryId"]').forEach((box) => {
      box.checked = allEl.checked;
    });
    updateCount();
  });
  listEl.addEventListener('change', (event) => {
    if (event.target.name === 'entryId') updateCount();
  });

  const close = () => closeModal('qa-copy-modal');
  backdrop.querySelectorAll('[data-close]').forEach((el) => el.addEventListener('click', close));
  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) close();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const entryIds = [...listEl.querySelectorAll('input[name="entryId"]:checked')].map((box) => box.value);
    if (!entryIds.length) {
      toast('请至少选择一条问答', true);
      return;
    }
    submit.disabled = true;
    try {
      const result = await api('/api/qa/copy', {
        method: 'POST',
        body: { fromGroup: select.value, toGroup: currentGroupOpenid, entryIds }
      });
      close();
      const parts = [`新增 ${result.copied} 条`];
      if (result.overwritten) parts.push(`覆盖 ${result.overwritten} 条`);
      if (result.skipped) parts.push(`跳过 ${result.skipped} 条相同问答`);
      if (result.invalid) parts.push(`跳过 ${result.invalid} 条无法复制的问答`);
      toast(`复制完成：${parts.join('，')}`);
      if (onCopied) onCopied();
    } catch (err) {
      submit.disabled = false;
      toast(err.message, true);
    }
  });
  void load();
}

async function renderQaPanel(container, groups, group) {
  try {
    const data = await api(`/api/qa?group=${encodeURIComponent(group.groupOpenid)}`);
    if (activeView !== 'features' || featuresState.view !== 'qa') return;

    const settings = data.settings || {};
    const keyword = qaFilter.q.trim().toLowerCase();
    const filtered = (data.entries || []).filter((entry) => {
      if (qaFilter.type && entry.matchType !== qaFilter.type) return false;
      if (!keyword) return true;
      return (
        String(entry.question || '').toLowerCase().includes(keyword) ||
        String(entry.replyText || '').toLowerCase().includes(keyword)
      );
    });

    const pageSize = 20;
    const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
    const page = Math.min(Math.max(1, qaFilter.page), pageCount);
    qaFilter.page = page;
    const items = filtered.slice((page - 1) * pageSize, page * pageSize);

    const rows = items.length
      ? items
          .map((entry) => {
            const img = qaImageSrc(entry.image);
            return `<tr>
              <td style="min-width:150px"><b>${esc(entry.question)}</b>${
                entry.lastError
                  ? `<div class="muted" style="color:var(--bad);font-size:12px">${esc(entry.lastError)}</div>`
                  : ''
              }</td>
              <td><span class="tag ${entry.matchType === 'exact' ? 'blue' : ''}">${
                entry.matchType === 'exact' ? '精准' : '模糊'
              }</span></td>
              <td style="min-width:200px">${qaSnippet(entry.replyText)}</td>
              <td>${img ? `<img class="thumb" src="${esc(img)}" alt="图片" />` : '<span class="muted">-</span>'}</td>
              <td>${Number(entry.hits) || 0}</td>
              <td>
                <label class="switch">
                  <input type="checkbox" data-qa-toggle="${esc(entry.id)}" ${entry.enabled !== false ? 'checked' : ''} />
                  <span></span>
                </label>
              </td>
              <td>
                <div class="row-actions">
                  <button class="btn small" data-qa-edit="${esc(entry.id)}">编辑</button>
                  <button class="btn small danger" data-qa-delete="${esc(entry.id)}">删除</button>
                </div>
              </td>
            </tr>`;
          })
          .join('')
      : '<tr><td colspan="7" class="empty">本群还没有问答，点右上角「新增问答」</td></tr>';

    container.innerHTML = `
      <div class="main-head">
        <div>
          <a href="#/features" id="qa-back" class="hint" style="text-decoration:none">← 返回功能配置</a>
          <h2 style="margin-top:4px">问答系统</h2>
        </div>
        <div class="head-actions">
          <span class="muted">当前群</span>
          ${groupSelectHtml(groups, group.groupOpenid)}
          <button class="btn" id="qa-copy">从其他群复制</button>
          <button class="btn primary" id="qa-add">+ 新增问答</button>
        </div>
      </div>

      <div class="section">
        <div class="toolbar qa-toolbar" style="margin:0">
          <form class="inline-form" id="qa-settings">
            <label class="switch"><input type="checkbox" name="enabled" ${
              settings.enabled !== false ? 'checked' : ''
            } /><span></span></label>
            <span class="muted qa-toolbar-text">本群启用问答</span>
            <div class="field">
              <label>冷却（秒）</label>
              <input type="number" name="cooldownSeconds" min="0" max="3600" value="${Number(settings.cooldownSeconds) || 0}" />
            </div>
            <button class="btn small" type="submit">保存</button>
          </form>
          <form class="inline-form" id="qa-filter">
            <div class="field">
              <label>类型</label>
              <select name="type">
                <option value="">全部</option>
                <option value="exact" ${qaFilter.type === 'exact' ? 'selected' : ''}>精准</option>
                <option value="fuzzy" ${qaFilter.type === 'fuzzy' ? 'selected' : ''}>模糊</option>
              </select>
            </div>
            <div class="field">
              <label>搜索</label>
              <input name="q" value="${esc(qaFilter.q)}" placeholder="问题或回复内容" />
            </div>
            <button class="btn small" type="submit">筛选</button>
          </form>
        </div>
      </div>

      <div class="section" style="padding:0;overflow:hidden">
        <div class="table-wrap">
          <table class="qa-table">
            <thead><tr><th>问题</th><th>类型</th><th>回复</th><th>图片</th><th>命中</th><th>状态</th><th>操作</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
        <div class="pager" style="padding:0 16px 14px">
          <span class="muted" style="font-size:12.5px">共 ${filtered.length} 条 · 第 ${page}/${pageCount} 页</span>
          <button class="btn small" data-qa-page="${page - 1}" ${page <= 1 ? 'disabled' : ''}>上一页</button>
          <button class="btn small" data-qa-page="${page + 1}" ${page >= pageCount ? 'disabled' : ''}>下一页</button>
        </div>
      </div>`;

    bindGroupSelect(container);

    document.getElementById('qa-back').addEventListener('click', (event) => {
      event.preventDefault();
      featuresState.view = null;
      if (location.hash === '#/qa') location.hash = '#/features';
      else renderFeatures(container);
    });

    document.getElementById('qa-add').addEventListener('click', () => {
      openQaModal(null, group.groupOpenid, () => renderQaPanel(container, groups, group));
    });

    document.getElementById('qa-copy').addEventListener('click', () => {
      openCopyModal(groups, group.groupOpenid, () => renderQaPanel(container, groups, group));
    });

    document.getElementById('qa-settings').addEventListener('submit', async (event) => {
      event.preventDefault();
      const fd = new FormData(event.target);
      try {
        await api('/api/qa/settings', {
          method: 'POST',
          body: {
            groupOpenid: group.groupOpenid,
            enabled: fd.get('enabled') === 'on',
            cooldownSeconds: Number(fd.get('cooldownSeconds'))
          }
        });
        group.features = { ...(group.features || {}), qa: fd.get('enabled') === 'on' };
        toast('已保存');
      } catch (err) {
        toast(err.message, true);
      }
    });

    document.getElementById('qa-filter').addEventListener('submit', (event) => {
      event.preventDefault();
      const fd = new FormData(event.target);
      qaFilter = { type: fd.get('type'), q: String(fd.get('q') || ''), page: 1 };
      renderQaPanel(container, groups, group);
    });

    container.querySelectorAll('[data-qa-page]').forEach((btn) => {
      btn.addEventListener('click', () => {
        qaFilter.page = Number(btn.dataset.qaPage);
        renderQaPanel(container, groups, group);
      });
    });

    container.querySelectorAll('[data-qa-toggle]').forEach((input) => {
      input.addEventListener('change', async () => {
        try {
          await api('/api/qa/toggle', {
            method: 'POST',
            body: { id: input.dataset.qaToggle, enabled: input.checked }
          });
          toast(input.checked ? '已启用' : '已停用');
        } catch (err) {
          input.checked = !input.checked;
          toast(err.message, true);
        }
      });
    });

    container.querySelectorAll('[data-qa-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const entry = (data.entries || []).find((item) => item.id === btn.dataset.qaEdit);
        if (entry) openQaModal(entry, group.groupOpenid, () => renderQaPanel(container, groups, group));
      });
    });

    container.querySelectorAll('[data-qa-delete]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('确定删除这条问答？')) return;
        try {
          await api('/api/qa/delete', { method: 'POST', body: { id: btn.dataset.qaDelete } });
          toast('已删除');
          renderQaPanel(container, groups, group);
        } catch (err) {
          toast(err.message, true);
        }
      });
    });
  } catch (err) {
    container.innerHTML = `<div class="empty">${esc(err.message)}</div>`;
  }
}

/* ---------------- 启动 ---------------- */

async function boot() {
  try {
    const session = await api('/api/session');
    csrf = session.csrf || '';
    if (session.setupRequired && !session.authenticated) return showAuth('setup');
    if (!session.authenticated) return showAuth('login');
    await enterShell();
  } catch (err) {
    app.className = '';
    app.innerHTML = `<div class="empty">${esc(err.message)}<br /><br /><button class="btn" onclick="location.reload()">重试</button></div>`;
  }
}

boot();
