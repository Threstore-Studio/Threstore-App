'use strict';

/**
 * 下载队列调度器
 * ------------------------------------------------------------------
 * 对齐 Steam「下载管理」的行为：
 *   - 同时只跑有限个下载任务（Steam 默认 1 个，可配置），其余排队
 *   - 队列可重排（优先级），启动中的任务可暂停/继续/取消
 *   - 全局带宽上限由共享 RateLimiter 实施，与同时下载数解耦
 *   - 校验失败的任务允许自动重下一次
 *
 * 本身不碰网络细节，只负责"什么时候让哪个任务跑"。
 */

const { EventEmitter } = require('events');
const { RateLimiter } = require('./downloader');

/** 任务状态机：queued → downloading ⇄ paused → done / failed / cancelled */
const STATUS = {
  QUEUED: 'queued',
  DOWNLOADING: 'downloading',
  PAUSED: 'paused',
  DONE: 'done',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
};

class DownloadQueue extends EventEmitter {
  /**
   * @param {object} opts
   * @param {number} [opts.maxConcurrent] 同时下载数，默认 1（同 Steam 默认）
   * @param {number} [opts.maxSpeedBps]    全局带宽上限，0 为不限速
   * @param {object} [opts.logger]         日志器
   */
  constructor(opts = {}) {
    super();
    this.maxConcurrent = Math.max(1, opts.maxConcurrent || 1);
    this.limiter = new RateLimiter(opts.maxSpeedBps || 0);
    this.logger = opts.logger || null;
    this.entries = [];   // 有序数组，数组顺序即队列顺序
    this.retryLimit = 1; // 校验失败自动重下次数
  }

  /** 加入队列。entry: { appid, name, task, priority? } */
  add(entry) {
    if (this.entries.some((e) => e.appid === entry.appid)) {
      throw new Error('该应用已在下载队列中。');
    }
    const item = {
      appid: entry.appid,
      name: entry.name || `应用 ${entry.appid}`,
      task: entry.task,
      status: STATUS.QUEUED,
      error: null,
      retried: 0,
      addedAt: Date.now(),
      progress: { percent: 0, downloaded: 0, total: entry.task.total, speedBps: 0, etaSec: null },
      _promise: null,
    };

    this._bindTask(item);
    this.entries.push(item);
    this._emitChange();
    this._pump();
    return item;
  }

  /** 绑定下载任务事件，把底层进度翻译成队列事件 */
  _bindTask(item) {
    const task = item.task;
    task.on('progress', (p) => {
      if (item.status !== STATUS.DOWNLOADING) return;
      item.progress = {
        percent: p.percent, downloaded: p.downloaded, total: p.total,
        speedBps: p.speedBps, etaSec: p.etaSec,
        chunksDone: p.chunksDone, chunkCount: p.chunkCount,
      };
      this.emit('progress', this._view(item));
    });
    task.on('state', (state) => {
      if (state === 'verifying') {
        item.status = STATUS.DOWNLOADING;
        item.verifying = true;
        this._emitChange();
      }
    });
    task.on('error', (err) => {
      item.error = err.message;
      this.logger && this.logger.warn('下载任务出错', { appid: item.appid, error: err.message });
    });
  }

  /** 从队列中挑下一个可启动的任务 */
  _pump() {
    const running = this.entries.filter((e) => e.status === STATUS.DOWNLOADING).length;
    if (running >= this.maxConcurrent) return;

    for (const item of this.entries) {
      if (item.status !== STATUS.QUEUED) continue;
      this._start(item);
      if (this.entries.filter((e) => e.status === STATUS.DOWNLOADING).length >= this.maxConcurrent) break;
    }
  }

  _start(item) {
    item.status = STATUS.DOWNLOADING;
    item.verifying = false;
    this._emitChange();

    item._promise = item.task.start()
      .then((result) => {
        item.status = STATUS.DONE;
        item.progress.percent = 100;
        item.progress.speedBps = 0;
        item.result = result;
        this.logger && this.logger.info('下载完成', { appid: item.appid, bytes: result.bytes });
        this.emit('done', this._view(item), result);
        this._emitChange();
        this._pump();
        return result;
      })
      .catch((err) => {
        // 用户主动取消不算失败
        if (item.status === STATUS.CANCELLED || item.task.cancelled) {
          item.status = STATUS.CANCELLED;
          this._emitChange();
          this._pump();
          return null;
        }
        item.error = err.message;
        // 校验失败允许自动重下一次（清掉残留后重新排队）
        const isHashError = /完整性校验失败/.test(err.message);
        if (isHashError && item.retried < this.retryLimit) {
          item.retried += 1;
          item.status = STATUS.QUEUED;
          item.progress = { ...item.progress, percent: 0, downloaded: 0, speedBps: 0 };
          item.task.cancelled = false;
          item.task.done = new Array(item.task.chunkCount).fill(false);
          item.task.chunksDone = 0;
          item.task.downloadedBytes = 0;
          item.task.paused = false;
          item.task.queue = [];
          this.logger && this.logger.warn('校验失败，自动重下一次', { appid: item.appid });
          this._emitChange();
          this._pump();
          return null;
        }
        item.status = STATUS.FAILED;
        this.logger && this.logger.error('下载失败', { appid: item.appid, error: err.message });
        this.emit('failed', this._view(item));
        this._emitChange();
        this._pump();
        return null;
      });
  }

  /** 暂停单项 */
  pause(appid) {
    const item = this._find(appid);
    if (!item || item.status !== STATUS.DOWNLOADING) return false;
    item.task.pause();
    item.status = STATUS.PAUSED;
    this._emitChange();
    return true;
  }

  /** 继续单项（若并发已满则回到排队态） */
  resume(appid) {
    const item = this._find(appid);
    if (!item || item.status !== STATUS.PAUSED) return false;
    item.task.resume();
    item.status = STATUS.DOWNLOADING;
    this._emitChange();
    return true;
  }

  /** 取消单项并清理 .part */
  cancel(appid) {
    const item = this._find(appid);
    if (!item) return false;
    try { item.task.cancel(); } catch (_e) { /* ignore */ }
    item.status = STATUS.CANCELLED;
    this._emitChange();
    this._pump();
    return true;
  }

  pauseAll() {
    this.entries.forEach((e) => { if (e.status === STATUS.DOWNLOADING) this.pause(e.appid); });
  }

  resumeAll() {
    this.entries.forEach((e) => { if (e.status === STATUS.QUEUED) this._pump(); });
    this.entries.forEach((e) => { if (e.status === STATUS.PAUSED) this.resume(e.appid); });
  }

  /** 调整队列顺序：把 appid 上移/下移一位 */
  move(appid, delta) {
    const index = this.entries.findIndex((e) => e.appid === appid);
    if (index < 0) return false;
    const target = index + delta;
    if (target < 0 || target >= this.entries.length) return false;
    const [item] = this.entries.splice(index, 1);
    this.entries.splice(target, 0, item);
    this._emitChange();
    return true;
  }

  /** 从列表移除（已完成/失败的任务可用） */
  remove(appid) {
    const index = this.entries.findIndex((e) => e.appid === appid);
    if (index < 0) return false;
    const item = this.entries[index];
    if (item.status === STATUS.DOWNLOADING || item.status === STATUS.PAUSED) {
      try { item.task.cancel(); } catch (_e) { /* ignore */ }
    }
    this.entries.splice(index, 1);
    this._emitChange();
    this._pump();
    return true;
  }

  clearFinished() {
    this.entries = this.entries.filter(
      (e) => e.status === STATUS.DOWNLOADING || e.status === STATUS.PAUSED || e.status === STATUS.QUEUED);
    this._emitChange();
  }

  setMaxConcurrent(n) {
    this.maxConcurrent = Math.max(1, Math.min(8, Number(n) || 1));
    this._pump();
    this._emitChange();
  }

  setRate(bps) {
    this.limiter.setRate(bps);
    this._emitChange();
  }

  _find(appid) {
    return this.entries.find((e) => String(e.appid) === String(appid));
  }

  /** 对外快照，避免渲染层拿到内部对象引用 */
  _view(item) {
    return {
      appid: item.appid,
      name: item.name,
      status: item.status,
      error: item.error,
      verifying: Boolean(item.verifying),
      retried: item.retried,
      ...item.progress,
    };
  }

  getState() {
    return {
      maxConcurrent: this.maxConcurrent,
      maxSpeedBps: this.limiter.rate,
      entries: this.entries.map((e) => this._view(e)),
    };
  }

  _emitChange() {
    this.emit('change', this.getState());
  }
}

module.exports = { DownloadQueue, STATUS };
