# Threstore 桌面客户端

Threstore 的 Electron 桌面客户端，核心是一套 **Steam 式下载引擎**：分片并发、断点续传、失败重试、完整性校验与增量检测。

## 界面预览

**登录**

![登录](docs/screenshots/client-login.png)

**我的库**

![游戏库](docs/screenshots/client-library.png)

**下载队列**

![下载队列](docs/screenshots/client-downloads.png)

## 下载技术

客户端并不直接照搬 Steam 的私有 SteamPipe 协议（depot / LZMA / AES / CDN），而是用标准 HTTP Range 在应用层实现同类能力：

| 能力 | 实现方式 |
|---|---|
| 分片并发 | 把文件切成固定 chunk（默认 4MB），多个连接并行请求不同 `Range` 区间，直接写入同一文件的对应偏移 |
| 断点续传 | 每个 chunk 的完成状态写入 `*.state.json`，中断后只下载未完成分片 |
| 失败重试 | 单分片独立重试，指数退避（最多 5 次），互不影响 |
| 完整性校验 | 下载完成后流式计算 SHA-256；提供期望哈希时强制比对，不符则拒绝落盘 |
| 增量检测 | 本地清单记录每个应用的 `buildId`，与服务端构建号比对，一致则跳过下载 |
| 可控性 | 支持暂停 / 继续 / 取消，进度经事件实时上报 UI |

> 服务端 `/api/.../build` 已原生支持 `Range` 请求并返回 `206 Partial Content`，因此无需改动后端即可实现上述能力。当前 `builds` 表不含哈希字段，故校验值由客户端计算后写入本地清单，供后续增量比对。

## 架构

```
src/
├── main.js              Electron 主进程：窗口、IPC 注册、核心单例
├── preload.js           预加载：向渲染进程安全暴露 window.api
├── core/
│   ├── downloader.js    下载引擎（零第三方依赖，可独立测试）
│   ├── api.js           服务端 API 客户端（/api/client/v1 + /api/threstore/v1）
│   └── store.js         本地 JSON 存储：清单 / 配置 / 下载状态
├── ipc/
│   └── manager.js       下载管理器：串联 API、断点续传与清单登记
└── ui/
    ├── index.html       登录 / 游戏库 / 下载队列界面
    ├── style.css        MONO 黑白灰样式
    └── app.js           渲染进程逻辑
```

数据流：`渲染进程 UI` → `window.api` → `IPC` → `DownloadManager` → `DownloadTask（分片下载）` → 落盘 + 清单。

## 开发

环境要求：Node.js 18+（Electron 30 内置 fetch）。

```bash
npm install          # 安装 Electron 与打包工具
npm start            # 启动客户端
npm test             # 运行下载引擎测试（无需 Electron）
```

首次启动在登录页填入服务器地址（默认 `http://127.0.0.1:5000`），用网页端账号登录。在网页商店获取游戏后，客户端「我的库」即可看到并下载安装。

## 测试覆盖

`test/downloader.test.js` 使用内置 http 搭建支持 Range 的 mock 服务器，覆盖：

1. 分片并发下载后文件字节完整、哈希正确
2. 断点续传（模拟中断后仅续未完成分片）
3. 完整性校验失败必须拒绝
4. 暂停后恢复仍能完成
5. 单分片失败自动重试后成功

所有测试零第三方依赖，直接 `node --test` 运行。

## 打包

```bash
npm run pack         # electron-builder 生成 Windows NSIS / Linux AppImage / macOS dmg
```

产物位于 `dist/`。

## 许可

MIT License © 2026 Threstore。与服务端项目一致。
