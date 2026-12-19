'use strict';

/**
 * Threstore 服务端 API 客户端 v2
 * ------------------------------------------------------------------
 * 对接 app.py 的接口：
 *   - /api/client/v1/*      账户级（登录、库、商店、社交、社区、云存档）
 *   - /api/threstore/v1/*   应用级（单 appid 的客户端令牌：安装信息、构建、成就、云存档）
 *
 * 只使用全局 fetch（Node 18+ / Electron 内置），零第三方依赖。
 */

class ApiClient {
  /**
   * @param {string} baseUrl 站点根地址，如 http://127.0.0.1:5000
   * @param {object} [opts]
   * @param {boolean} [opts.offline] 离线模式：所有请求直接失败，由上层使用本地缓存
   */
  constructor(baseUrl, opts = {}) {
    this.baseUrl = String(baseUrl || '').replace(/\/+$/, '');
    this.accountToken = null;   // /api/client/v1 的 Bearer token
    this.appTokens = {};        // appid -> 应用客户端令牌
    this.offline = Boolean(opts.offline);
    this.onUnauthorized = null; // 回调：令牌失效时通知主进程
  }

  _init(method, body, token) {
    const init = { method, headers: { Accept: 'application/json' } };
    if (body != null) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    if (token) init.headers.Authorization = `Bearer ${token}`;
    return init;
  }

  async request(method, route, body, token) {
    if (this.offline) throw new Error('离线模式下无法访问服务器。');
    const url = this.baseUrl + route;
    let res;
    try {
      res = await fetch(url, this._init(method, body, token || this.accountToken));
    } catch (e) {
      throw new Error(`无法连接服务器：${e.message}`);
    }
    let data;
    try {
      data = await res.json();
    } catch (_e) {
      throw new Error(`服务端返回了非 JSON 响应（HTTP ${res.status}）`);
    }
    if (res.status === 401 && this.onUnauthorized) this.onUnauthorized();
    if (!res.ok || data.ok === false) {
      const err = new Error(data.error || `请求失败（HTTP ${res.status}）`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  /** 把服务端返回的相对路径（如 /art/1/header.svg）转成绝对 URL */
  abs(pathOrUrl) {
    if (!pathOrUrl) return '';
    if (/^https?:\/\//.test(pathOrUrl)) return pathOrUrl;
    return this.baseUrl + (pathOrUrl.startsWith('/') ? '' : '/') + pathOrUrl;
  }

  // ---------------- 账户 ----------------

  async login(username, password) {
    const data = await this.request('POST', '/api/client/v1/login', { username, password }, null);
    this.accountToken = data.token;
    return data.user;
  }

  async register(username, password, nickname) {
    const data = await this.request('POST', '/api/client/v1/register',
      { username, password, nickname }, null);
    this.accountToken = data.token;
    return data.user;
  }

  async claimPoints() {
    return this.request('POST', '/api/client/v1/points/claim', {});
  }

  async logout() {
    try { await this.request('POST', '/api/client/v1/logout', {}); } finally {
      this.accountToken = null;
      this.appTokens = {};
    }
  }

  // ---------------- 游戏库 ----------------

  async library() {
    return this.request('GET', '/api/client/v1/library');
  }

  async appDetail(appid) {
    return this.request('GET', `/api/client/v1/apps/${appid}`);
  }

  async addToLibrary(appid) {
    return this.request('POST', '/api/client/v1/library/add', { appid });
  }

  contentUrl(appid) {
    return this.baseUrl + `/api/client/v1/apps/${appid}/content`;
  }

  async reportState(appid, minutes, installed) {
    return this.request('POST', `/api/client/v1/apps/${appid}/state`, { minutes, installed });
  }

  // ---------------- 商店 ----------------

  async store() {
    return this.request('GET', '/api/client/v1/store');
  }

  /**
   * 搜索/浏览。sort 与后端 SORTS 对应（relevance / price / release / sales ...）
   * @param {{term?:string, tag?:string, sort?:string}} params
   */
  async browse(params = {}) {
    const qs = new URLSearchParams();
    if (params.term) qs.set('term', params.term);
    if (params.tag) qs.set('tag', params.tag);
    if (params.sort) qs.set('sort', params.sort);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.request('GET', `/api/client/v1/browse${suffix}`);
  }

  async storeApp(appid) {
    return this.request('GET', `/api/client/v1/store/apps/${appid}`);
  }

  async news(appid) {
    return this.request('GET', `/api/client/v1/apps/${appid}/news`);
  }

  // ---------------- 社区 ----------------

  async community(params = {}) {
    const qs = new URLSearchParams();
    if (params.section) qs.set('section', params.section);
    if (params.appid) qs.set('appid', params.appid);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.request('GET', `/api/client/v1/community${suffix}`);
  }

  // ---------------- 社交 ----------------

  async social() {
    return this.request('GET', '/api/client/v1/social');
  }

  async thread(uid, body) {
    return this.request('POST', `/api/client/v1/social/thread/${uid}`, body ? { body } : {});
  }

  async addFriend(username) {
    return this.request('POST', '/api/client/v1/social/friends', { username });
  }

  /** 上报在线状态：playing=true 时带 appid；{offline:true} 表示下线 */
  async presence(payload) {
    return this.request('POST', '/api/client/v1/presence', payload || {});
  }

  // ---------------- 云存档 ----------------

  async cloudList(appid) {
    return this.request('GET', `/api/client/v1/apps/${appid}/cloud`);
  }

  cloudUrl(appid, name) {
    return this.baseUrl + `/api/client/v1/apps/${appid}/cloud/${encodeURIComponent(name)}`;
  }

  async cloudVersions(appid, name) {
    return this.request('GET', `/api/threstore/v1/apps/${appid}/cloud/${encodeURIComponent(name)}/versions`,
      null, this.appTokens[appid]);
  }

  async cloudRestore(appid, name, versionId) {
    return this.request('POST', `/api/threstore/v1/apps/${appid}/cloud/${encodeURIComponent(name)}/restore`,
      { version_id: versionId }, this.appTokens[appid]);
  }

  // ---------------- 应用级（app token） ----------------

  /** 用账号密码换取某个 appid 的应用令牌；调用方需保证凭据可用 */
  async appAuth(username, password, appid) {
    const data = await this.request('POST', '/api/threstore/v1/auth',
      { username, password, appid }, null);
    this.appTokens[appid] = data.token;
    return data;
  }

  async appInstall(appid, bid) {
    // bid 可选：指定要安装/回退到的构建版本 id。
    const q = bid ? `?bid=${encodeURIComponent(bid)}` : '';
    return this.request('GET', `/api/threstore/v1/apps/${appid}/install${q}`,
      null, this.appTokens[appid]);
  }

  buildUrl(appid, bid) {
    const q = bid ? `?bid=${encodeURIComponent(bid)}` : '';
    return this.baseUrl + `/api/threstore/v1/apps/${appid}/build${q}`;
  }

  /** 账号级：某应用的版本时间线（供更新/回退选择），无需应用令牌。 */
  async appBuilds(appid) {
    return this.request('GET', `/api/client/v1/apps/${appid}/builds`,
      null, this.accountToken);
  }

  async achievements(appid) {
    return this.request('GET', `/api/threstore/v1/apps/${appid}/achievements`,
      null, this.appTokens[appid]);
  }

  async unlockAchievement(appid, code) {
    return this.request('POST', `/api/threstore/v1/apps/${appid}/achievements/${encodeURIComponent(code)}/unlock`,
      {}, this.appTokens[appid]);
  }

  // ---------------- 联动：统一收件箱 / 下载进度 / 动态 ----------------

  /** 收件箱：私信 / 好友申请 / 成就 / 下载 / 云存档 聚合 */
  async inbox() {
    return this.request('GET', '/api/client/v1/inbox');
  }

  /** 标记收件箱已读；ids 为空表示全部 */
  async inboxRead(ids) {
    return this.request('POST', '/api/client/v1/inbox/read', ids ? { ids } : {});
  }

  /** 上报下载/安装进度（items: [{appid,name,phase,percent,received,total,speed_bps,eta_sec,status}]） */
  async reportDownloads(items) {
    return this.request('POST', '/api/client/v1/downloads/progress', { items });
  }

  /** 查询账号下所有客户端的下载进度 */
  async downloads() {
    return this.request('GET', '/api/client/v1/downloads');
  }

  /** 清除一条下载记录 */
  async clearDownload(appid) {
    return this.request('POST', `/api/client/v1/downloads/${appid}/clear`);
  }

  /** 好友动态（分页） */
  async activity(page) {
    return this.request('GET', `/api/client/v1/activity?page=${page || 1}`);
  }

  // ---------------- 联动：账户级成就与云存档（无需 app token） ----------------

  async achievementsV1(appid) {
    return this.request('GET', `/api/client/v1/apps/${appid}/achievements`);
  }

  async unlockAchievementV1(appid, code) {
    return this.request('POST', `/api/client/v1/apps/${appid}/achievements/${encodeURIComponent(code)}/unlock`, {});
  }

  async cloudVersionsV1(appid, name) {
    return this.request('GET', `/api/client/v1/apps/${appid}/cloud/${encodeURIComponent(name)}/versions`);
  }

  async cloudRestoreV1(appid, name, version) {
    return this.request('POST', `/api/client/v1/apps/${appid}/cloud/${encodeURIComponent(name)}/restore`, { version });
  }
}

module.exports = { ApiClient };
