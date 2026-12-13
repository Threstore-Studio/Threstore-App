'use strict';

/**
 * 商店视图
 * ------------------------------------------------------------------
 * 首页按服务端提供的四个分组（精选 / 新品 / 热销 / 特别优惠）横向排布；
 * 顶部 hero 取「精选」第一条作为主推位；搜索时切换为结果网格。
 */

window.TS = window.TS || {};

(function (TS) {
  const { $, escapeHtml, cover, bindCovers } = TS.util;

  let cache = null;       // { at, data }
  const TTL = 5 * 60 * 1000;

  /** 商店卡片 HTML（库里也复用同一套视觉） */
  function storeCard(g) {
    const discount = Number(g.discount) || 0;
    const label = String(g.name || '').replace(/\s+/g, '').slice(0, 2);
    const price = g.coming_soon
      ? '<span class="dim">即将推出</span>'
      : (g.price_text === '免费'
        ? '<span class="price price-free">免费</span>'
        : `<span class="price">${escapeHtml(g.price_text || '')}</span>`);
    return `
      <article class="game-card" data-appid="${g.appid}" tabindex="0">
        ${discount > 0 ? `<span class="discount-badge">-${discount}%</span>` : ''}
        ${g.owned ? '<span class="owned-badge">已拥有</span>' : ''}
        ${cover(g.capsule || g.header, label)}
        <div class="game-card-body">
          <div class="game-card-title">${escapeHtml(g.name)}</div>
          <div class="game-card-row">
            <span class="game-card-dev">${escapeHtml(g.developer || '')}</span>
            ${price}
          </div>
        </div>
      </article>`;
  }

  function heroHtml(g) {
    if (!g) return '';
    const owned = g.owned;
    return `
      <section class="hero" data-appid="${g.appid}">
        <div class="hero-media">
          <img data-cover src="${escapeHtml(g.header || '')}" alt="">
        </div>
        <div class="hero-body">
          <div class="hero-kicker">${owned ? '已拥有 · 精选推荐' : '精选推荐'}</div>
          <h2 class="hero-title">${escapeHtml(g.name)}</h2>
          <p class="hero-desc">${escapeHtml(g.short_desc || '')}</p>
          <div class="hero-meta">
            ${(g.tags || []).slice(0, 3).map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join('')}
            <span class="price ${g.price_text === '免费' ? 'price-free' : ''}">${escapeHtml(g.price_text || '')}</span>
          </div>
          <div class="hero-actions">
            <button class="btn btn-primary" data-hero-action="${owned ? 'open' : 'detail'}" data-appid="${g.appid}">
              ${owned ? '查看详情' : '浏览详情'}
            </button>
            <button class="btn btn-ghost" data-open-web="${g.appid}">在浏览器中打开</button>
          </div>
        </div>
      </section>`;
  }

  function railHtml(row) {
    return `
      <div class="section-head">
        <h3 class="section-title">${escapeHtml(row.title)}</h3>
        <button class="section-link" data-more="${escapeHtml(row.id)}">查看全部</button>
      </div>
      <div class="rail">${(row.games || []).map(storeCard).join('')}</div>`;
  }

  async function load(force) {
    if (!force && cache && Date.now() - cache.at < TTL) return cache.data;
    const data = await window.api.storeHome();
    cache = { at: Date.now(), data };
    return data;
  }

  function skeleton() {
    return `
      <div class="page">
        <div class="page-head"><div><h2 class="page-title">商店</h2><p class="page-sub">正在加载商店内容…</p></div></div>
        <div class="skeleton" style="height:340px;border-radius:18px"></div>
        <div class="section-head"><div class="skeleton" style="width:90px;height:16px"></div></div>
        <div class="grid">
          ${Array.from({ length: 5 }).map(() => '<div class="skeleton" style="height:190px"></div>').join('')}
        </div>
      </div>`;
  }

  const view = {
    /**
     * @param {HTMLElement} host
     * @param {{search?: string}} params
     */
    async render(host, params = {}) {
      host.innerHTML = skeleton();

      // 搜索模式
      if (params.search) {
        await this.renderSearch(host, params.search);
        return;
      }

      let data;
      try {
        data = await load();
      } catch (e) {
        host.innerHTML = `<div class="page"><div class="empty"><strong>商店加载失败</strong><p>${escapeHtml(e.message)}</p>
          <button class="btn btn-ghost" onclick="TS.router.go('store', {}, true)">重试</button></div></div>`;
        return;
      }

      const rows = data.rows || [];
      const featured = (rows.find((r) => r.id === 'featured') || rows[0] || {}).games || [];
      const hero = featured[0];

      host.innerHTML = `
        <div class="page">
          <div class="page-head">
            <div>
              <h2 class="page-title">商店</h2>
              <p class="page-sub">共 ${rows.reduce((n, r) => n + (r.games || []).length, 0)} 个推荐位 · 购买请前往网页完成支付</p>
            </div>
            <div class="page-actions">
              <button class="btn btn-ghost btn-sm" id="storeRefresh">
                ${TS.util.icons.refresh}<span>刷新</span>
              </button>
            </div>
          </div>
          ${heroHtml(hero)}
          ${rows.map(railHtml).join('')}
        </div>`;

      bindCovers(host);
      const refresh = $('#storeRefresh', host);
      if (refresh) {
        refresh.addEventListener('click', async () => {
          refresh.disabled = true;
          try { await load(true); } catch (_e) { /* ignore */ }
          view.render(host, params);
        });
      }
    },

    /** 搜索结果网格 */
    async renderSearch(host, term) {
      host.innerHTML = skeleton();
      let data;
      try {
        data = await window.api.browse({ term });
      } catch (e) {
        host.innerHTML = `<div class="page"><div class="empty"><strong>搜索失败</strong><p>${escapeHtml(e.message)}</p></div></div>`;
        return;
      }
      const games = data.games || [];
      host.innerHTML = `
        <div class="page">
          <div class="page-head">
            <div>
              <h2 class="page-title">搜索：${escapeHtml(term)}</h2>
              <p class="page-sub">${games.length} 个结果</p>
            </div>
            <div class="page-actions">
              <button class="btn btn-ghost btn-sm" id="clearSearch">清除搜索</button>
            </div>
          </div>
          ${games.length
            ? `<div class="grid">${games.map(storeCard).join('')}</div>`
            : `<div class="empty"><strong>没有找到相关游戏</strong><p>试试其它关键词，或到社区看看。</p></div>`}
        </div>`;
      bindCovers(host);
      const clear = $('#clearSearch', host);
      if (clear) clear.addEventListener('click', () => TS.router.go('store'));
    },

    /** 分组「查看全部」：按标签/热度做一次浏览 */
    async renderRow(host, rowId) {
      host.innerHTML = skeleton();
      const sortMap = { featured: 'relevance', new: 'release', top: 'sales', specials: 'price' };
      try {
        const data = await window.api.browse({ sort: sortMap[rowId] || 'relevance' });
        host.innerHTML = `
          <div class="page">
            <div class="page-head">
              <div><h2 class="page-title">全部条目</h2><p class="page-sub">${(data.games || []).length} 个结果</p></div>
              <button class="btn btn-ghost btn-sm" onclick="TS.router.go('store')">返回商店</button>
            </div>
            <div class="grid">${(data.games || []).map(storeCard).join('')}</div>
          </div>`;
        bindCovers(host);
      } catch (e) {
        host.innerHTML = `<div class="empty"><strong>加载失败</strong><p>${escapeHtml(e.message)}</p></div>`;
      }
    },
  };

  TS.cards = { storeCard };
  TS.views = TS.views || {};
  TS.views.store = view;
}(window.TS));
