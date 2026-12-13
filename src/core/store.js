'use strict';

/**
 * 本地状态存储 v2
 * ------------------------------------------------------------------
 * 单个 JSON 文件持久化，原子写入（写临时文件再 rename）避免崩溃损坏。
 * 分五块：
 *   config   服务器地址、账户令牌、加密后的凭据（用于换取应用级令牌）
 *   settings 用户设置（下载目录、限速、并发、更新时段、界面、托盘、离线模式）
 *   manifest 已安装应用清单（buildId/版本/SHA-256/游玩时长），是增量更新的依据
 *   favorites / recent  库视图的收藏与最近游玩
 *   queue / windowState 队列快照与窗口几何
 *
 * 零第三方依赖。
 */

const fs = require('fs');
const path = require('path');

const STORE_VERSION = 2;

/** 默认设置：数值参考 Steam 客户端的默认行为（同时下载 1 个、不限速） */
const DEFAULT_SETTINGS = {
  downloadDir: '',            // 空表示使用 <dataDir>/apps
  maxConcurrent: 1,           // 同时下载数（Steam 默认 1，其余排队）
  maxSpeedBps: 0,             // 全局带宽上限，0 不限速
  chunkConcurrency: 6,        // 单任务分片并发连接数
  autoUpdate: true,           // 自动更新已安装应用
  updateWindowEnabled: false, // 仅在指定时段自动更新
  updateStart: '02:00',
  updateEnd: '08:00',
  theme: 'dark',              // dark | light
  density: 'comfortable',     // comfortable | compact
  offline: false,             // 离线模式：不请求网络，只用本地清单
  startMinimized: false,
  closeToTray: true,          // 关闭窗口时留在托盘（同 Steam）
  runAtStartup: false,
  notifications: true,
  locale: 'zh',
};

function defaultDataDir() {
  const home = process.env.HOME || process.env.USERPROFILE || require('os').homedir();
  return path.join(home, '.threstore');
}

class LocalStore {
  /** @param {string} rootDir 客户端数据根目录，如 ~/.threstore */
  constructor(rootDir) {
    this.rootDir = rootDir;
    this.file = path.join(rootDir, 'store.json');
    this.data = this._load();
    this._migrate();
    this.save();
  }

  _empty() {
    return {
      version: STORE_VERSION,
      config: {},
      settings: { ...DEFAULT_SETTINGS },
      manifest: {},
      favorites: [],
      recent: [],
      queue: [],
      windowState: {},
    };
  }

  _load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return Object.assign(this._empty(), raw);
    } catch (_e) {
      return this._empty();
    }
  }

  /** 兼容 v1 数据：补齐缺失字段，保留原有 manifest/config */
  _migrate() {
    const d = this.data;
    d.version = STORE_VERSION;
    d.config = d.config || {};
    d.settings = Object.assign({ ...DEFAULT_SETTINGS }, d.settings || {});
    d.manifest = d.manifest || {};
    if (!Array.isArray(d.favorites)) d.favorites = [];
    if (!Array.isArray(d.recent)) d.recent = [];
    if (!Array.isArray(d.queue)) d.queue = [];
    d.windowState = d.windowState || {};
    // 旧清单补游玩时长字段
    Object.keys(d.manifest).forEach((id) => {
      const m = d.manifest[id];
      if (m.playtimeMin == null) m.playtimeMin = 0;
      if (m.lastPlayed == null) m.lastPlayed = null;
    });
  }

  save() {
    fs.mkdirSync(this.rootDir, { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  // ---------------- config ----------------
  getConfig(key, fallback) {
    return Object.prototype.hasOwnProperty.call(this.data.config, key)
      ? this.data.config[key] : fallback;
  }

  setConfig(key, value) {
    this.data.config[key] = value;
    this.save();
  }

  get allConfig() { return { ...this.data.config }; }

  // ---------------- settings ----------------
  getSettings() {
    return { ...DEFAULT_SETTINGS, ...this.data.settings };
  }

  getSetting(key, fallback) {
    const s = this.getSettings();
    return s[key] !== undefined ? s[key] : fallback;
  }

  setSetting(key, value) {
    this.data.settings[key] = value;
    this.save();
  }

  patchSettings(patch) {
    Object.assign(this.data.settings, patch || {});
    this.save();
    return this.getSettings();
  }

  // ---------------- manifest（安装清单 / 增量更新） ----------------
  /** 本地 buildId 与服务端不一致即需要更新 */
  needsUpdate(appid, buildId) {
    const m = this.data.manifest[appid];
    if (!m) return true;
    return String(m.buildId) !== String(buildId);
  }

  markInstalled(appid, info) {
    const prev = this.data.manifest[appid] || {};
    this.data.manifest[appid] = {
      buildId: info.buildId,
      version: info.version || '',
      sha256: info.sha256 || '',
      bytes: info.bytes || 0,
      path: info.path || '',
      launchExe: info.launchExe || prev.launchExe || '',
      launchArgs: info.launchArgs || prev.launchArgs || '',
      installedAt: new Date().toISOString(),
      playtimeMin: prev.playtimeMin || 0,
      lastPlayed: prev.lastPlayed || null,
    };
    this.save();
  }

  /** 累加游玩时长，供库里显示"共 X 小时 / 最近游玩" */
  markPlayed(appid, minutes) {
    const m = this.data.manifest[appid];
    if (!m) return null;
    m.playtimeMin = (m.playtimeMin || 0) + Math.max(0, Math.round(minutes));
    m.lastPlayed = new Date().toISOString();
    this.save();
    return m;
  }

  getInstalled(appid) {
    return this.data.manifest[appid] || null;
  }

  isInstalled(appid) {
    return Boolean(this.data.manifest[appid]);
  }

  uninstall(appid) {
    delete this.data.manifest[appid];
    this.data.favorites = this.data.favorites.filter((id) => String(id) !== String(appid));
    this.save();
  }

  allInstalled() {
    return Object.keys(this.data.manifest).map((id) => ({
      appid: Number(id), ...this.data.manifest[id],
    }));
  }

  // ---------------- 收藏与最近 ----------------
  isFavorite(appid) {
    return this.data.favorites.some((id) => String(id) === String(appid));
  }

  toggleFavorite(appid) {
    if (this.isFavorite(appid)) {
      this.data.favorites = this.data.favorites.filter((id) => String(id) !== String(appid));
      this.save();
      return false;
    }
    this.data.favorites.push(Number(appid));
    this.save();
    return true;
  }

  getFavorites() { return this.data.favorites.slice(); }

  addRecent(appid) {
    this.data.recent = [
      { appid: Number(appid), at: new Date().toISOString() },
      ...this.data.recent.filter((r) => String(r.appid) !== String(appid)),
    ].slice(0, 12);
    this.save();
  }

  getRecent() { return this.data.recent.slice(); }

  // ---------------- 队列快照 ----------------
  saveQueue(entries) {
    this.data.queue = entries;
    this.save();
  }

  loadQueue() { return this.data.queue.slice(); }

  // ---------------- 窗口几何 ----------------
  getWindowState() { return { ...this.data.windowState }; }

  setWindowState(state) {
    this.data.windowState = { ...this.data.windowState, ...state };
    this.save();
  }
}

module.exports = { LocalStore, defaultDataDir, DEFAULT_SETTINGS };
