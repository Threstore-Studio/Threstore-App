'use strict';

/**
 * 下载管理器（主进程侧）
 * ------------------------------------------------------------------
 * 负责：把 API 查询、断点续传、清单登记串成完整流程，
 *       并维护运行中的任务表，供 IPC 层调用（暂停/继续/取消）。
 */

const fs = require('fs');
const path = require('path');
const { DownloadTask } = require('../core/downloader');
const { ApiClient } = require('../core/api');

class DownloadManager {
  /**
   * @param {LocalStore} store 本地存储
   * @param {ApiClient} api API 客户端
   * @param {string} installRoot 应用安装根目录
   * @param {function} emitEvent 向渲染进程推送事件的函数 (channel, payload)
   */
  constructor(store, api, installRoot, emitEvent) {
    this.store = store;
    this.api = api;
    this.installRoot = installRoot;
    this.emitEvent = emitEvent || (() => {});
    this.tasks = {}; // appid -> DownloadTask
  }

  /** 下载并安装一个应用；返回 SHA-256 与安装信息 */
  async install(appid, username, password) {
    if (this.tasks[appid]) throw new Error('该应用正在下载中。');

    // 1. 取应用级令牌 + 安装信息（含当前构建）
    if (!this.api.appTokens[appid]) {
      await this.api.appAuth(username, password, appid);
    }
    const info = await this.api.appInstall(appid);
    const build = info.build;
    if (!build) throw new Error('该应用还没有可下载的构建。');
    if (!this.store.needsUpdate(appid, build.id)) {
      return { alreadyUpToDate: true, version: build.version };
    }

    // 2. 准备目录
    const gameDir = path.join(this.installRoot, String(appid));
    fs.mkdirSync(gameDir, { recursive: true });
    const safeName = String(build.filename || `app-${appid}.bin`).replace(/[^\w.\-]/g, '_');
    const dest = path.join(gameDir, safeName);

    // 3. 建立下载任务（分片并发 + 断点续传）
    const task = new DownloadTask({
      url: this.api.baseUrl + build.download,
      dest,
      total: Number(build.bytes),
      headers: { Authorization: `Bearer ${this.api.appTokens[appid]}` },
      concurrency: Math.min(8, Math.max(2, (build.bytes / (4 * 1024 * 1024)) | 0 || 2)),
      expectSha256: null, // 服务端 builds 表暂无哈希字段；下载后计算写入清单
    });
    this.tasks[appid] = task;

    // 4. 事件透传
    task.on('progress', (p) => {
      this.store.setDownload(appid, { appid, percent: p.percent, downloaded: p.downloaded,
        total: p.total, speedBps: p.speedBps, status: 'downloading' });
      this.emitEvent('download-progress', { appid, ...p });
    });
    task.on('state', (state) => this.emitEvent('download-state', { appid, state }));

    // 5. 执行
    try {
      const result = await task.start();
      this.store.markInstalled(appid, {
        buildId: build.id, version: build.version, sha256: result.sha256,
        bytes: result.bytes, path: result.path,
      });
      this.store.clearDownload(appid);
      this.emitEvent('download-complete', { appid, version: build.version });
      return { alreadyUpToDate: false, ...result, version: build.version };
    } finally {
      delete this.tasks[appid];
    }
  }

  pause(appid) { const t = this.tasks[appid]; if (t) t.pause(); }
  resume(appid) { const t = this.tasks[appid]; if (t) t.resume(); }
  cancel(appid) { const t = this.tasks[appid]; if (t) t.cancel(); }

  getRunning() {
    return Object.keys(this.tasks).map((appid) => ({ appid,
      paused: this.tasks[appid].paused, cancelled: this.tasks[appid].cancelled }));
  }
}

module.exports = { DownloadManager };
