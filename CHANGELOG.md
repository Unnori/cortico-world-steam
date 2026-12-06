# 更新日志

## 1.2.0

响应社区对 Token 占用的反馈，重排工具注册与提示词架构，并全面升级至 Unnori 轻融合开发与发布规范。

### 新增与调整
- **工具集随开关自动启停 + 三档兜底配置（`worlds.steam.toolset`）**：
  - `auto`（默认）：基础 10 个工具常驻，`steam_screenshots`、`steam_friends`、`steam_chat_send`、`steam_chat_history` 4 个隐私/联动工具分别跟随 `screenshotReachOut`、`friendsEnabled`、`friendChatMode` 自动注册或隐藏，默认态工具声明直降约 46%（4,948 → 2,831 字符）。
  - `minimal`（极简）：仅注册 `steam_now`（167 字符 / 58 est. tokens），专为只需知晓当前在玩游戏与开退游提醒的轻陪伴场景设计。
  - `full`（完整兜底）：保留全部 14 个工具注册，未开权限仍由 handler 实时校验拦回并返回统一 `{ text, failed: true }`。
- **提示词与工具 Schema 深度瘦身**：
  - `ENV_PROMPT.md` 重写为 11 行客观骨架（669 → 215 est. tokens，降幅 68%），隐私与私聊细则改为经 `steam.capabilities` 与 `steam.chat_mode` 按开启状态渐进披露，并移除前缀中高频跳动的本局分钟数以保护 KV Cache。
  - `steam_pick` 参数从 5 个收敛至 `mode` + `count` 两个核心参数（687 → 375 字符），全部 14 个工具均长压至 25 字。
- **Unnori 个人风格 WebUI、双层多语言与新图标**：
  - WebUI 迁移至 TypeScript + 轻融合主题 CSS（`.un-steam-*` 全随宿主亮暗变量）+ 19 枚本地 Phosphor Duotone SVG 图标 + 12 位 SHA-256 内容哈希打包；移除配置页与宿主重复的 `enabled` 开关，重构「搭子与私聊」实时计数筛选与双角色胶囊交互，「账号登录」风险说明默认折叠减压且高危动作前强制逐项风险确认。
  - 引入单一事件源 `src/events.ts` 与双层 i18n（`src/locales/{zh,en}.json` + `<dataDir>/steam/locales/<lang>.json` 持久覆盖）。
  - 更换 512×512 统一风格扩展图标至 `assets/icon.png`，补齐中英双语 README 与 `ASSETS_LICENSE.md`。

## 1.1.1

优化好友私聊的入站防抖、轮询延迟与多方发言上下文连贯性。

### 改进内容
- **好友连发防抖合并与可配置投递策略**：新增热生效配置 `friendChatDebounceSeconds`（默认 3 秒，支持 `0–15` 秒）将同一好友连续拆条发言合并为单条事件，并新增 `friendChatTrigger`（默认 `debounce`，支持 `preempt` / `flush` / `interrupt` / `piggyback`），按需选择防抖成批投递或抢占尚未输出的旧回复。
- **热聊期自适应轮询与同秒多条防漏**：私聊轮询在近 3 分钟活跃对话期间自动加速至 3 秒（空闲回落至 10 秒），水位线升级为 `(timestamp, ordinal)` 并将单次拉取提高至 20 条，降低消息延迟并避免同秒多条漏抓。
- **真人插话同步与三方发言精准区分**：
  - 新增内部事件 `steam.partner_message`（`origin: 'internal'`、`trigger: 'piggyback'`），在白名单与私聊模式下同步本人在 Steam 客户端发给好友的消息（不单独唤醒，随后续好友回复按严格时间顺序同批带入上下文）。
  - 为助手通过 `steam_chat_send` 发出的消息建立单次消费回声指纹，避免把助手自己的发言误判为本人插话；`steam_chat_history` 明确区分标注助手、本人与好友三方发言。

## 1.1.0

全面升级 Steam World：迁移至纯 HTTPS 网页接口零桌面冲突架构，新增单次会话、吃灰盲盒、截图库、愿望单/史低盯梢、好友备注与搭子置顶、三页签风险隔离面板及可选本机 Millennium 发私聊桥接。

### 新增能力
- **纯 HTTPS Steam 网页接口联动（零桌面冲突）**：基于 `steam-session`（`WebBrowser` 平台）手机扫码换取网页 `access_token`，彻底移除 `steam-user` 与 CM WebSocket 长连接，物理上不挤掉本机 PC Steam「好友与聊天」。按需提供局内副状态、好友与备注、新增授权（`steam.purchase`）、开黑搭子雷达（`steam.squad`）、私密愿望单、社区通知（`steam.notification`）与好友私聊收件/查历史。
- **好友备注、搭子置顶与可选本机 Millennium 桥接**：接入备注与中文游戏名解析，开黑搭子在 `steam_friends` 自动置顶；提供高风险隔离区一键安装/卸载 `cortico-steam-bridge`，仅监听 `127.0.0.1` 随机端口与随机 Bearer Token 复用桌面端发信。
- **单次会话、吃灰盲盒、工具过滤、截图库、愿望单/史低盯梢与代理测速**：本地记录单次游玩时长与成就，内置过滤 OBS / Wallpaper Engine / Lossless Scaling，支持 `auto` / `direct` / 手动 HTTP 与 SOCKS5 代理及一键测速。
- **安全与隐私加固**：所有敏感开关默认关闭并标 `'x-warning': true`，三页签按风险域隔离 RPC，外发私聊强制 `barrierAfter`、已知好友/白名单校验与 `relay` 跨轮 `confirm_token` 确认门。

## 1.0.2

解锁成就时能通知了，而且不需要 API key。

- 新增 `steam.achievement` 事件：按本地缓存 `flAchieved` 全服完成率从稀到常见推送。
- 新增 `achievementReachOut`（默认开）与 `achievementThreshold`（默认 35%），并与 `reachOut` 解耦。
- 修复缺解锁时间的旧成就被误判为新解锁的问题。

## 1.0.1

- 换用 512×512 扩展卡片图标，补齐模板占位符 `vars` 声明，修复 API key 自检绕过代理的问题。

## 1.0.0

首个公开版本，提供 9 个基础只读工具、三方交叉校验、同区史低查询与系统代理探测。
