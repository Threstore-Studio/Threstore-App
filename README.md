# Threstore 桌面客户端

<p align="center">
  <a href="https://github.com/Threstore-Studio/Threstore-App">
    <img src="docs/brand/logo-horizontal.png" alt="Threstore" width="760">
  </a>
</p>

Threstore 的 Electron 桌面客户端。在整个平台里它承担 Steam 客户端那一层职责：**浏览商店、管理游戏库、下载与更新、与好友聊天、同步云存档与成就**。

下载层按 Steam 的思路重写：分片并发、断点续传、失败重试、SHA-256 校验、全局带宽限制与队列调度，并补上了「下完即安装」（解压归档、定位启动文件）。

## 界面预览

| 商店 | 我的库 |
|---|---|
| ![商店](docs/screenshots/client-store.png) | ![游戏库](docs/screenshots/client-library.png) |

| 下载管理 | 游戏详情 |
|---|---|
| ![下载](docs/screenshots/client-downloads.png) | ![详情](docs/screenshots/client-detail.png) |

| 好友与聊天 | 设置 |
|---|---|
| ![好友](docs/screenshots/client-friends.png) | ![设置](docs/screenshots/client-settings.png) |

登录页与社区：

![登录](docs/screenshots/client-login.png)

![社区](docs/screenshots/client-community.png)

## 功能对照

参考 Steam 客户端的组织方式，逐项落地到本平台的能力范围：

| 模块 | 能力 |
|---|---|
| 商店 | 精选 / 新品 / 热销 / 特别优惠 四组横向货架；顶部主推位；全局搜索；详情页含截图、简介、动态公告 |
| 游戏库 | 网格与列表两种视图；按名称 / 最近游玩 / 时长 / 安装状态排序；全部 / 已安装 / 收藏 / 最近四类筛选；库内搜索；收藏置顶 |
| 下载管理 | 同时下载数、全局限速、队列排序、单项暂停 / 继续 / 取消、全部暂停 / 继续、清理已完成、失败重试 |
| 安装 | 下载完成后自动解压归档，识别启动文件；卸载时清理安装目录 |
| 启动 | 真实拉起游戏进程，退出时统计本次时长并上报服务端；库内显示累计时长与最近游玩 |
| 云存档 | 列出存档文件、查看历史版本、一键回滚 |
| 成就 | 展示解锁状态与解锁时间 |
| 社交 | 好友在线状态（游戏中 / 在线 / 离线三组）、未读角标、聊天收发、添加好友 |
| 社区 | 讨论 / 指南 / 创意工坊三个板块，按游戏中心（hub）过滤 |
| 系统集成 | 单实例锁、`threstore://` 深链接安装、系统托盘、关闭到托盘、开机自启、窗口状态记忆 |
| 离线 | 离线模式不发任何请求，仅使用已安装内容；正常模式下网络抖动不影响已缓存数据 |

## 技术架构

Electron 三进程模型，与 Steam 客户端用 CEF 渲染整套 UI 的思路一致（都是 Chromium 内核 + 原生宿主）：

```
┌───────────────────────────── 主进程 (Node) ─────────────────────────────┐
│  main.js          单实例 / 托盘 / 深链接 / 心跳 / 凭据加密 / 窗口状态    │
│  ipc/manager.js   安装流水线：API → 队列 → 校验 → 解压 → 登记 → 启动     │
│  core/queue.js    调度器：并发上限、优先级、暂停恢复、自动重试           │
│  core/downloader  分片引擎：Range 并发、令牌桶限速、断点、SHA-256        │
│  core/extract.js  零依赖 ZIP 解压（含 Zip Slip 防护）                    │
│  core/gameRunner  进程启动与游玩时长统计                                 │
│  core/store.js    本地 JSON：设置 / 清单 / 收藏 / 队列快照               │
│  core/api.js      /api/client/v1 与 /api/threstore/v1 封装               │
└───────────────┬──────────────────────────────────────────────────────────┘
                │ contextBridge（白名单 IPC）
┌───────────────┴──────────────── 渲染进程 (Chromium) ────────────────────┐
│  ui/index.html + style.css + js/views/*                                  │
│  商店 / 库 / 下载 / 社区 / 好友抽屉 / 设置 / 详情覆盖层                   │
└──────────────────────────────────────────────────────────────────────────┘
```

渲染进程拿不到 Node 与 Electron 原生对象，只能调用 `preload.js` 暴露的白名单方法；主进程侧的 IPC 统一返回 `{ ok, data }`，异常转为 `{ ok: false, error }`。

### 下载引擎

服务端的构建下载接口已原生支持 HTTP Range（返回 `206 Partial Content`），因此无需改动后端即可实现 Steam 式行为：

| 能力 | 实现要点 |
|---|---|
| 分片并发 | 文件切成 2MB chunk，多连接并行请求不同 `Range` 区间，按偏移写入同一 `.part` 文件 |
| 正确背压 | 用 `for await` 消费响应流，限速时自动 pause/resume socket，不会把数据堆进内存 |
| 全局限速 | 令牌桶 `RateLimiter` 被所有任务共享，实现「总带宽上限」而非单任务上限 |
| 断点续传 | 每个 chunk 的完成位写入 `*.state.json`，重启后只补未完成分片 |
| 失败重试 | 单分片独立重试，指数退避（最多 5 次），不影响其它分片 |
| 完整性校验 | 完成后流式计算 SHA-256，不符则拒绝落盘；校验失败自动重下一次 |
| 队列调度 | `DownloadQueue` 控制同时下载数，超出排队；支持上移/下移调整启动顺序 |
| 增量检测 | 本地清单记录 `buildId`，与服务端比对，一致则跳过下载 |

### 安装与启动

下载完成不等于装好。归档包（zip）会被解压到 `apps/<appid>/game/`，然后在目录里定位启动文件（优先使用客户端配置的 `launch_exe`，否则取第一个 `.exe` / `.sh`），最后写入本地清单。启动时 `spawn` 真实进程，退出事件触发时长计算并调用 `/api/client/v1/apps/<id>/state` 上报。

### 安全与隐私

- 密码用系统钥匙串（`safeStorage`，Windows DPAPI / macOS Keychain / Linux libsecret）加密后落盘，仅用于换取应用级令牌；不可用时降级并记录警告
- ZIP 解压严格校验条目路径，拒绝 `../` 穿越写入安装目录之外
- 服务端地址只接受 `http://` / `https://`，外部链接一律交给系统浏览器
- 令牌失效（401）时立即清理本地状态并回到登录页

## 目录结构

```
Threstore-App/
├── src/
│   ├── main.js              主进程入口
│   ├── preload.js           contextBridge 白名单
│   ├── core/
│   │   ├── downloader.js    分片下载引擎 + 令牌桶限速
│   │   ├── queue.js         下载队列调度
│   │   ├── extract.js       ZIP 解压
│   │   ├── gameRunner.js    游戏进程与时长
│   │   ├── api.js           服务端接口封装
│   │   ├── store.js         本地状态存储
│   │   └── logger.js        滚动日志
│   ├── ipc/
│   │   └── manager.js       安装流水线与 IPC 事件
│   └── ui/
│       ├── index.html       壳层结构
│       ├── style.css        MONO 黑白设计
│       └── js/
│           ├── util.js      工具与图标
│           ├── state.js     共享状态
│           ├── app.js       引导、路由、下载条、通知
│           └── views/       商店 / 库 / 下载 / 社区 / 好友 / 设置 / 详情
├── assets/                  托盘与应用图标
├── test/                    下载、队列、解压测试
└── docs/screenshots/        界面截图
```

数据目录默认 `~/.threstore`：

```
~/.threstore/
├── store.json     设置、清单、收藏、队列快照、窗口几何
├── apps/<appid>/  安装目录
└── logs/          滚动日志
```

## 开发

环境要求：Node.js 18+（Electron 30 内置 `fetch`）。

```bash
npm install       # 安装 Electron 与打包工具
npm start         # 启动客户端
npm test          # 运行全部测试（无需 Electron）
```

首次启动在登录页填服务器地址，用平台账号登录。库里的作品来自服务端 `library` 接口，付费作品需先在网页完成支付。

## 测试

`npm test` 使用 Node 内置 `http` 起一个支持 Range 的 mock 服务器，全部零第三方依赖：

| 文件 | 覆盖 |
|---|---|
| `test/downloader.test.js` | 分片并发完整性、断点续传、哈希校验拒绝、暂停恢复、失败重试 |
| `test/engine.test.js` | 全局限速（实测平均速度低于阈值）、队列并发与自动启动、ZIP 解压与路径穿越防护、队列重排 |

此外做过一次真实端到端验证：启动服务端 → 登录 → 换取应用令牌 → 入队下载 → SHA-256 校验 → 解压 → 启动进程 → 上报时长，全链路通过。

## 打包

```bash
npm run pack      # electron-builder：Windows NSIS / Linux AppImage / macOS dmg
```

产物位于 `dist/`。图标位于 `assets/`。

## 依赖的服务端接口

| 接口 | 用途 |
|---|---|
| `POST /api/client/v1/login` `register` `logout` | 账户 |
| `GET /api/client/v1/library` | 游戏库（含构建信息与游玩时长） |
| `GET /api/client/v1/store` `browse` `store/apps/<id>` | 商店 |
| `GET /api/client/v1/community` | 社区 |
| `GET/POST /api/client/v1/social` `social/thread/<uid>` `social/friends` | 好友与聊天 |
| `POST /api/client/v1/presence` | 在线状态 |
| `POST /api/client/v1/apps/<id>/state` | 游玩时长上报 |
| `POST /api/threstore/v1/auth` | 换取应用级令牌 |
| `GET /api/threstore/v1/apps/<id>/install` `build` | 安装信息与构建下载（支持 Range） |
| `GET /api/threstore/v1/apps/<id>/achievements` | 成就 |
| `GET/POST /api/threstore/v1/apps/<id>/cloud/...` | 云存档与版本回滚 |

## 许可

MIT License © 2026 Threstore。与服务端项目一致。
