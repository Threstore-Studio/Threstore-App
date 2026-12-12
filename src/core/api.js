'use strict';

/**
 * Threstore 服务端 API 客户端
 * ------------------------------------------------------------------
 * 对接 app.py 中的两套接口：
 *   - /api/client/v1/*        账户级（登录、游戏库、云存档、好友、商店）
 *   - /api/threstore/v1/*   应用级（需要针对单个 appid 的客户端令牌）
 *
 * 只使用全局 fetch（Node 18+ / Electron 30 内置），零第三方依赖。
 */

class ApiClient {
  /**
   * @param {string} baseUrl 站点根地址，如 http://127.0.0.1:5000
   */
  constructor(baseUrl) {
    this.baseUrl = String(baseUrl || '').replace(/\/+$/, '');
    this.accountToken = null;   // /api/client/v1 的 Bearer token
    this.appTokens = {};        // appid -> 应用客户端令牌
  }

  /** 构造带基础头的 RequestInit */
  _init(method, body, token) {
    const init = { method, headers: { Accept: 'application/json' } };
    if (body != null) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    if (token) init.headers['Authorization'] = `Bearer ${token}`;
    return init;
  }

  /** 统一请求：解析 JSON，非 ok 抛出带服务端 error 的错误 */
  async request(method, route, body, token) {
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
    if (!res.ok || data.ok === false) {
      const err = new Error(data.error || `请求失败（HTTP ${res.status}）`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  // ---------------- 账户级 API（/api/client/v1） ----------------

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

  async library() {
    return this.request('GET', '/api/client/v1/library');
  }

  async addToLibrary(appid) {
    return this.request('POST', '/api/client/v1/library/add', { appid });
  }

  /** 内容下载地址（返回二进制流，交给下载引擎处理） */
  contentUrl(appid) {
    return this.baseUrl + `/api/client/v1/apps/${appid}/content`;
  }

  /** 上报运行时长与安装状态 */
  async reportState(appid, minutes, installed) {
    return this.request('POST', `/api/client/v1/apps/${appid}/state`, { minutes, installed });
  }

  // ---------------- 云存档（/api/client/v1） ----------------

  async cloudList(appid) {
    return this.request('GET', `/api/client/v1/apps/${appid}/cloud`);
  }

  cloudUrl(appid, name) {
    return this.baseUrl + `/api/client/v1/apps/${appid}/cloud/${encodeURIComponent(name)}`;
  }

  // ---------------- 应用级 API（/api/threstore/v1） ----------------

  /** 用账号密码换取某个 appid 的应用令牌 */
  async appAuth(username, password, appid) {
    const data = await this.request('POST', '/api/threstore/v1/auth',
      { username, password, appid }, null);
    this.appTokens[appid] = data.token;
    return data;
  }

  /** 查询应用的安装信息与当前构建（含下载相对路径、字节数） */
  async appInstall(appid) {
    return this.request('GET', `/api/threstore/v1/apps/${appid}/install`,
      null, this.appTokens[appid]);
  }

  /** 构建二进制下载地址（供下载引擎使用，需带应用令牌头） */
  buildUrl(appid) {
    return this.baseUrl + `/api/threstore/v1/apps/${appid}/build`;
  }

  async achievements(appid) {
    return this.request('GET', `/api/threstore/v1/apps/${appid}/achievements`,
      null, this.appTokens[appid]);
  }

  async unlockAchievement(appid, code) {
    return this.request('POST', `/api/threstore/v1/apps/${appid}/achievements/${encodeURIComponent(code)}/unlock`,
      {}, this.appTokens[appid]);
  }
}

module.exports = { ApiClient };
