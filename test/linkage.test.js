'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ApiClient } = require('../src/core/api');

function mockApi() {
  const api = new ApiClient('http://x', { offline: false });
  api.accountToken = 'tok';
  const calls = [];
  api.request = async (method, route, body, token) => {
    calls.push({ method, route, body });
    return { ok: true, method, route, body };
  };
  return { api, calls };
}

test('联动：收件箱读取与已读标记端点正确', async () => {
  const { api, calls } = mockApi();
  await api.inbox();
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].route, '/api/client/v1/inbox');
  await api.inboxRead([1, 2]);
  assert.deepEqual(calls[1].body, { ids: [1, 2] });
  await api.inboxRead();
  assert.deepEqual(calls[2].body, {});
});

test('联动：下载进度上报包含 items 数组', async () => {
  const { api, calls } = mockApi();
  const items = [{ appid: 1, percent: 50, status: 'active' }];
  await api.reportDownloads(items);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].route, '/api/client/v1/downloads/progress');
  assert.deepEqual(calls[0].body.items, items);
});

test('联动：好友动态分页参数正确', async () => {
  const { api, calls } = mockApi();
  await api.activity(3);
  assert.equal(calls[0].route, '/api/client/v1/activity?page=3');
});

test('联动：账户级成就与云存档使用 client/v1 前缀', async () => {
  const { api, calls } = mockApi();
  await api.achievementsV1(7);
  assert.equal(calls[0].route, '/api/client/v1/apps/7/achievements');
  await api.unlockAchievementV1(7, 'first_kill');
  assert.equal(calls[1].route, '/api/client/v1/apps/7/achievements/first_kill/unlock');
  await api.cloudVersionsV1(7, 'save.sav');
  assert.equal(calls[2].route, '/api/client/v1/apps/7/cloud/save.sav/versions');
  await api.cloudRestoreV1(7, 'save.sav', 2);
  assert.equal(calls[3].route, '/api/client/v1/apps/7/cloud/save.sav/restore');
  assert.deepEqual(calls[3].body, { version: 2 });
});

test('版本管理：版本列表使用 client/v1 前缀且带账号令牌', async () => {
  const { api, calls } = mockApi();
  await api.appBuilds(7);
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].route, '/api/client/v1/apps/7/builds');
});

test('版本管理：安装与下载地址支持指定版本 bid', async () => {
  const { api, calls } = mockApi();
  api.appTokens[7] = 'app-tok';
  await api.appInstall(7, 42);
  assert.equal(calls[0].route, '/api/threstore/v1/apps/7/install?bid=42');
  assert.equal(calls[0].body, null);
  const url = api.buildUrl(7, 42);
  assert.equal(url, 'http://x/api/threstore/v1/apps/7/build?bid=42');
  // 不传 bid 时保持原行为
  await api.appInstall(7);
  assert.equal(calls[1].route, '/api/threstore/v1/apps/7/install');
  assert.equal(api.buildUrl(7), 'http://x/api/threstore/v1/apps/7/build');
});
