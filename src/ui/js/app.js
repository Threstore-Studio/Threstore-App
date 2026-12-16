'use strict';

/**
 * 应用引导与主控制器
 * ------------------------------------------------------------------
 * 负责：登录流程、路由、顶部导航与搜索、账户菜单、通知中心、底部下载条，
 * 以及把主进程推送的事件（队列、通知、深链接、登录失效）分发到各视图。
 */

(function (TS) {
  const { $, $$, escapeHtml, fmtBytes, fmtSpeed, fmtMoney, icons } = TS.util;
  const state = TS.state;

  let lastQueueSig = '';
  let notifUnread = 0;
  let serverInbox = [];  // 服务端收件箱事件

  // ---------------------------------------------------------------- 路由

  const router = {
    go(name, params, force) {
      if (name === 'friends') { TS.friends.open(); return; }
      if (!force && state.route === name && JSON.stringify(params || {}) === JSON.stringify(state.routeParams)) return;
      state.route = name;
      state.routeParams = params || {};
      this.render();
      syncNav();
    },

    async render() {
      const host = document.getElementById('pageHost');
      const view = TS.views[state.route];
      if (!host || !view) return;
      host.scrollTop = 0;
      try {
        await view.render(host, state.routeParams);
      } catch (e) {
        host.innerHTML = `<div class="empty"><strong>页面渲染失败</strong><p>${escapeHtml(e.message)}</p></div>`;
      }
    },

    refresh() { this.render(); },

    refreshIfCurrent(name) {
      if (state.route === name) this.render();
    },
  };
  TS.router = router;

  function syncNav() {
    $$('.topnav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.nav === state.route);
    });
  }

  // ---------------------------------------------------------------- 登录

  let authMode = 'login';

  function bindLogin() {
    $$('.login-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        authMode = tab.dataset.tab;
        $$('.login-tab').forEach((t) => t.classList.toggle('active', t === tab));
        const isReg = authMode === 'register';
        $('#nicknameWrap').classList.toggle('hidden', !isReg);
        $('#authBtn').textContent = isReg ? '注册并登录' : '登录';
        $('#authError').textContent = '';
      });
    });

    const submit = async () => {
      const errEl = $('#authError');
      errEl.textContent = '';
      const server = $('#serverInput').value.trim();
      const username = $('#usernameInput').value.trim();
      const password = $('#passwordInput').value;
      const nickname = $('#nicknameInput').value.trim();

      if (!username || !password) { errEl.textContent = '请输入账号和密码。'; return; }
      const btn = $('#authBtn');
      btn.disabled = true;
      btn.textContent = authMode === 'register' ? '注册中…' : '登录中…';
      try {
        if (server) await window.api.setServer(server);
        if (authMode === 'register') await window.api.register(username, password, nickname || username);
        else await window.api.login(username, password);
        await enterShell();
      } catch (e) {
        errEl.textContent = e.message;
      } finally {
        btn.disabled = false;
        btn.textContent = authMode === 'register' ? '注册并登录' : '登录';
      }
    };

    $('#authBtn').addEventListener('click', submit);
    ['usernameInput', 'passwordInput', 'nicknameInput'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    });
  }

  // ---------------------------------------------------------------- 进入主界面

  async function enterShell() {
    $('#loginView').classList.add('hidden');
    $('#shell').classList.remove('hidden');

    // 基础配置
    const cfg = await window.api.getConfig();
    state.server = cfg.server;
    state.appInfo = await window.api.appInfo().catch(() => ({}));
    state.settings = await window.api.getSettings().catch(() => ({}));
    TS.applyAppearance(state.settings);

    await Promise.all([
      refreshProfile(),
      refreshInstalled(),
      refreshFavorites(),
      refreshRecent(),
      refreshQueue(),
    ]);

    renderAccountChip();
    router.go('store', {}, true);
    pollSocialBadge();
    TS.friends.refresh().catch(() => {});
  }

  async function refreshProfile() {
    try {
      const data = await window.api.library();
      state.user = data.user || null;
      state.library = data.games || [];
      renderAccountChip();
    } catch (e) {
      if (/请先登录|401/.test(e.message)) {
        showLogin('登录已过期，请重新登录。');
        return;
      }
      // 网络异常：保留已有数据
      if (!state.library.length) {
        const host = $('#pageHost');
        if (host) host.innerHTML = `<div class="empty"><strong>无法加载游戏库</strong><p>${escapeHtml(e.message)}</p></div>`;
      }
    }
  }
  TS.refreshProfile = refreshProfile;

  async function refreshInstalled() {
    try { state.installed = await window.api.installed(); } catch (_e) { state.installed = []; }
  }

  async function refreshFavorites() {
    try { state.favorites = await window.api.favorites(); } catch (_e) { state.favorites = []; }
  }

  async function refreshRecent() {
    try { state.recent = await window.api.recent(); } catch (_e) { state.recent = []; }
  }

  async function refreshQueue() {
    try {
      const q = await window.api.downloadState();
      applyQueue(q);
    } catch (_e) { /* ignore */ }
  }

  function renderAccountChip() {
    const u = state.user || {};
    const name = u.persona || u.username || '未登录';
    $('#accountName').textContent = name;
    $('#accountLevel').textContent = `Lv.${u.level || 0}`;
    $('#accountAvatar').textContent = String(name).slice(0, 1).toUpperCase();
    $('#menuAvatar').textContent = String(name).slice(0, 1).toUpperCase();
    $('#menuName').textContent = name;
    $('#menuSub').textContent = `Lv.${u.level || 0} · ${u.exp || 0} EXP`;
    $('#menuMoney').textContent = fmtMoney(u.money_cents);
    $('#menuPoints').textContent = String(u.points || 0);
  }

  function showLogin(message) {
    $('#shell').classList.add('hidden');
    $('#loginView').classList.remove('hidden');
    if (message) $('#authError').textContent = message;
  }

  // ---------------------------------------------------------------- 顶部交互

  function bindTopbar() {
    $$('.topnav-item').forEach((btn) => {
      btn.addEventListener('click', () => router.go(btn.dataset.nav));
    });

    $('#brandBtn').addEventListener('click', () => router.go('store'));

    // 通知面板
    $('#notifBtn').addEventListener('click', () => {
      const p = $('#notifPanel');
      p.classList.toggle('hidden');
      requestAnimationFrame(() => p.classList.toggle('open', !p.classList.contains('hidden')));
      if (!p.classList.contains('hidden')) {
        notifUnread = 0;
        $('#notifDot').classList.add('hidden');
        renderNotifications();
        window.api.inboxRead(null).then(() => {
          serverInbox = serverInbox.map((x) => Object.assign({}, x, { read: true }));
          renderNotifications();
        }).catch(() => {});
      }
    });
    $('#notifClose').addEventListener('click', () => closeNotif());

    // 好友抽屉
    $('#friendsBtn').addEventListener('click', () => TS.friends.toggle());

    // 账户菜单
    $('#accountBtn').addEventListener('click', (e) => {
      e.stopPropagation();
      const menu = $('#accountMenu');
      menu.classList.toggle('hidden');
    });
    $('#menuSettings').addEventListener('click', () => { $('#accountMenu').classList.add('hidden'); router.go('settings'); });
    $('#menuWeb').addEventListener('click', () => {
      $('#accountMenu').classList.add('hidden');
      if (state.server) window.api.openExternal(state.server);
    });
    $('#menuLogout').addEventListener('click', async () => {
      $('#accountMenu').classList.add('hidden');
      try { await window.api.logout(); } catch (_e) { /* ignore */ }
      location.reload();
    });

    document.addEventListener('click', (e) => {
      const menu = $('#accountMenu');
      if (menu && !menu.classList.contains('hidden') && !e.target.closest('#accountMenu') && !e.target.closest('#accountBtn')) {
        menu.classList.add('hidden');
      }
      const notif = $('#notifPanel');
      if (notif && !notif.classList.contains('hidden') && !e.target.closest('#notifPanel') && !e.target.closest('#notifBtn')) {
        closeNotif();
      }
    });

    // 搜索
    const search = $('#globalSearch');
    const doSearch = TS.util.debounce(() => {
      const term = search.value.trim();
      if (!term) { router.go('store', {}, true); return; }
      router.go('store', { search: term }, true);
    }, 380);
    search.addEventListener('input', doSearch);
    search.addEventListener('keydown', (e) => { if (e.key === 'Enter') doSearch(); });

    // 下载条
    $('#dlBarOpen').addEventListener('click', () => router.go('downloads'));
    $('#dlBarPause').addEventListener('click', async () => {
      const q = state.queue;
      const target = (q.entries || []).find((e) => e.status === 'downloading');
      if (target) { await window.api.pause(target.appid); TS.util.toast('已暂停下载'); }
    });
    $('#dlBarResume').addEventListener('click', async () => {
      const q = state.queue;
      const paused = (q.entries || []).find((e) => e.status === 'paused');
      if (paused) { await window.api.resume(paused.appid); TS.util.toast('已继续下载'); }
    });
  }

  function closeNotif() {
    const p = $('#notifPanel');
    if (!p) return;
    p.classList.remove('open');
    setTimeout(() => { if (!p.classList.contains('open')) p.classList.add('hidden'); }, 220);
  }

  // ---------------------------------------------------------------- 通知

  function pushNotification(n) {
    state.notifications.unshift({ ...n, at: n.at || Date.now() });
    state.notifications = state.notifications.slice(0, 50);
    if ($('#notifPanel').classList.contains('hidden')) {
      notifUnread += 1;
      $('#notifDot').classList.remove('hidden');
    }
    renderNotifications();
  }

  function renderNotifications() {
    const host = $('#notifList');
    if (!host) return;
    const kindLabels = { message: '私信', friend: '好友', achievement: '成就', download: '下载', cloud: '云存档', system: '系统' };
    const local = state.notifications.map((n) => ({ title: n.title, body: n.body, at: n.at, kind: '本地', read: true }));
    const server = serverInbox.map((n) => ({
      title: n.title, body: n.body, at: n.at ? Date.parse(n.at.replace(' ', 'T')) : Date.now(),
      kind: kindLabels[n.kind] || '通知', read: !!n.read,
    }));
    const all = local.concat(server).sort((a, b) => b.at - a.at).slice(0, 50);
    if (!all.length) {
      host.innerHTML = '<div class="empty" style="padding:40px 16px"><strong>没有新通知</strong><p>下载完成、好友消息与活动会显示在这里。</p></div>';
      return;
    }
    host.innerHTML = '<div class="notif-tools"><span>全部通知</span><button type="button" id="notifReadAll">全部已读</button></div>' + all.map((n) => `
      <div class="notif-item${n.read ? '' : ' unread'}">
        <div class="t">${escapeHtml(n.title || '通知')}<span class="notif-kind">${escapeHtml(n.kind || '')}</span></div>
        <div class="b">${escapeHtml(n.body || '')}</div>
        <div class="when">${escapeHtml(TS.util.relTime(new Date(n.at).toISOString()))}</div>
      </div>`).join('');
    const readAll = $('#notifReadAll');
    if (readAll) readAll.addEventListener('click', () => {
      window.api.inboxRead(null).then(() => {
        serverInbox = serverInbox.map((x) => Object.assign({}, x, { read: true }));
        renderNotifications();
        state.notifications.forEach((x) => { x._seen = true; });
        $('#notifDot').classList.add('hidden');
        notifUnread = 0;
        TS.util.toast('已全部标记为已读');
      }).catch((e) => TS.util.toast(e.message));
    });
  }

  // ---------------------------------------------------------------- 队列 → 下载条

  function applyQueue(q) {
    state.queue = q || state.queue;
    updateDlBar();
    updateNavBadge();

    const sig = JSON.stringify((state.queue.entries || []).map((e) => [e.appid, e.status]));
    const structural = sig !== lastQueueSig;
    lastQueueSig = sig;

    if (TS.views.downloads && document.getElementById('queueList')) {
      TS.views.downloads.onQueue(state.queue);
    }
    if (structural) {
      // 状态变化会影响库卡片上的按钮文案
      if (state.route === 'library') router.refreshIfCurrent('library');
    }
  }

  function updateNavBadge() {
    const active = TS.query.activeDownloads();
    const badge = $('#dlBadge');
    if (!badge) return;
    if (active.length) {
      badge.textContent = String(active.length);
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  }

  function updateDlBar() {
    const bar = $('#dlBar');
    if (!bar) return;
    const entries = state.queue.entries || [];
    const current = entries.find((e) => e.status === 'downloading')
      || entries.find((e) => e.status === 'paused')
      || entries.find((e) => e.status === 'queued');

    if (!current) {
      bar.classList.add('hidden');
      return;
    }
    bar.classList.remove('hidden');

    const pct = Number(current.percent) || 0;
    $('#dlBarTitle').textContent = current.name || `应用 ${current.appid}`;
    $('#dlBarPct').textContent = `${pct.toFixed(0)}%`;
    $('#dlBarFill').style.width = `${pct}%`;

    let sub;
    if (current.status === 'paused') sub = `已暂停 · ${pct.toFixed(1)}%`;
    else if (current.status === 'queued') sub = '排队等待中';
    else if (current.verifying) sub = '校验文件完整性…';
    else sub = `${fmtSpeed(current.speedBps)} · ${fmtBytes(current.downloaded)} / ${fmtBytes(current.total)}`;
    $('#dlBarSub').textContent = sub;

    const pauseBtn = $('#dlBarPause');
    const resumeBtn = $('#dlBarResume');
    if (current.status === 'paused') {
      pauseBtn.classList.add('hidden');
      resumeBtn.classList.remove('hidden');
    } else {
      pauseBtn.classList.remove('hidden');
      resumeBtn.classList.add('hidden');
    }
  }

  // ---------------------------------------------------------------- 社交徽标

  async function pollSocialBadge() {
    try {
      const social = await window.api.social();
      state.social = social;
      const unread = TS.query.unreadMessages();
      $('#friendDot').classList.toggle('hidden', unread === 0);
      // 好友抽屉开着时同步刷新列表
      const panel = document.getElementById('friendPanel');
      if (panel && panel.classList.contains('open')) TS.friendsRenderList();
    } catch (_e) { /* 忽略 */ }
    setTimeout(pollSocialBadge, 30000);
  }

  // ---------------------------------------------------------------- 主进程事件

  function bindEvents() {
    window.api.on('queue-state', (q) => applyQueue(q));

    window.api.on('download-progress', (p) => {
      // 单个任务的高频进度：仅更新下载条，避免整页重建
      const entries = state.queue.entries || [];
      const e = entries.find((x) => String(x.appid) === String(p.appid));
      if (e) {
        Object.assign(e, {
          percent: p.percent, downloaded: p.downloaded, total: p.total,
          speedBps: p.speedBps, etaSec: p.etaSec, verifying: Boolean(p.verifying),
        });
        updateDlBar();
      }
    });

    window.api.on('download-complete', async (payload) => {
      TS.util.toast(`${payload.name || '应用'} ${payload.version || ''} 安装完成`);
      await refreshInstalled();
      if (state.route === 'library') router.refreshIfCurrent('library');
    });

    window.api.on('download-error', (payload) => {
      TS.util.toast(`下载失败：${payload.error || '未知错误'}`);
    });

    window.api.on('install-stage', (payload) => {
      if (payload.stage === 'extracting') {
        const e = (state.queue.entries || []).find((x) => String(x.appid) === String(payload.appid));
        if (e) {
          e.verifying = true;
          $('#dlBarSub').textContent = `正在解压安装 ${Math.round(payload.percent || 0)}%`;
        }
      }
    });

    window.api.on('notification', (n) => pushNotification(n));

    // 服务端统一收件箱：未读数变化时更新铃铛并刷新通知列表
    window.api.on('inbox-updated', (payload) => {
      if (!payload) return;
      serverInbox = payload.items || [];
      const unread = payload.unread || 0;
      state.inboxUnread = unread;
      const panel = $('#notifPanel');
      if (!panel || panel.classList.contains('hidden')) {
        if (unread > 0) $('#notifDot').classList.remove('hidden');
      }
      renderNotifications();
    });

    window.api.on('navigate', (route) => router.go(route));

    window.api.on('deep-link-install', (payload) => {
      TS.util.toast(`收到安装请求 #${payload.appid}`);
      window.api.install(payload.appid).catch((e) => TS.util.toast(e.message));
      router.go('downloads');
    });

    window.api.on('auth-expired', () => showLogin('登录状态已失效，请重新登录。'));

    window.api.on('updates-found', (list) => {
      if (!list || !list.length) return;
      pushNotification({
        title: `发现 ${list.length} 个可用更新`,
        body: list.map((x) => x.name).slice(0, 3).join('、'),
      });
    });

    window.api.on('game-started', (payload) => {
      TS.util.toast(`正在运行：${payload.name || '游戏'}`);
      refreshQueue();
      if (state.route === 'library') router.refreshIfCurrent('library');
    });

    window.api.on('game-stopped', async () => {
      await refreshInstalled();
      if (state.route === 'library') router.refreshIfCurrent('library');
    });

    window.api.on('game-error', (payload) => TS.util.toast(payload.error));

    window.api.on('uninstalled', async () => {
      await refreshInstalled();
      if (state.route === 'library') router.refreshIfCurrent('library');
    });
  }

  // ---------------------------------------------------------------- 启动

  let booted = false;
  async function boot() {
    if (booted) return;
    booted = true;
    bindLogin();
    bindTopbar();
    bindEvents();

    try {
      const cfg = await window.api.getConfig();
      $('#serverInput').value = cfg.server || '';
      if (cfg.loggedIn) {
        await enterShell();
      } else {
        showLogin('');
      }
    } catch (e) {
      showLogin(`初始化失败：${e.message}`);
    }
  }

  document.addEventListener('DOMContentLoaded', boot);
  // 脚本位于 body 末尾，DOMContentLoaded 可能已触发
  if (document.readyState !== 'loading') boot();
}(window.TS));
