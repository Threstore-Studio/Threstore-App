'use strict';

/**
 * 下载引擎扩展测试：限速、队列调度、ZIP 解压
 * ------------------------------------------------------------------
 * 验证 v2 新增的三块能力，与 downloader.test.js 互补：
 *   1. 全局令牌桶限速确实把平均速度压到阈值以下
 *   2. 队列同时下载数受限，前一个完成后自动启动下一个
 *   3. 解压能还原文件内容，并拒绝路径穿越条目
 */

const test = require('node:test');
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { DownloadTask, RateLimiter, hashFile } = require('../src/core/downloader');
const { DownloadQueue } = require('../src/core/queue');
const { extractZip, findLaunchTarget } = require('../src/core/extract');

function makeData(size) {
  const buf = Buffer.alloc(size);
  for (let i = 0; i < size; i += 1) buf[i] = (i * 7) % 251;
  return buf;
}

/** 支持 Range 的 mock 服务器 */
function startServer(data) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const range = req.headers.range;
      if (!range || !range.startsWith('bytes=')) {
        res.writeHead(200, { 'Content-Length': data.length });
        return res.end(data);
      }
      const m = /bytes=(\d+)-(\d+)/.exec(range);
      if (!m) { res.writeHead(416); return res.end(); }
      const start = Number(m[1]);
      const end = Math.min(Number(m[2]), data.length - 1);
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${data.length}`,
        'Content-Length': end - start + 1,
        'Accept-Ranges': 'bytes',
      });
      res.end(data.subarray(start, end + 1));
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `threstore-${name}-`));

test('全局限速：平均速度不超过设定值', async () => {
  const data = makeData(3 * 1024 * 1024); // 3MB
  const server = await startServer(data);
  const url = `http://127.0.0.1:${server.address().port}/file.bin`;
  const dir = tmp('rate');

  // 限速 1.5MB/s，3MB 理论最短 2s；给 30% 容差
  const limiter = new RateLimiter(1.5 * 1024 * 1024);
  const task = new DownloadTask({
    url, dest: path.join(dir, 'f.bin'), total: data.length,
    chunkSize: 512 * 1024, concurrency: 4, limiter,
  });

  const started = Date.now();
  const result = await task.start();
  const elapsed = (Date.now() - started) / 1000;
  server.close();

  assert.strictEqual(result.bytes, data.length);
  assert.strictEqual(result.sha256, hashFile(path.join(dir, 'f.bin')));
  // 未限速时本地下载 3MB 通常 < 300ms；限速后应明显更慢
  assert.ok(elapsed >= 1.4, `限速后耗时过短：${elapsed.toFixed(2)}s`);
  const avgBps = data.length / elapsed;
  assert.ok(avgBps <= 1.5 * 1024 * 1024 * 1.35,
    `平均速度 ${(avgBps / 1048576).toFixed(2)} MB/s 超过阈值`);
});

test('队列调度：并发受限，完成后自动启动下一个', async () => {
  const dataA = makeData(512 * 1024);
  const dataB = makeData(640 * 1024);
  const serverA = await startServer(dataA);
  const serverB = await startServer(dataB);
  const dir = tmp('queue');

  const queue = new DownloadQueue({ maxConcurrent: 1 });
  const started = [];

  const makeTask = (name, url, data) => {
    const t = new DownloadTask({
      url, dest: path.join(dir, name), total: data.length,
      chunkSize: 256 * 1024, concurrency: 2,
    });
    t.on('chunk-done', () => { /* 触发进度链路 */ });
    return t;
  };

  queue.on('change', () => {
    queue.entries.forEach((e) => {
      if (e.status === 'downloading' && !started.includes(e.appid)) started.push(e.appid);
    });
  });

  queue.add({ appid: 1, name: 'A', task: makeTask('a.bin', `http://127.0.0.1:${serverA.address().port}/a`, dataA) });
  queue.add({ appid: 2, name: 'B', task: makeTask('b.bin', `http://127.0.0.1:${serverB.address().port}/b`, dataB) });

  // 刚加入时只应有 1 个处于下载中
  const firstRunning = queue.entries.filter((e) => e.status === 'downloading').length;
  assert.strictEqual(firstRunning, 1, '并发限制未生效');

  await new Promise((resolve) => {
    const check = setInterval(() => {
      if (queue.entries.every((e) => e.status === 'done' || e.status === 'failed')) {
        clearInterval(check);
        resolve();
      }
    }, 80);
    setTimeout(() => { clearInterval(check); resolve(); }, 15000);
  });

  serverA.close();
  serverB.close();

  assert.deepStrictEqual(queue.entries.map((e) => e.status), ['done', 'done']);
  assert.ok(started.includes(1) && started.includes(2), '两个任务都应被启动过');
  assert.strictEqual(fs.statSync(path.join(dir, 'a.bin')).size, dataA.length);
  assert.strictEqual(fs.statSync(path.join(dir, 'b.bin')).size, dataB.length);
});

test('ZIP 解压：还原内容并拒绝路径穿越', () => {
  const zip = path.join(__dirname, 'fixtures', 'sample.zip');
  assert.ok(fs.existsSync(zip), '缺少测试样本 sample.zip');

  const outDir = tmp('unzip');
  const result = extractZip(zip, outDir);

  assert.ok(result.files >= 3, `解压文件过少：${result.files}`);
  const exe = path.join(outDir, 'game.exe');
  assert.ok(fs.existsSync(exe), 'game.exe 未解压');
  assert.match(fs.readFileSync(exe, 'utf8'), /fixture game/);
  assert.match(fs.readFileSync(path.join(outDir, 'data', 'config.json'), 'utf8'), /volume/);

  // 路径穿越必须被拦截：evil.txt 不能出现在 outDir 的上一级
  const escaped = path.join(outDir, '..', 'evil.txt');
  assert.ok(!fs.existsSync(escaped), '路径穿越条目被写出了安装目录');

  // 启动目标识别
  const target = findLaunchTarget(outDir, 'game.exe');
  assert.ok(target && target.endsWith('game.exe'), '未能识别启动文件');
});

test('队列优先级：move 改变顺序并影响启动次序', () => {
  const queue = new DownloadQueue({ maxConcurrent: 1 });
  const fakeTask = () => {
    const t = new DownloadTask({ url: 'http://127.0.0.1:1/x', dest: '/tmp/x.bin', total: 1024 });
    t.start = () => Promise.resolve({ path: '/tmp/x.bin', bytes: 1024, sha256: 'x' });
    return t;
  };
  queue.add({ appid: 10, name: '十', task: fakeTask() });
  queue.add({ appid: 20, name: '二十', task: fakeTask() });
  assert.deepStrictEqual(queue.entries.map((e) => e.appid), [10, 20]);

  queue.move(20, -1);
  assert.deepStrictEqual(queue.entries.map((e) => e.appid), [20, 10]);

  queue.setMaxConcurrent(2);
  assert.strictEqual(queue.maxConcurrent, 2);
  assert.strictEqual(queue.setRate(2 * 1024 * 1024), undefined);
  assert.strictEqual(queue.limiter.rate, 2 * 1024 * 1024);
});
