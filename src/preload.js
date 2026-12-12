'use strict';

/**
 * 预加载脚本：在隔离上下文中安全暴露受控的 IPC 接口给渲染进程。
 * 渲染进程不能直接访问 Node / Electron，只能通过 window.api 调用白名单方法。
 */

const { contextBridge, ipcRenderer } = require('electron');

/** 调用主进程的 handle，统一解包 {ok, data} */
function call(channel, ...args) {
  return ipcRenderer.invoke(channel, ...args).then((res) => {
    if (!res || res.ok === false) throw new Error(res && res.error ? res.error : '调用失败');
    return res.data;
  });
}

/** 监听主进程推送的事件 */
function on(channel, callback) {
  ipcRenderer.on(channel, (_evt, payload) => callback(payload));
}

contextBridge.exposeInMainWorld('api', {
  call,
  on,
  // 配置
  getConfig: () => call('config:get'),
  setServer: (url) => call('config:setServer', url),
  // 认证
  login: (u, p) => call('auth:login', u, p),
  register: (u, p, n) => call('auth:register', u, p, n),
  logout: () => call('auth:logout'),
  // 库与点数
  library: () => call('library:list'),
  installed: () => call('library:installed'),
  claimPoints: () => call('points:claim'),
  // 下载
  install: (appid, u, p) => call('download:install', appid, u, p),
  pause: (appid) => call('download:pause', appid),
  resume: (appid) => call('download:resume', appid),
  cancel: (appid) => call('download:cancel', appid),
  // 游戏
  reportState: (appid, minutes, installed) => call('game:reportState', appid, minutes, installed),
  uninstall: (appid) => call('game:uninstall', appid),
  cloudList: (appid) => call('cloud:list', appid),
  achievements: (appid, u, p) => call('achievements:list', appid, u, p),
});
