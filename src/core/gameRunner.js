'use strict';

/**
 * 游戏进程管理
 * ------------------------------------------------------------------
 * 负责真实启动/关闭游戏，并统计本次游玩时长（Steam 的 playtime 就是这么来的）。
 * 进程退出时发出事件，由主进程折算成分钟数上报服务端、同时写入本地清单。
 */

const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const path = require('path');

class GameRunner extends EventEmitter {
  /**
   * @param {object} opts
   * @param {object} [opts.logger]
   */
  constructor(opts = {}) {
    super();
    this.logger = opts.logger || null;
    this.running = {}; // appid -> { child, startedAt, exePath }
  }

  /**
   * 启动游戏。
   * @param {number} appid
   * @param {object} cfg { exePath, args, cwd, name }
   * @returns {{appid:number,pid:number,startedAt:number}}
   */
  launch(appid, cfg) {
    if (this.running[appid]) {
      throw new Error('该游戏已经在运行中。');
    }
    const exePath = cfg.exePath;
    if (!exePath) throw new Error('找不到可执行文件，请检查安装是否完整。');

    const args = cfg.args ? String(cfg.args).split(' ').filter(Boolean) : [];
    const cwd = cfg.cwd || path.dirname(exePath);

    let child;
    try {
      child = spawn(exePath, args, {
        cwd,
        stdio: 'ignore',
        shell: false,
        detached: false,
      });
    } catch (e) {
      throw new Error(`启动失败：${e.message}`);
    }

    // spawn 的失败是异步的（ENOENT 等），这里转为同步可读的错误
    let spawnError = null;
    child.once('error', (e) => {
      spawnError = e;
      this.logger && this.logger.error('游戏进程启动失败', { appid, error: e.message });
      delete this.running[appid];
      this.emit('error', { appid, error: `启动失败：${e.message}` });
    });

    if (spawnError) throw spawnError;

    const startedAt = Date.now();
    this.running[appid] = { child, startedAt, exePath };
    this.logger && this.logger.info('游戏已启动', { appid, pid: child.pid, exePath });

    child.on('exit', (code, signal) => {
      const info = this.running[appid];
      if (!info) return;
      const minutes = Math.max(1, Math.round((Date.now() - info.startedAt) / 60000));
      delete this.running[appid];
      this.logger && this.logger.info('游戏已退出', { appid, code, signal, minutes });
      this.emit('exit', { appid, minutes, code, signal });
    });

    this.emit('start', { appid, pid: child.pid, startedAt });
    return { appid, pid: child.pid, startedAt };
  }

  /** 请求关闭：先 SIGTERM，10 秒后仍未退出则 SIGKILL */
  stop(appid) {
    const info = this.running[appid];
    if (!info) return false;
    try {
      info.child.kill('SIGTERM');
    } catch (_e) {
      info.child.kill();
    }
    const killer = setTimeout(() => {
      try { info.child.kill('SIGKILL'); } catch (_e) { /* ignore */ }
    }, 10000);
    if (killer.unref) killer.unref();
    return true;
  }

  isRunning(appid) {
    return Boolean(this.running[appid]);
  }

  /** 以分钟为单位的当前游玩时长（运行中任务用） */
  playingMinutes(appid) {
    const info = this.running[appid];
    if (!info) return 0;
    return Math.max(0, Math.floor((Date.now() - info.startedAt) / 60000));
  }

  getRunning() {
    return Object.keys(this.running).map((id) => ({
      appid: Number(id),
      pid: this.running[id].child.pid,
      startedAt: this.running[id].startedAt,
      minutes: this.playingMinutes(Number(id)),
    }));
  }

  /** 退出客户端时清理所有游戏进程（可配置为保留，这里默认关闭） */
  stopAll() {
    Object.keys(this.running).forEach((id) => this.stop(Number(id)));
  }
}

module.exports = { GameRunner };
