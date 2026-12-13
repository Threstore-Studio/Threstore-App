'use strict';

/**
 * Steam 式下载引擎 v2
 * ------------------------------------------------------------------
 * 对齐 Steam Pipe 的核心思路（用标准 HTTP/Range 实现）：
 *   1. 分片并发：文件切成固定大小 chunk，多连接并行拉取不同 Range 区间
 *   2. 断点续传：每个 chunk 的完成状态落盘，中断后只补未完成部分
 *   3. 失败重试：单 chunk 独立重试（指数退避），不影响其它 chunk
 *   4. 完整性校验：完成后流式计算 SHA-256，不匹配即拒绝落盘
 *   5. 带宽限制：全局令牌桶限速，多个分片/多个任务共享同一额度（同 Steam 的全局限速）
 *   6. 背压正确：用 for-await 消费响应流，限速时自动 pause/resume socket，不会把数据堆进内存
 *
 * 只使用 Node 内置模块，零第三方依赖，便于独立测试。
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { EventEmitter } = require('events');

/** 将字节数格式化为可读字符串（日志/进度展示用） */
function humanBytes(n) {
  if (!Number.isFinite(n) || n < 0) return '?';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 令牌桶限速器（全局共享）
 * ------------------------------------------------------------------
 * 0 或 undefined 表示不限速。所有 DownloadTask 传同一个实例即可实现"总带宽上限"。
 */
class RateLimiter {
  /** @param {number} bytesPerSec 每秒允许的字节数，<=0 表示不限速 */
  constructor(bytesPerSec) {
    this.rate = 0;
    this.tokens = 0;
    this.last = Date.now();
    this.setRate(bytesPerSec);
  }

  setRate(bytesPerSec) {
    const value = Number(bytesPerSec) > 0 ? Number(bytesPerSec) : 0;
    this.rate = value;
    this.tokens = Math.min(this.tokens, value || 0);
    this.last = Date.now();
  }

  get limited() { return this.rate > 0; }

  /**
   * 申请 n 个字节的额度，不足时等待。
   * 单次申请额度上限为 1 秒的量，避免大 chunk 长时间阻塞。
   */
  async consume(n) {
    if (!this.rate) return;
    let remaining = n;
    while (remaining > 0) {
      const slice = Math.min(remaining, this.rate);
      await this._take(slice);
      remaining -= slice;
    }
  }

  async _take(n) {
    for (;;) {
      const now = Date.now();
      const elapsed = (now - this.last) / 1000;
      if (elapsed > 0) {
        this.tokens = Math.min(this.rate, this.tokens + elapsed * this.rate);
        this.last = now;
      }
      if (this.tokens >= n) {
        this.tokens -= n;
        return;
      }
      const waitMs = Math.max(5, Math.min(250, ((n - this.tokens) / this.rate) * 1000));
      await sleep(waitMs);
    }
  }
}

/**
 * 分片下载任务。
 * 事件：
 *   - 'progress'  { downloaded, total, percent, speedBps, etaSec, chunksDone, chunkCount }
 *   - 'chunk-done' { index, chunksDone }
 *   - 'state'     'downloading' | 'paused' | 'verifying' | 'done' | 'cancelled'
 *   - 'done'      { path, bytes, sha256 }
 *   - 'error'     Error
 */
class DownloadTask extends EventEmitter {
  /**
   * @param {object} opts
   * @param {string} opts.url           下载地址
   * @param {string} opts.dest          目标文件完整路径
   * @param {number} opts.total         文件总字节数（来自 API 的 build.bytes）
   * @param {string} [opts.stateFile]   断点状态文件路径，默认 dest + '.state.json'
   * @param {number} [opts.chunkSize]   分片大小，默认 4MB（Steam 用 1MB，整包场景 4MB 更省请求）
   * @param {number} [opts.concurrency] 并发连接数，默认 6（Steam 常见 4~8）
   * @param {number} [opts.retries]     单分片最大重试次数，默认 5
   * @param {object} [opts.headers]     额外请求头（如 Authorization）
   * @param {string} [opts.expectSha256] 期望 SHA-256，提供则完成后强制校验
   * @param {RateLimiter} [opts.limiter] 共享限速器
   */
  constructor(opts) {
    super();
    this.url = opts.url;
    this.dest = opts.dest;
    this.total = opts.total;
    this.chunkSize = opts.chunkSize || 4 * 1024 * 1024;
    this.concurrency = Math.max(1, opts.concurrency || 6);
    this.retries = opts.retries != null ? opts.retries : 5;
    this.headers = opts.headers || {};
    this.expectSha256 = opts.expectSha256 || null;
    this.limiter = opts.limiter || null;
    this.stateFile = opts.stateFile || `${opts.dest}.state.json`;
    this.partFile = `${opts.dest}.part`;

    if (!Number.isInteger(this.total) || this.total <= 0) {
      throw new Error('total 必须是正整数字节数');
    }

    this.chunkCount = Math.ceil(this.total / this.chunkSize);
    // done[i] = true 表示第 i 个分片已完整写入 .part 文件
    this.done = new Array(this.chunkCount).fill(false);
    this.chunksDone = 0;
    this.downloadedBytes = 0;

    this.paused = false;
    this.cancelled = false;
    this.queue = [];
    this.lastReport = 0;
    this.windowBytes = 0;
    this.windowStart = 0;
    this.speedBps = 0;
    this.startedAt = 0;
  }

  /** 计算第 index 个分片的 [start, end] 字节区间（含端点） */
  chunkRange(index) {
    const start = index * this.chunkSize;
    const end = Math.min(start + this.chunkSize, this.total) - 1;
    return { start, end, length: end - start + 1 };
  }

  /** 读取断点状态；校验分片数量与总字节一致才采用，否则视为全新下载 */
  loadState() {
    try {
      const s = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
      if (s.total === this.total && s.chunkSize === this.chunkSize &&
          Array.isArray(s.done) && s.done.length === this.chunkCount) {
        this.done = s.done.slice();
        this.chunksDone = this.done.filter(Boolean).length;
        this.downloadedBytes = this.done.reduce((sum, ok, i) => {
          return sum + (ok ? this.chunkRange(i).length : 0);
        }, 0);
      }
    } catch (_e) {
      // 状态文件不存在或损坏，从头开始
    }
    // 预分配 .part（稀疏文件，不实际占满磁盘）
    if (!fs.existsSync(this.partFile) || fs.statSync(this.partFile).size !== this.total) {
      const fd = fs.openSync(this.partFile, 'w');
      try { fs.ftruncateSync(fd, this.total); } finally { fs.closeSync(fd); }
    }
  }

  /** 保存断点状态（原子写） */
  saveState() {
    const tmp = `${this.stateFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({
      total: this.total,
      chunkSize: this.chunkSize,
      updatedAt: new Date().toISOString(),
      done: this.done,
    }));
    fs.renameSync(tmp, this.stateFile);
  }

  /** 发出请求并等待响应头（body 由调用方消费） */
  _request(headers, index, attempt) {
    return new Promise((resolve, reject) => {
      const mod = this.url.startsWith('https:') ? https : http;
      const req = mod.get(this.url, { headers }, resolve);
      // 空闲超时：限速下载时数据是持续到达的，30s 无数据视为异常
      req.setTimeout(30000, () => req.destroy(new Error(`分片 ${index} 请求超时（第 ${attempt + 1} 次）`)));
      req.on('error', reject);
    });
  }

  /**
   * 下载单个分片：Range 请求 + 流式读取 + 写入 .part 对应偏移。
   * 限速通过共享 limiter 在流读取层面生效，形成正确背压。
   */
  async downloadChunk(index, attempt) {
    const { start, end, length } = this.chunkRange(index);
    const headers = Object.assign({}, this.headers, { Range: `bytes=${start}-${end}` });
    const res = await this._request(headers, index, attempt);

    // 只接受 206 Partial Content；服务端忽略 Range 返回 200 时不能按分片写入
    if (res.statusCode !== 206) {
      res.resume();
      throw new Error(`分片 ${index} 收到状态码 ${res.statusCode}，期望 206`);
    }

    const chunks = [];
    let received = 0;
    for await (const buf of res) {
      if (this.cancelled) {
        res.destroy();
        throw new Error('_aborted');
      }
      if (this.paused) {
        // 暂停立即生效：丢弃当前分片已接收的数据，由 worker 放回队列稍后重下
        res.destroy();
        throw new Error('_paused');
      }
      if (this.limiter) await this.limiter.consume(buf.length);
      chunks.push(buf);
      received += buf.length;
      this.windowBytes += buf.length;
      if (received > length) {
        res.destroy();
        throw new Error(`分片 ${index} 数据超出预期长度`);
      }
    }

    if (this.cancelled) throw new Error('_aborted');
    if (received !== length) {
      throw new Error(`分片 ${index} 长度不符：${received}/${length}`);
    }

    // 各分片写不同区间，互不干扰
    const data = Buffer.concat(chunks);
    const fd = fs.openSync(this.partFile, 'r+');
    try {
      fs.writeSync(fd, data, 0, data.length, start);
    } finally {
      fs.closeSync(fd);
    }
    return { index, length };
  }

  /** 上报进度（节流：每 200ms 一次） */
  report() {
    const now = Date.now();
    if (now - this.lastReport < 200) return;
    this.lastReport = now;
    const elapsed = (now - this.windowStart) / 1000 || 1;
    this.speedBps = Math.round(this.windowBytes / elapsed);
    this.windowBytes = 0;
    this.windowStart = now;
    const remaining = Math.max(0, this.total - this.downloadedBytes);
    this.emit('progress', {
      downloaded: this.downloadedBytes,
      total: this.total,
      percent: this.total ? (this.downloadedBytes / this.total) * 100 : 0,
      chunksDone: this.chunksDone,
      chunkCount: this.chunkCount,
      speedBps: this.speedBps,
      etaSec: this.speedBps > 0 ? Math.round(remaining / this.speedBps) : null,
    });
  }

  /** 暂停期间阻塞当前 worker，恢复后继续；不新建连接，避免并发数翻倍 */
  async _waitIfPaused() {
    while (this.paused && !this.cancelled) {
      await sleep(100);
    }
  }

  /** 工作线程：不断从队列取分片下载，带指数退避重试 */
  async worker() {
    while (this.queue.length > 0 && !this.cancelled) {
      await this._waitIfPaused();
      if (this.cancelled) return;
      const index = this.queue.shift();
      if (this.done[index]) continue;

      let attempt = 0;
      let ok = false;
      let pausedOut = false;
      while (attempt <= this.retries && !this.cancelled) {
        await this._waitIfPaused();
        if (this.cancelled) return;
        try {
          await this.downloadChunk(index, attempt);
          ok = true;
          break;
        } catch (err) {
          if (err.message === '_aborted') return;
          if (err.message === '_paused') {
            // 不消耗重试次数，直接把分片放回队首
            pausedOut = true;
            break;
          }
          attempt += 1;
          if (attempt > this.retries) {
            this.cancelled = true;
            this.emit('error', new Error(`分片 ${index} 下载失败：${err.message}`));
            return;
          }
          await sleep(Math.min(4000, 200 * (2 ** attempt)));
        }
      }

      if (pausedOut) {
        this.queue.unshift(index);
        continue;
      }
      if (!ok || this.cancelled) return;

      this.done[index] = true;
      this.chunksDone += 1;
      this.downloadedBytes += this.chunkRange(index).length;
      this.emit('chunk-done', { index, chunksDone: this.chunksDone });
      this.saveState();
      this.report();
    }
  }

  /** 校验 .part 文件 SHA-256，校验通过则改名为目标文件 */
  finalize() {
    this.emit('state', 'verifying');
    // 只计算一次哈希：无论是否提供期望值，都写入清单供增量对比
    const sha256 = hashFile(this.partFile);
    if (this.expectSha256 && sha256.toLowerCase() !== this.expectSha256.toLowerCase()) {
      // 校验不通过：清掉断点状态，避免下次误认为已完成
      try { fs.unlinkSync(this.stateFile); } catch (_e) { /* ignore */ }
      throw new Error(`完整性校验失败：期望 ${this.expectSha256}，实际 ${sha256}`);
    }
    fs.renameSync(this.partFile, this.dest);
    try { fs.unlinkSync(this.stateFile); } catch (_e) { /* ignore */ }
    return { path: this.dest, bytes: this.total, sha256 };
  }

  /** 启动下载，返回 Promise<{path, bytes, sha256}> */
  start() {
    this.emit('state', 'downloading');
    this.startedAt = Date.now();
    this.loadState();
    this.windowStart = Date.now();

    this.queue = [];
    for (let i = 0; i < this.chunkCount; i += 1) {
      if (!this.done[i]) this.queue.push(i);
    }
    // 断点状态显示已全部完成时直接进入校验
    if (this.queue.length === 0) {
      return Promise.resolve().then(() => {
        const result = this.finalize();
        this.emit('state', 'done');
        this.emit('done', result);
        return result;
      });
    }

    const workers = [];
    for (let i = 0; i < Math.min(this.concurrency, this.queue.length); i += 1) {
      workers.push(this.worker());
    }
    return Promise.all(workers).then(() => {
      if (this.cancelled) throw new Error('下载已取消');
      const result = this.finalize();
      this.emit('state', 'done');
      this.emit('done', result);
      return result;
    });
  }

  pause() {
    if (this.cancelled) return;
    this.paused = true;
    this.emit('state', 'paused');
  }

  resume() {
    if (this.cancelled || !this.paused) return;
    // worker 在暂停期间只是阻塞等待，不需要重新拉起
    this.paused = false;
    this.emit('state', 'downloading');
  }

  cancel() {
    this.cancelled = true;
    try { fs.unlinkSync(this.stateFile); } catch (_e) { /* ignore */ }
    this.emit('state', 'cancelled');
  }
}

/** 计算文件 SHA-256（流式，避免大文件占满内存） */
function hashFile(file) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.allocUnsafe(1024 * 1024);
  try {
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

module.exports = { DownloadTask, RateLimiter, hashFile, humanBytes };
