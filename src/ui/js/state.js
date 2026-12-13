'use strict';

/**
 * 前端共享状态与事件总线
 * ------------------------------------------------------------------
 * 视图只读这里的数据，通过 TS.bus 订阅变化；所有写入都集中在 app.js 的
 * refresh* 函数里，避免多个视图各自维护副本导致状态不一致。
 */

window.TS = window.TS || {};

(function (TS) {
  const state = {
    route: 'store',
    routeParams: {},
    user: null,
    library: [],
    installed: [],
    favorites: [],
    recent: [],
    queue: { entries: [], maxConcurrent: 1, maxSpeedBps: 0 },
    social: null,
    notifications: [],
    settings: {},
    appInfo: {},
    searchTerm: '',
    detailAppid: null,
    searchBusy: false,
  };

  const handlers = {};

  function on(event, fn) {
    (handlers[event] = handlers[event] || []).push(fn);
    return () => {
      handlers[event] = (handlers[event] || []).filter((f) => f !== fn);
    };
  }

  function emit(event, payload) {
    (handlers[event] || []).slice().forEach((fn) => {
      try { fn(payload); } catch (e) { console.error('事件处理失败', event, e); }
    });
  }

  // ---------------- 派生查询 ----------------

  function gameById(appid) {
    return state.library.find((g) => String(g.appid) === String(appid)) || null;
  }

  function installedInfo(appid) {
    return state.installed.find((i) => String(i.appid) === String(appid)) || null;
  }

  function isInstalled(appid) {
    return Boolean(installedInfo(appid));
  }

  function isFavorite(appid) {
    return state.favorites.some((id) => String(id) === String(appid));
  }

  function queueEntry(appid) {
    return (state.queue.entries || []).find((e) => String(e.appid) === String(appid)) || null;
  }

  /** 是否有进行中的下载（含排队/暂停），用于顶部徽标 */
  function activeDownloads() {
    return (state.queue.entries || []).filter(
      (e) => e.status === 'downloading' || e.status === 'queued' || e.status === 'paused');
  }

  function runningGame() {
    const r = state.queue.running || [];
    return r.length ? r[0] : null;
  }

  /** 未读消息总数（好友） */
  function unreadMessages() {
    if (!state.social || !Array.isArray(state.social.friends)) return 0;
    return state.social.friends.reduce((sum, f) => sum + (f.unread || 0), 0);
  }

  TS.state = state;
  TS.bus = { on, emit };
  TS.query = { gameById, installedInfo, isInstalled, isFavorite, queueEntry, activeDownloads, runningGame, unreadMessages };
}(window.TS));
