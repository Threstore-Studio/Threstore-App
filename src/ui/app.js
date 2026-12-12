'use strict';

/* 渲染进程逻辑：通过 window.api 与主进程通信，不直接接触 Node。 */

const $ = (id) => document.getElementById(id);
let mode = 'login';
let libraryGames = [];
let downloads = {}; // appid -> {percent, ...}

function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), 2600);
}

function showView(name) {
  $('loginView').classList.toggle('hidden', name !== 'login');
  $('mainView').classList.toggle('hidden', name !== 'main');
}

function switchPage(nav) {
  document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.nav === nav));
  ['library', 'downloads', 'store'].forEach((p) => {
    $('page-' + p).classList.toggle('hidden', p !== nav);
  });
  if (nav === 'library') refreshLibrary();
  if (nav === 'downloads') renderDownloads();
}

async function init() {
  try {
    const cfg = await window.api.getConfig();
    $('serverInput').value = cfg.server || '';
    $('serverLabel').textContent = cfg.server || '未设置服务器';
    if (cfg.loggedIn) {
      await enterMain();
    } else {
      showView('login');
    }
  } catch (e) {
    toast('初始化失败：' + e.message);
    showView('login');
  }
}

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    mode = tab.dataset.tab;
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === tab));
    const reg = mode === 'register';
    $('nicknameInput').classList.toggle('hidden', !reg);
    $('nicknameWrap').classList.toggle('hidden', !reg);
    $('authBtn').textContent = reg ? '注册并登录' : '登录';
  });
});

$('authBtn').addEventListener('click', async () => {
  $('authError').textContent = '';
  const server = $('serverInput').value.trim();
  const u = $('usernameInput').value.trim();
  const p = $('passwordInput').value;
  try {
    if (server) await window.api.setServer(server);
    if (mode === 'register') {
      await window.api.register(u, p, $('nicknameInput').value.trim());
    } else {
      await window.api.login(u, p);
    }
    $('serverLabel').textContent = server || $('serverLabel').textContent;
    await enterMain();
  } catch (e) {
    $('authError').textContent = e.message;
  }
});

async function enterMain() {
  showView('main');
  $('userLabel').textContent = '账号：' + (window.localStorage.getItem('yq_user') || '');
  $('logoutBtn').classList.remove('hidden');
  await refreshLibrary();
}

$('logoutBtn').addEventListener('click', async () => {
  try { await window.api.logout(); } catch (_e) { /* ignore */ }
  window.localStorage.removeItem('yq_user');
  $('userLabel').textContent = '';
  $('logoutBtn').classList.add('hidden');
  showView('login');
});

$('claimBtn').addEventListener('click', async () => {
  try {
    const r = await window.api.claimPoints();
    toast(r && r.claimed ? '签到成功，获得点数' : (r && r.error) || '今日已签到');
  } catch (e) { toast(e.message); }
});

async function refreshLibrary() {
  try {
    const res = await window.api.library();
    libraryGames = res.games || [];
    const installed = await window.api.installed();
    const installedIds = new Set(installed.map((i) => String(i.appid)));
    const list = $('gameList');
    list.innerHTML = '';
    if (!libraryGames.length) {
      list.innerHTML = '<p class="muted">游戏库为空，请先在网页商店获取游戏。</p>';
      return;
    }
    libraryGames.forEach((g, idx) => {
      const id = Number(g.appid);
      const isInst = installedIds.has(String(id));
      const dl = downloads[id];
      const card = document.createElement('div');
      card.className = 'game-card';
      card.innerHTML = `
        <div class="num">${String(idx + 1).padStart(2, '0')}</div>
        <h3>${escapeHtml(g.name || ('应用 ' + id))}</h3>
        <div class="meta">${isInst ? '已安装' : '未安装'}</div>
        ${dl ? '<div class="bar"><i style="width:' + dl.percent.toFixed(1) + '%"></i></div>' +
          '<div class="info"><span>下载中 ' + dl.percent.toFixed(1) + '%</span></div>' : ''}
        <div class="actions">
          ${isInst
            ? '<button class="primary" data-act="launch" data-id="' + id + '">启动</button>' +
              '<button data-act="uninstall" data-id="' + id + '">卸载</button>'
            : '<button class="primary" data-act="install" data-id="' + id + '">下载安装</button>'}
        </div>`;
      list.appendChild(card);
    });
    list.querySelectorAll('button[data-act]').forEach((btn) => {
      btn.addEventListener('click', () => onGameAction(btn.dataset.act, Number(btn.dataset.id)));
    });
  } catch (e) {
    $('gameList').innerHTML = '<p class="error">加载失败：' + escapeHtml(e.message) + '</p>';
  }
}

async function onGameAction(act, id) {
  const u = ($('usernameInput').value || '').trim();
  const p = $('passwordInput').value;
  if (act === 'install') {
    toast('开始下载，采用分片并发与断点续传');
    downloads[id] = { percent: 0 };
    renderDownloads();
    try {
      const r = await window.api.install(id, u, p);
      delete downloads[id];
      toast(r.alreadyUpToDate ? '已是最新版本' : '安装完成');
      await refreshLibrary();
    } catch (e) {
      delete downloads[id];
      toast('下载失败：' + e.message);
      await refreshLibrary();
    }
  } else if (act === 'launch') {
    toast('启动应用（需在 settings.json 配置 launch_exe）');
    window.api.reportState(id, 0, true).catch(() => {});
  } else if (act === 'uninstall') {
    try {
      await window.api.uninstall(id);
      toast('已从客户端移除');
      await refreshLibrary();
    } catch (e) { toast(e.message); }
  }
}

function renderDownloads() {
  const host = $('downloadList');
  const keys = Object.keys(downloads);
  if (!keys.length) {
    host.innerHTML = '<p class="muted">当前没有进行中的下载。</p>';
    return;
  }
  host.innerHTML = '';
  keys.forEach((k) => {
    const id = Number(k);
    const d = downloads[id];
    const item = document.createElement('div');
    item.className = 'dl-item';
    item.innerHTML = `
      <div class="row"><strong>应用 ${id}</strong><span>${d.percent.toFixed(1)}%</span></div>
      <div class="bar"><i style="width:${d.percent.toFixed(1)}%"></i></div>
      <div class="info"><span>${(d.speedBps || 0) ? ((d.speedBps / 1048576).toFixed(1) + ' MB/s') : '—'}</span>
      <span>${d.downloaded || 0} / ${d.total || 0} 字节</span></div>
      <div class="ctrls">
        <button class="btn-ghost" data-act="pause" data-id="${id}">暂停</button>
        <button class="btn-ghost" data-act="resume" data-id="${id}">继续</button>
        <button class="btn-ghost" data-act="cancel" data-id="${id}">取消</button>
      </div>`;
    host.appendChild(item);
  });
  host.querySelectorAll('button[data-act]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = Number(btn.dataset.id);
      const act = btn.dataset.act;
      if (act === 'pause') window.api.pause(id);
      if (act === 'resume') window.api.resume(id);
      if (act === 'cancel') { window.api.cancel(id); delete downloads[id]; renderDownloads(); }
    });
  });
}

// 接收主进程推送
window.api.on('download-progress', (p) => {
  downloads[p.appid] = p;
  if (!$('page-library').classList.contains('hidden')) refreshLibraryThrottled();
  if (!$('page-downloads').classList.contains('hidden')) renderDownloads();
});
let _throttle = 0;
function refreshLibraryThrottled() {
  const now = Date.now();
  if (now - _throttle > 800) { _throttle = now; refreshLibrary(); }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

document.querySelectorAll('.nav-item').forEach((b) => {
  b.addEventListener('click', () => switchPage(b.dataset.nav));
});

init();
