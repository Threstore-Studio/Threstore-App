'use strict';

/**
 * 好友与聊天（抽屉）
 * ------------------------------------------------------------------
 * 数据：/api/client/v1/social（好友列表 + 未读数 + 自己在玩什么）
 *       /api/client/v1/social/thread/<uid>（与单个好友的消息）
 * 打开抽屉后每 10 秒轮询一次；关闭即停止，避免无意义请求。
 */

window.TS = window.TS || {};

(function (TS) {
  const { $, $$, escapeHtml, relTime, icons } = TS.util;

  const POLL_MS = 10000;
  let timer = null;
  let selectedUid = null;
  let addMode = false;
  let messages = [];

  function panel() { return document.getElementById('friendPanel'); }

  function statusText(f) {
    if (f.status === 'playing') return f.playing && f.playing.name ? `正在玩 ${f.playing.name}` : '游戏中';
    if (f.status === 'online') return '在线';
    return f.last_online ? `离线 · ${relTime(f.last_online)}` : '离线';
  }

  function renderList() {
    const host = document.getElementById('friendList');
    if (!host) return;
    const social = TS.state.social;
    if (!social) {
      host.innerHTML = '<div class="dim" style="padding:10px;font-size:12px">正在加载好友…</div>';
      return;
    }

    const term = (document.getElementById('friendSearch') || {}).value || '';
    let friends = social.friends || [];
    if (term) {
      const t = term.toLowerCase();
      friends = friends.filter((f) => `${f.nickname} ${f.username}`.toLowerCase().includes(t));
    }

    const groups = [
      ['playing', '游戏中'],
      ['online', '在线'],
      ['offline', '离线'],
    ];

    let html = '';
    if (addMode) {
      html += `
        <div class="friend-group">
          <div class="friend-group-title">添加好友</div>
          <div style="display:flex;gap:6px;padding:4px 6px 8px">
            <input id="addFriendName" placeholder="对方用户名" style="flex:1;height:30px;padding:0 9px;background:#0d0d0d;border:1px solid rgba(255,255,255,.12);border-radius:7px;outline:none;font-size:12px">
            <button class="btn btn-primary btn-sm" id="addFriendConfirm">添加</button>
            <button class="btn btn-ghost btn-sm" id="addFriendCancel">取消</button>
          </div>
        </div>`;
    }

    let shown = 0;
    groups.forEach(([key, title]) => {
      const list = friends.filter((f) => f.status === key);
      if (!list.length) return;
      shown += list.length;
      html += `<div class="friend-group">
        <div class="friend-group-title">${title} — ${list.length}</div>
        ${list.map((f) => `
          <button class="friend-item ${String(selectedUid) === String(f.id) ? 'active' : ''}" data-uid="${f.id}">
            <span class="friend-avatar ${f.status === 'playing' ? 'playing' : (f.online ? 'online' : '')}">
              ${escapeHtml(String(f.nickname || f.username || '?').slice(0, 1).toUpperCase())}
            </span>
            <span class="friend-info">
              <span class="friend-name">${escapeHtml(f.nickname || f.username)}</span>
              <span class="friend-sub">${escapeHtml(statusText(f))}</span>
            </span>
            ${f.unread ? `<span class="friend-unread">${f.unread}</span>` : ''}
          </button>`).join('')}
      </div>`;
    });

    if (!shown && !addMode) {
      html += `<div class="empty" style="margin:14px;padding:26px 14px">
        <strong>还没有好友</strong><p>用用户名添加好友后即可聊天。</p></div>`;
    }
    host.innerHTML = html;

    $$('[data-uid]', host).forEach((btn) => {
      btn.addEventListener('click', () => TS.friends.select(Number(btn.dataset.uid)));
    });
    const confirm = document.getElementById('addFriendConfirm');
    if (confirm) confirm.addEventListener('click', addFriend);
    const cancel = document.getElementById('addFriendCancel');
    if (cancel) cancel.addEventListener('click', () => { addMode = false; renderList(); });
  }

  function renderChat() {
    const host = document.getElementById('chatPane');
    if (!host) return;
    const social = TS.state.social;
    const friend = social && (social.friends || []).find((f) => String(f.id) === String(selectedUid));
    if (!friend) {
      host.innerHTML = '<div class="chat-empty">选择一个好友开始聊天</div>';
      return;
    }
    host.innerHTML = `
      <div class="chat-head">
        <span class="friend-avatar ${friend.status === 'playing' ? 'playing' : (friend.online ? 'online' : '')}">
          ${escapeHtml(String(friend.nickname || friend.username || '?').slice(0, 1).toUpperCase())}
        </span>
        <div>
          <div class="friend-name" style="font-size:13px">${escapeHtml(friend.nickname || friend.username)}</div>
          <div class="friend-sub">${escapeHtml(statusText(friend))}</div>
        </div>
      </div>
      <div class="chat-log" id="chatLog">
        ${messages.length
          ? messages.map((m) => `
            <div class="msg ${m.mine ? 'mine' : ''}">
              <div class="msg-body">${escapeHtml(m.body)}</div>
              <div class="msg-time">${escapeHtml(m.at || (m.created_at || '').slice(11, 16))}</div>
            </div>`).join('')
          : '<div class="chat-empty">还没有消息，打个招呼吧</div>'}
      </div>
      <form class="chat-compose" id="chatForm">
        <input id="chatInput" placeholder="输入消息，回车发送" autocomplete="off" maxlength="500">
        <button class="btn btn-primary" type="submit">发送</button>
      </form>`;

    const log = document.getElementById('chatLog');
    if (log) log.scrollTop = log.scrollHeight;

    const form = document.getElementById('chatForm');
    if (form) {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        send();
      });
    }
  }

  async function loadThread(uid) {
    try {
      const data = await window.api.thread(uid);
      messages = data.messages || [];
      renderChat();
    } catch (e) {
      TS.util.toast(e.message);
    }
  }

  async function addFriend() {
    const input = document.getElementById('addFriendName');
    const name = input ? input.value.trim() : '';
    if (!name) return;
    try {
      await window.api.addFriend(name);
      addMode = false;
      TS.util.toast('已添加好友');
      await refresh();
    } catch (e) {
      TS.util.toast(e.message);
    }
  }

  async function send() {
    const input = document.getElementById('chatInput');
    const body = input ? input.value.trim() : '';
    if (!body || !selectedUid) return;
    try {
      const data = await window.api.thread(selectedUid, body);
      messages = data.messages || [];
      if (input) input.value = '';
      renderChat();
      await refresh();
    } catch (e) {
      TS.util.toast(e.message);
    }
  }

  async function refresh() {
    if (panel() && !panel().classList.contains('open') && !timer) return;
    try {
      const social = await window.api.social();
      TS.state.social = social;
      TS.bus.emit('social', social);
      renderList();
      if (selectedUid) await loadThread(selectedUid);
    } catch (e) {
      // 离线或网络异常时静默
    }
  }

  const api = {
    async open() {
      const p = panel();
      if (!p) return;
      p.classList.remove('hidden');
      requestAnimationFrame(() => p.classList.add('open'));
      await refresh();
      if (!timer) timer = setInterval(refresh, POLL_MS);
    },
    close() {
      const p = panel();
      if (!p) return;
      p.classList.remove('open');
      setTimeout(() => { if (!p.classList.contains('open')) p.classList.add('hidden'); }, 260);
      if (timer) { clearInterval(timer); timer = null; }
    },
    toggle() {
      const p = panel();
      if (!p) return;
      if (p.classList.contains('open')) api.close(); else api.open();
    },
    async select(uid) {
      selectedUid = uid;
      messages = [];
      renderChat();
      await loadThread(uid);
      renderList();
    },
    refresh,
    setAddMode() {
      const p = panel();
      if (p && !p.classList.contains('open')) api.open();
      addMode = true;
      renderList();
      setTimeout(() => {
        const input = document.getElementById('addFriendName');
        if (input) input.focus();
      }, 50);
    },
  };

  // 抽屉打开时渲染一次列表
  document.addEventListener('DOMContentLoaded', () => {
    const search = document.getElementById('friendSearch');
    if (search) {
      search.addEventListener('input', TS.util.debounce(renderList, 150));
    }
    const addBtn = document.getElementById('addFriendBtn');
    if (addBtn) addBtn.addEventListener('click', () => api.setAddMode());
    const closeBtn = document.getElementById('friendClose');
    if (closeBtn) closeBtn.addEventListener('click', () => api.close());
  });

  TS.friends = api;
  TS.friendsRenderList = renderList;
}(window.TS));
