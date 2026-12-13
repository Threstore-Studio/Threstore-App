'use strict';

/**
 * 社区视图
 * ------------------------------------------------------------------
 * 左侧是游戏中心（hub）列表，右侧按板块展示讨论 / 指南 / 创意工坊条目。
 * 数据由 /api/client/v1/community 提供。
 */

window.TS = window.TS || {};

(function (TS) {
  const { $, $$, escapeHtml, cover, bindCovers, relTime } = TS.util;

  const viewState = { section: 'discuss', appid: null };
  let cache = {};

  function cacheKey() {
    return `${viewState.section}:${viewState.appid || 'all'}`;
  }

  async function load(force) {
    const key = cacheKey();
    if (!force && cache[key]) return cache[key];
    const data = await window.api.community({
      section: viewState.section,
      appid: viewState.appid || undefined,
    });
    cache[key] = data;
    return data;
  }

  function hubList(hubs, current) {
    if (!hubs || !hubs.length) return '<div class="dim" style="font-size:12px;padding:8px">暂无社区</div>';
    return `
      <button class="hub-item ${!current ? 'active' : ''}" data-hub="">
        <div class="cover" data-label="ALL"></div>
        <div>
          <div class="hub-name">全部社区</div>
          <div class="hub-meta">所有游戏的讨论</div>
        </div>
      </button>
      ${hubs.map((h) => `
        <button class="hub-item ${String(current) === String(h.appid) ? 'active' : ''}" data-hub="${h.appid}">
          ${cover(h.capsule, String(h.name || '').slice(0, 2))}
          <div>
            <div class="hub-name">${escapeHtml(h.name)}</div>
            <div class="hub-meta">${h.topics || 0} 个主题</div>
          </div>
        </button>`).join('')}`;
  }

  function itemsHtml(data) {
    const items = data.items || [];
    if (!items.length) {
      return `<div class="empty"><strong>这个板块还没有内容</strong>
        <p>到网页端社区发一个主题，客户端会同步显示。</p></div>`;
    }
    if (viewState.section === 'workshop') {
      return `<div class="grid">${items.map((it) => `
        <article class="game-card">
          ${cover(it.cover || it.capsule || it.image, String(it.title || '').slice(0, 2))}
          <div class="game-card-body">
            <div class="game-card-title">${escapeHtml(it.title || '未命名作品')}</div>
            <div class="game-card-row">
              <span class="game-card-dev">${escapeHtml(it.author || it.nickname || '')}</span>
              <span class="dim" style="font-size:11px">${it.subs || it.subscribers || ''}</span>
            </div>
          </div>
        </article>`).join('')}</div>`;
    }
    return `<div class="topic-list">${items.map((it) => `
      <article class="topic-item">
        <div class="topic-main">
          <div class="topic-title">${escapeHtml(it.title || '无标题')}</div>
          <div class="topic-sub">
            ${escapeHtml(it.nickname || it.author || '匿名')}
            ${it.game || it.gname ? ' · ' + escapeHtml(it.game || it.gname) : ''}
            ${it.date ? ' · ' + escapeHtml(relTime(it.date)) : ''}
          </div>
        </div>
        <span class="topic-replies">${it.replies != null ? it.replies + ' 回复' : ''}</span>
      </article>`).join('')}</div>`;
  }

  const view = {
    async render(host) {
      host.innerHTML = `
        <div class="page">
          <div class="page-head">
            <div><h2 class="page-title">社区</h2><p class="page-sub">讨论、指南与创意工坊</p></div>
            <div class="page-actions">
              <button class="btn btn-ghost btn-sm" id="communityRefresh">刷新</button>
            </div>
          </div>
          <div class="community-layout">
            <aside><div class="hub-list" id="hubList"><div class="skeleton" style="height:60px"></div></div></aside>
            <section>
              <div class="lib-toolbar" style="margin-bottom:14px">
                <button class="chip ${viewState.section === 'discuss' ? 'active' : ''}" data-section="discuss">讨论</button>
                <button class="chip ${viewState.section === 'guides' ? 'active' : ''}" data-section="guides">指南</button>
                <button class="chip ${viewState.section === 'workshop' ? 'active' : ''}" data-section="workshop">创意工坊</button>
                <div class="spacer"></div>
                <span class="dim" id="communityTitle" style="font-size:12px"></span>
              </div>
              <div id="communityItems"><div class="skeleton" style="height:200px"></div></div>
            </section>
          </div>
        </div>`;

      this.bind(host);
      await this.loadInto(host);
    },

    bind(host) {
      $$('[data-section]', host).forEach((btn) => {
        btn.addEventListener('click', async () => {
          viewState.section = btn.dataset.section;
          $$('[data-section]', host).forEach((b) => b.classList.toggle('active', b === btn));
          await view.loadInto(host);
        });
      });
      const refresh = $('#communityRefresh', host);
      if (refresh) {
        refresh.addEventListener('click', async () => {
          cache = {};
          await view.loadInto(host);
        });
      }
    },

    async loadInto(host) {
      let data;
      try {
        data = await load();
      } catch (e) {
        $('#communityItems', host).innerHTML = `<div class="empty"><strong>加载失败</strong><p>${escapeHtml(e.message)}</p></div>`;
        return;
      }

      const hubHost = $('#hubList', host);
      hubHost.innerHTML = hubList(data.hubs, viewState.appid);
      bindCovers(hubHost);
      $$('[data-hub]', hubHost).forEach((btn) => {
        btn.addEventListener('click', async () => {
          viewState.appid = btn.dataset.hub ? Number(btn.dataset.hub) : null;
          await view.loadInto(host);
        });
      });

      const title = $('#communityTitle', host);
      if (title) title.textContent = data.game ? `当前：${data.game}` : '全部游戏';

      const itemsHost = $('#communityItems', host);
      itemsHost.innerHTML = itemsHtml(data);
      bindCovers(itemsHost);
    },
  };

  TS.views = TS.views || {};
  TS.views.community = view;
}(window.TS));
