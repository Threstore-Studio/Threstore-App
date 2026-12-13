'use strict';

/**
 * 极简 ZIP 解压器（零第三方依赖）
 * ------------------------------------------------------------------
 * 只支持游戏安装包最常见的两种压缩方式：stored(0) 与 deflate(8)，
 * 不支持 zip64 与加密包——足够覆盖构建产物，避免引入第三方库。
 *
 * 安全：严格校验条目路径，禁止 ../ 穿越到安装目录之外（Zip Slip）。
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;

/** 从文件尾部搜索 EOCD 记录位置 */
function findEocd(fd, size) {
  const maxBack = Math.min(size, 66 * 1024);
  const buf = Buffer.alloc(maxBack);
  fs.readSync(fd, buf, 0, maxBack, size - maxBack);
  for (let i = maxBack - 22; i >= 0; i -= 1) {
    if (buf.readUInt32LE(i) === EOCD_SIG) return size - maxBack + i;
  }
  return -1;
}

/** 解析中央目录，返回条目元数据数组 */
function readCentralDirectory(fd, eocdOffset) {
  const eocd = Buffer.alloc(22);
  fs.readSync(fd, eocd, 0, 22, eocdOffset);
  const total = eocd.readUInt16LE(10);
  const cdSize = eocd.readUInt32LE(12);
  const cdOffset = eocd.readUInt32LE(16);

  const cd = Buffer.alloc(cdSize);
  fs.readSync(fd, cd, 0, cdSize, cdOffset);

  const entries = [];
  let p = 0;
  for (let i = 0; i < total && p + 46 <= cd.length; i += 1) {
    if (cd.readUInt32LE(p) !== CEN_SIG) break;
    const method = cd.readUInt16LE(p + 10);
    const compSize = cd.readUInt32LE(p + 20);
    const rawSize = cd.readUInt32LE(p + 24);
    const nameLen = cd.readUInt16LE(p + 28);
    const extraLen = cd.readUInt16LE(p + 30);
    const commentLen = cd.readUInt16LE(p + 32);
    const localOffset = cd.readUInt32LE(p + 42);
    const name = cd.toString('utf8', p + 46, p + 46 + nameLen);
    entries.push({ name, method, compSize, rawSize, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** 校验条目路径，返回安全的目标绝对路径；非法路径返回 null */
function safeJoin(root, name) {
  // 统一分隔符，去掉前导斜杠
  const normalized = name.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.endsWith('/')) return null; // 目录条目
  const target = path.resolve(root, normalized);
  const rootResolved = path.resolve(root);
  if (target !== rootResolved && !target.startsWith(rootResolved + path.sep)) return null;
  return target;
}

/**
 * 解压 zip 到目标目录。
 * @param {string} zipPath
 * @param {string} outDir
 * @param {(done:number,total:number)=>void} [onProgress]
 * @returns {{files:number, bytes:number}}
 */
function extractZip(zipPath, outDir, onProgress) {
  const fd = fs.openSync(zipPath, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const eocdOffset = findEocd(fd, size);
    if (eocdOffset < 0) throw new Error('不是有效的 zip 文件（未找到目录尾部）');

    const entries = readCentralDirectory(fd, eocdOffset);
    if (!entries.length) throw new Error('zip 文件为空');

    fs.mkdirSync(outDir, { recursive: true });
    let files = 0;
    let bytes = 0;

    entries.forEach((entry, index) => {
      const target = safeJoin(outDir, entry.name);
      if (!target) return;
      fs.mkdirSync(path.dirname(target), { recursive: true });

      // 读本地文件头，跳过文件名与扩展字段后即为数据区
      const loc = Buffer.alloc(30);
      fs.readSync(fd, loc, 0, 30, entry.localOffset);
      if (loc.readUInt32LE(0) !== LOC_SIG) throw new Error(`条目 ${entry.name} 的本地头损坏`);
      const nameLen = loc.readUInt16LE(26);
      const extraLen = loc.readUInt16LE(28);
      const dataOffset = entry.localOffset + 30 + nameLen + extraLen;

      if (entry.compSize === 0xffffffff || entry.rawSize === 0xffffffff) {
        throw new Error('暂不支持 zip64 格式的安装包');
      }

      const raw = Buffer.alloc(entry.compSize);
      fs.readSync(fd, raw, 0, entry.compSize, dataOffset);

      let data;
      if (entry.method === 0) data = raw;
      else if (entry.method === 8) data = zlib.inflateRawSync(raw);
      else throw new Error(`不支持的压缩方式 ${entry.method}（${entry.name}）`);

      fs.writeFileSync(target, data);
      // 还原可执行权限，Linux/macOS 下游戏才能直接运行
      try {
        const mode = entry.name.endsWith('/') ? 0o755 : 0o644;
        fs.chmodSync(target, mode);
      } catch (_e) { /* Windows 上忽略 */ }

      files += 1;
      bytes += data.length;
      if (onProgress) onProgress(files, entries.length);
    });

    return { files, bytes };
  } finally {
    fs.closeSync(fd);
  }
}

/** 在解压目录中寻找启动可执行文件：优先指定名，否则取第一个 .exe/.sh */
function findLaunchTarget(dir, preferred) {
  const tryNames = [preferred, 'game.exe', 'Game.exe', 'start.sh', 'run.sh'].filter(Boolean);
  for (const name of tryNames) {
    const p = path.join(dir, name);
    if (fs.existsSync(p)) return p;
  }
  // 递归找第一个可执行候选（深度限制 3 层，避免遍历大型资源目录）
  const queue = [{ dir, depth: 0 }];
  while (queue.length) {
    const { dir: cur, depth } = queue.shift();
    let list;
    try { list = fs.readdirSync(cur, { withFileTypes: true }); } catch (_e) { continue; }
    const exe = list.find((d) => d.isFile() && /\.(exe|sh)$/i.test(d.name));
    if (exe) return path.join(cur, exe.name);
    if (depth < 3) {
      list.filter((d) => d.isDirectory()).forEach((d) => queue.push({ dir: path.join(cur, d.name), depth: depth + 1 }));
    }
  }
  return null;
}

module.exports = { extractZip, findLaunchTarget };
