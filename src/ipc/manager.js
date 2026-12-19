'use strict';

/**
 * 下载与安装管理器（主进程侧）
 * ------------------------------------------------------------------
 * 把「查询构建信息 → 入队下载 → 校验 → 解压 → 登记清单」串成一条流水线：
 *
 *   api.appAuth → api.appInstall → DownloadQueue → DownloadTask（分片/断点/限速）
 *        → SHA-256 校验 → extractZip → findLaunchTarget → store.markInstalled
 *
 * 安装包如果是 zip（Steam 的 depot 包同理），会真正解压到安装目录，
 * 这样「下载完成」之后游戏是可启动的，而不是只落一个压缩包。
 */

const fs = require('fs');
const path = require('path');
const { DownloadQueue } = require('../core/queue');
const { DownloadTask } = require('../core/downloader');
const { extractZip, findLaunchTarget } = require('../core/extract');
const { GameRunner } = require('../core/gameRunner');

/** 读取文件前 4 字节判断是否为 zip（PK\x03\x04） */
function isZipFile(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(4);
    fs.readSync(fd, buf, 0, 4, 0);
    fs.closeSync(fd);
    return buf[0] === 0x50 && buf[1] === 0x4b;
  } catch (_e) {
    return false;
  }
}

function dirSize(dir) {
  let total = 0;
  const walk = (d) => {
    let list;
    try { list = fs.readdirSync(d, { withFileTypes: true }); } catch (_e) { return; }
    list.forEach((it) => {
      const p = path.join(d, it.name);
      if (it.isDirectory()) walk(p);
      else {
        try { total += fs.statSync(p).size; } catch (_e) { /* ignore */ }
      }
    });
  };
  walk(dir);
  return total;
}

class DownloadManager {
  /**
   * @param {object} opts
   * @param {LocalStore} opts.store
   * @param {ApiClient} opts.api
   * @param {string} opts.installRoot
   * @param {function} opts.emitEvent (channel, payload) => void
   * @param {function} [opts.getCredentials] 返回 {username, password}
   * @param {object} [opts.logger]
   */
  constructor(opts) {
    this.store = opts.store;
    this.api = opts.api;
    this.installRoot = opts.installRoot;
    this.emitEvent = opts.emitEvent || (() => {});
    this.getCredentials = opts.getCredentials || (() => ({}));
    this.logger = opts.logger || null;

    const settings = this.store.getSettings();
    this.queue = new DownloadQueue({
      maxConcurrent: settings.maxConcurrent,
      maxSpeedBps: settings.maxSpeedBps,
      logger: this.logger,
    });
    this.runner = new GameRunner({ logger: this.logger });

    // appid -> 安装所需元数据（下载完成后使用）
    this.pending = {};
    this._bindQueue();
    this._bindRunner();
    this._throttleTimer = null;
    this._remoteTimer = null;   // 服务端进度上报节流
    this._remoteSnapshot = {};  // appid -> 最新进度（上报用）
  }

  // ---------------- 队列事件 → 渲染进程 ----------------

  _bindQueue() {
    const push = () => this._schedulePush();
    this.queue.on('change', () => {
      // 队列结构变化时立即推送，保证 UI 状态同步
      this._pushState();
      this._persistQueue();
    });
    this.queue.on('progress', (view) => {
      this.emitEvent('download-progress', view);
      if (view && view.appid) {
        const meta = this.pending[view.appid] || {};
        this._remoteSnapshot[view.appid] = {
          appid: view.appid, name: meta.name || `应用 ${view.appid}`, phase: 'downloading',
          percent: Math.round(view.percent || 0), received: view.downloaded || 0,
          total: view.total || 0, speed_bps: view.speedBps || 0,
          eta_sec: view.etaSec || 0, status: 'active',
        };
        this._scheduleRemoteReport();
      }
      push();
    });
    this.queue.on('done', (view, result) => {
      this._finishInstall(view.appid, result).catch((e) => {
        this.logger && this.logger.error('安装失败', { appid: view.appid, error: e.message });
        this.emitEvent('download-error', { appid: view.appid, error: e.message });
        this._notify('安装失败', `${view.name}：${e.message}`);
      });
    });
    this.queue.on('failed', (view) => {
      this._reportRemoteFinal(view.appid, 'failed', view.name);
      this.emitEvent('download-error', { appid: view.appid, error: view.error });
      this._notify('下载失败', `${view.name}：${view.error || '未知错误'}`);
    });
  }

  _bindRunner() {
    this.runner.on('start', ({ appid, pid, startedAt }) => {
      this.store.addRecent(appid);
      const game = this._nameOf(appid);
      this.emitEvent('game-started', { appid, pid, startedAt, name: game });
      this._notify('游戏已启动', game);
      this._reportPresence(appid);
    });
    this.runner.on('exit', ({ appid, minutes }) => {
      this.store.markPlayed(appid, minutes);
      this.emitEvent('game-stopped', { appid, minutes });
      this.api.reportState(appid, minutes, true).catch(() => { /* 离线可忽略 */ });
      this._reportPresence(null);
    });
    this.runner.on('error', ({ appid, error }) => {
      this.emitEvent('game-error', { appid, error });
      this._notify('启动失败', error);
    });
  }

  /** 服务端进度上报节流：每 2 秒最多上报一次，避免刷接口 */
  _scheduleRemoteReport() {
    if (this._remoteTimer) return;
    this._remoteTimer = setTimeout(() => {
      this._remoteTimer = null;
      this._flushRemoteReport();
    }, 2000);
  }

  _flushRemoteReport() {
    const items = [];
    for (const appid of Object.keys(this._remoteSnapshot)) items.push(this._remoteSnapshot[appid]);
    if (!items.length || !this.api || this.api.offline || !this.api.accountToken) return;
    this.api.reportDownloads(items).catch(() => { /* 上报失败不影响下载 */ });
  }

  /** 标记某应用下载结束（done/failed/cancelled），立即上报 */
  _reportRemoteFinal(appid, status, name) {
    if (!appid || !this.api || this.api.offline || !this.api.accountToken) return;
    const meta = this.pending[appid] || {};
    const item = {
      appid, name: name || meta.name || `应用 ${appid}`,
      phase: status === 'done' ? 'done' : 'failed',
      percent: status === 'done' ? 100 : (this._remoteSnapshot[appid] || {}).percent || 0,
      received: (this._remoteSnapshot[appid] || {}).received || 0,
      total: (this._remoteSnapshot[appid] || {}).total || 0,
      speed_bps: 0, eta_sec: 0, status,
    };
    this.api.reportDownloads([item]).catch(() => {});
    delete this._remoteSnapshot[appid];
  }

  /** 进度节流：每 300ms 最多推送一次完整快照 */
  _schedulePush() {
    if (this._throttleTimer) return;
    this._throttleTimer = setTimeout(() => {
      this._throttleTimer = null;
      this._pushState();
    }, 300);
  }

  _pushState() {
    this.emitEvent('queue-state', this.queue.getState());
  }

  /** 持久化队列快照，供下次启动恢复展示（不自动续传，交给用户决定） */
  _persistQueue() {
    this.store.saveQueue(this.queue.getState().entries.map((e) => ({
      appid: e.appid, name: e.name, status: e.status, percent: e.percent, total: e.total,
    })));
  }

  // ---------------- 安装流程 ----------------

  /** 确保拿到应用级令牌（用登录时保存的凭据换取） */
  async _ensureAppToken(appid) {
    if (this.api.appTokens[appid]) return;
    const { username, password } = this.getCredentials();
    if (!username || !password) throw new Error('登录凭据已失效，请重新登录后再下载。');
    await this.api.appAuth(username, password, appid);
  }

  /** 某应用可用版本时间线（账号级鉴权），供客户端展示更新/回退列表。 */
  async builds(appid) {
    return this.api.appBuilds(appid);
  }

  /**
   * 安装/更新一个应用（异步入队，立即返回）。
   * @param {number} appid
   * @param {string} [name]
   * @param {number} [bid] 指定要安装/回退到的构建版本 id
   */
  async install(appid, name, bid) {
    const existing = this.queue.entries.find((e) => String(e.appid) === String(appid));
    if (existing) {
      // 已完成/失败/取消的条目可以直接替换；进行中的不允许重复入队
      if (['done', 'failed', 'cancelled'].includes(existing.status)) {
        this.queue.remove(appid);
      } else {
        throw new Error('该应用已在下载队列中。');
      }
    }
    await this._ensureAppToken(appid);
    const info = await this.api.appInstall(appid, bid);
    const build = info.build;
    if (!build) throw new Error('该应用还没有可下载的构建。');

    // 指定 bid 的回退/重装不做"已是最新"跳过：必须真正下载安装目标版本。
    const already = !bid && !this.store.needsUpdate(appid, build.id);
    if (already && this.store.getInstalled(appid) && this.store.getInstalled(appid).launchExe) {
      return { alreadyUpToDate: true, version: build.version };
    }

    const gameDir = path.join(this.installRoot, String(appid));
    fs.mkdirSync(gameDir, { recursive: true });
    const fileName = String(build.filename || `app-${appid}.bin`).replace(/[^\w.\-]/g, '_');
    const dest = path.join(gameDir, fileName);

    // 磁盘空间预检查（Steam 也会在开始前检查可用空间）
    try {
      const free = fs.statfsSync ? fs.statfsSync(gameDir) : null;
      if (free && free.bavail * free.bsize < Number(build.bytes) * 1.2) {
        throw new Error('磁盘剩余空间不足，请清理后重试。');
      }
    } catch (e) {
      if (/磁盘剩余空间不足/.test(e.message)) throw e;
      // statfs 不可用时忽略检查
    }

    const settings = this.store.getSettings();
    const task = new DownloadTask({
      url: this.api.baseUrl + build.download,
      dest,
      total: Number(build.bytes),
      headers: { Authorization: `Bearer ${this.api.appTokens[appid]}` },
      concurrency: settings.chunkConcurrency || 6,
      chunkSize: 2 * 1024 * 1024,
      expectSha256: null,
      limiter: this.queue.limiter, // 共享全局带宽额度
      stateFile: path.join(gameDir, `.${fileName}.state.json`),
    });

    this.pending[appid] = {
      appid,
      name: name || info.name || `应用 ${appid}`,
      build,
      gameDir,
      dest,
      install: info.install || {},
      update: !already,
    };

    this.queue.add({ appid, name: this.pending[appid].name, task });
    this.logger && this.logger.info('已加入下载队列', { appid, bytes: build.bytes, update: !already });
    return { queued: true, version: build.version, bytes: Number(build.bytes) };
  }

  /** 下载完成后的落盘：校验已在 DownloadTask 内完成，这里负责解压与登记 */
  async _finishInstall(appid, result) {
    const meta = this.pending[appid];
    if (!meta) return;
    delete this.pending[appid];

    const { build, gameDir, dest, install, name } = meta;
    let launchExe = '';
    let launchArgs = install.arguments || '';

    if (isZipFile(dest)) {
      const targetDir = path.join(gameDir, 'game');
      // 覆盖安装前清空旧目录，避免残留旧版本文件
      try { fs.rmSync(targetDir, { recursive: true, force: true }); } catch (_e) { /* ignore */ }
      this.emitEvent('install-stage', { appid, stage: 'extracting', percent: 0 });
      if (this._remoteSnapshot[appid]) {
        this._remoteSnapshot[appid].phase = 'extracting';
        this._flushRemoteReport();
      }
      extractZip(dest, targetDir, (done, total) => {
        this.emitEvent('install-stage', { appid, stage: 'extracting', percent: (done / total) * 100 });
      });
      launchExe = findLaunchTarget(targetDir, install.launch) || '';
      try { fs.unlinkSync(dest); } catch (_e) { /* 保留也无害 */ }
      this.emitEvent('install-stage', { appid, stage: 'done', percent: 100 });
    } else {
      launchExe = dest;
    }

    const sizeOnDisk = dirSize(gameDir);
    this.store.markInstalled(appid, {
      buildId: build.id,
      version: build.version,
      sha256: result.sha256,
      bytes: sizeOnDisk || result.bytes,
      path: gameDir,
      launchExe,
      launchArgs,
    });
    this.emitEvent('download-complete', {
      appid, name, version: build.version, launchExe, bytes: sizeOnDisk || result.bytes,
    });
    this._reportRemoteFinal(appid, 'done', name);
    this._notify('安装完成', `${name} ${build.version} 已就绪`);
    // 安装完成后刷新队列快照
    this._pushState();
  }

  // ---------------- 启动游戏 ----------------

  launch(appid) {
    const m = this.store.getInstalled(appid);
    if (!m) throw new Error('该应用尚未安装。');
    const exePath = m.launchExe || findLaunchTarget(m.path || path.join(this.installRoot, String(appid)), '');
    if (!exePath) throw new Error('安装目录里没有找到可执行文件。');
    try { fs.chmodSync(exePath, 0o755); } catch (_e) { /* Windows 忽略 */ }
    return this.runner.launch(appid, {
      exePath,
      args: m.launchArgs || '',
      cwd: path.dirname(exePath),
      name: this._nameOf(appid),
    });
  }

  stop(appid) { return this.runner.stop(appid); }

  // ---------------- 卸载 ----------------

  uninstall(appid) {
    const m = this.store.getInstalled(appid);
    if (this.runner.isRunning(appid)) throw new Error('请先关闭正在运行的游戏。');
    if (m && m.path) {
      try { fs.rmSync(m.path, { recursive: true, force: true }); } catch (e) {
        throw new Error(`删除安装目录失败：${e.message}`);
      }
    }
    this.store.uninstall(appid);
    this.emitEvent('uninstalled', { appid });
    return true;
  }

  // ---------------- 更新检查 ----------------

  /** 检查所有已安装应用是否有新构建；auto 模式下直接入队 */
  async checkUpdates({ auto = false } = {}) {
    const installed = this.store.allInstalled();
    const found = [];
    for (const item of installed) {
      try {
        await this._ensureAppToken(item.appid);
        const info = await this.api.appInstall(item.appid);
        if (info.build && this.store.needsUpdate(item.appid, info.build.id)) {
          found.push({
            appid: item.appid,
            name: this._nameOf(item.appid),
            from: item.version,
            to: info.build.version,
            bytes: Number(info.build.bytes),
          });
        }
      } catch (_e) { /* 单个应用失败不影响整体 */ }
    }
    if (auto && found.length && this._withinUpdateWindow()) {
      for (const f of found) {
        try { await this.install(f.appid, f.name); } catch (_e) { /* ignore */ }
      }
    }
    this.emitEvent('updates-found', found);
    return found;
  }

  /** 是否处于允许自动更新的时段（跨零点也支持） */
  _withinUpdateWindow() {
    const s = this.store.getSettings();
    if (!s.updateWindowEnabled) return true;
    const [sh, sm] = String(s.updateStart || '02:00').split(':').map(Number);
    const [eh, em] = String(s.updateEnd || '08:00').split(':').map(Number);
    const now = new Date();
    const cur = now.getHours() * 60 + now.getMinutes();
    const start = sh * 60 + (sm || 0);
    const end = eh * 60 + (em || 0);
    if (start === end) return true;
    if (start < end) return cur >= start && cur < end;
    return cur >= start || cur < end; // 跨零点
  }

  // ---------------- 状态与设置 ----------------

  setSettings(patch) {
    const s = this.store.patchSettings(patch);
    if (patch.maxConcurrent !== undefined) this.queue.setMaxConcurrent(s.maxConcurrent);
    if (patch.maxSpeedBps !== undefined) this.queue.setRate(s.maxSpeedBps);
    if (patch.downloadDir !== undefined) this.installRoot = s.downloadDir || this.installRoot;
    this._pushState();
    return s;
  }

  getState() {
    return {
      ...this.queue.getState(),
      installing: Object.keys(this.pending).map(Number),
      running: this.runner.getRunning(),
    };
  }

  _nameOf(appid) {
    const meta = this.pending[appid];
    if (meta) return meta.name;
    return `应用 ${appid}`;
  }

  /** 上报在线状态（playing 时带 appid，null 表示回到在线） */
  _reportPresence(appid) {
    if (this.api.offline) return;
    const payload = appid ? { appid, playing: true } : { playing: false };
    this.api.presence(payload).catch(() => { /* 心跳失败不打扰用户 */ });
  }

  _notify(title, body) {
    this.emitEvent('notification', { title, body, at: Date.now() });
  }

  // 兼容旧接口
  pause(appid) { return this.queue.pause(appid); }
  resume(appid) { return this.queue.resume(appid); }
  cancel(appid) { return this.queue.cancel(appid); }
}

module.exports = { DownloadManager };
