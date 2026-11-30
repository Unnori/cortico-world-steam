# 更新日志

## 1.1.1

优化好友私聊的入站防抖、轮询延迟与多方发言上下文连贯性。

### 改进内容
- **好友连发防抖合并与可配置投递策略**：新增热生效配置 `friendChatDebounceSeconds`（默认 3 秒，支持 `0–15` 秒）将同一好友连续拆条发言合并为单条事件，并新增 `friendChatTrigger`（默认 `debounce`，支持 `preempt` / `flush` / `interrupt` / `piggyback`），按需选择防抖成批投递或抢占尚未输出的旧回复。
- **热聊期自适应轮询与同秒多条防漏**：私聊轮询在近 3 分钟活跃对话期间自动加速至 3 秒（空闲回落至 10 秒），水位线升级为 `(timestamp, ordinal)` 并将单次拉取提高至 20 条，降低消息延迟并避免同秒多条漏抓。
- **伙伴真人插话同步与三方发言精准区分**：
  - 新增内部事件 `steam.partner_message`（`origin: 'internal'`、`trigger: 'piggyback'`），在白名单与私聊模式下同步伙伴本人在 Steam 客户端发给好友的消息（不单独唤醒，随后续好友回复按严格时间顺序同批带入上下文）。
  - 为助手通过 `steam_chat_send` 发出的消息建立单次消费回声指纹，避免把助手自己的发言误判为伙伴插话；`steam_chat_history` 明确区分标注 `你(助手)`、`伙伴本人` 与好友的 `真名(昵称)`。
  - 更新环境提示词与契约自描述，补充三方发言区分说明。

## 1.1.0

全面升级 Steam World：迁移至纯 HTTPS 网页接口零桌面冲突架构，新增单次会话、吃灰盲盒、截图库、愿望单/史低盯梢、好友备注与搭子置顶、三页签风险隔离面板及可选本机 Millennium 发私聊桥接。

### 新增能力
- **纯 HTTPS Steam 网页接口联动（零桌面冲突）**：基于 `steam-session`（`WebBrowser` 平台）手机 App 扫码换取网页 `access_token`，彻底移除 `steam-user` 与 CM WebSocket 长连接，物理上绝不挤掉本机 PC Steam「好友与聊天」。按需提供局内副状态（Rich Presence 中文本地化）、好友在线/在玩/备注昵称、账号新增游戏授权提醒（`steam.purchase`）、固定开黑搭子雷达（`steam.squad`）、私密愿望单同步、社区通知（`steam.notification`）与好友私聊收件/查历史（`steam.message` / `steam_chat_history`）。
- **好友备注、游戏识别、搭子置顶与 Steam 风格好友矩阵**：
  - 接入 `IPlayerService/GetNicknameList/v1/` 按 `真名(昵称)` 展示备注，接入 `IStoreBrowseService/GetItems/v1/` 批量解析中文游戏名；64 位非 Steam 快捷方式或未命中商店 ID 统一标注为 `非Steam游戏中`。
  - `steam_friends` 自动将固定开黑搭子置顶并标注 `[开黑搭子]`（离线时同样展示）。
  - WebUI 好友列表采用 Steam 原生配色（游戏中绿 / 在线蓝 / 离开琥珀 / 离线灰），支持搜索、状态筛选、手动刷新状态、隐藏真实 SteamID64 及吸顶表头层叠修复。
- **可选本机 Millennium 发私聊桥接插件（高风险隔离区）**：内置检测、一键安装/更新与卸载配套 Millennium 插件 `cortico-steam-bridge`（Lua 后端 + Steam SharedJSContext 前端），经 `127.0.0.1` 随机端口 + 每会话随机 Bearer Token（拒绝浏览器 `Origin` 头）复用本机 Steam 既有连接直发私聊、绝不顶号；权限与「配置」页私聊开关、白名单及确认门严格分离。
- **私聊状态实时内部同步（`steam.chat_state`）**：热切 `friendChatMode`、白名单或 Millennium 桥接上下线后，在外部私聊到达前自动同步可信内部快照事件（`origin: 'internal'`、`tags: ['snapshot']`），避免会话系统前缀滞后同时守住内外信任边界。
- **单次游玩会话、吃灰盲盒与工具过滤**：新增 `SessionStore` 记录每局时长/副状态/新解锁成就；新增 `steam_pick` 随机抽选吃灰游戏；内置过滤 OBS、Wallpaper Engine、Lossless Scaling、SteamVR 等非游戏工具软件。
- **本地截图库、愿望单与史低降价盯梢**：新增 `steam_screenshots` / `steam.screenshot` 与 `steam_wishlist` / `steam.deal`，支持目标价提醒与本区 ITAD 史低对比。
- **网络代理配置与一键测速**：支持 `auto` / `direct` / 手动 `HTTP` 与 `SOCKS5` 代理及面板一键连通测速；国内网络不可达时优雅降级返回本机事实并启用短熔断。

### 安全、隐私与规范加固
- **敏感开关默认全部关闭**：`screenshotReachOut`、`friendsEnabled`、`cmEnabled`、`communityNotify` 默认为 `false`，`friendChatMode` 默认为 `'off'`；隐私组高风险项全部标注 `'x-warning': true`。
- **WebUI 三页签风险隔离**（`apikey` 代理与只读密钥 / `account` 账号登录与本机桥接高风险隔离区 / `social` 搭子与私聊需登录区），各页签严格按方法白名单隔离 RPC。
- **外发私聊机械确认门与信任边界**：`steam_chat_send` 启用 `barrierAfter: true`、已知好友强校验、白名单校验、中止信号检查与 `relay` 模式跨轮 `confirm_token` 确认门；外部事件统一 `origin: 'external'` 与 `senderKey`，不混写系统规则。
- **工程与发布规范**：清理未使用的 `steam-user` 依赖，新增 `pnpm-workspace.yaml` 显式声明 pnpm 11 构建脚本策略，补齐 GitHub Actions CI 与 npm Trusted Publishing 发布工作流。

## 1.0.2

解锁成就时能通知了,而且不需要 API key。

- 新增 `steam.achievement` 事件:解锁成就时推一条,里面按**全服完成率**从稀到常见排。
  完成率就是稀有度,越小越稀罕;越普通的越倾向于不打扰。
- 稀有度取自本地成就缓存里的 `flAchieved`,解锁时间取自 `rtUnlocked` —— 两个字段 Steam
  客户端一直写在 `librarycache/<appid>.json` 里,只是之前没读。**不配 API key 也能用。**
- 新增两个配置项:`achievementReachOut`(默认开)与 `achievementThreshold`(默认 35%)。
- 修掉 `reachOut` 误伤:关掉「开游戏递话」会连带让成就通知也停掉。两者现在是独立开关。
- 修掉缺解锁时间的已解锁成就被反复当成「刚解锁」的问题,避免每次重建基线都重播历史成就。

## 1.0.1

- 换扩展卡片图标:改用 `src/icon.png`(512×512),替掉原来的 `icon.svg`。
- 模板占位符补上 `vars` 声明。
- 修掉 API key 自检绕过用户代理的问题。

## 1.0.0

首个公开版本，提供 9 个基础只读工具、三方交叉校验、同区史低查询与系统代理探测。
