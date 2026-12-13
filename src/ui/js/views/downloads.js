'use strict';

/**
 * 下载管理视图
 * ------------------------------------------------------------------
 * 行为对齐 Steam 下载管理：
 *   - 同时下载数、全局限速、全部暂停/继续、清理已完成
 *   - 队列顺序可上下调整（上移 = 更早开始）
 *   - 单项可暂停 / 继续 / 取消 / 移除，失败可重试
 *
 * 进度更新走局部刷新（只改进度条和数字），避免整页重建打断下拉框与输入框。
 */

window.TS = window.TS || {};

(function (TS) {
  const { $, $$, escapeHtml, fmtBytes, fmtSpeed, fmtDuration, icons } = TS.util;

  let signature = '';

  const STATUS_TEXT = {
    queued: '排队中',
    downloading: '下载中',
    paused: '已暂停',
    done: '已完成',
    failed: '失败',
    cancelled: '已取消',
  };

  const SPEED_OPTIONS = [
    [0, '不限速'],
    [1 * 1024 * 1024, '1 MB/s'],
    [2 * 1024 * 1024, '2 MB/s'],
    [5 * 1024 * 1024, '5 MB/s'],
    [10 * 1024 * 1024, '10 MB/s'],
    [20 * 1024 * 1024, '20 MB/s'],
    [50 * 1024 * 1024, '50 MB/s'],
  ];

  function stateText(e) {
    if (e.status === 'downloading' && e.verifying) return '校验中';
    if (e.status === 'downloading') return '下载中';
    if (e.status === 'failed') return `失败 · ${e.error || '未知错误'}`;
    return STATUS_TEXT[e.status] || e.status;
  }

  function stateClass(e) {
    if (e.status === 'done') return 'ok';
    if (e.status === 'failed') return 'err';
    return '';
  }

  function actionsFor(e) {
    const a = [];
    if (e.status === 'downloading') {
      a.push(`<button class="btn btn-ghost btn-sm" data-act="pause" data-appid="${e.appid}">${icons.pause}<span>暂停</span></button>`);
      a.push(`<button class="btn btn-ghost btn-sm" data-act="cancel" data-appid="${e.appid}">取消</button>`);
    } else if (e.status === 'paused') {
      a.push(`<button class="btn btn-primary btn-sm" data-act="resume" data-appid="${e.appid}">继续</button>`);
      a.push(`<button class="btn btn-ghost btn-sm" data-act="cancel" data-appid="${e.appid}">取消</button>`);
    } else if (e.status === 'queued') {
      a.push(`<button class="btn btn-ghost btn-sm" data-act="cancel" data-appid="${e.appid}">取消</button>`);
      a.push(`<button class="btn btn-ghost btn-sm" data-act="up" data-appid="${e.appid}" title="上移">${icons.up}</button>`);
      a.push(`<button class="btn btn-ghost btn-sm" data-act="down" data-appid="${e.appid}" title="下移">${icons.down}</button>`);
    } else if (e.status === 'failed') {
      a.push(`<button class="btn btn-ghost btn-sm" data-act="retry" data-appid="${e.appid}">重试</button>`);
      a.push(`<button class="btn btn-ghost btn-sm" data-act="remove" data-appid="${e.appid}">移除</button>`);
    } else if (e.status === 'done' || e.status === 'cancelled') {
      a.push(`<button class="btn btn-ghost btn-sm" data-act="remove" data-appid="${e.appid}">移除</button>`);
    }
    return a.join('');
  }

  function itemHtml(e, index) {
    const active = e.status === 'downloading' || e.status === 'queued';
    const indeterminate = e.status === 'downloading' && e.verifying;
    const pct = e.verifying ? 100 : (Number(e.percent) || 0);
    return `
      <div class="queue-item ${active ? 'active' : ''} ${e.status === 'done' ? 'done' : ''} ${e.status === 'failed' ? 'failed' : ''}"
           data-appid="${e.appid}">
        <div class="queue-index">${String(index + 1).padStart(2, '0')}</div>
        <div class="queue-main">
          <div class="queue-top">
            <span class="queue-name">${escapeHtml(e.name || ('应用 ' + e.appid))}</span>
            <span class="queue-state ${stateClass(e)}" data-role="state">${escapeHtml(stateText(e))}</span>
          </div>
          <div class="queue-bar ${indeterminate ? 'indeterminate' : ''}">
            <i data-role="bar" style="width:${indeterminate ? 34 : pct}%"></i>
          </div>
          <div class="queue-meta">
            <span data-role="pct">${pct.toFixed(1)}%</span>
            <span data-role="size">${fmtBytes(e.downloaded || 0)} / ${fmtBytes(e.total || 0)}</span>
            <span data-role="speed">${e.status === 'downloading' ? fmtSpeed(e.speedBps) : '—'}</span>
            <span data-role="eta">${e.etaSec != null ? '剩余 ' + fmtDuration(e.etaSec) : ''}</span>
          </div>
        </div>
        <div class="queue-actions">${actionsFor(e)}</div>
      </div>`;
  }

  function summary(queue) {
    const entries = queue.entries || [];
    const downloading = entries.filter((e) => e.status === 'downloading');
    const queued = entries.filter((e) => e.status === 'queued');
    const totalSpeed = downloading.reduce((n, e) => n + (e.speedBps || 0), 0);
    const totalBytes = entries.reduce((n, e) => n + (e.total || 0), 0);
    const doneBytes = entries.reduce((n, e) => n + (e.downloaded || 0), 0);
    const pct = totalBytes ? (doneBytes / totalBytes) * 100 : 0;
    return { downloading: downloading.length, queued: queued.length, totalSpeed, pct };
  }

  function controls(queue) {
    const speed = Number(queue.maxSpeedBps) || 0;
    const options = SPEED_OPTIONS.map(([v, label]) => {
      const sel = (v === speed) || (v === 0 && speed === 0);
      return `<option value="${v}" ${sel ? 'selected' : ''}>${label}</option>`;
    }).join('');
    return `
      <div class="dl-controls">
        <label class="dl-control">同时下载
          <select id="dlConcurrent">
            ${[1, 2, 3, 4, 5, 6].map((n) => `<option value="${n}" ${Number(queue.maxConcurrent) === n ? 'selected' : ''}>${n}</option>`).join('')}
          </select>
        </label>
        <label class="dl-control">带宽上限
          <select id="dlSpeed">${options}</select>
        </label>
        <div class="spacer"></div>
        <button class="btn btn-ghost btn-sm" data-bulk="pause">全部暂停</button>
        <button class="btn btn-ghost btn-sm" data-bulk="resume">全部继续</button>
        <button class="btn btn-ghost btn-sm" data-bulk="clear">清理已完成</button>
      </div>`;
  }

  const view = {
    render(host) {
      const queue = TS.state.queue || { entries: [], maxConcurrent: 1, maxSpeedBps: 0 };
      const s = summary(queue);
      signature = JSON.stringify((queue.entries || []).map((e) => [e.appid, e.status, e.verifying]));

      host.innerHTML = `
        <div class="page">
          <div class="page-head">
            <div>
              <h2 class="page-title">下载</h2>
              <p class="page-sub">
                ${s.downloading} 个进行中 · ${s.queued} 个排队
                ${s.totalSpeed ? ` · 总计 ${fmtSpeed(s.totalSpeed)}` : ''}
              </p>
            </div>
            <div class="page-actions">
              <button class="btn btn-ghost btn-sm" id="dlCheckUpdates">${icons.refresh}<span>检查更新</span></button>
            </div>
          </div>

          ${controls(queue)}

          <div class="queue" id="queueList">
            ${(queue.entries || []).length
              ? queue.entries.map(itemHtml).join('')
              : `<div class="empty"><strong>队列是空的</strong>
                   <p>在游戏库里点「安装」，任务会出现在这里。下载支持分片并发、断点续传与 SHA-256 校验。</p>
                   <button class="btn btn-primary" onclick="TS.router.go('library')">打开游戏库</button>
                 </div>`}
          </div>
        </div>`;

      this.bind(host);
    },

    bind(host) {
      const conc = $('#dlConcurrent', host);
      if (conc) {
        conc.addEventListener('change', async () => {
          try {
            await window.api.patchSettings({ maxConcurrent: Number(conc.value) });
            TS.util.toast(`同时下载数已设为 ${conc.value}`);
          } catch (e) { TS.util.toast(e.message); }
        });
      }
      const speed = $('#dlSpeed', host);
      if (speed) {
        speed.addEventListener('change', async () => {
          try {
            await window.api.patchSettings({ maxSpeedBps: Number(speed.value) });
            TS.util.toast(speed.value === '0' ? '已取消限速' : `已限制为 ${speed.selectedOptions[0].text}`);
          } catch (e) { TS.util.toast(e.message); }
        });
      }

      $$('[data-bulk]', host).forEach((btn) => {
        btn.addEventListener('click', async () => {
          const bulk = btn.dataset.bulk;
          try {
            if (bulk === 'pause') { await window.api.pauseAll(); TS.util.toast('已暂停全部下载'); }
            if (bulk === 'resume') { await window.api.resumeAll(); TS.util.toast('已继续全部下载'); }
            if (bulk === 'clear') { await window.api.clearDownloads(); TS.util.toast('已清理完成项'); }
          } catch (e) { TS.util.toast(e.message); }
        });
      });

      const check = $('#dlCheckUpdates', host);
      if (check) {
        check.addEventListener('click', async () => {
          check.disabled = true;
          try {
            const found = await window.api.checkUpdates(false);
            TS.util.toast(found.length ? `发现 ${found.length} 个更新并已入队` : '没有可用更新');
          } catch (e) { TS.util.toast(e.message); }
          check.disabled = false;
        });
      }

      $$('[data-act]', host).forEach((btn) => {
        btn.addEventListener('click', () => this.action(btn.dataset.act, Number(btn.dataset.appid)));
      });
    },

    async action(act, appid) {
      try {
        if (act === 'pause') await window.api.pause(appid);
        else if (act === 'resume') await window.api.resume(appid);
        else if (act === 'cancel') await window.api.cancel(appid);
        else if (act === 'remove') await window.api.removeDownload(appid);
        else if (act === 'up') await window.api.moveDownload(appid, -1);
        else if (act === 'down') await window.api.moveDownload(appid, 1);
        else if (act === 'retry') {
          const name = (TS.state.queue.entries.find((e) => String(e.appid) === String(appid)) || {}).name;
          await window.api.removeDownload(appid);
          await window.api.install(appid, name);
          TS.util.toast('已重新加入队列');
        }
      } catch (e) { TS.util.toast(e.message); }
    },

    /** 队列变化时的局部更新：结构变了就重渲染，否则只刷进度 */
    onQueue(state) {
      if (!document.getElementById('queueList')) return;
      const sig = JSON.stringify((state.entries || []).map((e) => [e.appid, e.status, e.verifying]));
      if (sig !== signature) {
        TS.router.refresh();
        return;
      }
      (state.entries || []).forEach((e) => {
        const row = document.querySelector(`.queue-item[data-appid="${e.appid}"]`);
        if (!row) return;
        const pct = e.verifying ? 100 : (Number(e.percent) || 0);
        const bar = row.querySelector('[data-role="bar"]');
        const pctEl = row.querySelector('[data-role="pct"]');
        const sizeEl = row.querySelector('[data-role="size"]');
        const speedEl = row.querySelector('[data-role="speed"]');
        const etaEl = row.querySelector('[data-role="eta"]');
        const stateEl = row.querySelector('[data-role="state"]');
        if (bar && !e.verifying) bar.style.width = `${pct}%`;
        if (pctEl) pctEl.textContent = `${pct.toFixed(1)}%`;
        if (sizeEl) sizeEl.textContent = `${fmtBytes(e.downloaded || 0)} / ${fmtBytes(e.total || 0)}`;
        if (speedEl) speedEl.textContent = e.status === 'downloading' ? fmtSpeed(e.speedBps) : '—';
        if (etaEl) etaEl.textContent = e.etaSec != null ? `剩余 ${fmtDuration(e.etaSec)}` : '';
        if (stateEl) {
          stateEl.textContent = stateText(e);
          stateEl.className = `queue-state ${stateClass(e)}`;
        }
      });
    },
  };

  TS.views = TS.views || {};
  TS.views.downloads = view;
}(window.TS));
