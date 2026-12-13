'use strict';

/**
 * 轻量结构化日志
 * ------------------------------------------------------------------
 * 设计参考客户端软件的常规做法：写文件 + 控制台，按大小滚动，避免长期运行把磁盘写满。
 * 只使用 Node 内置模块。
 */

const fs = require('fs');
const path = require('path');

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const MAX_BYTES = 2 * 1024 * 1024; // 单文件上限 2MB

class Logger {
  /**
   * @param {string} dir  日志目录
   * @param {string} name 文件名前缀
   */
  constructor(dir, name = 'client') {
    this.dir = dir;
    this.name = name;
    this.file = path.join(dir, `${name}.log`);
    this.level = LEVELS.info;
    this.buffer = [];
    this.flushTimer = null;
    try { fs.mkdirSync(dir, { recursive: true }); } catch (_e) { /* ignore */ }
  }

  setLevel(level) {
    if (LEVELS[level]) this.level = LEVELS[level];
  }

  /** 按大小滚动：超过上限时把当前文件改名为 .1，重新开始 */
  _rotate() {
    try {
      if (fs.existsSync(this.file) && fs.statSync(this.file).size > MAX_BYTES) {
        fs.renameSync(this.file, `${this.file}.1`);
      }
    } catch (_e) { /* ignore */ }
  }

  _append(line) {
    this.buffer.push(line);
    if (this.buffer.length >= 20) this.flush();
    else if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => this.flush(), 500);
      if (this.flushTimer.unref) this.flushTimer.unref();
    }
  }

  flush() {
    if (this.flushTimer) { clearTimeout(this.flushTimer); this.flushTimer = null; }
    if (!this.buffer.length) return;
    const text = this.buffer.join('\n') + '\n';
    this.buffer = [];
    this._rotate();
    try { fs.appendFileSync(this.file, text); } catch (_e) { /* ignore */ }
  }

  _write(level, scope, message, extra) {
    if (LEVELS[level] < this.level) return;
    const stamp = new Date().toISOString();
    let tail = '';
    if (extra !== undefined) {
      try {
        tail = ' ' + JSON.stringify(extra);
      } catch (_e) {
        tail = ' [unserializable]';
      }
    }
    const line = `${stamp} ${level.toUpperCase().padEnd(5)} [${scope}] ${message}${tail}`;
    // eslint-disable-next-line no-console
    if (level === 'error') console.error(line); else console.log(line);
    this._append(line);
  }

  /** 生成带作用域的 logger，例如 log.scope('download') */
  scope(name) {
    return {
      debug: (m, e) => this._write('debug', name, m, e),
      info: (m, e) => this._write('info', name, m, e),
      warn: (m, e) => this._write('warn', name, m, e),
      error: (m, e) => this._write('error', name, m, e),
    };
  }

  child(name) { return this.scope(name); }
}

module.exports = { Logger };
