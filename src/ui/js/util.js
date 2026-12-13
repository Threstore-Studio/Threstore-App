'use strict';

/**
 * 渲染进程工具函数
 * ------------------------------------------------------------------
 * 无框架、无构建步骤：所有视图通过 window.TS 共享工具与状态。
 */

window.TS = window.TS || {};

(function (TS) {
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  /** 创建元素：el('div', {class:'x'}, [child...]) */
  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach((k) => {
        const v = attrs[k];
        if (v === null || v === undefined || v === false) return;
        if (k === 'class') node.className = v;
        else if (k === 'html') node.innerHTML = v;
        else if (k === 'text') node.textContent = v;
        else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
        else if (k === 'dataset') Object.assign(node.dataset, v);
        else node.setAttribute(k, v);
      });
    }
    (children || []).forEach((c) => {
      if (c == null) return;
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return node;
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function fmtBytes(n) {
    const v = Number(n) || 0;
    if (v < 1024) return `${v} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let i = -1;
    let x = v;
    do { x /= 1024; i += 1; } while (x >= 1024 && i < units.length - 1);
    return `${x.toFixed(x >= 100 ? 0 : 1)} ${units[i]}`;
  }

  const fmtSpeed = (bps) => (!bps ? '—' : `${fmtBytes(bps)}/s`);

  /** 秒 → 1h 12m / 3m 20s */
  function fmtDuration(sec) {
    if (sec == null || !Number.isFinite(sec)) return '—';
    const s = Math.max(0, Math.round(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m ${r}s`;
    return `${r}s`;
  }

  /** 分钟 → 12.5 小时 / 38 分钟 */
  function fmtPlaytime(min) {
    const m = Number(min) || 0;
    if (m <= 0) return '未玩过';
    if (m < 60) return `${m} 分钟`;
    return `${(m / 60).toFixed(1)} 小时`;
  }

  function fmtMoney(cents) {
    const v = (Number(cents) || 0) / 100;
    return `¥${v.toFixed(2)}`;
  }

  /** ISO 时间 → 相对时间（刚刚 / 5 分钟前 / 3 天前 / 日期） */
  function relTime(iso) {
    if (!iso) return '';
    const t = new Date(String(iso).replace(' ', 'T'));
    if (Number.isNaN(t.getTime())) return String(iso).slice(0, 16);
    const diff = (Date.now() - t.getTime()) / 1000;
    if (diff < 60) return '刚刚';
    if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
    if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
    if (diff < 86400 * 7) return `${Math.floor(diff / 86400)} 天前`;
    return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
  }

  function debounce(fn, ms) {
    let t = null;
    return (...args) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...args), ms);
    };
  }

  /** 轻提示 */
  let toastTimer = null;
  function toast(msg) {
    const node = document.getElementById('toast');
    if (!node) return;
    node.textContent = msg;
    node.classList.remove('hidden');
    // 强制重排后加 show，保证过渡生效
    void node.offsetWidth;
    node.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      node.classList.remove('show');
      setTimeout(() => node.classList.add('hidden'), 220);
    }, 2600);
  }

  /**
   * 生成封面块：真实图片 + 加载失败自动回落到渐变占位。
   * data-label 会显示在右下角，作为缺图时的视觉主体。
   */
  function cover(url, label, extraClass) {
    const cls = 'cover' + (extraClass ? ' ' + extraClass : '');
    const text = escapeHtml(String(label || '').slice(0, 3));
    if (!url) return `<div class="${cls}" data-label="${text}"></div>`;
    return `<div class="${cls}" data-label="${text}">
      <img data-cover src="${escapeHtml(url)}" alt="" loading="lazy">
    </div>`;
  }

  /** 给容器内所有 data-cover 图片绑定失败回落 */
  function bindCovers(root) {
    (root || document).querySelectorAll('img[data-cover]').forEach((img) => {
      if (img.dataset.bound) return;
      img.dataset.bound = '1';
      img.addEventListener('error', () => img.classList.add('broken'));
      // 已经加载失败（缓存）时补一次判断
      if (img.complete && img.naturalWidth === 0) img.classList.add('broken');
    });
  }

  /** 图标：用内联 SVG，避免字体/emoji 依赖 */
  const icons = {
    grid: '<svg viewBox="0 0 24 24" class="ico"><rect x="3" y="3" width="7" height="7" rx="1.5"></rect><rect x="14" y="3" width="7" height="7" rx="1.5"></rect><rect x="3" y="14" width="7" height="7" rx="1.5"></rect><rect x="14" y="14" width="7" height="7" rx="1.5"></rect></svg>',
    list: '<svg viewBox="0 0 24 24" class="ico"><path d="M4 6h16"></path><path d="M4 12h16"></path><path d="M4 18h16"></path></svg>',
    play: '<svg viewBox="0 0 24 24" class="ico"><path d="M7 4l12 8-12 8z"></path></svg>',
    download: '<svg viewBox="0 0 24 24" class="ico"><path d="M12 3v12"></path><path d="M7 11l5 5 5-5"></path><path d="M4 21h16"></path></svg>',
    pause: '<svg viewBox="0 0 24 24" class="ico"><path d="M9 5v14"></path><path d="M15 5v14"></path></svg>',
    close: '<svg viewBox="0 0 24 24" class="ico"><path d="M6 6l12 12"></path><path d="M18 6L6 18"></path></svg>',
    up: '<svg viewBox="0 0 24 24" class="ico"><path d="M6 15l6-6 6 6"></path></svg>',
    down: '<svg viewBox="0 0 24 24" class="ico"><path d="M6 9l6 6 6-6"></path></svg>',
    check: '<svg viewBox="0 0 24 24" class="ico"><path d="M4 12l6 6L20 6"></path></svg>',
    star: '<svg viewBox="0 0 24 24" class="ico"><path d="M12 3l2.9 6.2 6.6.8-4.9 4.6 1.3 6.6L12 18l-5.9 3.2 1.3-6.6L2.5 10l6.6-.8z"></path></svg>',
    refresh: '<svg viewBox="0 0 24 24" class="ico"><path d="M20 11a8 8 0 10-2.6 6.4"></path><path d="M20 5v6h-6"></path></svg>',
    trash: '<svg viewBox="0 0 24 24" class="ico"><path d="M4 7h16"></path><path d="M9 7V4h6v3"></path><path d="M6 7l1 13h10l1-13"></path></svg>',
  };

  TS.util = {
    $, $$, el, escapeHtml, fmtBytes, fmtSpeed, fmtDuration, fmtPlaytime, fmtMoney,
    relTime, debounce, toast, cover, bindCovers, icons,
  };
}(window.TS));
