'use strict';

/**
 * 预加载脚本 v2
 * ------------------------------------------------------------------
 * 在隔离上下文中把受控的 IPC 能力暴露给渲染进程。
 * 渲染进程拿不到 Node / Electron 原生对象，只能调用这里列出的白名单方法。
 */

const { contextBridge, ipcRenderer } = require('electron');

/** 调用主进程并解包 {ok,data}，失败抛出可读错误 */
function call(channel, ...args) {
  return ipcRenderer.invoke(channel, ...args).then((res) => {
    if (!res || res.ok === false) throw new Error(res && res.error ? res.error : '调用失败');
    return res.data;
  });
}

/** 允许订阅的主进程事件（白名单，避免渲染层随意监听） */
const EVENTS = new Set([
  'queue-state', 'download-progress', 'download-complete', 'download-error',
  'install-stage', 'notification', 'navigate', 'deep-link-install',
  'auth-expired', 'presence-ok', 'updates-found', 'game-started', 'game-stopped', 'game-error',
  'uninstalled', 'inbox-updated', 'remote-download-progress', 'sync-status',
]);

function on(channel, callback) {
  if (!EVENTS.has(channel)) throw new Error(`未允许监听的事件：${channel}`);
  const listener = (_evt, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('api', {
  // 基础设施
  call,
  on,
  appInfo: () => call('app:info'),

  // 配置与设置
  getConfig: () => call('config:get'),
  setServer: (url) => call('config:setServer', url),
  getSettings: () => call('settings:get'),
  patchSettings: (patch) => call('settings:patch', patch),

  // 窗口
  minimize: () => call('window:minimize'),
  maximize: () => call('window:maximize'),
  closeWindow: () => call('window:close'),
  hideWindow: () => call('window:hide'),

  // 认证
  login: (u, p) => call('auth:login', u, p),
  register: (u, p, n) => call('auth:register', u, p, n),
  logout: () => call('auth:logout'),
  profile: () => call('auth:profile'),

  // 库
  library: () => call('library:list'),
  installed: () => call('library:installed'),
  toggleFavorite: (appid) => call('library:favorite', appid),
  favorites: () => call('library:favorites'),
  recent: () => call('library:recent'),
  claimPoints: () => call('points:claim'),

  // 商店
  storeHome: () => call('store:home'),
  browse: (params) => call('store:browse', params),
  storeApp: (appid) => call('store:app', appid),
  news: (appid) => call('store:news', appid),

  // 社区
  community: (params) => call('community:list', params),

  // 社交
  social: () => call('social:get'),
  thread: (uid, body) => call('social:thread', uid, body),
  addFriend: (username) => call('social:add', username),
  presence: (payload) => call('social:presence', payload),

  // 下载
  install: (appid, name) => call('download:install', appid, name),
  update: (appid, name) => call('download:update', appid, name),
  // 版本管理：列出可用版本 + 安装/回退到指定版本
  builds: (appid) => call('download:builds', appid),
  installVersion: (appid, name, bid) => call('download:installVersion', appid, name, bid),
  pause: (appid) => call('download:pause', appid),
  resume: (appid) => call('download:resume', appid),
  cancel: (appid) => call('download:cancel', appid),
  removeDownload: (appid) => call('download:remove', appid),
  moveDownload: (appid, delta) => call('download:move', appid, delta),
  clearDownloads: () => call('download:clear'),
  pauseAll: () => call('download:pauseAll'),
  resumeAll: () => call('download:resumeAll'),
  downloadState: () => call('download:state'),
  checkUpdates: (auto) => call('download:checkUpdates', auto),

  // 安装与启动
  launch: (appid) => call('game:launch', appid),
  stopGame: (appid) => call('game:stop', appid),
  runningGames: () => call('game:running'),
  uninstall: (appid) => call('game:uninstall', appid),
  reportState: (appid, minutes, installed) => call('game:reportState', appid, minutes, installed),

  // 云存档与成就
  cloudList: (appid) => call('cloud:list', appid),
  cloudVersions: (appid, name) => call('cloud:versions', appid, name),
  cloudRestore: (appid, name, versionId) => call('cloud:restore', appid, name, versionId),
  achievements: (appid) => call('achievements:list', appid),
  unlockAchievement: (appid, code) => call('achievements:unlock', appid, code),

  // 联动：统一收件箱 / 下载进度 / 动态
  inbox: () => call('inbox:get'),
  inboxRead: (ids) => call('inbox:read', ids),
  remoteDownloads: () => call('inbox:downloads'),
  activity: (page) => call('inbox:activity', page),

  // 系统
  openExternal: (url) => call('shell:open', url),
  showDataDir: () => call('shell:showDataDir'),
});
