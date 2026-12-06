<p align="center">
  <img src="https://readme.sqnori.com/hero/steam.webp" width="176" alt="Steam cortico-world-steam" />
</p>

<h1 align="center">Steam · cortico-world-steam</h1>

<p align="center">
  Cortico / Coopanion 的 <strong>Windows Steam 伴玩感知 World 扩展</strong>：零配置读取本机在玩游戏、单次游玩会话、工具软件过滤与稀有成就，按模块开关自动启停工具集（<code>auto</code> / <code>minimal</code> / <code>full</code> 极省上下文），并支持纯 HTTPS 零桌面冲突网页接口与可选本机 Millennium 桥接发私聊。
</p>

<p align="center">
  简体中文 ｜ <a href="./README_en.md">English</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://readme.sqnori.com/svg/badge?label=Cortico&amp;value=World%20API%20v6&amp;tone=lavender&amp;mode=dark" />
    <img src="https://readme.sqnori.com/svg/badge?label=Cortico&amp;value=World%20API%20v6&amp;tone=lavender&amp;mode=light" alt="Cortico World API v6" />
  </picture>
  <a href="https://www.npmjs.com/package/cortico-world-steam">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://readme.sqnori.com/svg/npm/cortico-world-steam?mode=dark" />
      <img src="https://readme.sqnori.com/svg/npm/cortico-world-steam?mode=light" alt="npm version" />
    </picture>
  </a>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://readme.sqnori.com/svg/badge?label=License&amp;value=MIT&amp;tone=sky&amp;mode=dark" />
    <img src="https://readme.sqnori.com/svg/badge?label=License&amp;value=MIT&amp;tone=sky&amp;mode=light" alt="License MIT" />
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://readme.sqnori.com/svg/badge?label=Platform&amp;value=Win32%20%C2%B7%20Node%20%3E%3D22&amp;tone=mint&amp;mode=dark" />
    <img src="https://readme.sqnori.com/svg/badge?label=Platform&amp;value=Win32%20%C2%B7%20Node%20%3E%3D22&amp;tone=mint&amp;mode=light" alt="Windows Node >= 22" />
  </picture>
</p>

> **Cortico 分层与标签**：`kind = "world"` · `api = 6` · Tags：`game`、`internet`、`external-setup`、`sensitive-data`
>
> **相关文件**：[更新日志](CHANGELOG.md) ｜ [素材与配图版权声明](ASSETS_LICENSE.md) ｜ [工具自描述清单](describe.json) ｜ [开发文档](docs/DEVELOPMENT.md)

---

<!-- UNNORI-GALLERY:START -->
<p align="center">
  <img src="https://img.sqnori.com/readme/screenshots/steam/01-cover.webp" width="840" alt="Steam 宣传首图" />
</p>
<!-- UNNORI-GALLERY:END -->

## ✨ 核心能力

- **工具集随开关自动启停 + 三档兜底（`worlds.steam.toolset`）**：默认 `auto` 档仅注册 10 个基础工具，`steam_screenshots`、`steam_friends`、`steam_chat_send`、`steam_chat_history` 4 个隐私/联动工具随对应开关自动注册或隐藏；面向轻陪伴场景提供 `minimal` 极简档（仅注册 `steam_now`，总上下文压缩近 **89%**）；同时保留 `full` 兜底档按需暴露全部 14 个工具。
- **三方交叉核验在玩状态与单次会话**：综合 Windows 注册表 `RunningAppID`、游戏目录进程表与可见主窗口句柄给出 `confirmed` / `likely` / `stale` / `outside` / `idle` 判定，过滤退游残留；自动过滤 OBS、Wallpaper Engine、Lossless Scaling 等工具软件，并本地记录每局时长与新解锁稀有成就。
- **成就稀有度、吃灰盲盒与本区史低盯梢**：离线读取本地 `librarycache` 成就缓存与全服完成率；`steam_pick` 收敛为 `mode` + `count` 双参数随机抽吃灰游戏；结合 Steam Storefront 与可选 ITAD API Key 查询本区现价、历史最低价并定时巡检愿望单与盯梢游戏降价。
- **纯 HTTPS 网页接口零桌面冲突联动（默认关闭）**：基于 `steam-session`（`WebBrowser`）手机扫码换取 `access_token`，全程不建立 CM WebSocket 长连接、绝不顶掉本机 PC Steam「好友与聊天」。按需开启局内副状态（Rich Presence）、好友备注与开黑搭子置顶、私密愿望单、新增授权、社区通知与好友私聊收件。
- **三页签风险隔离 WebUI 与双层多语言**：宿主页签全面追随 Cortico / Coopanion 亮暗主题变量，采用本地 19 枚 Phosphor Duotone 矢量图标与内容哈希防缓存打包；原生支持简体中文 / English 并预留 `<dataDir>/steam/locales/<lang>.json` 持久用户翻译槽位。

---

## 🚀 30 秒本地启用

1. **从扩展市场安装（推荐）**：在 Cortico / Coopanion WebUI 的「World 扩展 → 扩展市场」搜索并安装 **`cortico-world-steam`**（仅支持 Windows / `win32`，Node.js `>= 22`），重启宿主后启用。
2. **零配置开箱即用**：启用后即自动探测本机 Steam 安装目录与当前账号，感知开/换/退游、本局时长、稀有成就与游戏库排行；若只需要桌宠在开新游戏时顺口提一句，可在「配置 → 工具集档位」切至 **`minimal`**。
3. **本机目录开发安装**：

```bash
pnpm install
pnpm run verify
```

> **国内网络提示**：普通游戏加速器通常只加速 Steam 客户端，不会提供系统代理。无代理时本机在玩状态、成就与库读取仍可正常降级工作；如需使用现价、史低、扫码登录或好友联动，请在「代理与只读密钥」面板填写 HTTP / SOCKS5 代理并点击「测试连通」。

---

## 📖 核心机制与使用体验

### 1. 工具集三档收敛与 Token 瘦身实测

> <img src="https://img.sqnori.com/stickers/Nori_idea.webp" width="58" align="left" alt="Nori 亮起小灯泡" />
> <strong>把上下文留给真正的陪伴对话</strong>：1.2.0 响应社区反馈重写了提示词骨架与工具声明，隐私/联动说明改为随开关渐进披露，并按 Cortico 原生 <code>modulePrefixDrift()</code> 在前缀重载时同步工具表，不打碎会话内 KV Cache。<br clear="left" />

| 工具集档位（`worlds.steam.toolset`） | 暴露工具数 | `ENV_PROMPT`（est. tok） | 工具声明（字符 / est. tok） | 合计（est. tok） | 适用场景 |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **`minimal`（极简）** | **1**（仅 `steam_now`） | 215 | 167 字符 / **58** | **273**（较 1.1.1 省 **88.5%**） | 只想让 Coo 知道在玩什么、开退游提一句 |
| **`auto`（默认 · 随开关）** | **10–14**（默认 10） | 215 | 2,831 字符 / **931** | **1,146**（较 1.1.1 省 **51.9%**） | 常规使用：隐私/私聊开关打开后自动注册对应工具 |
| **`full`（完整兜底）** | **14**（全量固定） | 215 | 4,173 字符 / **1,372** | **1,587**（较 1.1.1 省 **33.4%**） | 需要始终展示全量工具表或调试权限拦截 |

### 2. 三页签风险隔离 WebUI 面板

| 面板页签 | 适用场景 | 包含内容 |
| :--- | :--- | :--- |
| **代理与只读密钥** | 无需登录 Steam 账号 | 网络代理（`auto` / `direct` / 手动 `HTTP` & `SOCKS5` + 连通测速）、可选 Steam Web API Key 与 ITAD Key（均只写入 `.env`） |
| **账号登录** | 高风险隔离区，按需启用 | 纯 HTTPS 手机扫码登录（零 CM 长连接）、可选 **Millennium 本机发私聊桥接插件**检测与一键安装/卸载、工具集与隐私开关只读一览 |
| **搭子与私聊** | 完成账号登录后解锁 | 可搜索、可筛选、可手动刷新的好友矩阵（按 `真名(昵称)` 展示备注与游戏中副状态），勾选固定开黑搭子与私聊白名单 |

### 3. 可选本机发私聊：Millennium 桥接插件

> <img src="https://img.sqnori.com/stickers/Nori_peek.webp" width="58" align="left" alt="Nori 扶墙探头暗中观察" />
> <strong>零顶号且权限完全分离</strong>：Steam 未开放纯 HTTPS 发私聊接口。若你本机 PC Steam 已安装 Millennium（Lua VM 版），可在「账号登录」页签一键安装配套插件 <code>cortico-steam-bridge</code>，直接复用桌面端既有会话发信；未安装或 Steam 未运行时自动退回草稿模式，且是否允许发信仍完全由「好友私聊模式」与白名单决定。<br clear="left" />

---

## 🛡️ 隐私与安全边界

> <img src="https://img.sqnori.com/stickers/Nori_plead.webp" width="58" align="left" alt="Nori 流汗双手合十提醒" />
> <strong>敏感权限默认全关，密钥绝不进 <code>config.json</code></strong>：本地截图原图、好友查询、网页账号同步、社区通知与好友私聊默认全部关闭并标示高风险警示；全部密钥与 <code>STEAM_REFRESH_TOKEN</code> 经宿主 <code>storeSecret</code> 原子写入部署目录 <code>.env</code>，面板永不回显明文。<br clear="left" />

| 能力 / 数据通道 | 默认状态 | 说明与安全边界 |
| :--- | :---: | :--- |
| 本机游戏与成就读取 | 开启（纯本地） | 只读注册表、进程表、`.acf`、`localconfig.vdf` 与 `librarycache`，不修改 Steam 目录文件、不读取 `AccountName` |
| 本地截图原图（`screenshotReachOut`） | **默认关闭** | 关闭时不监听截图目录、`auto` 档不注册 `steam_screenshots`；开启后按模型多模态能力与 12 MB 上限发送 |
| 好友在线与备注（`friendsEnabled`） | **默认关闭** | 同时约束网页登录接口与公开 API Key 两条路径；开黑搭子仅观测对方未隐身时的公开状态（15 分钟冷却） |
| 好友私聊（`friendChatMode`） | **默认 `off`** | `relay` 模式强制首次拟稿 + 跨轮 `confirm_token` 确认门；`steam_chat_send` 标记 `barrierAfter: true` 并强校验已知好友与白名单 |
| Millennium 本机发信桥接 | **默认未安装** | 仅你手动点击安装后写入 `millennium/plugins/cortico-steam-bridge`；仅监听 `127.0.0.1` 随机端口 + 256-bit 随机令牌 + 拒绝浏览器 `Origin` 跨域请求 |
| 本地缓存与用户翻译 | `<dataDir>` 隔离 | 价格/会话/盯梢/历史缓存均声明在 `StoragePart` 可一键清理，清理时绝不误删 `<dataDir>/steam/locales/` 用户翻译 |

---

## 🧩 Cortico 契约、Tags 与 Philosophy 对齐

- **契约与自描述**：`cortico.kind = "world"`、`cortico.api = 6`，提供单一事件源 `src/events.ts` 与完整 [describe.json](describe.json)（14 个工具、10 类事件、1 份 215 est. tokens 环境提示词），通过 `pnpm describe:extension` 与 `pnpm check:extension` 校验（0 失败 0 告警）。严守四层边界，不读写 Bot Memory、不偷读 `ctx.botDir/config.json` 或兄弟 World 配置。
- **Cortico Tags 说明**：
  - `game`：面向 Steam 游玩陪伴、成就与开黑搭子感知。
  - `internet`：可选访问 Steam Storefront / Web API / ITAD 查询现价、史低与网页接口同步。
  - `external-setup`：查询史低需配置 ITAD Key，账号联动需手机扫码，直发私聊需可选配置本机 Millennium 插件。
  - `sensitive-data`：游玩记录、可选截图原图、好友动态与私聊内容会随模型调用进入上下文，如实标注。
- **Philosophy 三原则真实落点**：
  - **面向未来设计**：`ENV_PROMPT.md` 仅保留客观规则与低频状态，不替 Coo 预设称呼或情绪台词；工具集档位与按需查询并存，更强模型接入后可直接按事实自由组合。
  - **最小先验干预**：所有 Steam 事件均为可选线索、保持不行动自由；仅在不可逆外发私聊与隐私边界处设事前声明的机械确认门（`confirm_token`、白名单、隐私开关）。
  - **诚实的认知论**：`verdict` 五态如实呈现证据强弱（不把注册表残留升格为在玩），联网失败优雅降级为本机记录并如实附注，工具失败统一返回 `{ text, failed: true }`，外部好友/私聊/搭子事件一律 `origin: "external"` 隔离防注入。

---

## ⚙️ 常用配置项

以下配置位于 `worlds.steam.*`，分为「基础与本地读取」与「隐私与账号联动」两组：

| 配置项 | 默认值 | 热生效 | 说明 |
| :--- | :--- | :---: | :--- |
| `toolset` | `"auto"` | ✅（重载前缀生效） | 工具集档位：`auto`（随模块开关启停）/ `minimal`（仅 `steam_now`）/ `full`（兜底全量 14 工具） |
| `steamPath` / `steamId` | `""` | ✅ | Steam 安装目录与指定账号，留空自动探测 |
| `proxy` | `"auto"` | ✅ | `auto`（跟随系统）/ `direct` / 手动 `http://` 或 `socks5://` |
| `priceCountry` | `"CN"` | ✅ | 现价与 ITAD 史低计价国家码 |
| `ignoredApps` | `""` | ✅ | 额外忽略的 AppID 或软件名（已内置 OBS / Wallpaper Engine / Lossless Scaling 等） |
| `reachOut` / `pollSeconds` | `true` / `3` | ✅ / 需重启 | 开/换/退游事件开关与本机检测间隔（1–30 秒） |
| `achievementReachOut` / `achievementThreshold` | `true` / `35` | ✅ | 稀有成就推送开关与全服完成率门槛（1–100%） |
| `dealWatchEnabled` / `dealCheckHours` | `true` / `6` | ✅ | 愿望单与盯梢降价后台巡检开关与间隔（1–24 小时） |
| `screenshotReachOut` | **`false`** | ✅ | 隐私开关：读取/推送本地截图原图，并控制 `auto` 档下 `steam_screenshots` 注册 |
| `friendsEnabled` | **`false`** | ✅ | 隐私开关：查询好友在线与备注，并控制 `auto` 档下 `steam_friends` 注册 |
| `cmEnabled` | **`false`** | ✅ | 纯 HTTPS 网页接口同步总开关（需在「账号登录」页签扫码） |
| `friendChatMode` / `friendChatTrigger` / `friendChatDebounceSeconds` | **`"off"`** / `"debounce"` / `3` | ✅ | 好友私聊模式（`off`/`relay`/`auto`）、投递策略与连发合并窗口；非 `off` 时在 `auto` 档注册私聊双工具 |
| `communityNotify` | **`false`** | ✅ | 隐私开关：好友申请、礼物、库存掉落与社区留言提醒 |

---

## 🧰 全部暴露工具、推送事件与本地验证

<details>
<summary>📋 查看全部 14 个工具（含各档位注册条件）、10 类推送事件与本地验证命令</summary>

### 暴露工具（14 个 · 统一 `steam_` 前缀）

| 工具名 | 权限 | `minimal` | `auto`（默认） | `full` | 用途 |
| :--- | :---: | :---: | :---: | :---: | :--- |
| `steam_now` | 读 | ✅ | ✅ | ✅ | 当前在玩、本局时长、局内副状态、累计时长、成就与 `verdict` |
| `steam_profile` | 读 | ❌ | ✅ | ✅ | Steam 昵称、SteamID64、在线状态与可见性 |
| `steam_playtime` | 读 | ❌ | ✅ | ✅ | 指定游戏时长或总时长排行（滤工具软件） |
| `steam_library` | 读 | ❌ | ✅ | ✅ | 游戏库清单（已装 / 玩过 / 未碰过 / 全部） |
| `steam_pick` | 读 | ❌ | ✅ | ✅ | 吃灰盲盒：收敛为 `mode` + `count` 双参数随机抽选 |
| `steam_achievements` | 读 | ❌ | ✅ | ✅ | 成就总览、单款进度与按全服稀有度排序的未解锁清单 |
| `steam_recent` | 读 | ❌ | ✅ | ✅ | 近两周游玩汇总与本地记录的近期单次游玩会话 |
| `steam_price` | 读 | ❌ | ✅ | ✅ | 当前区 Steam 现价、折扣与 ITAD 历史最低价 |
| `steam_wishlist` | 读/执行 | ❌ | ✅ | ✅ | 查看/增删 Steam 愿望单、管理降价盯梢并立即查折 |
| `steam_status` | 读 | ❌ | ✅ | ✅ | 查看目录、账号、登录、桥接、代理、工具集与隐私开关状态 |
| `steam_screenshots` | 读 | ❌ | 随 `screenshotReachOut` | ✅ | 查询本地截图库；`view=true` 附最新原图 |
| `steam_friends` | 读 | ❌ | 随 `friendsEnabled` | ✅ | 查询好友在线、在玩与备注（开黑搭子自动置顶） |
| `steam_chat_history` | 读 | ❌ | 随 `friendChatMode ≠ off` | ✅ | 读取已知好友近期私聊记录（受白名单约束） |
| `steam_chat_send` | 发信 | ❌ | 随 `friendChatMode ≠ off` | ✅ | 拟稿或经本机 Millennium 桥接直发私聊（`relay` 须跨轮 `confirm_token`） |

### 推送事件（10 类 · 单一事件源 `src/events.ts`）

| 事件类型 | 来源（`origin`） | 默认触发 | 触发时机 |
| :--- | :---: | :---: | :--- |
| `steam.activity` | `internal` | `flush` | 开游戏、切换游戏或退游（退游附单次时长与新解锁成就） |
| `steam.achievement` | `internal` | `flush` | 解锁低于稀有度门槛的成就（附全服完成率） |
| `steam.screenshot` | `internal` | `flush` | 本地截图目录新增截图（开启 `screenshotReachOut` 时生效并附原图） |
| `steam.purchase` | `internal` | `flush` | 网页接口检测到账号新增游戏授权 |
| `steam.deal` | `internal` | `flush` | 愿望单或手动盯梢游戏打折、平史低或达到目标价 |
| `steam.chat_state` | `internal` | `piggyback` | 私聊模式、白名单或本机桥接状态变更时的内部快照（`tags: ['snapshot']`） |
| `steam.partner_message` | `internal` | `piggyback` | 用户本人在 Steam 客户端发给白名单好友的私聊同步（已排除助手回声） |
| `steam.squad` | `external` | `flush` | 固定开黑搭子公开广播上线或开始游玩 |
| `steam.message` | `external` | `debounce` | 收到好友私聊消息（默认 3 秒连发防抖合并，可配置 `preempt` 等策略） |
| `steam.notification` | `external` | `debounce` | Steam 社区通知：好友申请、礼物、库存掉落与新留言 |

### 本地验证与打包核验命令

```bash
pnpm run verify
pnpm --dir <Cortico目录> describe:extension <本目录绝对路径>
pnpm --dir <Cortico目录> check:extension <本目录绝对路径>
```

</details>

<!-- 1. 明暗自适应四角星渐隐分割线 -->
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://readme.sqnori.com/svg/divider?mode=dark" />
    <img src="https://readme.sqnori.com/svg/divider?mode=light" alt="divider" width="100%" />
  </picture>
</p>

<!-- 2. 云纪的 Cortico 扩展家族（Unnori Suite — 云端热更新卡片） -->
<details>
<summary>✨ 云纪的 Cortico 扩展家族（Unnori Suite）</summary>

<!-- UNNORI-SUITE:START -->
<p align="center">
  <a href="https://readme.sqnori.com/suite?from=cortico-world-steam">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://readme.sqnori.com/svg/suite?current=cortico-world-steam&amp;mode=dark" />
      <img src="https://readme.sqnori.com/svg/suite?current=cortico-world-steam&amp;mode=light" alt="云纪的 Cortico 扩展家族（实时目录）" width="100%" />
    </picture>
  </a>
</p>
<p align="center"><sub>云端实时热更新 — 点击上方卡片打开可点击的 GitHub / npm 传送门：<a href="https://readme.sqnori.com/suite?from=cortico-world-steam">readme.sqnori.com/suite</a></sub></p>
<!-- UNNORI-SUITE:END -->

</details>

<!-- 3. 专属动态小纸条卡片（readme/notes/steam.json） -->
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://readme.sqnori.com/note/@steam?mode=dark" />
    <img src="https://readme.sqnori.com/note/@steam?mode=light" alt="Cat Note" />
  </picture>
</p>

<!-- 4. 自制 OC 举牌计数器 -->
<p align="center">
  <img src="https://counter.sqnori.com/@Unnori.cortico-world-steam?length=5&amp;height=112&amp;gap=2&amp;hd=1" alt="Visits" />
</p>

<!-- 5. 折叠赞赏区（微信赞赏 0% 抽成优先 + 爱发电备选 + 云端鸣谢卡片） -->
<!-- UNNORI-TIP:START -->
<details>
<summary>☕ 请猫猫喝杯奶茶（微信赞赏 · 爱发电与鸣谢名单）</summary>

<p align="center">
  <em>“有钱的捧个钱场，没钱的捧个人场～啥都不捧也可以～祝身体倍儿棒！”</em><br/>
  <strong>优先推荐微信赞赏（0% 平台抽成，直接到账个人钱包）</strong>；微信扫码可<strong>自定义金额</strong>并选择<strong>匿名</strong>或<strong>留言</strong>。
</p>

<p align="center">
  <img src="https://img.sqnori.com/2026/11/d2f19471e015c047bdeaf020ac6a3ea8.jpg" width="210" alt="米诺Minus 的微信赞赏码" />
  &nbsp;&nbsp;&nbsp;&nbsp;
  <img src="https://img.sqnori.com/stickers/Nori_love.webp" width="196" alt="云纪递爱心表情包（画师：米画师 @十一飒）" />
</p>

<p align="center">
  也可前往官方爱发电支持（约 6% 平台抽成，同样支持自定义与留言）：<a href="https://ifdian.net/a/nori-studio">ifdian.net/a/nori-studio</a><br/>
  想上鸣谢名单的朋友，请在打赏/发电留言中写下希望展示的昵称；未留言则默认匿名致谢（保护隐私）。
</p>

<p align="center">
  <a href="https://readme.sqnori.com/sponsor?from=cortico-world-steam">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://readme.sqnori.com/svg/credits?mode=dark" />
      <img src="https://readme.sqnori.com/svg/credits?mode=light" alt="鸣谢名单（仅展示最新几位）" />
    </picture>
  </a>
</p>
<p align="center"><sub>独立赞助与完整鸣谢页（双语同步）：<a href="https://readme.sqnori.com/sponsor?from=cortico-world-steam">readme.sqnori.com/sponsor</a></sub></p>

<p align="center">
  <sub>
    右侧表情包画师：米画师 <a href="https://www.mihuashi.com/profiles/368212">@十一飒</a> ｜ 约稿人：@云纪<br/>
    允许日常聊天用作表情包，<strong>严禁 AI 生图/训练投喂、冒作个人 OC 或任何商业用途</strong>，完整条款见 <a href="https://img.sqnori.com/stickers/LICENSE">stickers/LICENSE</a> 与 <a href="./ASSETS_LICENSE.md">ASSETS_LICENSE.md</a>。
  </sub>
</p>

</details>
<!-- UNNORI-TIP:END -->

<!-- 6. 轻量撒花感谢语 + 三 OC 联名署名章 + 分层版权一行说明 -->
<p align="center">
  <img src="https://img.sqnori.com/stickers/Nori_sparkle.webp" width="56" align="middle" alt="Nori 抱爱心撒花" />
  &nbsp;如果这个小扩展正好帮到你，欢迎点颗 Star 或在赞赏栏留句话，三只小家伙都会超开心～
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://readme.sqnori.com/svg/crest?mode=dark" />
    <img src="https://readme.sqnori.com/svg/crest?mode=light" alt="Made with love by 云纪 &amp; 云洄 &amp; Gemini" />
  </picture>
</p>

<p align="center">
  <sub>
    云纪表情包（<code>Nori_*.webp</code>）画师：米画师 <a href="https://www.mihuashi.com/profiles/368212">@十一飒</a>（约稿人 @云纪，见 <a href="https://img.sqnori.com/stickers/LICENSE">stickers/LICENSE</a>）；内置矢量图标源自 Phosphor Icons（MIT）；其余装饰配图均为 AI 辅助生成（含二创改造形象），详见 <a href="./ASSETS_LICENSE.md">ASSETS_LICENSE.md</a>。
  </sub>
</p>
