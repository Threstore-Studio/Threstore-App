'use strict';

/**
 * 游戏库视图
 * ------------------------------------------------------------------
 * 数据来源：服务端 library（拥有/开发的游戏）+ 本地安装清单 + 收藏 + 最近游玩。
 * 支持搜索、四种筛选、四种排序、网格/列表两种视图，卡片上直接做启动/安装/卸载。
 */

window.TS = window.TS || {};

(function (TS) {
  const { $, $$, escapeHtml, cover, bindCovers, fmtPlaytime, relTime, icons } = TS.util;

  // 视图内筛选状态（切换页面时保留）
  const viewState = {
    filter: 'all',   // all | installed | favorites | recent
    sort: 'name',    // name | recent | playtime | status
    layout: 'grid',  // grid | list
    term: '',
  };

  /** 已安装应用的游玩时长优先取本地记录（更实时） */
  function playtimeOf(g) {
    const local = TS.query.installedInfo(g.appid);
    const localMin = local ? local.playtimeMin : 0;
    return Math.max(Number(g.playtime_min) || 0, localMin || 0);
  }

  function lastPlayedOf(g) {
    const local = TS.query.installedInfo(g.appid);
    return (local && local.lastPlayed) || g.last_played || null;
  }

  function filteredGames() {
    const s = TS.state;
    let list = s.library.slice();

    if (viewState.term) {
      const t = viewState.term.toLowerCase();
      list = list.filter((g) => `${g.name} ${g.developer || ''} ${(g.short_desc || '')}`.toLowerCase().includes(t));
    }
    if (viewState.filter === 'installed') list = list.filter((g) => TS.query.isInstalled(g.appid));
    if (viewState.filter === 'favorites') list = list.filter((g) => TS.query.isFavorite(g.appid));
    if (viewState.filter === 'recent') {
      const order = (s.recent || []).map((r) => String(r.appid));
      list = list.filter((g) => order.includes(String(g.appid)))
        .sort((a, b) => order.indexOf(String(a.appid)) - order.indexOf(String(b.appid)));
    }

    if (viewState.sort === 'name') list.sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh'));
    if (viewState.sort === 'playtime') list.sort((a, b) => playtimeOf(b) - playtimeOf(a));
    if (viewState.sort === 'status') {
      list.sort((a, b) => Number(TS.query.isInstalled(b.appid)) - Number(TS.query.isInstalled(a.appid)));
    }
    if (viewState.sort === 'recent') {
      list.sort((a, b) => {
        const ta = new Date(lastPlayedOf(a) || 0).getTime() || 0;
        const tb = new Date(lastPlayedOf(b) || 0).getTime() || 0;
        return tb - ta;
      });
    }
    return list;
  }

  /** 根据状态返回主操作按钮 */
  function primaryAction(g) {
    const entry = TS.query.queueEntry(g.appid);
    if (entry && (entry.status === 'downloading' || entry.status === 'queued')) {
      return `<button class="btn btn-ghost" disabled>${entry.status === 'queued' ? '排队中' : '下载中 ' + Math.round(entry.percent || 0) + '%'}</button>`;
    }
    if (entry && entry.status === 'paused') {
      return `<button class="btn btn-ghost" data-act="resume" data-appid="${g.appid}">继续下载</button>`;
    }
    if (TS.query.isInstalled(g.appid)) {
      return `<button class="btn btn-primary" data-act="launch" data-appid="${g.appid}">启动</button>`;
    }
    if (g.coming_soon) return '<button class="btn btn-ghost" disabled>未发行</button>';
    if (g.build && g.build.available === false) return '<button class="btn btn-ghost" disabled>无构建</button>';
    return `<button class="btn btn-primary" data-act="install" data-appid="${g.appid}">安装</button>`;
  }

  function gridCard(g) {
    const label = String(g.name || '').slice(0, 2);
    const fav = TS.query.isFavorite(g.appid);
    const inst = TS.query.isInstalled(g.appid);
    return `
      <article class="game-card lib-card" data-appid="${g.appid}" tabindex="0">
        ${inst ? '<span class="installed-badge">已安装</span>' : ''}
        <button class="fav-star ${fav ? 'on' : ''}" data-act="fav" data-appid="${g.appid}"
          title="${fav ? '取消收藏' : '加入收藏'}">★</button>
        ${cover(g.capsule || g.header, label)}
        <div class="game-card-body">
          <div class="game-card-title">${escapeHtml(g.name)}</div>
          <div class="game-card-row">
            <span class="game-card-dev">${escapeHtml(g.developer || '')}</span>
            <span class="dim" style="font-size:11px">${fmtPlaytime(playtimeOf(g))}</span>
          </div>
        </div>
        <div class="lib-card-actions">
          ${primaryAction(g)}
          ${inst ? `<button class="btn btn-ghost" data-act="versions" data-appid="${g.appid}" title="版本管理 / 回退">版本</button>` : ''}
          <button class="btn btn-ghost" data-act="detail" data-appid="${g.appid}">详情</button>
        </div>
      </article>`;
  }

  function listRow(g) {
    const inst = TS.query.isInstalled(g.appid);
    const label = String(g.name || '').slice(0, 2);
    return `
      <div class="lib-row" data-appid="${g.appid}">
        ${cover(g.capsule || g.header, label)}
        <div>
          <div class="lib-row-name">${escapeHtml(g.name)}</div>
          <div class="lib-row-sub">${escapeHtml(g.developer || '')}</div>
        </div>
        <div class="lib-row-cell">${fmtPlaytime(playtimeOf(g))}</div>
        <div class="lib-row-cell hide-md">${lastPlayedOf(g) ? relTime(lastPlayedOf(g)) : '从未启动'}</div>
        <div class="lib-row-actions">
          ${TS.query.isInstalled(g.appid)
            ? `<button class="btn btn-ghost btn-sm" data-act="launch" data-appid="${g.appid}">启动</button>
               <button class="btn btn-ghost btn-sm" data-act="versions" data-appid="${g.appid}">版本</button>
               <button class="btn btn-ghost btn-sm" data-act="uninstall" data-appid="${g.appid}">卸载</button>`
            : primaryAction(g)}
          <button class="btn btn-ghost btn-sm" data-act="detail" data-appid="${g.appid}">详情</button>
        </div>
      </div>`;
  }

  function toolbar(total) {
    const chips = [
      ['all', '全部'], ['installed', '已安装'], ['favorites', '收藏'], ['recent', '最近游玩'],
    ];
    return `
      <div class="lib-toolbar">
        <div class="lib-search">
          <svg viewBox="0 0 24 24" class="ico"><circle cx="11" cy="11" r="7"></circle><path d="M20 20l-3.5-3.5"></path></svg>
          <input id="libSearch" type="search" placeholder="在库中搜索" value="${escapeHtml(viewState.term)}" spellcheck="false">
        </div>
        ${chips.map(([id, name]) => `
          <button class="chip ${viewState.filter === id ? 'active' : ''}" data-filter="${id}">
            ${name}${id === 'all' ? ` <span class="dim">${total}</span>` : ''}
          </button>`).join('')}
        <div class="spacer"></div>
        <select id="libSort" class="chip" style="padding:0 10px">
          <option value="name" ${viewState.sort === 'name' ? 'selected' : ''}>按名称</option>
          <option value="recent" ${viewState.sort === 'recent' ? 'selected' : ''}>按最近游玩</option>
          <option value="playtime" ${viewState.sort === 'playtime' ? 'selected' : ''}>按游玩时长</option>
          <option value="status" ${viewState.sort === 'status' ? 'selected' : ''}>按安装状态</option>
        </select>
        <div class="view-toggle">
          <button data-layout="grid" class="${viewState.layout === 'grid' ? 'active' : ''}" title="网格">${icons.grid}</button>
          <button data-layout="list" class="${viewState.layout === 'list' ? 'active' : ''}" title="列表">${icons.list}</button>
        </div>
      </div>`;
  }

  function bodyHtml(games) {
    if (!TS.state.library.length) {
      return `<div class="empty"><strong>游戏库是空的</strong>
        <p>到商店浏览作品，免费游戏可直接加入库；付费作品请先在网页完成购买。</p>
        <button class="btn btn-primary" onclick="TS.router.go('store')">去商店看看</button></div>`;
    }
    if (!games.length) {
      return `<div class="empty"><strong>没有符合条件的游戏</strong><p>换个筛选条件或清空搜索词试试。</p></div>`;
    }
    if (viewState.layout === 'list') {
      return `<div class="lib-list">${games.map(listRow).join('')}</div>`;
    }
    return `<div class="lib-grid">${games.map(gridCard).join('')}</div>`;
  }

  const view = {
    render(host) {
      const games = filteredGames();
      const running = TS.state.queue.running || [];
      host.innerHTML = `
        <div class="page">
          <div class="page-head">
            <div>
              <h2 class="page-title">我的库</h2>
              <p class="page-sub">
                ${TS.state.library.length} 个作品 · ${TS.state.installed.length} 个已安装
                ${running.length ? ` · ${running.length} 个正在运行` : ''}
              </p>
            </div>
            <div class="page-actions">
              <button class="btn btn-ghost btn-sm" id="libCheckUpdates">${icons.refresh}<span>检查更新</span></button>
              <button class="btn btn-ghost btn-sm" id="libClaim">每日签到</button>
            </div>
          </div>
          ${toolbar(TS.state.library.length)}
          <div id="libBody">${bodyHtml(games)}</div>
        </div>`;

      bindCovers(host);

      // 搜索
      const search = $('#libSearch', host);
      if (search) {
        search.addEventListener('input', TS.util.debounce(() => {
          viewState.term = search.value.trim();
          const body = $('#libBody', host);
          body.innerHTML = bodyHtml(filteredGames());
          bindCovers(body);
          bindBody(body);
        }, 180));
      }

      // 筛选
      $$('[data-filter]', host).forEach((btn) => {
        btn.addEventListener('click', () => {
          viewState.filter = btn.dataset.filter;
          view.render(host);
        });
      });

      // 排序
      const sort = $('#libSort', host);
      if (sort) sort.addEventListener('change', () => { viewState.sort = sort.value; view.render(host); });

      // 布局切换
      $$('[data-layout]', host).forEach((btn) => {
        btn.addEventListener('click', () => { viewState.layout = btn.dataset.layout; view.render(host); });
      });

      // 检查更新
      const check = $('#libCheckUpdates', host);
      if (check) {
        check.addEventListener('click', async () => {
          check.disabled = true;
          try {
            const found = await window.api.checkUpdates(false);
            TS.util.toast(found.length ? `发现 ${found.length} 个更新，已加入队列` : '所有应用都是最新版本');
          } catch (e) { TS.util.toast(e.message); }
          check.disabled = false;
        });
      }

      // 签到
      const claim = $('#libClaim', host);
      if (claim) {
        claim.addEventListener('click', async () => {
          try {
            const r = await window.api.claimPoints();
            TS.util.toast(r && r.claimed ? `签到成功，获得 ${r.points || 0} 点` : '今天已经签到过了');
          } catch (e) { TS.util.toast(e.message); }
        });
      }

      bindBody(host);
    },
  };

  /** 绑定卡片内按钮与卡片点击 */
  function bindBody(root) {
    $$('[data-act]', root).forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        handleAction(btn.dataset.act, Number(btn.dataset.appid));
      });
    });
    $$('[data-appid]', root).forEach((card) => {
      if (card.dataset.navBound) return;
      card.dataset.navBound = '1';
      card.addEventListener('click', (e) => {
        if (e.target.closest('[data-act]')) return;
        TS.openDetail(Number(card.dataset.appid));
      });
    });
  }

  async function handleAction(act, appid) {
    const g = TS.query.gameById(appid);
    try {
      if (act === 'fav') {
        const on = await window.api.toggleFavorite(appid);
        TS.state.favorites = await window.api.favorites();
        TS.util.toast(on ? '已加入收藏' : '已取消收藏');
        TS.router.refresh();
      } else if (act === 'install' || act === 'update') {
        await window.api.install(appid, g && g.name);
        TS.util.toast('已加入下载队列');
      } else if (act === 'resume') {
        await window.api.resume(appid);
        TS.util.toast('已继续下载');
      } else if (act === 'launch') {
        await window.api.launch(appid);
      } else if (act === 'uninstall') {
        await window.api.uninstall(appid);
        TS.state.installed = await window.api.installed();
        TS.util.toast('已卸载');
        TS.router.refresh();
      } else if (act === 'versions') {
        await openVersions(appid);
      } else if (act === 'detail') {
        TS.openDetail(appid);
      }
    } catch (e) {
      TS.util.toast(e.message);
    }
  }

  /** 版本历史弹层：时间线展示所有可用版本，支持一键更新 / 回退。 */
  async function openVersions(appid) {
    const g = TS.query.gameById(appid);
    let data;
    try {
      data = await window.api.builds(appid);
    } catch (e) {
      TS.util.toast('加载版本失败：' + e.message);
      return;
    }
    if (!data || !data.ok) {
      TS.util.toast((data && data.error) || '暂无可用版本');
      return;
    }
    const builds = data.builds || [];
    const currentId = data.current_build_id;
    const installed = TS.query.installedInfo(appid);
    const currentVer = installed && installed.version ? installed.version : '';
    const channelLabels = data.channels || {};
    const latest = builds[0] || null;

    const rows = builds.map((b, i) => {
      const isCurrentServer = b.id === currentId;
      const isInstalled = currentVer && String(currentVer) === String(b.version);
      const badges = [
        isCurrentServer ? '<span class="vtag now">在用</span>' : '',
        isInstalled ? '<span class="vtag inst">已安装</span>' : '',
        i === 0 ? '<span class="vtag latest">最新</span>' : '',
        b.is_current ? '' : '',
      ].join('');
      const act = isInstalled
        ? '<span class="vstate">当前运行版本</span>'
        : `<button class="btn btn-sm ${isCurrentServer ? 'btn-primary' : 'btn-ghost'}" data-vbid="${b.id}" data-vver="${escapeHtml(b.version)}">${isCurrentServer ? '更新到此版' : '回退到此版'}</button>`;
      return `
        <div class="ver-item ${isInstalled ? 'active' : ''}">
          <div class="ver-dot"></div>
          <div class="ver-main">
            <div class="ver-top"><span class="ver-num">v${escapeHtml(b.version)}</span>${badges}
              <span class="ver-channel">${escapeHtml(channelLabels[b.channel] || b.channel || '稳定版')}</span></div>
            ${b.changelog ? `<div class="ver-log">${escapeHtml(b.changelog)}</div>` : ''}
            <div class="ver-meta">${b.created_at ? escapeHtml(String(b.created_at).slice(0, 16)) : ''} · ${TS.util.fmtBytes(b.bytes)}</div>
          </div>
          <div class="ver-act">${act}</div>
        </div>`;
    }).join('');

    let o = document.getElementById('versionOverlay');
    if (!o) {
      o = document.createElement('div');
      o.id = 'versionOverlay';
      o.className = 'detail-overlay hidden';
      document.body.appendChild(o);
    }
    o.innerHTML = `
      <div class="ver-sheet">
        <div class="ver-head">
          <div>
            <h3>版本管理 · ${escapeHtml((g && g.name) || '应用')}</h3>
            <p>选择一个版本更新或回退，下载完成后自动安装。当前运行：${currentVer ? 'v' + escapeHtml(currentVer) : '未知'}</p>
          </div>
          <button class="ver-close" title="关闭">${TS.util.icons.close}</button>
        </div>
        <div class="ver-body">${rows || '<div class="empty"><strong>暂无已发布版本</strong><p>开发者上传版本后即可在此更新或回退。</p></div>'}</div>
        <div class="ver-foot"><span>提示：回退到旧版本后，下次"检查更新"会提示恢复最新版本。</span></div>
      </div>`;
    o.classList.remove('hidden');

    const close = () => { o.classList.add('hidden'); o.innerHTML = ''; };
    o.querySelector('.ver-close').addEventListener('click', close);
    o.addEventListener('click', (e) => { if (e.target === o) close(); });
    const onKey = (e) => { if (e.key === 'Escape') { close(); document.removeEventListener('keydown', onKey); } };
    document.addEventListener('keydown', onKey);

    o.querySelectorAll('[data-vbid]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const bid = Number(btn.dataset.vbid);
        const ver = btn.dataset.vver;
        if (!window.confirm(`确定将「${(g && g.name) || '应用'}」切换到 v${ver} 吗？\n下载安装完成后会覆盖当前版本。`)) return;
        btn.disabled = true;
        try {
          await window.api.installVersion(appid, (g && g.name) || '', bid);
          TS.util.toast(`已将 v${ver} 加入下载队列`);
          close();
        } catch (e) {
          TS.util.toast(e.message);
          btn.disabled = false;
        }
      });
    });
  }

  TS.views = TS.views || {};
  TS.views.library = view;
  TS.libraryState = viewState;
  TS.libraryBind = bindBody;
}(window.TS));
