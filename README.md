# cortico-world-steam

Windows 下的 Steam World 扩展：零配置即可读取本机游玩状态、时长、成就与开退游会话；按需配置网络代理、只读 API Key、纯 HTTPS Steam 网页扫码登录（**零桌面冲突，不顶掉本机 PC Steam**）以及可选本机 Millennium 发信桥接，解锁局内副状态、本地截图库、愿望单/史低盯梢、好友备注与开黑搭子、好友私聊和社区通知。

## 快速上手

1. 安装并启用本扩展（仅支持 Windows / `win32`，Node.js >= 22）。
2. **零配置即可使用**：自动读取本机 Steam 安装目录与当前账号，感知开/换/退游、单次游玩时长、稀有成就、游戏库排行与吃灰盲盒，且自动过滤 OBS、Wallpaper Engine、Lossless Scaling 等工具软件。
3. 打开 WebUI 中的 **Steam** 页面，按风险域隔离为 **3 个独立页签**，按需逐项启用：

| 页签 | 适用场景 | 包含内容 |
|---|---|---|
| **代理与只读密钥** | 无需登录 Steam 账号 | 网络代理（`auto` / `direct` / 手动 `HTTP` & `SOCKS5` + 一键测速）、Steam Web API Key（补未装游戏与成就明细）、ITAD API Key（查本区历史最低价） |
| **账号登录（高风险）** | 按需启用账号联动 | 纯 HTTPS 网页端手机扫码登录（零 CM 长连接，不挤掉 PC Steam）、可选 **Millennium 本机发私聊桥接插件**检测与一键安装/卸载、只读隐私开关总览 |
| **搭子与私聊（需登录）** | 登录后管理社交名单 | 可搜索/可筛选/可手动刷新的好友矩阵（Steam 备注按 `真名(昵称)` 展示，状态配色同步 Steam，非 Steam 游戏标注为 `非Steam游戏中`），一键勾选固定开黑搭子与私聊白名单 |

> **国内网络提示**：普通游戏加速器通常只加速 Steam 客户端，不会代理扩展自身的联网请求。未配置代理时，本机游玩与成就读取仍可正常降级工作；如需使用价格、史低、扫码登录或好友联动，请在「代理与只读密钥」页签填入可用的 HTTP / SOCKS5 代理并点「测速」确认连通。

---

## 核心能力一览

### 1. 本机与只读能力（无需登录 Steam 账号）
- **三方交叉核验在玩状态（`steam_now` / `steam.activity`）**：综合注册表 `RunningAppID`、进程表与主窗口句柄给出 `confirmed` / `likely` / `stale` / `outside` / `idle` 判定，避免退游后注册表残留误报。
- **单次游玩会话与吃灰盲盒（`steam_recent` / `steam_pick`）**：本地持久化记录每局游玩时长、局内副状态与新解锁成就；支持按未玩/吃灰时长/久未碰过/已装等条件随机抽选游戏。
- **成就进度与全服稀有度（`steam_achievements` / `steam.achievement`）**：直接读取本地成就缓存，解锁达到稀有度门槛的成就时推送提醒，并可按全服完成率排序查看未解锁项。
- **工具软件自动过滤**：内置忽略 OBS Studio、Wallpaper Engine、Lossless Scaling、SteamVR 等非游戏软件，支持通过 `ignoredApps` 自定义追加。
- **本区现价、ITAD 史低与降价盯梢（`steam_price` / `steam_wishlist` / `steam.deal`）**：查任意游戏本区现价、折扣与历史最低价（自动提示第三方平台更低价），支持手动加入盯梢并设目标价。
- **本地截图库（`steam_screenshots` / `steam.screenshot`）**：默认关闭原图读取（`screenshotReachOut: false`）；手动开启后可监听新增截图并附带原图查看。

### 2. 纯 HTTPS Steam 网页接口联动（零桌面冲突，默认关闭）
基于 `steam-session`（`WebBrowser` 平台）手机 App 扫码换取网页 `access_token`，全程仅调用 Steam HTTPS Web API，**绝不建立 CM WebSocket 长连接、绝不挤掉本机 PC Steam「好友与聊天」、绝不改变在线/隐身状态或干扰游戏**：
- **局内副状态（Rich Presence）**：解析并中文本地化展示当前局内细分状态（排位、地图、大厅等）。
- **好友列表、备注与开黑搭子（`steam_friends` / `steam.squad`）**：默认关闭（`friendsEnabled: false`）。自动拉取你的 Steam 好友备注按 `真名(昵称)` 展示，批量解析 Steam 商店中文游戏名，自定义快捷方式或未命中商店 ID 统一标注为 `非Steam游戏中`。已配置的开黑搭子在 `steam_friends` 中**自动置顶**并标 `[开黑搭子]`（即使离线也展示），且仅在对方未隐身时观测公开上线/开玩状态（15 分钟冷却）。
- **私密愿望单读写与巡检（`steam_wishlist` / `steam.deal`）**：支持同步私密愿望单、直接增删愿望单及定时巡检降价/平史低（显式披露 90 款巡检上限、≥20% 折扣阈值与 ITAD 30 款批量上限）。
- **新增游戏授权与社区通知（`steam.purchase` / `steam.notification`）**：低频比对库存新增授权；可选监听好友申请、礼物、库存掉落与社区留言（默认关闭）。
- **好友私聊收件、历史与代发（`steam_chat_history` / `steam_chat_send` / `steam.message` / `steam.partner_message` / `steam.chat_state`）**：默认关闭（`friendChatMode: 'off'`）。热聊期自动加速至 3 秒轮询，同一好友连续拆条发言默认经 3 秒防抖合并后推送（支持配置 `debounce` / `preempt` 等投递策略）；伙伴本人在 Steam 客户端手动插话会以可信内部事件（`piggyback`）同步，并自动区分「好友」「伙伴本人」「你(助手)」三方发言。

### 3. 可选本机发私聊能力：Millennium 插件桥接（高风险 · 按需启用）
Steam 未开放纯 HTTPS 发私聊接口；如果本机 PC Steam 已安装 **Millennium（Lua VM 版）**，可在「账号登录（高风险）」页签下方检测并**一键安装/卸载**配套插件 `cortico-steam-bridge`：
- **原理与零顶号**：插件运行在本机 PC Steam 的 SharedJSContext 内，直接复用桌面端既有连接调用 `g_FriendsUIApp.ChatStore.GetFriendChat().SendChatMessageInternal()` 发信，不另建 CM 连接、绝不顶号，发送记录同步显示在 Steam 聊天窗口内。
- **权限完全分离**：安装插件**仅提供本地发信通道**；是否允许收发私聊仍完全由「配置 → Steam · 隐私与账号联动」中的 `friendChatMode`（`off` / `relay` / `auto`）、白名单及 `relay` 跨轮 `confirm_token` 确认门控制。未安装或 Steam 未运行时自动退回草稿模式。

---

## 全部工具（14 个）与事件（10 类）

| 工具 | 作用 | 需要扫码登录 | 默认隐私开关 |
|---|---|---|---|
| `steam_now` | 当前在玩、本局时长、副状态与 `verdict` 核验 | 否（副状态需登录） | 开 |
| `steam_profile` | Steam 昵称、SteamID64、在线状态与可见性 | 否 | 开 |
| `steam_playtime` | 指定游戏时长或总时长排行（滤工具软件） | 否 | 开 |
| `steam_library` | 查游戏库（已装/玩过/未碰过/全部） | 否 | 开 |
| `steam_pick` | 吃灰/未玩游戏随机盲盒 | 否 | 开 |
| `steam_achievements` | 成就总览、单款进度与稀有度未解锁清单 | 否 | 开 |
| `steam_recent` | 近两周游玩汇总与本地单次游玩会话 | 否 | 开 |
| `steam_price` | 本区 Steam 现价、折扣与 ITAD 史低 | 否（史低需 ITAD Key） | 开 |
| `steam_wishlist` | 查看/增删愿望单、降价盯梢与即刻查折 | 增删/私密愿望单需登录 | 开 |
| `steam_screenshots` | 查本地截图库；`view=true` 附最新原图 | 否 | **默认关闭**（`screenshotReachOut: false`） |
| `steam_friends` | 查好友在线/在玩/备注（开黑搭子置顶） | 推荐扫码（或公开 API Key） | **默认关闭**（`friendsEnabled: false`） |
| `steam_chat_history` | 读某位好友的近期私聊记录 | 是（纯 HTTPS 扫码） | **默认关闭**（`friendChatMode: 'off'`） |
| `steam_chat_send` | 拟稿或经本机 Millennium 桥接直发私聊 | 是（直发另需本机桥接） | **默认关闭**（`friendChatMode: 'off'`） |
| `steam_status` | 查目录、账号、登录、桥接、代理与开关状态 | 否 | 开 |

主动事件：`steam.activity`（开/换/退游）、`steam.achievement`（稀有成就）、`steam.screenshot`（新增截图）、`steam.purchase`（新增授权）、`steam.deal`（降价/平史低）、`steam.chat_state`（私聊模式与桥接状态内部快照）、`steam.partner_message`（伙伴本人在 Steam 客户端发给白名单好友的同步，internal/piggyback）、`steam.squad`（搭子公开动态，external）、`steam.message`（好友私聊收件，external，默认防抖合并）、`steam.notification`（社区通知与掉落）。

---

## 隐私与安全边界

- **默认不触碰 Steam 文件**：常规读取不修改 Steam 目录下的任何文件、不启动或关闭游戏、不读取登录账号名（`AccountName`）。仅当你主动在「账号登录（高风险）」页签点击安装 Millennium 桥接插件时，才写入 `millennium/plugins/cortico-steam-bridge` 并在 `millennium/config/config.json` 中启用（可随时一键卸载清理）。
- **敏感权限全部默认关闭**：`screenshotReachOut`、`friendsEnabled`、`cmEnabled`、`communityNotify` 默认为 `false`，`friendChatMode` 默认为 `'off'`，并在配置页高风险隐私组逐项标示警示。
- **凭据只进 `.env`**：`STEAM_API_KEY`、`ITAD_API_KEY` 与扫码登录的 `STEAM_REFRESH_TOKEN` 均经宿主 `storeSecret` 原子写入部署 `.env`，绝不写入 `config.json`，面板也绝不回显明文。
- **Millennium 回环桥接安全隔离**：本地桥接 HTTP 服务仅监听 `127.0.0.1` 随机空闲端口，每次启动生成独立 256-bit 随机 Bearer Token（停止时自动清理 `bridge.json`），拒绝任何携带 `Origin` 头的浏览器请求（防 CSRF），发送前校验本机账号与网页登录账号一致且目标在好友列表中未被屏蔽。
- **外发私聊机械确认门**：`steam_chat_send` 标记 `barrierAfter: true`、检查中止信号、强校验已知好友与白名单；`relay` 模式首次仅生成单次有效 `confirm_token` 草稿，必须于后续轮次传入匹配口令且收件人与正文完全一致才会执行。
- **内外信任边界隔离**：来自他人的私聊、搭子动态与社区互动均以 `origin: 'external'` 进入上下文；系统私聊模式与桥接状态经 `steam.chat_mode` 与可信内部事件 `steam.chat_state`（`origin: 'internal'`）传递，不混写进外人消息正文。

更多架构细节、配置项与本地开发命令见 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)。
