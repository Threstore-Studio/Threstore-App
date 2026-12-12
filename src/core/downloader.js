'use strict';

/**
 * Steam 式下载引擎
 * ------------------------------------------------------------------
 * 设计目标（对齐 Steam Pipe 的核心思路，但用标准 HTTP/Range 实现）：
 *   1. 分片并发：把文件切成固定大小的 chunk，多个连接并行下载不同区间
 *   2. 断点续传：每个 chunk 的完成状态落盘，中断后只补未完成的部分
 *   3. 失败重试：单个 chunk 失败独立重试（指数退避），不影响其它 chunk
 *   4. 完整性校验：下载完成后计算 SHA-256，供上层写入清单做增量检测
 *   5. 可控：支持暂停 / 恢复 / 取消，进度通过事件上报
 *
 * 只使用 Node 内置模块，不依赖任何第三方库，便于独立测试。
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { EventEmitter } = require('events');

/** 将字节数格式化为可读字符串（仅用于日志/进度展示） */
function humanBytes(n) {
  if (!Number.isFinite(n) || n < 0) return '?';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

/**
 * 分片下载任务。
 * 事件：
 *   - 'progress'  { downloaded, total, percent, speed, chunksDone, chunksTotal }
 *   - 'chunk-done' { index }
 *   - 'state'     'downloading' | 'paused' | 'verifying' | 'done'
 *   - 'done'      { path, bytes, sha256 }
 *   - 'error'     Error
 */
class DownloadTask extends EventEmitter {
  /**
   * @param {object} opts
   * @param {string} opts.url         下载地址
   * @param {string} opts.dest        目标文件完整路径
   * @param {number} opts.total       文件总字节数（来自 API 的 build.bytes）
   * @param {string} [opts.stateFile] 断点状态文件路径，默认 dest + '.state.json'
   * @param {number} [opts.chunkSize] 分片大小，默认 4MB
   * @param {number} [opts.concurrency] 并发数，默认 6（Steam 常见 4~8 连接）
   * @param {number} [opts.retries]   单分片最大重试次数，默认 5
   * @param {object} [opts.headers]   额外请求头（如 Authorization）
   * @param {string} [opts.expectSha256] 期望的 SHA-256，提供则完成后强制校验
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
    this.active = 0;
    this.queue = [];
    this.lastReport = 0;
    this.windowBytes = 0;
    this.windowStart = 0;
  }

  /** 计算第 index 个分片的 [start, end] 字节区间（含端点） */
  chunkRange(index) {
    const start = index * this.chunkSize;
    const end = Math.min(start + this.chunkSize, this.total) - 1;
    return { start, end, length: end - start + 1 };
  }

  /** 读取断点状态；校验分片数量一致才采用，否则视为全新下载 */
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
    // 确保 .part 文件预分配到完整大小（稀疏文件，不实际占用全部空间）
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

  /**
   * 下载单个分片：Range 请求 + 校验长度 + 写入 .part 对应偏移。
   * 返回 Promise，失败时 reject（由调度器负责重试）。
   */
  downloadChunk(index, attempt) {
    return new Promise((resolve, reject) => {
      const { start, end, length } = this.chunkRange(index);
      const headers = Object.assign({}, this.headers, { Range: `bytes=${start}-${end}` });
      const mod = this.url.startsWith('https:') ? https : http;

      const req = mod.get(this.url, { headers }, (res) => {
        // 只接受 206 Partial Content；若服务端忽略 Range 返回 200 则报错重试
        if (res.statusCode !== 206) {
          res.resume();
          return reject(new Error(`分片 ${index} 收到状态码 ${res.statusCode}，期望 206`));
        }
        const chunks = [];
        let received = 0;
        res.on('data', (buf) => {
          if (this.cancelled) {
            req.destroy();
            return;
          }
          chunks.push(buf);
          received += buf.length;
          if (received > length) {
            req.destroy();
            reject(new Error(`分片 ${index} 数据超出预期长度`));
          }
        });
        res.on('end', () => {
          if (this.cancelled) return reject(new Error('_aborted'));
          if (received !== length) {
            return reject(new Error(`分片 ${index} 长度不符：${received}/${length}`));
          }
          // 写入 .part 的指定偏移，互不干扰（各分片写不同区间）
          const data = Buffer.concat(chunks);
          const fd = fs.openSync(this.partFile, 'r+');
          try {
            fs.writeSync(fd, data, 0, data.length, start);
          } finally {
            fs.closeSync(fd);
          }
          resolve({ index, length });
        });
        res.on('error', reject);
      });
      req.on('error', reject);
      req.setTimeout(30000, () => req.destroy(new Error(`分片 ${index} 请求超时（第 ${attempt} 次）`)));
    });
  }

  /** 上报进度（节流：每 200ms 一次） */
  report() {
    const now = Date.now();
    if (now - this.lastReport < 200) return;
    this.lastReport = now;
    const elapsed = (now - this.windowStart) / 1000 || 1;
    const speed = this.windowBytes / elapsed;
    this.windowBytes = 0;
    this.windowStart = now;
    this.emit('progress', {
      downloaded: this.downloadedBytes,
      total: this.total,
      percent: this.total ? (this.downloadedBytes / this.total) * 100 : 0,
      chunksDone: this.chunksDone,
      chunkCount: this.chunkCount,
      speedBps: Math.round(speed),
    });
  }

  /** 工作线程：不断从队列取分片下载，带指数退避重试 */
  async worker() {
    while (this.queue.length > 0 && !this.cancelled) {
      const index = this.queue.shift();
      if (this.done[index]) continue;
      let attempt = 0;
      let ok = false;
      while (attempt <= this.retries && !this.cancelled) {
        if (this.paused) {
          await new Promise((r) => setTimeout(r, 50));
          continue;
        }
        try {
          await this.downloadChunk(index, attempt);
          ok = true;
          break;
        } catch (err) {
          if (err.message === '_aborted') return;
          attempt += 1;
          if (attempt > this.retries) {
            this.emit('error', new Error(`分片 ${index} 下载失败：${err.message}`));
            this.cancelled = true;
            return;
          }
          await new Promise((r) => setTimeout(r, Math.min(2000, 200 * (2 ** attempt))));
        }
      }
      if (!ok || this.cancelled) return;
      this.done[index] = true;
      this.chunksDone += 1;
      this.windowBytes += this.chunkRange(index).length;
      this.downloadedBytes += this.chunkRange(index).length;
      this.emit('chunk-done', { index, chunksDone: this.chunksDone });
      this.saveState();
      this.report();
    }
  }

  /** 校验 .part 文件 SHA-256，校验通过则改名为目标文件 */
  finalize() {
    // 只计算一次哈希：无论是否提供期望值，都写入清单供增量对比
    const sha256 = hashFile(this.partFile);
    if (this.expectSha256 && sha256.toLowerCase() !== this.expectSha256.toLowerCase()) {
      throw new Error(`完整性校验失败：期望 ${this.expectSha256}，实际 ${sha256}`);
    }
    fs.renameSync(this.partFile, this.dest);
    // 下载完成，清理断点文件
    try { fs.unlinkSync(this.stateFile); } catch (_e) { /* ignore */ }
    return { path: this.dest, bytes: this.total, sha256 };
  }

  /** 启动下载，返回 Promise<{path, bytes, sha256}> */
  start() {
    this.emit('state', 'downloading');
    this.loadState();
    this.windowStart = Date.now();
    // 构建待下载队列（已完成的跳过）
    this.queue = [];
    for (let i = 0; i < this.chunkCount; i += 1) {
      if (!this.done[i]) this.queue.push(i);
    }
    // 若全部已完成，直接校验落盘
    if (this.queue.length === 0) {
      const result = this.finalize();
      this.emit('state', 'done');
      this.emit('done', result);
      return Promise.resolve(result);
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

  pause() { this.paused = true; this.emit('state', 'paused'); }
  resume() { this.paused = false; this.emit('state', 'downloading'); }
  cancel() { this.cancelled = true; this.emit('state', 'cancelled'); }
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

module.exports = { DownloadTask, hashFile };
