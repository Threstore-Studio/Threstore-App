'use strict';

/**
 * 设置视图
 * ------------------------------------------------------------------
 * 分六组：账户 / 下载 / 界面 / 连接 / 系统 / 关于。
 * 所有开关与输入直接写回主进程的 settings，并立即应用（主题、密度、托盘行为）。
 */

window.TS = window.TS || {};

(function (TS) {
  const { $, $$, escapeHtml, fmtMoney } = TS.util;

  function rowToggle(key, label, desc, value) {
    return `
      <div class="setting-row">
        <div>
          <div class="setting-label">${escapeHtml(label)}</div>
          ${desc ? `<div class="setting-desc">${escapeHtml(desc)}</div>` : ''}
        </div>
        <label class="switch">
          <input type="checkbox" data-setting="${key}" ${value ? 'checked' : ''}>
          <span></span>
        </label>
      </div>`;
  }

  function rowSelect(key, label, desc, value, options) {
    return `
      <div class="setting-row">
        <div>
          <div class="setting-label">${escapeHtml(label)}</div>
          ${desc ? `<div class="setting-desc">${escapeHtml(desc)}</div>` : ''}
        </div>
        <div class="setting-control">
          <select data-setting="${key}">
            ${options.map(([v, t]) => `<option value="${v}" ${String(value) === String(v) ? 'selected' : ''}>${escapeHtml(t)}</option>`).join('')}
          </select>
        </div>
      </div>`;
  }

  function rowNumber(key, label, desc, value, attrs) {
    return `
      <div class="setting-row">
        <div>
          <div class="setting-label">${escapeHtml(label)}</div>
          ${desc ? `<div class="setting-desc">${escapeHtml(desc)}</div>` : ''}
        </div>
        <div class="setting-control">
          <input type="number" data-setting="${key}" value="${value}" ${attrs || ''}>
        </div>
      </div>`;
  }

  function rowText(key, label, desc, value) {
    return `
      <div class="setting-row">
        <div>
          <div class="setting-label">${escapeHtml(label)}</div>
          ${desc ? `<div class="setting-desc">${escapeHtml(desc)}</div>` : ''}
        </div>
        <div class="setting-control">
          <input type="text" data-setting="${key}" value="${escapeHtml(value || '')}">
        </div>
      </div>`;
  }

  const view = {
    render(host) {
      const s = TS.state.settings || {};
      const user = TS.state.user || {};
      const info = TS.state.appInfo || {};
      const exp = Number(user.exp) || 0;
      const per = Number(user.exp_per_level) || 200;
      const prog = Math.max(0, Math.min(100, Number(user.level_progress) || ((exp % per) / per * 100)));

      host.innerHTML = `
        <div class="page">
          <div class="page-head">
            <div><h2 class="page-title">设置</h2><p class="page-sub">下载、界面与系统集成</p></div>
            <div class="page-actions">
              <button class="btn btn-ghost btn-sm" id="settingsReload">重新读取</button>
            </div>
          </div>

          <div class="settings-grid">

            <!-- 账户 -->
            <section class="settings-card">
              <h3>账户</h3>
              <p class="hint">登录状态与成长数据</p>
              <div style="display:flex;align-items:center;gap:12px;padding-bottom:14px;border-bottom:1px solid var(--line)">
                <div class="avatar lg">${escapeHtml(String(user.persona || user.username || 'T').slice(0, 1).toUpperCase())}</div>
                <div style="flex:1;min-width:0">
                  <div style="font-size:14px;font-weight:650">${escapeHtml(user.persona || user.username || '未登录')}</div>
                  <div class="dim" style="font-size:11.5px">Lv.${user.level || 0} · ${exp} / ${per} EXP</div>
                  <div style="height:4px;border-radius:2px;background:rgba(255,255,255,.1);margin-top:8px;overflow:hidden">
                    <i style="display:block;height:100%;width:${prog}%;background:var(--white)"></i>
                  </div>
                </div>
              </div>
              <div class="setting-row">
                <div><div class="setting-label">钱包余额</div><div class="setting-desc">人民币，用于购买付费作品</div></div>
                <div class="setting-control"><span class="num" style="font-weight:700">${fmtMoney(user.money_cents)}</span></div>
              </div>
              <div class="setting-row">
                <div><div class="setting-label">点数</div><div class="setting-desc">用于兑换头像框、主页背景等装饰</div></div>
                <div class="setting-control"><span class="num" style="font-weight:700">${user.points || 0}</span></div>
              </div>
              <div class="setting-row">
                <div><div class="setting-label">今日签到</div><div class="setting-desc">${user.claimed_today ? '今天已签到' : '签到可获得点数与经验'}</div></div>
                <div class="setting-control">
                  <button class="btn btn-ghost btn-sm" id="settingsClaim" ${user.claimed_today ? 'disabled' : ''}>签到</button>
                </div>
              </div>
            </section>

            <!-- 下载 -->
            <section class="settings-card">
              <h3>下载</h3>
              <p class="hint">与 Steam 下载管理一致的几项控制</p>
              ${rowNumber('maxConcurrent', '同时下载数', '超出的任务排队等待，默认 1 个', s.maxConcurrent, 'min="1" max="6" step="1"')}
              ${rowSelect('maxSpeedBps', '带宽上限', '所有下载任务共享此上限', s.maxSpeedBps, [
                [0, '不限速'], [1048576, '1 MB/s'], [2097152, '2 MB/s'],
                [5242880, '5 MB/s'], [10485760, '10 MB/s'], [20971520, '20 MB/s'],
              ])}
              ${rowNumber('chunkConcurrency', '分片连接数', '单个任务并行请求的 Range 连接数', s.chunkConcurrency, 'min="2" max="12" step="1"')}
              ${rowToggle('autoUpdate', '自动更新已安装作品', '检测到新构建时自动加入下载队列', s.autoUpdate)}
              ${rowToggle('updateWindowEnabled', '仅在指定时段更新', '其余时间只提示，不自动下载', s.updateWindowEnabled)}
              <div class="setting-row">
                <div><div class="setting-label">更新时段</div><div class="setting-desc">例如 02:00 — 08:00</div></div>
                <div class="setting-control">
                  <input type="time" data-setting="updateStart" value="${escapeHtml(s.updateStart || '02:00')}">
                  <span class="dim">—</span>
                  <input type="time" data-setting="updateEnd" value="${escapeHtml(s.updateEnd || '08:00')}">
                </div>
              </div>
              <div class="setting-row">
                <div><div class="setting-label">下载目录</div><div class="setting-desc">留空则使用 <code>~/.threstore/apps</code></div></div>
                <div class="setting-control"><button class="btn btn-ghost btn-sm" id="openDataDir">打开数据目录</button></div>
              </div>
            </section>

            <!-- 界面 -->
            <section class="settings-card">
              <h3>界面</h3>
              <p class="hint">主题与密度，立即生效</p>
              ${rowSelect('theme', '主题', 'MONO 黑白设计语言，深浅两套', s.theme, [['dark', '深色'], ['light', '浅色']])}
              ${rowSelect('density', '信息密度', '紧凑模式减少留白', s.density, [['comfortable', '舒适'], ['compact', '紧凑']])}
              ${rowSelect('locale', '语言', '当前版本仅提供简体中文', s.locale, [['zh', '简体中文']])}
              ${rowToggle('notifications', '桌面通知', '下载完成、好友消息等系统通知', s.notifications)}
            </section>

            <!-- 连接 -->
            <section class="settings-card">
              <h3>连接</h3>
              <p class="hint">服务器地址与离线模式</p>
              <div class="setting-row stacked">
                <div><div class="setting-label">服务器地址</div><div class="setting-desc">例如 https://store.example.com</div></div>
                <div class="setting-control">
                  <input type="text" id="serverField" value="${escapeHtml(TS.state.server || '')}">
                  <button class="btn btn-ghost btn-sm" id="saveServer">保存</button>
                </div>
              </div>
              ${rowToggle('offline', '离线模式', '不发起任何网络请求，仅使用已安装内容', s.offline)}
              <div class="setting-row">
                <div><div class="setting-label">重新登录</div><div class="setting-desc">切换账号或刷新令牌</div></div>
                <div class="setting-control"><button class="btn btn-ghost btn-sm" id="relogin">退出登录</button></div>
              </div>
            </section>

            <!-- 系统 -->
            <section class="settings-card">
              <h3>系统</h3>
              <p class="hint">开机启动与窗口行为</p>
              ${rowToggle('runAtStartup', '开机自动启动', '登录系统后在后台启动客户端', s.runAtStartup)}
              ${rowToggle('closeToTray', '关闭窗口时留在托盘', '下载与好友消息继续在后台运行', s.closeToTray)}
              ${rowToggle('startMinimized', '启动时最小化', '只显示托盘图标', s.startMinimized)}
              <div class="setting-row">
                <div><div class="setting-label">检查客户端更新</div><div class="setting-desc">重新拉取最新构建信息</div></div>
                <div class="setting-control"><button class="btn btn-ghost btn-sm" id="checkUpdates">检查更新</button></div>
              </div>
            </section>

            <!-- 关于 -->
            <section class="settings-card">
              <h3>关于</h3>
              <p class="hint">版本与运行环境</p>
              <div class="about-lines">
                <div><b>Threstore</b> 桌面客户端</div>
                <div>版本 <b>${escapeHtml(info.version || '—')}</b></div>
                <div>平台 <b>${escapeHtml(info.platform || '—')}</b></div>
                <div>Electron <b>${escapeHtml(info.electron || '—')}</b></div>
                <div>Chromium <b>${escapeHtml(info.chrome || '—')}</b></div>
                <div>Node <b>${escapeHtml(info.node || '—')}</b></div>
                <div style="margin-top:8px">下载引擎：分片并发 · 断点续传 · SHA-256 校验 · 全局限速</div>
                <div>开源许可：MIT License © 2026 Threstore</div>
              </div>
              <div style="display:flex;gap:8px;margin-top:14px">
                <button class="btn btn-ghost btn-sm" id="openRepo">项目主页</button>
                <button class="btn btn-ghost btn-sm" id="openDataDir2">数据目录</button>
              </div>
            </section>

          </div>
        </div>`;

      this.bind(host);
    },

    bind(host) {
      // 通用设置项：change 即保存
      $$('[data-setting]', host).forEach((input) => {
        input.addEventListener('change', async () => {
          const key = input.dataset.setting;
          let value;
          if (input.type === 'checkbox') value = input.checked;
          else if (input.type === 'number') value = Number(input.value) || 0;
          else if (key === 'maxSpeedBps') value = Number(input.value) || 0;
          else value = input.value;

          try {
            const next = await window.api.patchSettings({ [key]: value });
            TS.state.settings = next;
            applyAppearance(next);
            TS.bus.emit('settings', next);
            if (key === 'maxSpeedBps') TS.util.toast(value === 0 ? '已取消限速' : '限速已生效');
          } catch (e) {
            TS.util.toast(e.message);
          }
        });
      });

      const claim = $('#settingsClaim', host);
      if (claim) {
        claim.addEventListener('click', async () => {
          try {
            const r = await window.api.claimPoints();
            TS.util.toast(r && r.claimed ? `签到成功，获得 ${r.points || 0} 点` : '今天已签到');
            await TS.refreshProfile();
            view.render(host);
          } catch (e) { TS.util.toast(e.message); }
        });
      }

      const saveServer = $('#saveServer', host);
      if (saveServer) {
        saveServer.addEventListener('click', async () => {
          try {
            const r = await window.api.setServer($('#serverField', host).value.trim());
            TS.state.server = r.server;
            TS.util.toast('服务器地址已保存，请重新登录');
          } catch (e) { TS.util.toast(e.message); }
        });
      }

      ['#openDataDir', '#openDataDir2'].forEach((sel) => {
        const btn = $(sel, host);
        if (btn) btn.addEventListener('click', () => window.api.showDataDir());
      });

      const repo = $('#openRepo', host);
      if (repo) repo.addEventListener('click', () => window.api.openExternal('https://github.com/Threstore-Studio/Threstore-App'));

      const relogin = $('#relogin', host);
      if (relogin) {
        relogin.addEventListener('click', async () => {
          await window.api.logout();
          location.reload();
        });
      }

      const check = $('#checkUpdates', host);
      if (check) {
        check.addEventListener('click', async () => {
          check.disabled = true;
          try {
            const found = await window.api.checkUpdates(false);
            TS.util.toast(found.length ? `发现 ${found.length} 个更新，已加入队列` : '已是最新版本');
          } catch (e) { TS.util.toast(e.message); }
          check.disabled = false;
        });
      }

      const reload = $('#settingsReload', host);
      if (reload) reload.addEventListener('click', async () => {
        TS.state.settings = await window.api.getSettings();
        view.render(host);
      });
    },
  };

  /** 把主题/密度应用到 body */
  function applyAppearance(settings) {
    const body = document.body;
    body.classList.toggle('theme-light', settings.theme === 'light');
    body.classList.toggle('compact', settings.density === 'compact');
  }

  TS.applyAppearance = applyAppearance;
  TS.views = TS.views || {};
  TS.views.settings = view;
}(window.TS));
