'use strict';

/**
 * Electron 主进程入口
 * ------------------------------------------------------------------
 * 职责：创建窗口、注册 IPC、持有 ApiClient / LocalStore / DownloadManager 单例。
 */

const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');
const { ApiClient } = require('./core/api');
const { LocalStore, defaultDataDir } = require('./core/store');
const { DownloadManager } = require('./ipc/manager');

let win = null;
let store = null;
let api = null;
let manager = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 940,
    minHeight: 620,
    backgroundColor: '#0d0d0d',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  // 外链用系统浏览器打开
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

/** 向渲染进程推送事件 */
function emit(channel, payload) {
  if (win && win.webContents) win.webContents.send(channel, payload);
}

function initCore() {
  store = new LocalStore(defaultDataDir());
  api = new ApiClient(store.getConfig('server', 'http://127.0.0.1:5000'));
  api.accountToken = store.getConfig('accountToken', null);
  const installRoot = path.join(defaultDataDir(), 'apps');
  fsMkdir(installRoot);
  manager = new DownloadManager(store, api, installRoot, emit);
}

function fsMkdir(p) { require('fs').mkdirSync(p, { recursive: true }); }

/** 统一包装 IPC：把 async 结果回传，异常转成 {ok:false,error} */
function handle(channel, fn) {
  ipcMain.handle(channel, async (_evt, ...args) => {
    try {
      const data = await fn(...args);
      return { ok: true, data };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });
}

function registerIpc() {
  handle('config:get', () => ({
    server: api.baseUrl,
    loggedIn: Boolean(api.accountToken),
  }));
  handle('config:setServer', (url) => {
    const base = String(url || '').replace(/\/+$/, '');
    if (!/^https?:\/\//.test(base)) throw new Error('请输入 http:// 或 https:// 开头的地址');
    store.setConfig('server', base);
    api.baseUrl = base;
    return { server: base };
  });

  handle('auth:login', async (username, password) => {
    const user = await api.login(username, password);
    store.setConfig('accountToken', api.accountToken);
    store.setConfig('username', username);
    return user;
  });
  handle('auth:register', async (username, password, nickname) => {
    const user = await api.register(username, password, nickname);
    store.setConfig('accountToken', api.accountToken);
    store.setConfig('username', username);
    return user;
  });
  handle('auth:logout', async () => {
    await api.logout();
    store.setConfig('accountToken', null);
    return true;
  });

  handle('library:list', () => api.library());
  handle('library:installed', () => store.allInstalled());
  handle('points:claim', () => api.claimPoints());

  handle('download:install', (appid, username, password) =>
    manager.install(appid, username, password));
  handle('download:pause', (appid) => manager.pause(appid));
  handle('download:resume', (appid) => manager.resume(appid));
  handle('download:cancel', (appid) => manager.cancel(appid));
  handle('download:running', () => manager.getRunning());

  handle('game:reportState', (appid, minutes, installed) =>
    api.reportState(appid, minutes, installed));
  handle('game:uninstall', (appid) => {
    store.uninstall(appid);
    return true;
  });

  handle('cloud:list', (appid) => api.cloudList(appid));
  handle('achievements:list', async (appid, username, password) => {
    if (!api.appTokens[appid]) await api.appAuth(username, password, appid);
    return api.achievements(appid);
  });
}

app.whenReady().then(() => {
  initCore();
  registerIpc();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
