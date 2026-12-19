'use strict';

/**
 * Electron 主进程入口 v2
 * ------------------------------------------------------------------
 * 对齐 Steam 客户端的宿主行为：
 *   - 单实例锁：重复启动时唤醒已有窗口，并把 threstore:// 参数转交给它
 *   - 深链接协议：threstore://install/<appid> 直接打开安装
 *   - 系统托盘：关闭窗口默认留在托盘，托盘菜单可快速进入商店/库/下载
 *   - 窗口状态记忆：记住位置、大小、最大化
 *   - 在线心跳：每 60 秒刷新 presence，好友列表才能看到"在线/游戏中"
 *   - 凭据加密：用系统钥匙串（safeStorage）保存密码，供换取应用级令牌
 *   - 离线模式：不请求网络，只用本地清单
 */

const {
  app, BrowserWindow, ipcMain, shell, Tray, Menu, nativeImage, safeStorage, Notification,
} = require('electron');
const fs = require('fs');
const path = require('path');

const { ApiClient } = require('./core/api');
const { LocalStore, defaultDataDir } = require('./core/store');
const { DownloadManager } = require('./ipc/manager');
const { Logger } = require('./core/logger');
const { extractZip, findLaunchTarget } = require('./core/extract');

const APP_NAME = 'Threstore';
const PROTOCOL = 'threstore';

let win = null;
let tray = null;
let store = null;
let api = null;
let manager = null;
let log = null;
let heartbeat = null;
let pendingDeepLink = null;

// ---------------------------------------------------------------- 单实例

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    const link = argv.find((a) => String(a).startsWith(`${PROTOCOL}://`));
    if (link) handleDeepLink(link);
    showWindow();
  });
}

/** 处理 threstore://install/<appid> 这类深链接 */
function handleDeepLink(raw) {
  try {
    const url = new URL(raw);
    const parts = url.pathname.replace(/^\/+/, '').split('/').filter(Boolean);
    const action = url.hostname || parts.shift();
    const appid = Number(parts[0] || url.searchParams.get('appid'));
    if (action === 'install' && Number.isInteger(appid) && appid > 0) {
      if (!win) { pendingDeepLink = appid; return; }
      showWindow();
      emit('deep-link-install', { appid });
    }
  } catch (_e) {
    log && log.warn('无法解析深链接', { raw });
  }
}

// ---------------------------------------------------------------- 窗口

function createWindow() {
  const ws = store.getWindowState();
  const bounds = {
    width: ws.width || 1360,
    height: ws.height || 860,
    x: ws.x,
    y: ws.y,
  };
  win = new BrowserWindow({
    ...bounds,
    minWidth: 1080,
    minHeight: 680,
    backgroundColor: '#0a0a0a',
    show: false,
    title: `${APP_NAME}`,
    icon: mediaPath('assets/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  win.once('ready-to-show', () => {
    if (!store.getSetting('startMinimized')) win.show();
    if (ws.maximized) win.maximize();
  });

  // 外链交给系统浏览器，客户端内不开新窗口
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  const saveBounds = () => {
    if (!win || win.isDestroyed()) return;
    const b = win.getNormalBounds();
    store.setWindowState({
      x: b.x, y: b.y, width: b.width, height: b.height, maximized: win.isMaximized(),
    });
  };
  win.on('resize', debounce(saveBounds, 400));
  win.on('move', debounce(saveBounds, 400));
  win.on('maximize', saveBounds);
  win.on('unmaximize', saveBounds);

  // 关闭行为：留在托盘（Steam 默认行为），可在设置里关掉
  win.on('close', (e) => {
    if (!app.isQuitting && store.getSetting('closeToTray')) {
      e.preventDefault();
      win.hide();
      if (tray) tray.setToolTip(`${APP_NAME} — 仍在后台运行`);
    }
  });

  win.on('closed', () => { win = null; });
}

function showWindow() {
  if (!win) { createWindow(); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function emit(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function debounce(fn, ms) {
  let t = null;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

/** media 目录下的资源路径（图标等） */
function mediaPath(rel) {
  return path.join(__dirname, '..', rel);
}

// ---------------------------------------------------------------- 托盘

function createTray() {
  // 无桌面环境（部分 Linux 服务器/容器）时托盘不可用，不能让启动失败
  try {
    const isMac = process.platform === 'darwin';
    const iconPath = mediaPath(isMac ? 'assets/trayTemplate.png' : 'assets/tray.png');
    let image;
    if (fs.existsSync(iconPath)) image = nativeImage.createFromPath(iconPath);
    else image = nativeImage.createEmpty();
    // macOS 菜单栏用模板图，随浅色/深色菜单栏自动反色
    if (isMac && !image.isEmpty()) image.setTemplateImage(true);
    tray = new Tray(image);
  } catch (e) {
    log && log.warn('系统托盘不可用，改为常驻窗口模式', { error: e.message });
    tray = null;
    return;
  }
  tray.setToolTip(`${APP_NAME} 客户端`);

  const menu = Menu.buildFromTemplate([
    { label: '打开 Threstore', click: () => { showWindow(); emit('navigate', 'store'); } },
    { type: 'separator' },
    { label: '我的库', click: () => { showWindow(); emit('navigate', 'library'); } },
    { label: '下载管理', click: () => { showWindow(); emit('navigate', 'downloads'); } },
    { label: '好友', click: () => { showWindow(); emit('navigate', 'friends'); } },
    { type: 'separator' },
    {
      label: '暂停全部下载',
      click: () => { if (manager) manager.queue.pauseAll(); },
    },
    {
      label: '继续全部下载',
      click: () => { if (manager) manager.queue.resumeAll(); },
    },
    { type: 'separator' },
    { label: '退出', click: () => { app.isQuitting = true; app.quit(); } },
  ]);
  tray.setContextMenu(menu);
  tray.on('click', () => showWindow());
}

// ---------------------------------------------------------------- 凭据

/** 用系统钥匙串加密密码；不可用时退化为 base64（并记录警告） */
function encryptSecret(plain) {
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return { enc: true, value: safeStorage.encryptString(plain).toString('base64') };
    }
  } catch (_e) { /* ignore */ }
  log && log.warn('系统钥匙串不可用，凭据以弱加密保存');
  return { enc: false, value: Buffer.from(plain, 'utf8').toString('base64') };
}

function decryptSecret(pack) {
  if (!pack || !pack.value) return '';
  try {
    if (pack.enc) return safeStorage.decryptString(Buffer.from(pack.value, 'base64'));
    return Buffer.from(pack.value, 'base64').toString('utf8');
  } catch (_e) {
    return '';
  }
}

function getCredentials() {
  return {
    username: store.getConfig('username', ''),
    password: decryptSecret(store.getConfig('credential', null)),
  };
}

// ---------------------------------------------------------------- 初始化

function initCore() {
  const dataDir = defaultDataDir();
  store = new LocalStore(dataDir);
  log = new Logger(path.join(dataDir, 'logs'), 'client');
  log.setLevel(store.getSetting('logLevel', 'info'));

  api = new ApiClient(store.getConfig('server', 'http://127.0.0.1:5000'), {
    offline: store.getSetting('offline', false),
  });
  api.accountToken = store.getConfig('accountToken', null);
  api.onUnauthorized = () => {
    store.setConfig('accountToken', null);
    emit('auth-expired', {});
  };

  const installRoot = store.getSetting('downloadDir') || path.join(dataDir, 'apps');
  fs.mkdirSync(installRoot, { recursive: true });

  manager = new DownloadManager({
    store, api, installRoot, emitEvent: emit, logger: log.scope('download'),
    getCredentials,
  });
  log.info('客户端已启动', { version: app.getVersion(), dataDir });
}

// ---------------------------------------------------------------- 心跳

const HEARTBEAT_MS = 60 * 1000;
const INBOX_POLL_MS = 20 * 1000;
let inboxPoll = null;
let lastInboxSig = '';

/** 轮询统一收件箱：未读数变化时推送给渲染层，并联动系统通知 */
function pollInbox() {
  if (!api.accountToken || api.offline) return;
  api.inbox().then((data) => {
    const counts = data.counts || {};
    const unread = data.unread || 0;
    const recent = (data.items || []).filter((i) => !i.read);
    const sig = JSON.stringify([unread, recent.slice(0, 3).map((i) => i.id)]);
    emit('inbox-updated', { unread, counts, items: data.items || [] });
    if (sig !== lastInboxSig) {
      if (lastInboxSig && recent.length) {
        const top = recent[0];
        if (top && top.kind === 'message') emit('notification', { title: top.title || '新私信', body: top.body || '', at: Date.now() });
      }
      lastInboxSig = sig;
    }
  }).catch(() => { /* 离线/抖动忽略 */ });
}

function startHeartbeat() {
  const tick = () => {
    if (!api.accountToken || api.offline) return;
    const running = manager ? manager.runner.getRunning() : [];
    const payload = running.length ? { appid: running[0].appid, playing: true } : { playing: false };
    api.presence(payload).then(() => {
      emit('presence-ok', { at: Date.now() });
    }).catch(() => { /* 网络抖动忽略 */ });
  };
  tick();
  pollInbox();
  heartbeat = setInterval(tick, HEARTBEAT_MS);
  inboxPoll = setInterval(pollInbox, INBOX_POLL_MS);
  if (heartbeat.unref) heartbeat.unref();
  if (inboxPoll.unref) inboxPoll.unref();
}

// ---------------------------------------------------------------- IPC

function handle(channel, fn) {
  ipcMain.handle(channel, async (_evt, ...args) => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (e) {
      log && log.warn(`IPC ${channel} 失败`, { error: e.message });
      return { ok: false, error: e.message };
    }
  });
}

/** 给图片路径补全 base 地址，渲染层可直接当 src 用 */
function withAbs(list) {
  return (list || []).map((g) => ({
    ...g,
    header: api.abs(g.header),
    capsule: api.abs(g.capsule),
    vertical: api.abs(g.vertical),
    library: api.abs(g.library),
  }));
}

function registerIpc() {
  // ---- 应用信息与设置 ----
  handle('app:info', () => ({
    version: app.getVersion(),
    platform: process.platform,
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    dataDir: defaultDataDir(),
  }));

  handle('config:get', () => ({
    server: api.baseUrl,
    loggedIn: Boolean(api.accountToken),
    username: store.getConfig('username', ''),
  }));

  handle('config:setServer', (url) => {
    const base = String(url || '').replace(/\/+$/, '');
    if (!/^https?:\/\//.test(base)) throw new Error('请输入 http:// 或 https:// 开头的地址');
    store.setConfig('server', base);
    api.baseUrl = base;
    return { server: base };
  });

  handle('settings:get', () => store.getSettings());
  handle('settings:patch', (patch) => {
    const before = store.getSettings();
    const next = manager.setSettings(patch || {});
    if (patch.offline !== undefined) api.offline = Boolean(patch.offline);
    // 开机自启
    if (patch.runAtStartup !== undefined) {
      try {
        app.setLoginItemSettings({ openAtLogin: Boolean(patch.runAtStartup) });
      } catch (_e) { /* 部分 Linux 环境不支持 */ }
    }
    // 关闭到托盘
    if (patch.closeToTray !== undefined && tray) {
      tray.setToolTip(patch.closeToTray ? `${APP_NAME} — 仍在后台运行` : APP_NAME);
    }
    log && log.info('设置已更新', { keys: Object.keys(patch || {}), before: before.theme });
    return next;
  });

  // ---- 窗口控制 ----
  handle('window:minimize', () => { win && win.minimize(); return true; });
  handle('window:maximize', () => {
    if (!win) return false;
    if (win.isMaximized()) win.unmaximize(); else win.maximize();
    return win.isMaximized();
  });
  handle('window:close', () => { win && win.close(); return true; });
  handle('window:hide', () => { win && win.hide(); return true; });

  // ---- 认证 ----
  handle('auth:login', async (username, password) => {
    const user = await api.login(username, password);
    store.setConfig('accountToken', api.accountToken);
    store.setConfig('username', username);
    store.setConfig('nickname', user.persona || user.nickname || username);
    store.setConfig('credential', encryptSecret(password));
    api.offline = false;
    return user;
  });

  handle('auth:register', async (username, password, nickname) => {
    const user = await api.register(username, password, nickname);
    store.setConfig('accountToken', api.accountToken);
    store.setConfig('username', username);
    store.setConfig('nickname', user.persona || nickname || username);
    store.setConfig('credential', encryptSecret(password));
    api.offline = false;
    return user;
  });

  handle('auth:logout', async () => {
    if (!api.offline) {
      await api.presence({ offline: true }).catch(() => { /* ignore */ });
      await api.logout().catch(() => { /* ignore */ });
    }
    store.setConfig('accountToken', null);
    store.setConfig('credential', null);
    return true;
  });

  handle('auth:profile', () => api.request('GET', '/api/client/v1/library').then((d) => d.user));

  // ---- 库 ----
  handle('library:list', async () => {
    const data = await api.library();
    return { user: data.user, games: withAbs(data.games) };
  });
  handle('library:installed', () => store.allInstalled());
  handle('library:favorite', (appid) => store.toggleFavorite(appid));
  handle('library:favorites', () => store.getFavorites());
  handle('library:recent', () => store.getRecent());
  handle('points:claim', () => api.claimPoints());

  // ---- 商店 ----
  handle('store:home', async () => {
    const data = await api.store();
    return {
      tags: data.tags,
      rows: (data.rows || []).map((row) => ({ ...row, games: withAbs(row.games) })),
    };
  });
  handle('store:browse', async (params) => {
    const data = await api.browse(params || {});
    return { ...data, games: withAbs(data.games) };
  });
  handle('store:app', async (appid) => {
    const data = await api.storeApp(appid);
    const g = data.game;
    return {
      ...data,
      game: {
        ...g,
        header: api.abs(g.header),
        capsule: api.abs(g.capsule),
        vertical: api.abs(g.vertical),
        shots: (g.shots || []).map((s) => api.abs(s)),
      },
    };
  });
  handle('store:news', (appid) => api.news(appid));

  // ---- 社区 ----
  handle('community:list', async (params) => {
    const data = await api.community(params || {});
    return {
      ...data,
      hubs: (data.hubs || []).map((h) => ({ ...h, capsule: api.abs(h.capsule) })),
    };
  });

  // ---- 社交 ----
  handle('social:get', () => api.social());
  handle('social:thread', (uid, body) => api.thread(uid, body));
  handle('social:add', (username) => api.addFriend(username));
  handle('social:presence', (payload) => api.presence(payload || {}));

  // ---- 联动：收件箱 / 下载进度 / 动态 ----
  handle('inbox:get', () => api.inbox());
  handle('inbox:read', (ids) => api.inboxRead(ids || null));
  handle('inbox:downloads', () => api.downloads());
  handle('inbox:activity', (page) => api.activity(page || 1));

  // ---- 下载 ----
  handle('download:install', (appid, name) => manager.install(appid, name));
  handle('download:update', (appid, name) => manager.install(appid, name));
  // 版本管理：列出可用版本 + 安装/回退到指定版本
  handle('download:builds', (appid) => manager.builds(appid));
  handle('download:installVersion', (appid, name, bid) => manager.install(appid, name, bid));
  handle('download:pause', (appid) => manager.pause(appid));
  handle('download:resume', (appid) => manager.resume(appid));
  handle('download:cancel', (appid) => manager.cancel(appid));
  handle('download:remove', (appid) => manager.queue.remove(appid));
  handle('download:move', (appid, delta) => manager.queue.move(appid, delta));
  handle('download:clear', () => { manager.queue.clearFinished(); return true; });
  handle('download:pauseAll', () => { manager.queue.pauseAll(); return true; });
  handle('download:resumeAll', () => { manager.queue.resumeAll(); return true; });
  handle('download:state', () => manager.getState());
  handle('download:checkUpdates', (auto) => manager.checkUpdates({ auto: Boolean(auto) }));

  // ---- 安装与启动 ----
  handle('game:launch', (appid) => manager.launch(appid));
  handle('game:stop', (appid) => manager.stop(appid));
  handle('game:running', () => manager.runner.getRunning());
  handle('game:uninstall', (appid) => manager.uninstall(appid));
  handle('game:reportState', (appid, minutes, installed) => api.reportState(appid, minutes, installed));

  // ---- 云存档与成就 ----
  handle('cloud:list', async (appid) => {
    const data = await api.cloudList(appid);
    return data;
  });
  handle('cloud:versions', (appid, name) => api.cloudVersions(appid, name));
  handle('cloud:restore', (appid, name, versionId) => api.cloudRestore(appid, name, versionId));
  handle('achievements:list', async (appid) => {
    await manager._ensureAppToken(appid).catch(() => { /* 未拥有时后端会拒绝 */ });
    return api.achievements(appid);
  });
  handle('achievements:unlock', (appid, code) => api.unlockAchievement(appid, code));

  // ---- 外部链接 ----
  handle('shell:open', (url) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return true;
  });
  handle('shell:showDataDir', () => {
    shell.openPath(defaultDataDir());
    return true;
  });
}

// ---------------------------------------------------------------- 启动

app.whenReady().then(() => {
  app.setAppUserModelId('com.threstore.client');
  app.isQuitting = false;

  initCore();
  registerIpc();
  createWindow();
  createTray();
  startHeartbeat();

  // 启动后稍等再检查更新，避免和首屏渲染抢带宽
  setTimeout(() => {
    if (api.accountToken && !api.offline) {
      manager.checkUpdates({ auto: store.getSetting('autoUpdate', true) }).catch(() => { /* ignore */ });
    }
  }, 8000);

  if (pendingDeepLink) {
    const id = pendingDeepLink;
    pendingDeepLink = null;
    setTimeout(() => emit('deep-link-install', { appid: id }), 1500);
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
    else showWindow();
  });
});

// 注册协议（开发环境需要显式带上可执行文件路径）
if (process.defaultApp && process.argv.length >= 2) {
  app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [path.resolve(process.argv[1])]);
} else {
  app.setAsDefaultProtocolClient(PROTOCOL);
}

// macOS 深链接
app.on('open-url', (event, url) => {
  event.preventDefault();
  handleDeepLink(url);
});

app.on('before-quit', () => {
  app.isQuitting = true;
  if (heartbeat) clearInterval(heartbeat);
  if (inboxPoll) clearInterval(inboxPoll);
  if (log) log.flush();
});

app.on('window-all-closed', () => {
  // 有托盘时保持后台运行；无托盘（如某些 Linux 环境）时正常退出
  if (process.platform !== 'darwin' && !tray) app.quit();
});
