'use strict';

/**
 * 详情覆盖层
 * ------------------------------------------------------------------
 * 一个游戏的全部信息都收在这里：简介、截图、新闻、成就、云存档，以及
 * 安装/启动/卸载/收藏等操作。数据优先取商店接口（未拥有也能查看），
 * 失败时回落到本地库里的条目。
 */

window.TS = window.TS || {};

(function (TS) {
  const { $, $$, escapeHtml, cover, bindCovers, fmtBytes, fmtMoney, relTime, icons } = TS.util;

  let current = null;   // 当前展示的游戏数据
  let tab = 'about';

  function overlay() { return document.getElementById('detailOverlay'); }

  function close() {
    const o = overlay();
    if (!o) return;
    o.classList.add('hidden');
    o.innerHTML = '';
    current = null;
    document.removeEventListener('keydown', onKey);
  }

  function onKey(e) {
    if (e.key === 'Escape') close();
  }

  function actionButtons(g) {
    const entry = TS.query.queueEntry(g.appid);
    const installed = TS.query.isInstalled(g.appid);
    const running = (TS.state.queue.running || []).some((r) => String(r.appid) === String(g.appid));
    const fav = TS.query.isFavorite(g.appid);

    const parts = [];
    if (running) {
      parts.push(`<button class="btn btn-primary" data-act="stop" data-appid="${g.appid}">停止游戏</button>`);
    } else if (installed) {
      parts.push(`<button class="btn btn-primary" data-act="launch" data-appid="${g.appid}">启动</button>`);
    } else if (entry && (entry.status === 'downloading' || entry.status === 'queued')) {
      parts.push(`<button class="btn btn-ghost" disabled>${entry.status === 'queued' ? '排队中' : '下载中 ' + Math.round(entry.percent || 0) + '%'}</button>`);
    } else if (entry && entry.status === 'paused') {
      parts.push(`<button class="btn btn-ghost" data-act="resume" data-appid="${g.appid}">继续下载</button>`);
    } else if (!g.coming_soon) {
      parts.push(`<button class="btn btn-primary" data-act="install" data-appid="${g.appid}">安装</button>`);
    }

    if (installed) {
      parts.push(`<button class="btn btn-ghost" data-act="update" data-appid="${g.appid}">检查更新</button>`);
      parts.push(`<button class="btn btn-ghost btn-danger" data-act="uninstall" data-appid="${g.appid}">卸载</button>`);
    }

    return parts.join('');
  }

  function headerHtml(g) {
    const label = String(g.name || '').slice(0, 2);
    return `
      <div class="detail-hero">
        ${g.header ? `<img data-cover src="${escapeHtml(g.header)}" alt="">` : ''}
        <button class="detail-close" id="detailClose">${icons.close}</button>
        <div class="detail-hero-body">
          <h2 class="detail-title">${escapeHtml(g.name)}</h2>
          <div class="detail-sub">
            <span>${escapeHtml(g.developer || '')}</span>
            ${g.review ? `<span>·</span><span>${escapeHtml(g.review)}</span>` : ''}
            ${g.price_text ? `<span>·</span><span class="price ${g.price_text === '免费' ? 'price-free' : ''}">${escapeHtml(g.price_text)}</span>` : ''}
            ${g.owned ? '<span class="tag">已拥有</span>' : ''}
            ${g.coming_soon ? '<span class="tag">即将推出</span>' : ''}
          </div>
          <div style="display:flex;gap:6px;margin-top:10px;flex-wrap:wrap">
            ${(g.tags || []).map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join('')}
          </div>
        </div>
        <div data-label="${escapeHtml(label)}"></div>
      </div>`;
  }

  function aboutHtml(g) {
    const shots = g.shots || [];
    const news = g.news || [];
    return `
      <div class="detail-about">${escapeHtml(g.about || g.short_desc || '这位开发者还没有填写介绍。')}</div>
      ${shots.length ? `<div class="section-head"><h3 class="section-title">截图</h3></div>
        <div class="shots">${shots.map((s, i) => cover(s, 'S' + (i + 1))).join('')}</div>` : ''}
      ${news.length ? `<div class="section-head"><h3 class="section-title">动态与公告</h3></div>
        ${news.map((n) => `
          <div class="news-item">
            <div class="nt">${escapeHtml(n.title || '')}</div>
            <div class="nb">${escapeHtml(n.body || '')}</div>
            <div class="nm">${escapeHtml(n.author || '')}${n.date ? ' · ' + escapeHtml(n.date) : ''}</div>
          </div>`).join('')}` : ''}
      ${!shots.length && !news.length ? '<p class="dim" style="margin-top:18px;font-size:12px">暂无更多内容。</p>' : ''}`;
  }

  async function achievementsHtml(appid) {
    try {
      const data = await window.api.achievements(appid);
      const list = data.achievements || data.items || [];
      if (!list.length) return '<p class="dim" style="font-size:12px">这个作品还没有配置成就。</p>';
      return list.map((a) => `
        <div class="ach-row ${a.unlocked ? 'unlocked' : ''}">
          <div class="ach-icon">${a.unlocked ? '✓' : String(a.code || '?').slice(0, 1).toUpperCase()}</div>
          <div style="flex:1;min-width:0">
            <div class="ach-name">${escapeHtml(a.name || a.title || a.code || '')}</div>
            <div class="ach-desc">${escapeHtml(a.description || a.desc || '')}</div>
          </div>
          <div class="ach-when">${a.unlocked_at ? relTime(a.unlocked_at) : (a.unlocked ? '已解锁' : '未解锁')}</div>
        </div>`).join('');
    } catch (e) {
      return `<p class="dim" style="font-size:12px">无法获取成就：${escapeHtml(e.message)}</p>`;
    }
  }

  async function cloudHtml(appid) {
    try {
      const data = await window.api.cloudList(appid);
      const files = data.files || data.items || [];
      if (!files.length) return '<p class="dim" style="font-size:12px">这个作品还没有云存档。</p>';
      return files.map((f) => `
        <div class="cloud-row">
          <div style="flex:1;min-width:0">
            <div class="cloud-name">${escapeHtml(f.name || f.filename || '存档')}</div>
            <div class="cloud-meta">
              ${f.size != null ? fmtBytes(f.size) + ' · ' : ''}
              ${f.updated_at ? relTime(f.updated_at) : ''}
              ${f.versions ? ' · ' + f.versions + ' 个历史版本' : ''}
            </div>
          </div>
          <button class="btn btn-ghost btn-sm" data-cloud="${escapeHtml(f.name || f.filename || '')}">版本</button>
        </div>`).join('');
    } catch (e) {
      return `<p class="dim" style="font-size:12px">无法获取云存档：${escapeHtml(e.message)}</p>`;
    }
  }

  function render() {
    const o = overlay();
    if (!o || !current) return;
    const g = current;

    o.innerHTML = `
      <div class="detail-sheet">
        ${headerHtml(g)}
        <div class="detail-actions">
          ${actionButtons(g)}
          <button class="btn btn-ghost" data-act="fav" data-appid="${g.appid}">
            <span style="color:${TS.query.isFavorite(g.appid) ? 'var(--warn)' : 'inherit'}">★</span>
            ${TS.query.isFavorite(g.appid) ? '已收藏' : '收藏'}
          </button>
          <div class="spacer"></div>
          <button class="btn btn-ghost" data-open-web="${g.appid}">在浏览器中打开</button>
        </div>
        <div class="detail-tabs">
          <button class="detail-tab ${tab === 'about' ? 'active' : ''}" data-tab="about">概览</button>
          <button class="detail-tab ${tab === 'ach' ? 'active' : ''}" data-tab="ach">成就</button>
          <button class="detail-tab ${tab === 'cloud' ? 'active' : ''}" data-tab="cloud">云存档</button>
        </div>
        <div class="detail-body" id="detailBody"></div>
      </div>`;

    bindCovers(o);
    const closeBtn = $('#detailClose', o);
    if (closeBtn) closeBtn.addEventListener('click', close);
    o.onclick = (e) => { if (e.target === o) close(); };

    $$('[data-tab]', o).forEach((btn) => {
      btn.addEventListener('click', async () => {
        tab = btn.dataset.tab;
        render();
        await loadTab();
      });
    });

    $$('[data-act]', o).forEach((btn) => {
      btn.addEventListener('click', () => handleAction(btn.dataset.act, Number(btn.dataset.appid)));
    });

    $$('[data-open-web]', o).forEach((btn) => {
      btn.addEventListener('click', () => {
        window.api.openExternal(`${TS.state.server}/app/${btn.dataset.openWeb}`);
      });
    });

    loadTab();
  }

  async function loadTab() {
    const body = document.getElementById('detailBody');
    if (!body || !current) return;
    if (tab === 'about') {
      body.innerHTML = aboutHtml(current);
      bindCovers(body);
    } else if (tab === 'ach') {
      body.innerHTML = '<div class="skeleton" style="height:120px"></div>';
      body.innerHTML = await achievementsHtml(current.appid);
    } else if (tab === 'cloud') {
      body.innerHTML = '<div class="skeleton" style="height:120px"></div>';
      body.innerHTML = await cloudHtml(current.appid);
      $$('[data-cloud]', body).forEach((btn) => {
        btn.addEventListener('click', () => showVersions(btn.dataset.cloud));
      });
    }
  }

  async function showVersions(name) {
    const body = document.getElementById('detailBody');
    if (!body) return;
    try {
      const data = await window.api.cloudVersions(current.appid, name);
      const list = data.versions || data.items || [];
      body.innerHTML = `
        <div class="section-head" style="margin-top:0">
          <h3 class="section-title">${escapeHtml(name)} 的历史版本</h3>
          <button class="btn btn-ghost btn-sm" id="backCloud">返回</button>
        </div>
        ${list.length ? list.map((v) => `
          <div class="cloud-row">
            <div style="flex:1">
              <div class="cloud-name">版本 #${v.id || v.version || '?'}</div>
              <div class="cloud-meta">${v.created_at ? relTime(v.created_at) : ''} ${v.size != null ? ' · ' + fmtBytes(v.size) : ''}</div>
            </div>
            <button class="btn btn-ghost btn-sm" data-restore="${v.id}">恢复</button>
          </div>`).join('') : '<p class="dim" style="font-size:12px">没有历史版本。</p>'}`;
      const back = document.getElementById('backCloud');
      if (back) back.addEventListener('click', () => loadTab());
      $$('[data-restore]', body).forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            await window.api.cloudRestore(current.appid, name, Number(btn.dataset.restore));
            TS.util.toast('已恢复该版本');
          } catch (e) { TS.util.toast(e.message); }
        });
      });
    } catch (e) {
      TS.util.toast(e.message);
    }
  }

  async function handleAction(act, appid) {
    try {
      if (act === 'install' || act === 'update') {
        await window.api.update(appid, current && current.name);
        TS.util.toast(act === 'update' && TS.query.isInstalled(appid) ? '已加入更新队列' : '已加入下载队列');
      } else if (act === 'launch') {
        await window.api.launch(appid);
      } else if (act === 'stop') {
        await window.api.stopGame(appid);
      } else if (act === 'resume') {
        await window.api.resume(appid);
      } else if (act === 'uninstall') {
        await window.api.uninstall(appid);
        TS.state.installed = await window.api.installed();
        TS.util.toast('已卸载');
      } else if (act === 'fav') {
        await window.api.toggleFavorite(appid);
        TS.state.favorites = await window.api.favorites();
      }
      render();
      TS.router.refreshIfCurrent();
    } catch (e) {
      TS.util.toast(e.message);
    }
  }

  /** 打开详情：先给骨架，再填充真实数据 */
  async function open(appid) {
    const o = overlay();
    if (!o) return;
    tab = 'about';
    o.classList.remove('hidden');
    o.innerHTML = '<div class="detail-sheet"><div class="skeleton" style="height:420px"></div></div>';
    document.addEventListener('keydown', onKey);

    const local = TS.query.gameById(appid) || { appid, name: `应用 ${appid}` };
    current = local;

    try {
      const data = await window.api.storeApp(appid);
      current = { ...local, ...data.game };
    } catch (_e) {
      // 商店接口不可用（未上架/离线）时用本地条目兜底
      current = local;
    }
    render();
  }

  TS.openDetail = open;
  TS.closeDetail = close;
}(window.TS));
