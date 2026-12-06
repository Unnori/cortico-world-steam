# 开发文档

面向改代码的人。普通用户看 [README](../README.md) 就够了。

- [数据从哪来](#数据从哪来)
- [交叉校验:三份证据](#交叉校验三份证据)
- [主动事件与性能](#主动事件与性能)
- [配置](#配置)
- [各工具的实现细节](#各工具的实现细节)
- [申请 key](#申请-key)
- [网络与代理](#网络与代理)
- [面板与浏览器端产物](#面板与浏览器端产物)
- [环境提示词里的占位符](#环境提示词里的占位符)
- [开发与发布](#开发与发布)
- [目录](#目录)

## 数据从哪来

**本地,不要 key:**

| 来源 | 内容 |
|---|---|
| 注册表 `HKCU\Software\Valve\Steam` | `RunningAppID`(正在玩)、`ActiveUser` |
| `userdata/<id>/config/localconfig.vdf` | 每款游戏的 `Playtime`(分钟)、`LastPlayed` |
| `steamapps/appmanifest_*.acf`(所有库) | 已安装游戏的名字、安装目录 |
| `userdata/<id>/config/librarycache/achievement_progress.json` | 成就进度**索引**(不是每款都有) |
| `userdata/<id>/config/librarycache/<appid>.json` | **单款成就明细**:`nAchieved`/`nTotal` + 每条名字、描述、解锁时间 |
| `userdata/<id>/760/remote/<appid>/screenshots` | 截图数量与时间 |
| `config/loginusers.vdf` | 本机登录过的账号:SteamID64、昵称 |
| 进程表 + 主窗口 | 「现在是不是真在玩」的旁证 |

**联网(都要 key,除了完成率):**

| 来源 | 内容 |
|---|---|
| `ISteamUserStats/GetGlobalAchievementPercentagesForApp` | 成就的全服完成率(公开接口,**不要 key**) |
| `IPlayerService/GetOwnedGames` | **未安装游戏的名字** |
| `IPlayerService/GetRecentlyPlayedGames` | 最近两周玩了什么、各多久 |
| `ISteamUserStats/GetSchemaForGame` | 成就名称与描述 |
| `ISteamUserStats/GetPlayerAchievements` | 每一条成就到底解锁了没 |
| `ISteamUser/GetPlayerSummaries` | 自己的档案、好友在线状态 |
| `ISteamUser/GetFriendList` | 好友列表(要求列表公开) |
| Steam Storefront `appdetails?cc=<地区>` | 该区现价与折扣(币种跟着地区) |
| Steam Storefront `storesearch` | 库里没有的游戏,按名字找 appid |
| **IsThereAnyDeal** `/games/prices/v3?country=<地区>` | **该区历史最低价** + 各商店当前最低 |

**为什么需要 key**:`localconfig.vdf` 里只存 appid,不存游戏名。已安装的能从 `appmanifest` 补,
但玩过、已经卸载的那些就只有数字。配了 key 才会显示成名字。

`GetOwnedGames` 那份结果在内存里缓存 **10 分钟**——工具调用频繁时不会每次都发请求。

> 部分接口还要求账号隐私设置里**「游戏详情」公开**(`GetOwnedGames` / `GetPlayerAchievements`),
> 好友还要**「好友列表」公开**。私密账号不会报错,只是拿回来是空的。

**两种账号 ID 别搞混**:`userdata` 目录名是**32 位账号 ID**(形如 `123456789`),Web API 要
**64 位 SteamID**(形如 `7656119xxxxxxxxxx`)。代码用 `toAccountId()` / `toSteamId64()` 双向换算:
读本地文件用前者,联网用后者。配置里填哪种都行。

`steam_status` 会顺手探一次 key(`GetPlayerSummaries`),把「已配置 / Steam 拒绝(401/403) /
查不到这个玩家」分开告诉你,不用靠猜。

## 交叉校验:三份证据

`steam_now` **不只看注册表**。Steam 的 `RunningAppID` 是客户端自己写的,退出游戏后**可能残留一阵**,
甚至能停在上一次的值;单看它会把「刚才玩过」当成「正在玩」。

所以每份结论背后有三份证据,全部来自本机,一次调用同时取回:

1. **注册表**的 `RunningAppID`
2. **进程表**里那个游戏安装目录下的可执行文件在不在跑(覆盖 `libraryfolders.vdf` 里的所有库)
3. 这个进程有没有**可见的主窗口**(`MainWindowHandle ≠ 0`)

| verdict | 含义 | 依据 |
|---|---|---|
| `confirmed` | 确实在玩 | 三方都对上 |
| `likely` | 大概在玩 | 注册表 + 进程,但没抓到主窗口 |
| `stale` | 看着像在玩,其实退了 | 只有注册表有(残留值) |
| `outside` | 有游戏在跑,不是 Steam 启动的 | 只有进程有 |
| `idle` | 没在玩 | 都没有 |

回执里的 `verdict` 就是结论,**环境提示词要求模型照着它说话,不许自己升格**。

### 已知限制

- **全屏独占、窗口在子进程里、或者刚启动还在加载**时,可能拿不到主窗口 → 退化成 `likely`。
  这是保守的,不会误报成 `confirmed`。
- **启动器类的进程**(先起 launcher 再起游戏)可能只扫到 launcher;主窗口在游戏进程上时没问题,
  在 launcher 上时也能算 `confirmed`。
- **魔改版、独立启动器**导致进程路径不在 `steamapps/common` 下时,扫不到进程 → 退化成 `stale`。
- 进程扫描有 **5 秒缓存**,`stale` 只说明「这一刻没证据」,不代表游戏进程一定不在了。

一句话:**`confirmed` 可信,`likely` 是「有证据但不全」,`stale` 是「注册表说有但没旁证」。**

## 主动事件与性能

每 `pollSeconds`(默认 **3 秒**)读一次 `RunningAppID`。**开游戏 / 换游戏 / 退出游戏**时推一条
`steam.activity` 事件,由模型自己决定接不接话。`reachOut: false` 可以关掉,工具照常能用。

两道防误报:

1. **进程必须真的在跑。** 注册表说「开了」不算数——退出后 `RunningAppID` 会残留,
   推事件前先确认该游戏的进程在进程表里。没有进程就当没发生,不推。
2. **启动时先记基线。** World 挂载那一刻正在玩的游戏不会被当成「刚开」,
   所以重启应用不会立刻蹦出一条「开游戏了」。

| 操作 | 耗时 | 频率 |
|---|---|---|
| 读注册表(`reg query`) | ~100 ms | 每 `pollSeconds` 秒 |
| 扫进程 + 取主窗口(一次脚本调用) | ~1.1 s | 只在 appid 变化时 + 5 秒缓存 |

> 用 `reg query` 而不是脚本调用(76 ms vs 398 ms);用 `Get-CimInstance` 而不是
> `Get-Process | Where Path`(314 ms vs 3972 ms,差 12 倍);主窗口只对筛出来的那几个 pid 取。

## 配置与工具集收敛

`config.json` 的 `worlds.steam` 分为两组声明在 WebUI 配置页（全部由 `src/locales/{zh,en}.json` 驱动，支持 `<dataDir>/steam/locales/<lang>.json` 持久覆盖）：
- `world:steam`（基础与本地读取）：**工具集档位 `toolset`**（`auto` / `minimal` / `full`）、路径、账号、代理、价格地区、工具忽略名单、开退游与成就推送、降价巡检间隔（World 启停由宿主统一托管，不重复暴露 `enabled`）。
  - `auto`（默认）：注册 10 个基础工具，`steam_screenshots`、`steam_friends`、`steam_chat_send`、`steam_chat_history` 分别随 `screenshotReachOut`、`friendsEnabled`、`friendChatMode !== 'off'` 自动启停；Cortico MainLoop 通过 `modulePrefixDrift()` 提示前缀重载。
  - `minimal`：仅注册 `steam_now`（1 个工具，最省 Token）。
  - `full`：兜底完整模式，始终注册全部 14 个工具，未开权限时在 handler 内拦回并返回 `{ text, failed: true }`。
- `world:steam:privacy`（隐私与账号联动，高风险项标 `'x-warning': true`，**敏感项默认全部关闭**）：
  - `screenshotReachOut: false`（本地截图读取与推送）
  - `friendsEnabled: false`（好友在线/在玩与备注查询，同时约束纯 HTTPS 网页接口与 API key 两条路径）
  - `cmEnabled: false`（纯 HTTPS Steam 网页接口账号同步，零 CM 长连接）
  - `friendChatMode: 'off'`（`off` / `relay` / `auto`，`relay` 模式经纯 HTTPS 收件转述并走草稿确认门）
  - `communityNotify: false`（好友申请、礼物、库存掉落与留言通知）
  - `squadFriends: ''` / `friendChatAllowlist: ''`

所有密钥与登录凭据（`STEAM_API_KEY`、`ITAD_API_KEY`、`STEAM_REFRESH_TOKEN`）均经 `storeSecret()` 原子落盘至部署 `.env`，绝不写入 `config.json`。

## 面板与浏览器端产物

World 在 `webUi().panels` 中声明了 **3 个按风险域隔离的页签**，源码位于 TypeScript + 轻融合样式 [src/webui/client.ts](../src/webui/client.ts) 与 [src/webui/style.css](../src/webui/style.css)（内置 19 枚 MIT Phosphor Duotone SVG 图标），由 `node scripts/build-webui.mjs` 经 `esbuild` 打包为 12 位 SHA-256 内容哈希产物 `dist/webui-<hash>.js` 与 `dist/webui-<hash>.css`：

| 面板 ID | 标题 | 职责与隔离范围 | 允许的 RPC 方法 |
|---|---|---|---|
| `apikey` | 代理与只读密钥 | 无需登录 Steam 账号：网络代理（HTTP / SOCKS5）+ 连通测速、可选 Steam Web API Key 与 ITAD Key | `status`、`save`、`clear`、`save-itad`、`clear-itad`、`proxy-save`、`proxy-test` |
| `account` | 账号登录 | 显式告知纯 HTTPS 网页接口说明、手机 App 扫码登录 / 重连 / 登出清凭据、本机 Millennium 桥接插件检测与一键安装/卸载（高风险可选）、工具集与隐私开关一览 | `status`、`qr-start`、`qr-poll`、`qr-cancel`、`cm-reconnect`、`auth-logout`、`bridge-install`、`bridge-uninstall`、`bridge-status` |
| `social` | 搭子与私聊 | 未登录时拦截；已登录后以「真名(昵称)」与主题自适应状态胶囊展示好友矩阵（支持手动刷新、搜索快筛、非 Steam 游戏识别），勾选固定开黑搭子与私聊白名单 | `status`、`squad-save`、`allowlist-save`、`social-save`、`friends-refresh` |

## 信任边界与安全防线

- **外部来源隔离**：来自第三方的 `steam.message`（好友私聊）、`steam.squad`（搭子上线/开玩）、`steam.notification`（好友申请/礼物/留言）均标记 `origin: 'external'` 并填写 `senderKey`，与本机事件（`origin: 'internal'`）严格隔离；系统私聊模式与桥接状态经 `steam.chat_mode` 系统前缀变量与可信内部快照事件 `steam.chat_state`（`origin: 'internal'`、`tags: ['snapshot']`）传递，不混写进外部消息正文。
- **外发私聊机械确认门与可选本机桥接**：`steam_chat_send` 标记 `barrierAfter: true`、检查 `ctx.signal?.aborted`、要求目标属于当前已知好友且命中 `friendChatAllowlist`；`relay` 模式下首次不带 `confirm_token` 仅生成单次有效草稿，必须于后续主循环轮次带回同一口令且目标与内容一致才会执行。未配置本机 Millennium 桥接插件时仅返回拟好草稿；在「账号登录」页签主动安装并启用 Millennium 桥接后，经 `127.0.0.1` 随机端口 + 每会话随机 Bearer Token（拒绝浏览器 `Origin` 头）复用本机 Steam 既有会话发信，不建立额外 CM 连接，权限仍完全受 `friendChatMode` 与白名单控制。
- **传递依赖构建提示**：`steam-session` 携带传递依赖 `protobufjs`，pnpm 严格模式下可能触发 `ignoredBuilds` 提示，不影响纯 JS 运行。
- **发布前标签校验**：新增账号登录与私聊能力后，发布到公共扩展市场前请在 Cortico 仓运行 `pnpm check:extension <包目录>` 并对照 `TAGS.md` 核验 `cortico.tags`。

## 环境提示词里的占位符

`src/ENV_PROMPT.md` 使用以下 4 个占位符，均在 `envPromptVars()` 与 `promptDocs[0].vars` 中同步声明：

| 占位符 | 内容 | 说明 |
|---|---|---|
| `steam.now` | 在玩游戏与局内副状态（低频稳定快照） | 缓存 60 秒，不放按分钟跳动的计时以保 KV Cache |
| `steam.account` | 本机或已登录账号 Steam 昵称 | 缓存 10 分钟 |
| `steam.capabilities` | 工具集档位与已启用的隐私/联动能力规则 | 按开启状态渐进披露，默认全关时返回空串 |
| `steam.chat_mode` | 当前好友私聊模式、白名单范围与桥接状态 | 关闭时为空串，开启时附三方发言与确认门说明 |

## 开发与发布

```bash
cd <包目录>
pnpm install
pnpm run verify
```

在 Cortico 仓库根下做发布前检查与自描述导出：

```bash
pnpm describe:extension <包目录>
pnpm check:extension    <包目录>
```

## 目录

```
assets/
├── icon.png                512×512 统一风格扩展卡片图标
└── icons/phosphor/         19 枚裁剪后的 Phosphor Duotone SVG + MIT LICENSE.txt
src/
├── index.ts                默认导出 WorldDefinition
├── definition.ts           id / label / defaults / create / describe（14 工具 / 10 事件）
├── config.ts               配置段类型 + 安全默认值（含 toolset 档位）
├── events.ts               单一事件目录（驱动 describe.events 与运行时推送）
├── settings.ts             双配置组 JSON Schema + 三页签隔离面板 RPC + .env 原子删键
├── world.ts                本机轮询、纯 HTTPS 账号同步、事件推送、webUi 声明、storage 清扫、提示词占位符
├── tools.ts                14 个工具实现（随开关自动启停、steam_pick 双参数收敛、统一 failed 回执）
├── locales/                双层 i18n（zh.json / en.json / i18n-kit.ts / index.ts）
├── strings.ts              i18n 适配薄封装
├── cross-check.ts          三方对账（注册表 / 进程 / 主窗口）
├── ignore.ts               内置与自定义工具软件忽略名单
├── screenshots.ts          本地 Steam 截图库读取与新增检测
├── sessions.ts             单次游玩会话持久化（<dataDir>/steam-sessions.json）
├── wishlist.ts             愿望单同步与史低/降价盯梢（<dataDir>/steam-watchlist.json）
├── steam-auth.ts           Steam WebBrowser 手机扫码登录与 JWT/Cookie 解析
├── steam-cm.ts             Steam 纯 HTTPS 网页接口同步客户端
├── steam-local.ts          注册表、localconfig.vdf、appmanifest、成就、截图读取
├── steam-api.ts            Steam Web API 薄封装
├── price.ts                现价 / 史低 / 价格缓存（Steam Storefront + ITAD）
├── http.ts                 统一网络出口（auto / direct / HTTP / SOCKS5 代理 + 测速）
├── time.ts                 按配置时区解析/显示时间
├── ENV_PROMPT.md           极简环境提示词模板（215 est. tokens）
└── webui/
    ├── client.ts           三页签隔离 WebUI TypeScript 客户端
    ├── style.css           Unnori 轻融合宿主主题自适应样式
    ├── icons.ts            零依赖本地 SVG 渲染器（createElementNS + currentColor）
    └── icons-data.ts       19 枚 Phosphor Duotone 路径数据
```
