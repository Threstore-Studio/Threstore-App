'use strict';

/**
 * 下载引擎真实测试
 * ------------------------------------------------------------------
 * 用 Node 内置 http 起一个支持 Range 的 mock 服务器，验证：
 *   1. 分片并发下载后文件字节完整
   * 2. 断点续传（模拟中断后只续未完成分片）
 *   3. SHA-256 完整性校验（错误哈希必须被拒绝）
 *   4. 暂停后能继续完成
 * 零第三方依赖，用 node:test 运行。
 */

const test = require('node:test');
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { DownloadTask, hashFile } = require('../src/core/downloader');

/** 生成一个确定性数据块（便于校验） */
function makeData(size) {
  const buf = Buffer.alloc(size);
  for (let i = 0; i < size; i++) buf[i] = i % 251;
  return buf;
}

/** 启动支持 Range 的 mock 服务器；可注入延迟与失败逻辑 */
function startServer(data, opts = {}) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const range = req.headers.range;
      if (opts.delay) setTimeout(serve, opts.delay);
      else serve();
      function serve() {
        if (opts.failOnce && opts.failOnce.remaining > 0) {
          opts.failOnce.remaining -= 1;
          res.writeHead(500);
          return res.end('boom');
        }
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
      }
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'yqzx-dl-')); }

test('分片并发下载：文件字节完整且哈希正确', async () => {
  const data = makeData(3 * 1024 * 1024 + 12345); // 跨多个 1MB 分片
  const server = await startServer(data);
  const port = server.address().port;
  const dir = tmpdir();
  const dest = path.join(dir, 'game.bin');
  const task = new DownloadTask({
    url: `http://127.0.0.1:${port}/build`,
    dest, total: data.length, chunkSize: 512 * 1024, concurrency: 5,
  });
  const result = await task.start();
  assert.strictEqual(fs.statSync(dest).size, data.length);
  assert.ok(fs.readFileSync(dest).equals(data), '下载文件字节应与原始一致');
  assert.strictEqual(result.sha256, hashFile(dest));
  assert.strictEqual(task.chunksDone, task.chunkCount);
  server.close();
});

test('断点续传：中断后只下载未完成分片', async () => {
  const data = makeData(2 * 1024 * 1024 + 4096);
  const server = await startServer(data);
  const port = server.address().port;
  const dir = tmpdir();
  const dest = path.join(dir, 'resume.bin');

  // 第一次：启动后立即取消，模拟中断（至少完成若干分片）
  const task1 = new DownloadTask({
    url: `http://127.0.0.1:${port}/build`, dest, total: data.length,
    chunkSize: 256 * 1024, concurrency: 4,
  });
  let progressed = false;
  task1.on('chunk-done', () => {
    if (!progressed) { progressed = true; task1.cancel(); }
  });
  await assert.rejects(() => task1.start(), /取消/);

  const savedDone = new DownloadTask({
    url: `http://127.0.0.1:${port}/build`, dest, total: data.length, chunkSize: 256 * 1024,
  });
  savedDone.loadState();
  assert.ok(savedDone.chunksDone > 0, '应保存了已完成分片');
  assert.ok(savedDone.chunksDone < savedDone.chunkCount, '应还有未完成分片');

  // 第二次：新任务读取状态继续
  const task2 = new DownloadTask({
    url: `http://127.0.0.1:${port}/build`, dest, total: data.length,
    chunkSize: 256 * 1024, concurrency: 4,
  });
  const result = await task2.start();
  assert.ok(fs.readFileSync(dest).equals(data), '续传后文件应完整');
  assert.strictEqual(result.sha256, hashFile(dest));
  server.close();
});

test('完整性校验：期望哈希错误时必须拒绝', async () => {
  const data = makeData(1024 * 1024);
  const server = await startServer(data);
  const port = server.address().port;
  const dir = tmpdir();
  const dest = path.join(dir, 'verify.bin');
  const task = new DownloadTask({
    url: `http://127.0.0.1:${port}/build`, dest, total: data.length,
    chunkSize: 256 * 1024, concurrency: 3, expectSha256: 'deadbeef'.repeat(8),
  });
  await assert.rejects(() => task.start(), /完整性校验失败/);
  server.close();
});

test('暂停后恢复：最终仍能完整下载', async () => {
  const data = makeData(1024 * 1024 + 7777);
  const server = await startServer(data);
  const port = server.address().port;
  const dir = tmpdir();
  const dest = path.join(dir, 'pause.bin');
  const task = new DownloadTask({
    url: `http://127.0.0.1:${port}/build`, dest, total: data.length,
    chunkSize: 256 * 1024, concurrency: 3,
  });
  let paused = false;
  task.on('progress', () => {
    if (!paused) { paused = true; task.pause(); setTimeout(() => task.resume(), 150); }
  });
  const result = await task.start();
  assert.ok(fs.readFileSync(dest).equals(data), '暂停恢复后文件应完整');
  assert.strictEqual(result.sha256, hashFile(dest));
  server.close();
});

test('单分片失败自动重试后成功', async () => {
  const data = makeData(512 * 1024);
  const server = await startServer(data, { failOnce: { remaining: 2 } });
  const port = server.address().port;
  const dir = tmpdir();
  const dest = path.join(dir, 'retry.bin');
  const task = new DownloadTask({
    url: `http://127.0.0.1:${port}/build`, dest, total: data.length,
    chunkSize: 256 * 1024, concurrency: 2, retries: 5,
  });
  const result = await task.start();
  assert.ok(fs.readFileSync(dest).equals(data), '重试后文件应完整');
  assert.strictEqual(result.sha256, hashFile(dest));
  server.close();
});
