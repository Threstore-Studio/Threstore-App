'use strict';

/**
 * 本地状态存储
 * ------------------------------------------------------------------
 * 用 JSON 文件持久化三类数据：
 *   - manifest：每个已安装应用的版本、构建 ID、文件 SHA-256（增量更新依据）
 *   - downloads：进行中的下载任务（断点续传由 downloader 的 .state.json 负责）
 *   - config：服务器地址、登录令牌等
 *
 * 零第三方依赖，原子写入避免崩溃时损坏文件。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

class LocalStore {
  /** @param {string} rootDir 客户端数据根目录，如 ~/.threstore */
  constructor(rootDir) {
    this.rootDir = rootDir;
    this.file = path.join(rootDir, 'store.json');
    this.data = this._load();
  }

  _load() {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (_e) {
      return { manifest: {}, downloads: {}, config: {} };
    }
  }

  save() {
    fs.mkdirSync(this.rootDir, { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  // ---------- config ----------
  getConfig(key, fallback) {
    return Object.prototype.hasOwnProperty.call(this.data.config, key)
      ? this.data.config[key] : fallback;
  }

  setConfig(key, value) {
    this.data.config[key] = value;
    this.save();
  }

  // ---------- manifest（增量更新核心） ----------
  /**
   * 判断某个应用是否需要更新。
   * 依据：本地记录的 buildId 是否与服务端一致；不一致则需重新下载。
   */
  needsUpdate(appid, buildId) {
    const m = this.data.manifest[appid];
    if (!m) return true;
    return String(m.buildId) !== String(buildId);
  }

  /** 下载完成后登记：版本、构建号、SHA-256、安装路径 */
  markInstalled(appid, info) {
    this.data.manifest[appid] = {
      buildId: info.buildId,
      version: info.version || '',
      sha256: info.sha256 || '',
      bytes: info.bytes || 0,
      path: info.path || '',
      installedAt: new Date().toISOString(),
    };
    this.save();
  }

  getInstalled(appid) {
    return this.data.manifest[appid] || null;
  }

  isInstalled(appid) {
    return Boolean(this.data.manifest[appid]);
  }

  uninstall(appid) {
    delete this.data.manifest[appid];
    this.save();
  }

  allInstalled() {
    return Object.keys(this.data.manifest).map((id) => ({
      appid: Number(id), ...this.data.manifest[id],
    }));
  }

  // ---------- downloads ----------
  setDownload(appid, info) {
    this.data.downloads[appid] = { ...info, updatedAt: new Date().toISOString() };
    this.save();
  }

  getDownloads() {
    return this.data.downloads;
  }

  clearDownload(appid) {
    delete this.data.downloads[appid];
    this.save();
  }
}

/** 获取默认数据目录（跨平台） */
function defaultDataDir() {
  const home = process.env.HOME || process.env.USERPROFILE || require('os').homedir();
  return path.join(home, '.threstore');
}

module.exports = { LocalStore, defaultDataDir };
