/**
 * Steam World 浏览器端 3 选项卡隔离面板：
 *  1. `apikey`  — 代理与只读密钥（无 Steam 账号登录，纯本地/公开接口）
 *  2. `account` — 账号登录（高风险，纯 HTTPS 网页接口扫码隔离区 + 隐私开关状态一览）
 *  3. `social`  — 搭子与私聊（需登录，固定开黑搭子名单 + 好友私聊白名单）
 *
 * 约定：只使用 ctx.ui 原语（含 onCommit 规避 IME 误提交），不碰 document.body，不用裸定时器/裸监听。
 */

function textFor(language) {
  if (language === 'zh') {
    return {
      // 公共文案
      save: '保存',
      clear: '清除',
      saved: '已保存。',
      cleared: '已清除。',
      empty: '请先填入内容。',
      configured: '已配置',
      notConfigured: '未配置',
      on: '已开启',
      off: '已关闭',

      // Tab 1: 代理与只读密钥
      proxyTitle: '网络代理（国内加速可选）',
      proxyDesc: '无需登录 Steam 账号。默认 auto 跟随系统代理；注意 UU/雷神等游戏加速器通常只加速 Steam 客户端而不提供系统代理。无代理时本机读取仍可正常使用；在线现价、史低与云端补全可在此填 HTTP 或 SOCKS5 代理。',
      proxyLabel: '代理地址（auto / direct / http://... / socks5://...）',
      proxyPlaceholder: 'http://127.0.0.1:7897 或 socks5://127.0.0.1:7897',
      proxyAuto: '跟随系统',
      proxyDirect: '直连',
      proxyTest: '测试连通',
      proxyTesting: '正在测速 Steam 连通性…',
      proxyPillAuto: (eff) => (eff ? `跟随系统 → ${eff}` : '跟随系统（当前直连）'),
      proxyPillDirect: '直连',
      proxyPillManual: (eff) => `手动代理 → ${eff}`,
      proxyTestOk: (ms, proxy) => `连通正常，耗时 ${ms} ms（${proxy ? `经 ${proxy}` : '直连'}）`,
      proxyTestFail: (err, ms) => `连通失败（${ms} ms）：${err || '请检查代理地址与端口'}`,

      cards: [
        {
          id: 'steam',
          title: 'Steam Web API key（可选 · 只读公开接口）',
          desc: '不登录 Steam 账号也可使用。用于补齐未安装游戏名、近两周时长、成就明细；密钥写入部署 .env，不进 config.json。',
          apply: '去 Steam 申请（免费）',
          fieldLabel: '填入 32 位 key',
          placeholder: '32 位十六进制字符',
          note: '仅访问 Steam 官方公开 Web API；查好友还需在「配置」页手动开启好友隐私开关。',
        },
        {
          id: 'itad',
          title: 'IsThereAnyDeal API key（可选 · 查史低价）',
          desc: '给 steam_price 与降价盯梢补齐当前区历史最低价；不填也能查 Steam 实时现价。',
          apply: '去 ITAD 申请（免费）',
          fieldLabel: '填入 API key',
          placeholder: '16–64 位字母数字',
          note: '免费额度充足；本地缓存史低 24 小时。',
        },
      ],

      // Tab 2: 账号登录（高风险）
      riskTitle: '高风险隔离区 · 协议与隐私说明',
      riskDesc: '此页签用于登录你的 Steam 账号。不使用以下联动功能时，请保持未登录状态即可，本机基础读取不受影响。',
      riskPoints: [
        '• 协议性质：采用纯 HTTPS 网页接口（steam-session WebBrowser 扫码换取 access_token + Steam Web API），并非 Valve 官方 OAuth 接口。',
        '• 凭据存放：仅使用 Steam 手机 App 扫码（网页端登录），不索取账号密码；refreshToken 仅写入部署目录 .env，不进 config.json。',
        '• 桌面端零冲突：全程不建立 CM 长连接、不发 ClientLogon 与在线态变更，物理上绝不挤掉本机 PC Steam「好友与聊天」、绝不变灰、绝不干扰游戏；默认支持好友私聊收件转述、查历史与拟稿，如需直接发私聊可在下方配置本机 Millennium 桥接插件（仍受私聊开关、白名单与确认门约束）。',
        '• 隐私默认关闭：截图原图、好友查询、好友私聊与社区通知均默认关闭，须你在「配置」页的隐私组中逐项手动开启。',
      ],
      authTitle: 'Steam 手机扫码登录（纯 HTTPS 网页共存模式）',
      authDesc: '扫码后通过纯 HTTPS 网页接口解锁局内副状态、好友与搭子雷达、私密愿望单、社区通知及私聊收件，绝不顶掉本机 PC Steam。',
      qrStart: '我已知晓风险，生成二维码',
      qrGenerating: '正在向 Steam 请求登录二维码，请稍候（最长约 15 秒）…',
      qrCancel: '取消扫码',
      reconnect: '重新连接',
      logout: '退出登录',
      logoutConfirmTitle: '退出 Steam 网页登录？',
      logoutConfirmBody: '将停止纯 HTTPS 网页接口同步、关闭账号同步开关，并清除 .env 中的 STEAM_REFRESH_TOKEN。本机基础读取不受影响。',
      authConnected: (name, friends) => `已同步 · ${name || 'Steam'}${friends ? `（好友 ${friends}）` : ''}`,
      authConnecting: '正在同步 Steam 网页接口…',
      authAttention: '同步受阻（请查看下方提示）',
      authDisabled: '已存凭据，但网页接口同步开关当前关闭',
      authOffline: '未登录（隔离状态）',
      authWaiting: '请打开手机 Steam App 扫码确认（约 2 分钟内有效）…',
      authScanned: '手机已扫码，请在 App 上点「确认登录」…',
      authSuccess: '扫码登录成功，正在同步 Steam 网页接口…',
      authExpired: '二维码已过期，请重新生成。',
      authError: (msg) => `登录异常：${msg || '请检查网络代理后重试'}`,
      privacyTitle: '当前隐私开关状态一览（只读）',
      privacyDesc: '所有敏感权限均在「配置 → Steam · 隐私与账号联动（高风险）」中手动开关，此处仅展示当前生效状态。',
      privacyLabels: {
        cmEnabled: '纯 HTTPS 网页接口同步',
        screenshotReachOut: '读取/推送本地截图原图',
        friendsEnabled: '查询好友在线与在玩状态',
        friendChatMode: '好友私聊模式',
        communityNotify: '社区通知与掉落提醒',
      },
      chatModeText: {
        off: '已关闭（off）',
        relay: '转述确认模式（relay · 需本地桥接方可直发）',
        auto: '自动模式 · 高风险（auto）',
      },

      // Millennium 本机发信桥接（高风险 · 可选）
      bridgeTitle: '本机发私聊能力 · Millennium 插件桥接（高风险 · 可选）',
      bridgeDesc:
        '通过本机 Steam 已安装的 Millennium 插件复用桌面端既有会话发出私聊，不另建连接、不顶掉本机 Steam。安装插件仅提供发信通道，是否允许私聊仍完全由「配置」页的私聊开关与白名单决定。',
      bridgePoints: [
        '• 高风险声明：通过 Millennium 注入本机 Steam 前端界面属于非 Valve 官方行为，请仅在了解风险后启用。',
        '• 本地隔离：仅监听 127.0.0.1 随机空闲端口，每次启动生成随机令牌并拒绝浏览器跨域请求。',
        '• 开关分离：即使安装了插件，若「好友私聊模式」保持关闭（off），也不会发出任何私聊消息。',
      ],
      bridgeOnlineReady: (ver) => `桥接在线 · 本机 Steam 好友聊天已就绪${ver ? `（v${ver}）` : ''}`,
      bridgeOnlineWait: '桥接已连接 · 等待本机 Steam 好友聊天就绪',
      bridgeInstalledOffline: (ver) => `已安装启用${ver ? `（v${ver}）` : ''} · 等待本机 Steam 联机（如刚安装请重启 Steam）`,
      bridgeDetectedIdle: '已检测到本机 Millennium · 尚未安装桥接插件',
      bridgeNotDetected: '未检测到本机 Millennium',
      bridgePathLabel: 'Millennium 目录',
      bridgePluginLabel: '插件目录',
      bridgeAccountLabel: '本机 Steam 账号',
      bridgeInstallBtn: '我已知晓风险，一键安装并启用脚本',
      bridgeUpdateBtn: (ver) => `更新桥接脚本（v${ver}）`,
      bridgeCheckBtn: '检测桥接状态',
      bridgeUninstallBtn: '卸载脚本',
      bridgeInstalling: '正在写入 Millennium 桥接插件并启动本地回环服务…',
      bridgeInstalledMsg: '已安装并在 Millennium 中启用！若 Steam 当前正在运行，请重启一次 Steam 客户端以加载插件。',
      bridgeUninstalling: '正在卸载 Millennium 桥接插件…',
      bridgeUninstalledMsg: '已停止本地桥接服务并从 Millennium 移除插件（重启 Steam 后完全生效）。',
      bridgeUninstallConfirmTitle: '卸载 Millennium 桥接插件？',
      bridgeUninstallConfirmBody: '将从 Steam 的 millennium/plugins 中移除 cortico-steam-bridge 并从启用列表删除，同时停止本地回环桥接服务。',
      bridgeNotFoundHint: (steamPath) =>
        steamPath
          ? `未在 Steam 目录（${steamPath}）检测到 millennium 文件夹；如已安装到其他目录，请先在「配置」页填写正确的 Steam 安装目录。`
          : '暂未探测到本机 Steam 安装目录，请先在「配置」页填写 Steam 目录后重试。',

      // Tab 3: 搭子与私聊（需登录）
      socialGateTitle: '需要先登录 Steam 账号',
      socialGateDesc: '本页签功能依赖纯 HTTPS 网页接口。请先切到「账号登录（高风险）」页签了解说明并扫码登录。',
      socialTitle: '好友名单管理（开黑搭子 · 私聊白名单）',
      socialDesc:
        '在一张表里统一管理固定开黑搭子与私聊白名单（自动读取 Steam 备注，按「真名(昵称)」展示）。搭子在 steam_friends 中自动置顶；私聊直接发信仅在「账号登录（高风险）」页配置本机 Millennium 插件后可用，且仍受私聊开关与白名单约束。',
      socialStatFriends: 'Steam 好友',
      socialStatSquad: '固定开黑搭子',
      socialStatAllow: '私聊白名单',
      socialStatChatMode: '私聊模式',
      socialUnitPeople: '人',
      socialSearchPlaceholder: '按真名、备注昵称或正在玩的游戏搜索好友…',
      socialFilterAll: '全部',
      socialFilterOnline: '在线 / 游戏中',
      socialFilterSquad: '已选搭子',
      socialFilterAllow: '私聊白名单',
      socialRefresh: '刷新状态',
      socialRefreshing: '正在拉取最新好友状态…',
      socialRefreshed: (count) => `已刷新好友状态（共 ${count} 位）。`,
      socialSaveAll: '保存更改',
      socialReset: '撤销改动',
      socialDirty: '有未保存的修改',
      socialLeaveWarn: '搭子与私聊白名单有未保存的修改，确定要离开吗？',
      socialSelectedSquad: '已选开黑搭子',
      socialSelectedAllow: '已选私聊白名单',
      socialNoneSelected: '未选择',
      socialClearAll: '清空',
      socialColFriend: '好友',
      socialColState: '当前状态',
      socialColSquad: '开黑搭子',
      socialColAllow: '私聊白名单',
      socialInGame: (game) => `游戏中 · ${game}`,
      socialNonSteamGame: '非Steam游戏中',
      socialEmptyMatch: '没有匹配的好友，试试更换搜索关键词或切换上方筛选条件。',
      socialSummary: (shown, total, all) => `显示 ${shown} / ${total} 位匹配好友（共 ${all} 位）`,
      socialShowMore: (left) => `展开更多（还有 ${left} 位）`,
      socialManualTitle: '手动编辑 / 批量粘贴（可选）',
      socialManualDesc: '如需手动填未加载的真名、备注昵称或 SteamID64，可展开此处直接编辑（逗号分隔，与上方表格联动）。',
      squadLabel: '开黑搭子名单（真名、备注昵称或 SteamID64，逗号分隔）',
      squadPlaceholder: '例如：张三, 76561198083722517',
      allowlistLabel: '私聊白名单（真名、备注昵称或 SteamID64，逗号分隔；留空不按名单收窄）',
      allowlistPlaceholder: '建议只勾选信任的固定好友',
      friendsEmpty: '已连接 Steam 网页接口，但好友列表尚未加载或为空。',
    };
  }
  return {
    save: 'Save',
    clear: 'Clear',
    saved: 'Saved.',
    cleared: 'Cleared.',
    empty: 'Enter a value first.',
    configured: 'Configured',
    notConfigured: 'Not set',
    on: 'Enabled',
    off: 'Disabled',

    proxyTitle: 'Network Proxy (Optional)',
    proxyDesc: 'No Steam login required. Defaults to auto (system proxy). Note: game boosters usually only accelerate the Steam client, not plugin requests. Local reading works without a proxy; set HTTP or SOCKS5 here for online features.',
    proxyLabel: 'Proxy URL (auto / direct / http://... / socks5://...)',
    proxyPlaceholder: 'http://127.0.0.1:7897 or socks5://127.0.0.1:7897',
    proxyAuto: 'System proxy',
    proxyDirect: 'Direct',
    proxyTest: 'Test',
    proxyTesting: 'Testing Steam connectivity…',
    proxyPillAuto: (eff) => (eff ? `Auto → ${eff}` : 'Auto (direct)'),
    proxyPillDirect: 'Direct',
    proxyPillManual: (eff) => `Manual → ${eff}`,
    proxyTestOk: (ms, proxy) => `Reachable in ${ms} ms (${proxy ? `via ${proxy}` : 'direct'})`,
    proxyTestFail: (err, ms) => `Failed (${ms} ms): ${err || 'check proxy address & port'}`,

    cards: [
      {
        id: 'steam',
        title: 'Steam Web API key (Optional · Read-only)',
        desc: 'Works without Steam login. Fills uninstalled game names, 2-week playtime and achievement details. Stored in .env.',
        apply: 'Get a free Steam key',
        fieldLabel: '32-char hex key',
        placeholder: '32 hex characters',
        note: 'Uses official public Web API only; friend lookup also requires enabling the friends privacy switch.',
      },
      {
        id: 'itad',
        title: 'IsThereAnyDeal API key (Optional · Historical Lows)',
        desc: 'Adds regional historical-low prices to steam_price and deal alerts.',
        apply: 'Get a free ITAD key',
        fieldLabel: 'API key',
        placeholder: '16–64 alphanumeric chars',
        note: 'Free tier is ample; historical lows are cached locally for 24h.',
      },
    ],

    riskTitle: 'High-Risk Isolation · Protocol & Privacy Notice',
    riskDesc: 'This tab signs into your Steam account. Leave it signed out if you only need local Steam status reading.',
    riskPoints: [
      '• Protocol: uses pure HTTPS Steam Web APIs (steam-session WebBrowser QR -> access_token), not official Valve OAuth.',
      '• Credentials: QR login only (no password). Only refreshToken is saved to local .env, never config.json.',
      '• Zero desktop conflict: opens NO CM WebSocket and never sends persona/game updates, so your PC Steam Friends & Chat is never signed out or turned gray. Incoming DMs, history, and drafts work over HTTPS; direct sending is available only after configuring the optional local Millennium bridge plugin below.',
      '• Privacy defaults: local screenshot images, friend lookup, friend private chat and community notifications are all OFF by default.',
    ],
    authTitle: 'Steam Mobile QR Login (Pure HTTPS Coexistence)',
    authDesc: 'Enables pure-HTTPS sync for Rich Presence, friends & squad radar, private wishlist, notifications, and incoming DMs without ever disconnecting PC Steam.',
    qrStart: 'I understand the risks — Generate QR',
    qrGenerating: 'Requesting Steam login QR code (up to ~15s)…',
    qrCancel: 'Cancel',
    reconnect: 'Reconnect',
    logout: 'Log out',
    logoutConfirmTitle: 'Log out of Steam Web API?',
    logoutConfirmBody: 'Stops pure-HTTPS sync, disables account sync, and removes STEAM_REFRESH_TOKEN from .env. Local reading stays unaffected.',
    authConnected: (name, friends) => `Synced · ${name || 'Steam'}${friends ? ` (${friends} friends)` : ''}`,
    authConnecting: 'Syncing Steam Web API…',
    authAttention: 'Sync needs attention',
    authDisabled: 'Token saved, Web API sync is OFF',
    authOffline: 'Signed out (isolated)',
    authWaiting: 'Scan with the Steam mobile app (valid ~2 min)…',
    authScanned: 'Scanned — approve login in the Steam app…',
    authSuccess: 'Login approved, syncing Steam Web API…',
    authExpired: 'QR expired. Generate a new one.',
    authError: (msg) => `Login error: ${msg || 'check proxy and retry'}`,
    privacyTitle: 'Privacy Switches Overview (Read-only)',
    privacyDesc: 'Toggle sensitive permissions under Config → Steam · Privacy & Account (High Risk).',
    privacyLabels: {
      cmEnabled: 'Pure HTTPS Web API sync',
      screenshotReachOut: 'Read & push local screenshot images',
      friendsEnabled: 'Read friends online/in-game status',
      friendChatMode: 'Friend private chat mode',
      communityNotify: 'Community notifications',
    },
    chatModeText: {
      off: 'Disabled (off)',
      relay: 'Relay & confirm (local bridge required to send)',
      auto: 'Auto mode · High risk (auto)',
    },

    bridgeTitle: 'Local Message Sending · Millennium Plugin Bridge (High Risk · Optional)',
    bridgeDesc:
      'Uses your local Steam Millennium installation to send friend DMs over PC Steam’s existing session without disconnecting desktop chat. Installing only provides the delivery channel; chat permissions remain governed by Config → Friend private chat mode.',
    bridgePoints: [
      '• High-risk notice: injecting scripts into Steam via Millennium is unofficial and may require updates after major Steam UI changes.',
      '• Loopback isolation: listens only on 127.0.0.1 with a fresh random token per launch and rejects browser Origin headers.',
      '• Separate permission gate: if Friend private chat mode stays off, installing this plugin will never send messages.',
    ],
    bridgeOnlineReady: (ver) => `Bridge online · Steam Friends & Chat ready${ver ? ` (v${ver})` : ''}`,
    bridgeOnlineWait: 'Bridge connected · waiting for Steam Friends & Chat',
    bridgeInstalledOffline: (ver) => `Installed${ver ? ` (v${ver})` : ''} · waiting for local Steam (restart Steam after first install)`,
    bridgeDetectedIdle: 'Millennium detected · bridge plugin not installed',
    bridgeNotDetected: 'Millennium not detected',
    bridgePathLabel: 'Millennium path',
    bridgePluginLabel: 'Plugin folder',
    bridgeAccountLabel: 'Local Steam account',
    bridgeInstallBtn: 'I understand the risks — One-click install & enable',
    bridgeUpdateBtn: (ver) => `Update bridge plugin (v${ver})`,
    bridgeCheckBtn: 'Check status',
    bridgeUninstallBtn: 'Uninstall',
    bridgeInstalling: 'Installing Millennium bridge plugin and starting loopback server…',
    bridgeInstalledMsg: 'Installed and enabled in Millennium! Restart Steam once if it is already running so the plugin loads.',
    bridgeUninstalling: 'Removing Millennium bridge plugin…',
    bridgeUninstalledMsg: 'Bridge stopped and plugin removed from Millennium (takes full effect after Steam restart).',
    bridgeUninstallConfirmTitle: 'Uninstall Millennium bridge plugin?',
    bridgeUninstallConfirmBody: 'Removes cortico-steam-bridge from Steam millennium/plugins and enabledPlugins, and stops the local bridge server.',
    bridgeNotFoundHint: (steamPath) =>
      steamPath
        ? `No millennium folder found in Steam directory (${steamPath}). Check Steam install directory under Config if installed elsewhere.`
        : 'Steam install directory not detected. Set it under Config first.',

    socialGateTitle: 'Steam Account Login Required',
    socialGateDesc: 'This tab requires pure-HTTPS Steam Web API login. Review the notice and sign in on the Account Login (High Risk) tab first.',
    socialTitle: 'Friends Matrix (Squad Radar · Chat Allowlist)',
    socialDesc: 'Manage squad radar and chat allowlist in one searchable table (shows Steam remarks as Name(Nickname)). Squad mates are pinned to the top of steam_friends. Direct DM sending requires the local Millennium bridge on the Account tab.',
    socialStatFriends: 'Friends',
    socialStatSquad: 'Squad Radar',
    socialStatAllow: 'Chat Allowlist',
    socialStatChatMode: 'Chat Mode',
    socialUnitPeople: '',
    socialSearchPlaceholder: 'Search by name, remark, or game…',
    socialFilterAll: 'All',
    socialFilterOnline: 'Online / In-game',
    socialFilterSquad: 'Squad',
    socialFilterAllow: 'Allowlist',
    socialRefresh: 'Refresh',
    socialRefreshing: 'Refreshing friends status…',
    socialRefreshed: (count) => `Friends status refreshed (${count} total).`,
    socialSaveAll: 'Save changes',
    socialReset: 'Revert',
    socialDirty: 'Unsaved changes',
    socialLeaveWarn: 'You have unsaved squad/allowlist changes. Leave anyway?',
    socialSelectedSquad: 'Squad radar',
    socialSelectedAllow: 'Chat allowlist',
    socialNoneSelected: 'None',
    socialClearAll: 'Clear',
    socialColFriend: 'Friend',
    socialColState: 'Status',
    socialColSquad: 'Squad',
    socialColAllow: 'Chat Allowlist',
    socialInGame: (game) => `In-game · ${game}`,
    socialNonSteamGame: 'Non-Steam Game',
    socialEmptyMatch: 'No matching friends. Try another keyword or filter.',
    socialSummary: (shown, total, all) => `Showing ${shown} of ${total} matches (${all} total)`,
    socialShowMore: (left) => `Show more (${left} remaining)`,
    socialManualTitle: 'Manual input / bulk paste (optional)',
    socialManualDesc: 'Expand to edit raw comma-separated names, remarks or SteamID64s directly (synced with the table above).',
    squadLabel: 'Squad friends (names, remarks or SteamID64, comma-separated)',
    squadPlaceholder: 'e.g. Alice, 76561198083722517',
    allowlistLabel: 'Chat allowlist (names, remarks or SteamID64, comma-separated; empty = unrestricted within mode)',
    allowlistPlaceholder: 'Recommended: select trusted friends only',
    friendsEmpty: 'Synced with Steam Web API, but friends list is empty or still loading.',
  };
}

function errorOf(out) {
  return out && typeof out === 'object' && typeof out.error === 'string' ? out.error : null;
}

function parseCsv(raw) {
  const seen = new Set();
  const out = [];
  for (const part of String(raw || '').split(/[,，;；\r\n]+/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

function friendDisplayName(f) {
  if (!f) return '';
  if (f.displayName) return f.displayName;
  const base = (f.name || '').trim() || f.steamId64 || '';
  const nick = (f.nickname || '').trim();
  if (nick && nick.toLowerCase() !== base.toLowerCase()) return `${base}(${nick})`;
  return base;
}

function isFriendInGame(f) {
  return Boolean((f.gameAppId && f.gameAppId !== '0') || f.gameName);
}

function isFriendOnline(f) {
  if (isFriendInGame(f)) return true;
  if (typeof f.stateCode === 'number') return f.stateCode > 0 && f.stateCode !== 7;
  return f.state !== '离线' && f.state !== '隐身' && f.state !== 'Offline';
}

function isFriendAway(f) {
  if (typeof f.stateCode === 'number') return f.stateCode === 3 || f.stateCode === 4;
  return f.state === '离开' || f.state === '打盹';
}

/** Steam 风格状态徽章配色：游戏中=绿 / 在线=蓝 / 离开·打盹=琥珀 / 离线=灰。 */
function renderFriendStateBadge(ui, t, f) {
  let label;
  let color;
  let bg;
  let border;
  let tone;

  if (isFriendInGame(f)) {
    label = f.gameName ? t.socialInGame(f.gameName) : t.socialNonSteamGame;
    color = '#a3cf06';
    bg = 'rgba(163, 207, 6, 0.14)';
    border = 'rgba(163, 207, 6, 0.45)';
    tone = 'on';
  } else if (isFriendAway(f)) {
    label = f.state;
    color = '#e5b567';
    bg = 'rgba(229, 181, 103, 0.14)';
    border = 'rgba(229, 181, 103, 0.42)';
    tone = 'plain';
  } else if (isFriendOnline(f)) {
    label = f.state;
    color = '#57cbde';
    bg = 'rgba(87, 203, 222, 0.14)';
    border = 'rgba(87, 203, 222, 0.45)';
    tone = 'plain';
  } else {
    label = f.state;
    color = '#8f98a0';
    bg = 'rgba(143, 152, 160, 0.10)';
    border = 'rgba(143, 152, 160, 0.30)';
    tone = 'off';
  }

  const pill = ui.pill(label, tone);
  pill.style.color = color;
  pill.style.background = bg;
  pill.style.borderColor = border;
  if (f.richPresence) pill.title = f.richPresence;

  if (isFriendInGame(f) && f.richPresence) {
    const wrap = ui.h('div', null);
    wrap.style.display = 'flex';
    wrap.style.flexDirection = 'column';
    wrap.style.alignItems = 'flex-start';
    wrap.style.gap = '2px';
    const rp = ui.h('div', null, f.richPresence);
    rp.style.fontSize = '0.78em';
    rp.style.color = 'rgba(163, 207, 6, 0.85)';
    wrap.append(pill, rp);
    return wrap;
  }
  return pill;
}

function isFriendInList(f, list) {
  const idLower = (f.steamId64 || '').toLowerCase();
  const nameLower = (f.name || '').trim().toLowerCase();
  const nickLower = (f.nickname || '').trim().toLowerCase();
  const dispLower = friendDisplayName(f).trim().toLowerCase();
  return list.some((item) => {
    const low = item.toLowerCase();
    return (
      low === idLower ||
      (nameLower && low === nameLower) ||
      (nickLower && low === nickLower) ||
      (dispLower && low === dispLower)
    );
  });
}

function toggleFriendInList(f, list, on) {
  const idLower = (f.steamId64 || '').toLowerCase();
  const nameLower = (f.name || '').trim().toLowerCase();
  const nickLower = (f.nickname || '').trim().toLowerCase();
  const dispLower = friendDisplayName(f).trim().toLowerCase();
  const next = list.filter((item) => {
    const low = item.toLowerCase();
    return (
      low !== idLower &&
      (!nameLower || low !== nameLower) &&
      (!nickLower || low !== nickLower) &&
      (!dispLower || low !== dispLower)
    );
  });
  if (on) next.push(f.steamId64);
  return next;
}

/* ============================================================================
 * Tab 1: 代理与只读密钥 (`apikey`) — 无需登录 Steam 账号
 * ============================================================================ */

function proxyCard(ctx, t, onStateChanged) {
  const { ui } = ctx;
  const section = ui.sheet({ title: t.proxyTitle, desc: t.proxyDesc });

  const statusRow = ui.rowbar();
  let busy = false;
  const input = ui.input({
    type: 'text',
    placeholder: t.proxyPlaceholder,
    cls: 'mono',
    onCommit: (val) => {
      if (!busy) void save(val.trim() || 'auto');
    },
  });
  const saveBtn = ui.button(t.save, { variant: 'primary', size: 'sm', onClick: () => void save(input.value.trim() || 'auto') });
  const autoBtn = ui.button(t.proxyAuto, { variant: 'plain', size: 'sm', onClick: () => void save('auto') });
  const directBtn = ui.button(t.proxyDirect, { variant: 'plain', size: 'sm', onClick: () => void save('direct') });
  const testBtn = ui.button(t.proxyTest, { variant: 'plain', size: 'sm', onClick: () => void testProxy() });
  const actions = ui.rowbar();
  actions.append(saveBtn, autoBtn, directBtn, testBtn);
  const msg = ui.msgline();

  section.body.append(statusRow, ui.field(t.proxyLabel, input), actions, msg);
  ctx.root.append(section.el);

  let initialized = false;

  function say(text, bad) {
    msg.textContent = text ?? '';
    msg.classList.toggle('bad', Boolean(bad));
  }

  function render(proxy) {
    if (!proxy) return;
    let pillText = t.proxyPillDirect;
    let tone = 'plain';
    if (proxy.mode === 'auto') {
      pillText = t.proxyPillAuto(proxy.effective);
      tone = proxy.effective ? 'on' : 'plain';
    } else if (proxy.mode === 'manual') {
      pillText = t.proxyPillManual(proxy.effective || proxy.configured);
      tone = proxy.effective ? 'on' : 'off';
    }
    statusRow.replaceChildren(ui.pill(pillText, tone));
    if (!initialized) {
      input.value = proxy.configured || 'auto';
      initialized = true;
    }
  }

  async function save(value) {
    if (busy) return;
    busy = true;
    const off = ui.disable(saveBtn, autoBtn, directBtn);
    try {
      const out = await ctx.invoke('proxy-save', [value]);
      const bad = errorOf(out);
      if (bad) {
        say(bad, true);
      } else {
        input.value = out?.proxy?.configured ?? value;
        onStateChanged(out);
        say(t.saved, false);
        void ctx.refresh();
      }
    } catch (err) {
      say(err instanceof Error ? err.message : String(err), true);
    } finally {
      off.dispose();
      busy = false;
    }
  }

  async function testProxy() {
    const off = ui.disable(testBtn);
    say(t.proxyTesting, false);
    try {
      const out = await ctx.invoke('proxy-test', [input.value.trim()]);
      const bad = errorOf(out);
      if (bad) {
        say(bad, true);
      } else if (out && out.ok) {
        say(t.proxyTestOk(out.latencyMs ?? 0, out.proxy || ''), false);
      } else {
        say(t.proxyTestFail(out?.error, out?.latencyMs ?? 0), true);
      }
    } catch (err) {
      say(err instanceof Error ? err.message : String(err), true);
    } finally {
      off.dispose();
    }
  }

  return { render };
}

function keyCard(ctx, t, card) {
  const { ui } = ctx;
  const section = ui.sheet({ title: card.title, desc: card.desc });
  section.el.classList.add('steam-key-card');

  const statusRow = ui.rowbar();
  const applyLink = ui.h('a', null, card.apply);
  applyLink.target = '_blank';
  applyLink.rel = 'noreferrer';
  statusRow.append(applyLink);

  let busy = false;
  const input = ui.input({
    type: 'password',
    placeholder: card.placeholder,
    cls: 'mono',
    onCommit: () => {
      if (!busy) void save();
    },
  });
  const saveBtn = ui.button(t.save, { variant: 'primary', size: 'sm', onClick: () => void save() });
  const clearBtn = ui.button(t.clear, { variant: 'danger', size: 'sm', onClick: () => void clear() });
  const actions = ui.rowbar();
  actions.append(saveBtn, clearBtn);

  const msg = ui.msgline();
  const hint = ui.h('p', null, card.note);

  section.body.append(statusRow, ui.field(card.fieldLabel, input), actions, msg, hint);
  ctx.root.append(section.el);

  function say(text, bad) {
    msg.textContent = text ?? '';
    msg.classList.toggle('bad', Boolean(bad));
  }

  function render(state) {
    const configured = Boolean(state && state.configured);
    const pill = ui.pill(configured ? `${t.configured} ${state.masked}` : t.notConfigured, configured ? 'on' : 'off');
    statusRow.replaceChildren(pill, applyLink);
    if (state && state.applyUrl) applyLink.href = state.applyUrl;
  }

  async function save() {
    if (busy) return;
    const value = input.value.trim();
    if (!value) {
      say(t.empty, true);
      input.focus();
      return;
    }
    busy = true;
    const off = ui.disable(saveBtn);
    try {
      const out = await ctx.invoke(card.id === 'steam' ? 'save' : 'save-itad', [value]);
      const bad = errorOf(out);
      if (bad) {
        say(bad, true);
      } else {
        input.value = '';
        render(out[card.id]);
        say(t.saved, false);
        void ctx.refresh();
      }
    } catch (err) {
      say(err instanceof Error ? err.message : String(err), true);
    } finally {
      off.dispose();
      busy = false;
    }
  }

  async function clear() {
    if (busy) return;
    busy = true;
    const off = ui.disable(clearBtn);
    try {
      const out = await ctx.invoke(card.id === 'steam' ? 'clear' : 'clear-itad');
      const bad = errorOf(out);
      if (bad) {
        say(bad, true);
      } else {
        render(out[card.id]);
        say(t.cleared, false);
        void ctx.refresh();
      }
    } catch (err) {
      say(err instanceof Error ? err.message : String(err), true);
    } finally {
      off.dispose();
      busy = false;
    }
  }

  return { render };
}

const proxyKeysPanel = {
  mount(ctx) {
    const t = textFor(ctx.language);
    const renderAll = (state) => {
      if (!state || errorOf(state)) return;
      proxy.render(state.proxy);
      for (const card of keyCards) card.render(state[card.id]);
    };

    const proxy = proxyCard(ctx, t, renderAll);
    const keyCards = t.cards.map((card) => ({ id: card.id, ...keyCard(ctx, t, card) }));

    void ctx.invoke('status').then(renderAll).catch(() => {});
  },
};

/* ============================================================================
 * Tab 2: 账号登录（高风险隔离区，`account`）
 * ============================================================================ */

function riskNoticeCard(ctx, t) {
  const { ui } = ctx;
  const section = ui.sheet({ title: t.riskTitle, desc: t.riskDesc });
  const list = ui.h('div', null);
  list.style.display = 'flex';
  list.style.flexDirection = 'column';
  list.style.gap = '6px';
  for (const line of t.riskPoints) {
    const p = ui.h('div', null, line);
    p.style.fontSize = '0.9em';
    p.style.lineHeight = '1.5';
    list.append(p);
  }
  section.body.append(list);
  ctx.root.append(section.el);
}

function authCard(ctx, t, onStateChanged) {
  const { ui } = ctx;
  const section = ui.sheet({ title: t.authTitle, desc: t.authDesc });

  const statusRow = ui.rowbar();
  const qrBox = ui.h('div', null);
  qrBox.style.display = 'none';
  qrBox.style.margin = '12px 0';
  qrBox.style.padding = '12px';
  qrBox.style.borderRadius = '10px';
  qrBox.style.textAlign = 'center';
  qrBox.style.background = 'rgba(128,128,128,0.08)';

  const qrImg = ui.h('img', null);
  qrImg.alt = 'Steam QR Code';
  qrImg.style.width = '200px';
  qrImg.style.height = '200px';
  qrImg.style.borderRadius = '8px';
  qrImg.style.background = '#ffffff';
  qrImg.style.padding = '8px';
  const qrHint = ui.msgline();
  qrBox.append(qrImg, qrHint);

  const qrStartBtn = ui.button(t.qrStart, { variant: 'primary', size: 'sm', onClick: () => void startQr() });
  const qrCancelBtn = ui.button(t.qrCancel, { variant: 'plain', size: 'sm', onClick: () => void cancelQr() });
  const reconnectBtn = ui.button(t.reconnect, { variant: 'plain', size: 'sm', onClick: () => void reconnect() });
  const logoutBtn = ui.button(t.logout, { variant: 'danger', size: 'sm', onClick: () => void logout() });
  qrCancelBtn.style.display = 'none';
  reconnectBtn.style.display = 'none';
  logoutBtn.style.display = 'none';

  const actions = ui.rowbar();
  actions.append(qrStartBtn, qrCancelBtn, reconnectBtn, logoutBtn);

  const msg = ui.msgline();
  section.body.append(statusRow, qrBox, actions, msg);
  ctx.root.append(section.el);

  let pollHandle = null;

  function stopPolling() {
    if (pollHandle) {
      pollHandle.dispose();
      pollHandle = null;
    }
  }

  function say(text, bad) {
    msg.textContent = text ?? '';
    msg.classList.toggle('bad', Boolean(bad));
  }

  function render(auth) {
    if (!auth) return;
    let pill;
    if (auth.connected) {
      pill = ui.pill(t.authConnected(auth.personaName, auth.friendsCount), 'on');
    } else if (auth.connecting) {
      pill = ui.pill(t.authConnecting, 'plain');
    } else if (auth.loggedIn && !auth.cmEnabled) {
      pill = ui.pill(t.authDisabled, 'off');
    } else if (auth.loggedIn) {
      pill = ui.pill(auth.lastError ? t.authAttention : t.authConnecting, 'off');
    } else {
      pill = ui.pill(t.authOffline, 'off');
    }
    statusRow.replaceChildren(pill);

    const qr = auth.qr || { status: 'idle' };
    // 后端 QrLoginStatus 使用 'pending' / 'scanned' / 'timeout' / 'authenticated' / 'error'
    const qrActive = qr.status === 'pending' || qr.status === 'waiting' || qr.status === 'scanned';

    if (qrActive && qr.qrDataUrl) {
      qrImg.src = qr.qrDataUrl;
      qrHint.textContent = qr.status === 'scanned' ? t.authScanned : t.authWaiting;
      qrHint.classList.remove('bad');
      qrBox.style.display = 'block';
      qrCancelBtn.style.display = '';
      say('', false);
    } else {
      qrBox.style.display = 'none';
      qrCancelBtn.style.display = 'none';
      if (auth.connected) {
        say('', false);
      } else if (auth.loggedIn && qr.status === 'authenticated') {
        say(auth.lastError || t.authSuccess, Boolean(auth.lastError));
      } else if (qr.status === 'timeout' || qr.status === 'expired') {
        say(qr.error || t.authExpired, true);
      } else if (qr.status === 'error') {
        say(t.authError(qr.error), true);
      } else if (auth.loggedIn && auth.lastError && !auth.connecting) {
        say(auth.lastError, true);
      } else {
        say('', false);
      }
    }

    // 扫码等待中或纯 HTTPS 网页接口正在同步时保持 2 秒轮询，就绪或出错后自动停止
    const needsPoll = (qrActive && Boolean(qr.qrDataUrl)) || Boolean(auth.connecting);
    if (needsPoll) {
      if (!pollHandle) {
        pollHandle = ctx.interval(() => void pollQr(), 2000);
      }
    } else {
      stopPolling();
    }

    qrStartBtn.style.display = qrActive ? 'none' : '';
    reconnectBtn.style.display = auth.loggedIn && auth.cmEnabled && !auth.connected && !qrActive ? '' : 'none';
    logoutBtn.style.display = auth.loggedIn ? '' : 'none';
  }

  async function startQr() {
    const off = ui.disable(qrStartBtn);
    say(t.qrGenerating, false);
    try {
      const out = await ctx.invoke('qr-start');
      const bad = errorOf(out);
      if (bad) say(bad, true);
      else onStateChanged(out);
    } catch (err) {
      say(err instanceof Error ? err.message : String(err), true);
    } finally {
      off.dispose();
    }
  }

  async function pollQr() {
    try {
      const out = await ctx.invoke('qr-poll');
      if (out && !errorOf(out)) {
        onStateChanged(out);
        const st = out.auth?.qr?.status;
        if (st === 'authenticated' || out.auth?.connected) {
          void ctx.refresh();
        }
      }
    } catch {
      // 网络波动忽略一次轮询
    }
  }

  async function cancelQr() {
    stopPolling();
    try {
      const out = await ctx.invoke('qr-cancel');
      if (out && !errorOf(out)) onStateChanged(out);
    } catch {
      // ignore
    }
  }

  async function reconnect() {
    const off = ui.disable(reconnectBtn);
    try {
      const out = await ctx.invoke('cm-reconnect');
      if (out && !errorOf(out)) onStateChanged(out);
      void ctx.refresh();
    } catch (err) {
      say(err instanceof Error ? err.message : String(err), true);
    } finally {
      off.dispose();
    }
  }

  async function logout() {
    const ok = await ui.confirm({ title: t.logoutConfirmTitle, body: t.logoutConfirmBody, danger: true });
    if (!ok) return;
    stopPolling();
    const off = ui.disable(logoutBtn);
    try {
      const out = await ctx.invoke('auth-logout');
      const bad = errorOf(out);
      if (bad) say(bad, true);
      else {
        onStateChanged(out);
        say(t.cleared, false);
        void ctx.refresh();
      }
    } catch (err) {
      say(err instanceof Error ? err.message : String(err), true);
    } finally {
      off.dispose();
    }
  }

  return { render };
}

function privacyOverviewCard(ctx, t) {
  const { ui } = ctx;
  const section = ui.sheet({ title: t.privacyTitle, desc: t.privacyDesc });
  const wrap = ui.h('div', null);
  section.body.append(wrap);
  ctx.root.append(section.el);

  function render(privacy) {
    if (!privacy) return;
    const chatMode = privacy.friendChatMode || 'off';
    const rows = [
      { k: t.privacyLabels.cmEnabled, v: ui.pill(privacy.cmEnabled ? t.on : t.off, privacy.cmEnabled ? 'on' : 'off') },
      { k: t.privacyLabels.screenshotReachOut, v: ui.pill(privacy.screenshotReachOut ? t.on : t.off, privacy.screenshotReachOut ? 'on' : 'off') },
      { k: t.privacyLabels.friendsEnabled, v: ui.pill(privacy.friendsEnabled ? t.on : t.off, privacy.friendsEnabled ? 'on' : 'off') },
      { k: t.privacyLabels.friendChatMode, v: ui.pill(t.chatModeText[chatMode] || chatMode, chatMode === 'off' ? 'off' : 'on') },
      { k: t.privacyLabels.communityNotify, v: ui.pill(privacy.communityNotify ? t.on : t.off, privacy.communityNotify ? 'on' : 'off') },
    ];
    wrap.replaceChildren(ui.kv(rows));
  }

  return { render };
}

function millenniumBridgeCard(ctx, t, onStateChanged) {
  const { ui } = ctx;
  const section = ui.sheet({ title: t.bridgeTitle, desc: t.bridgeDesc });

  const statusRow = ui.rowbar();
  const pointsWrap = ui.h('div', null);
  pointsWrap.style.display = 'flex';
  pointsWrap.style.flexDirection = 'column';
  pointsWrap.style.gap = '4px';
  pointsWrap.style.margin = '10px 0';
  for (const line of t.bridgePoints) {
    const p = ui.h('div', null, line);
    p.style.fontSize = '0.88em';
    p.style.lineHeight = '1.5';
    pointsWrap.append(p);
  }

  const infoWrap = ui.h('div', null);
  infoWrap.style.margin = '8px 0';

  const installBtn = ui.button(t.bridgeInstallBtn, { variant: 'primary', size: 'sm', onClick: () => void install() });
  const checkBtn = ui.button(t.bridgeCheckBtn, { variant: 'plain', size: 'sm', onClick: () => void checkStatus() });
  const uninstallBtn = ui.button(t.bridgeUninstallBtn, { variant: 'danger', size: 'sm', onClick: () => void uninstall() });
  installBtn.style.display = 'none';
  uninstallBtn.style.display = 'none';

  const actions = ui.rowbar();
  actions.append(installBtn, checkBtn, uninstallBtn);

  const msg = ui.msgline();
  section.body.append(statusRow, pointsWrap, infoWrap, actions, msg);
  ctx.root.append(section.el);

  let pollHandle = null;

  function stopPolling() {
    if (pollHandle) {
      pollHandle.dispose();
      pollHandle = null;
    }
  }

  function say(text, bad) {
    msg.textContent = text ?? '';
    msg.classList.toggle('bad', Boolean(bad));
  }

  function render(bridge) {
    if (!bridge) return;
    let pill;
    if (bridge.bridgeOnline && bridge.friendsReady) {
      pill = ui.pill(t.bridgeOnlineReady(bridge.pluginVersion || bridge.latestVersion), 'on');
    } else if (bridge.bridgeOnline) {
      pill = ui.pill(t.bridgeOnlineWait, 'plain');
    } else if (bridge.pluginInstalled && bridge.pluginEnabled) {
      pill = ui.pill(t.bridgeInstalledOffline(bridge.pluginVersion || bridge.latestVersion), 'off');
    } else if (bridge.millenniumDetected) {
      pill = ui.pill(t.bridgeDetectedIdle, 'off');
    } else {
      pill = ui.pill(t.bridgeNotDetected, 'off');
    }
    statusRow.replaceChildren(pill);

    if (bridge.millenniumDetected) {
      const rows = [{ k: t.bridgePathLabel, v: ui.h('span', 'mono', bridge.millenniumPath) }];
      if (bridge.pluginInstalled && bridge.pluginDir) {
        rows.push({ k: t.bridgePluginLabel, v: ui.h('span', 'mono', bridge.pluginDir) });
      }
      if (bridge.bridgeOnline && bridge.selfSteamId64) {
        rows.push({ k: t.bridgeAccountLabel, v: ui.h('span', 'mono', bridge.selfSteamId64) });
      }
      infoWrap.replaceChildren(ui.kv(rows));
    } else {
      const hint = ui.h('div', null, t.bridgeNotFoundHint(bridge.steamPath));
      hint.style.fontSize = '0.86em';
      hint.style.opacity = '0.8';
      infoWrap.replaceChildren(hint);
    }

    const canInstall = Boolean(bridge.millenniumDetected && (!bridge.pluginInstalled || !bridge.pluginEnabled));
    const canUpdate = Boolean(bridge.millenniumDetected && bridge.pluginInstalled && bridge.needsUpdate);
    if (canUpdate) {
      installBtn.textContent = t.bridgeUpdateBtn(bridge.latestVersion);
      installBtn.style.display = '';
    } else if (canInstall) {
      installBtn.textContent = t.bridgeInstallBtn;
      installBtn.style.display = '';
    } else {
      installBtn.style.display = 'none';
    }
    uninstallBtn.style.display = bridge.pluginInstalled ? '' : 'none';

    // 已安装启用但等待 Steam 重启连入时，每 3 秒轻轮询桥接心跳，连上后自动停轮询
    const waitingSteam = Boolean(bridge.pluginInstalled && bridge.pluginEnabled && (!bridge.bridgeOnline || !bridge.friendsReady));
    if (waitingSteam) {
      if (!pollHandle) {
        pollHandle = ctx.interval(() => void pollBridge(), 3000);
      }
    } else {
      stopPolling();
    }
  }

  async function pollBridge() {
    try {
      const out = await ctx.invoke('bridge-status');
      if (out && !errorOf(out)) onStateChanged(out);
    } catch {
      // ignore
    }
  }

  async function checkStatus() {
    const off = ui.disable(checkBtn);
    try {
      const out = await ctx.invoke('bridge-status');
      const bad = errorOf(out);
      if (bad) say(bad, true);
      else {
        onStateChanged(out);
        say('', false);
      }
    } catch (err) {
      say(err instanceof Error ? err.message : String(err), true);
    } finally {
      off.dispose();
    }
  }

  async function install() {
    const off = ui.disable(installBtn, checkBtn, uninstallBtn);
    say(t.bridgeInstalling, false);
    try {
      const out = await ctx.invoke('bridge-install');
      const bad = errorOf(out);
      if (bad) {
        say(bad, true);
      } else {
        onStateChanged(out);
        say(t.bridgeInstalledMsg, false);
      }
    } catch (err) {
      say(err instanceof Error ? err.message : String(err), true);
    } finally {
      off.dispose();
    }
  }

  async function uninstall() {
    const ok = await ui.confirm({
      title: t.bridgeUninstallConfirmTitle,
      body: t.bridgeUninstallConfirmBody,
      danger: true,
    });
    if (!ok) return;
    stopPolling();
    const off = ui.disable(installBtn, checkBtn, uninstallBtn);
    say(t.bridgeUninstalling, false);
    try {
      const out = await ctx.invoke('bridge-uninstall');
      const bad = errorOf(out);
      if (bad) {
        say(bad, true);
      } else {
        onStateChanged(out);
        say(t.bridgeUninstalledMsg, false);
      }
    } catch (err) {
      say(err instanceof Error ? err.message : String(err), true);
    } finally {
      off.dispose();
    }
  }

  return { render };
}

const accountPanel = {
  mount(ctx) {
    const t = textFor(ctx.language);
    riskNoticeCard(ctx, t);

    const renderAll = (state) => {
      if (!state || errorOf(state)) return;
      auth.render(state.auth);
      bridge.render(state.bridge);
      privacy.render(state.privacy);
    };

    const auth = authCard(ctx, t, renderAll);
    const bridge = millenniumBridgeCard(ctx, t, renderAll);
    const privacy = privacyOverviewCard(ctx, t);

    void ctx.invoke('status').then(renderAll).catch(() => {});
  },
};

/* ============================================================================
 * Tab 3: 搭子与私聊（需登录隔离区，`social`）— 统一可搜索可筛选的好友矩阵表
 * ============================================================================ */

const PAGE_STEP = 60;

const socialPanel = {
  mount(ctx) {
    const { ui } = ctx;
    const t = textFor(ctx.language);

    const gate = ui.sheet({ title: t.socialGateTitle, desc: t.socialGateDesc });
    gate.el.style.display = 'none';
    ctx.root.append(gate.el);

    const contentWrap = ui.h('div', null);
    ctx.root.append(contentWrap);

    // 主卡片：概览 + 已选标签 + 搜索筛选工具栏 + 整齐 4 列好友表
    const mainCard = ui.sheet({ title: t.socialTitle, desc: t.socialDesc });

    const statsWrap = ui.h('div', null);
    statsWrap.style.marginBottom = '12px';

    // 已选快速预览标签区（一眼看到选中了谁，点 × 直接移出）
    const tagsWrap = ui.h('div', null);
    tagsWrap.style.display = 'flex';
    tagsWrap.style.flexDirection = 'column';
    tagsWrap.style.gap = '6px';
    tagsWrap.style.marginBottom = '12px';

    // 搜索 + 分段快筛 + 保存操作行
    const toolbar = ui.rowbar();
    toolbar.style.flexWrap = 'wrap';
    toolbar.style.gap = '8px';
    toolbar.style.marginBottom = '10px';

    let searchQuery = '';
    let activeFilter = 'all';
    let displayLimit = PAGE_STEP;

    const searchInput = ui.input({
      type: 'search',
      placeholder: t.socialSearchPlaceholder,
      onInput: (val) => {
        searchQuery = val.trim().toLowerCase();
        displayLimit = PAGE_STEP;
        renderTable();
      },
    });
    searchInput.style.flex = '1 1 220px';
    searchInput.style.minWidth = '180px';

    const filterSeg = ui.segmented(
      [
        { value: 'all', label: t.socialFilterAll },
        { value: 'online', label: t.socialFilterOnline },
        { value: 'squad', label: t.socialFilterSquad },
        { value: 'allow', label: t.socialFilterAllow },
      ],
      {
        value: 'all',
        size: 'sm',
        onSelect: (val) => {
          activeFilter = val;
          displayLimit = PAGE_STEP;
          renderTable();
        },
      },
    );

    const dirtyChip = ui.chip(t.socialDirty, 'warn');
    dirtyChip.style.display = 'none';
    const refreshBtn = ui.button(t.socialRefresh, { variant: 'plain', size: 'sm', onClick: () => void refreshFriends() });
    const saveBtn = ui.button(t.socialSaveAll, { variant: 'primary', size: 'sm', onClick: () => void saveAll() });
    const resetBtn = ui.button(t.socialReset, { variant: 'plain', size: 'sm', onClick: () => revertDraft() });
    resetBtn.style.display = 'none';

    toolbar.append(searchInput, filterSeg.el, refreshBtn, dirtyChip, resetBtn, saveBtn);

    const summaryBar = ui.rowbar();
    summaryBar.style.justifyContent = 'space-between';
    summaryBar.style.marginBottom = '6px';
    const summaryText = ui.h('span', null, '');
    summaryText.style.fontSize = '0.85em';
    summaryText.style.opacity = '0.75';
    const msg = ui.msgline();
    summaryBar.append(summaryText, msg);

    const table = ui.table({
      head: [t.socialColFriend, t.socialColState, t.socialColSquad, t.socialColAllow],
      maxHeight: '420px',
    });
    // 抬高吸顶表头层叠上下文，避免滚动时正文单元格内容透出表头
    const thead = table.el.querySelector('thead');
    if (thead) {
      thead.style.position = 'relative';
      thead.style.zIndex = '5';
    }
    for (const th of table.el.querySelectorAll('th')) {
      th.style.zIndex = '5';
    }

    const moreWrap = ui.rowbar();
    moreWrap.style.justifyContent = 'center';
    moreWrap.style.marginTop = '8px';

    mainCard.body.append(statsWrap, tagsWrap, toolbar, summaryBar, table.el, moreWrap);

    // 底部折叠卡：保留手动输入/批量粘贴通道，平时折叠保持界面整洁
    const manualFold = ui.foldSheet('steam-social-manual', {
      title: t.socialManualTitle,
      desc: t.socialManualDesc,
      defaultOpen: false,
    });
    const squadManualInput = ui.input({
      type: 'text',
      placeholder: t.squadPlaceholder,
      onInput: (val) => {
        draftSquad = parseCsv(val);
        syncAfterEdit(false);
      },
      onCommit: () => void saveAll(),
    });
    const allowManualInput = ui.input({
      type: 'text',
      placeholder: t.allowlistPlaceholder,
      onInput: (val) => {
        draftAllow = parseCsv(val);
        syncAfterEdit(false);
      },
      onCommit: () => void saveAll(),
    });
    manualFold.body.append(
      ui.field(t.squadLabel, squadManualInput),
      ui.field(t.allowlistLabel, allowManualInput),
    );

    contentWrap.append(mainCard.el, manualFold.el);

    let allFriends = [];
    let friendById = new Map();
    let savedSquad = [];
    let savedAllow = [];
    let draftSquad = [];
    let draftAllow = [];
    let chatMode = 'off';
    let isConnected = false;
    let initialized = false;
    let saving = false;

    function isDirty() {
      return draftSquad.join(', ') !== savedSquad.join(', ') || draftAllow.join(', ') !== savedAllow.join(', ');
    }

    ctx.guardLeave(() => (isDirty() ? t.socialLeaveWarn : null));

    function say(text, bad) {
      msg.textContent = text ?? '';
      msg.classList.toggle('bad', Boolean(bad));
    }

    function displayNameFor(entry) {
      const hit = friendById.get(entry.toLowerCase());
      return hit ? friendDisplayName(hit) : entry;
    }

    function renderStats() {
      const modePill = ui.pill(t.chatModeText[chatMode] || chatMode, chatMode === 'off' ? 'off' : 'on');
      statsWrap.replaceChildren(
        ui.statgrid([
          { k: t.socialStatFriends, v: allFriends.length, unit: t.socialUnitPeople },
          { k: t.socialStatSquad, v: draftSquad.length, unit: t.socialUnitPeople, accent: draftSquad.length > 0 },
          { k: t.socialStatAllow, v: draftAllow.length, unit: t.socialUnitPeople, accent: draftAllow.length > 0 },
          { k: t.socialStatChatMode, v: modePill },
        ]),
      );
    }

    function buildTagRow(label, list, onRemove, onClear) {
      const row = ui.h('div', null);
      row.style.display = 'flex';
      row.style.flexWrap = 'wrap';
      row.style.alignItems = 'center';
      row.style.gap = '6px';

      const head = ui.h('span', null, `${label}：`);
      head.style.fontSize = '0.85em';
      head.style.opacity = '0.75';
      row.append(head);

      if (list.length === 0) {
        row.append(ui.chip(t.socialNoneSelected, 'plain'));
        return row;
      }

      for (const entry of list) {
        const btn = ui.button(`${displayNameFor(entry)} ×`, {
          variant: 'plain',
          size: 'sm',
          onClick: () => onRemove(entry),
        });
        btn.title = entry;
        row.append(btn);
      }

      if (list.length > 1) {
        const clr = ui.button(t.socialClearAll, { variant: 'danger', size: 'sm', onClick: onClear });
        row.append(clr);
      }
      return row;
    }

    function renderTags() {
      tagsWrap.replaceChildren(
        buildTagRow(
          t.socialSelectedSquad,
          draftSquad,
          (entry) => {
            draftSquad = draftSquad.filter((x) => x !== entry);
            syncAfterEdit(true);
          },
          () => {
            draftSquad = [];
            syncAfterEdit(true);
          },
        ),
        buildTagRow(
          t.socialSelectedAllow,
          draftAllow,
          (entry) => {
            draftAllow = draftAllow.filter((x) => x !== entry);
            syncAfterEdit(true);
          },
          () => {
            draftAllow = [];
            syncAfterEdit(true);
          },
        ),
      );
    }

    function syncManualInputs() {
      squadManualInput.value = draftSquad.join(', ');
      allowManualInput.value = draftAllow.join(', ');
    }

    function syncDirtyUi() {
      const dirty = isDirty();
      dirtyChip.style.display = dirty ? '' : 'none';
      resetBtn.style.display = dirty ? '' : 'none';
    }

    function syncAfterEdit(updateInputs) {
      if (updateInputs) syncManualInputs();
      syncDirtyUi();
      renderStats();
      renderTags();
      renderTable(true);
    }

    function renderTable(preserveScroll = false) {
      const prevScroll = preserveScroll ? table.el.scrollTop : 0;
      moreWrap.replaceChildren();
      if (!isConnected) {
        summaryText.textContent = '';
        table.clear(t.authConnecting);
        return;
      }
      if (allFriends.length === 0) {
        summaryText.textContent = '';
        table.clear(t.friendsEmpty);
        return;
      }

      const filtered = allFriends.filter((f) => {
        if (activeFilter === 'online' && !isFriendOnline(f)) return false;
        if (activeFilter === 'squad' && !isFriendInList(f, draftSquad)) return false;
        if (activeFilter === 'allow' && !isFriendInList(f, draftAllow)) return false;
        if (searchQuery) {
          const gameSearch = f.gameName || (isFriendInGame(f) ? t.socialNonSteamGame : '');
          const hay = `${f.name || ''} ${f.nickname || ''} ${friendDisplayName(f)} ${gameSearch} ${f.richPresence || ''} ${f.steamId64 || ''}`.toLowerCase();
          if (!hay.includes(searchQuery)) return false;
        }
        return true;
      });

      if (filtered.length === 0) {
        summaryText.textContent = t.socialSummary(0, 0, allFriends.length);
        table.clear(t.socialEmptyMatch);
        return;
      }

      table.clear();
      const visible = filtered.slice(0, displayLimit);
      summaryText.textContent = t.socialSummary(visible.length, filtered.length, allFriends.length);

      for (const f of visible) {
        const displayLabel = friendDisplayName(f) || f.steamId64;
        const nameLine = ui.h('div', null, displayLabel);
        nameLine.style.fontWeight = '500';

        const statePill = renderFriendStateBadge(ui, t, f);

        const squadCb = ui.checkbox('', {
          checked: isFriendInList(f, draftSquad),
          title: `${t.socialColSquad}: ${displayLabel}`,
          onChange: (on) => {
            draftSquad = toggleFriendInList(f, draftSquad, on);
            syncAfterEdit(true);
          },
        });

        const allowCb = ui.checkbox('', {
          checked: isFriendInList(f, draftAllow),
          title: `${t.socialColAllow}: ${displayLabel}`,
          onChange: (on) => {
            draftAllow = toggleFriendInList(f, draftAllow, on);
            syncAfterEdit(true);
          },
        });

        table.addRow([nameLine, statePill, squadCb.el, allowCb.el]);
      }

      const remaining = filtered.length - visible.length;
      if (remaining > 0) {
        const moreBtn = ui.button(t.socialShowMore(remaining), {
          variant: 'plain',
          size: 'sm',
          onClick: () => {
            displayLimit += PAGE_STEP;
            renderTable(true);
          },
        });
        moreWrap.append(moreBtn);
      }
      if (preserveScroll) table.el.scrollTop = prevScroll;
      else table.el.scrollTop = 0;
    }

    function revertDraft() {
      draftSquad = [...savedSquad];
      draftAllow = [...savedAllow];
      say('', false);
      syncAfterEdit(true);
    }

    function renderAll(state) {
      if (!state || errorOf(state)) return;
      isConnected = Boolean(state.auth?.connected);
      const loggedIn = Boolean(state.auth?.loggedIn && state.auth?.cmEnabled);

      gate.el.style.display = loggedIn ? 'none' : '';
      contentWrap.style.display = loggedIn ? '' : 'none';
      if (!loggedIn) return;

      allFriends = Array.isArray(state.squad?.friends) ? state.squad.friends : [];
      friendById = new Map();
      for (const f of allFriends) {
        if (f.steamId64) friendById.set(f.steamId64.toLowerCase(), f);
        if (f.name) friendById.set(f.name.trim().toLowerCase(), f);
        if (f.nickname) friendById.set(f.nickname.trim().toLowerCase(), f);
        const disp = friendDisplayName(f).trim().toLowerCase();
        if (disp) friendById.set(disp, f);
      }
      chatMode = state.social?.friendChatMode || 'off';

      const srvSquad = parseCsv(state.squad?.configured || '');
      const srvAllow = parseCsv(state.social?.allowlist || '');
      if (!initialized || !isDirty()) {
        savedSquad = srvSquad;
        savedAllow = srvAllow;
        draftSquad = [...srvSquad];
        draftAllow = [...srvAllow];
        syncManualInputs();
        initialized = true;
      } else {
        savedSquad = srvSquad;
        savedAllow = srvAllow;
      }

      syncDirtyUi();
      renderStats();
      renderTags();
      renderTable();
    }

    let refreshing = false;

    async function refreshFriends() {
      if (refreshing) return;
      refreshing = true;
      const off = ui.disable(refreshBtn);
      say(t.socialRefreshing, false);
      try {
        const out = await ctx.invoke('friends-refresh');
        const bad = errorOf(out);
        if (bad) {
          say(bad, true);
        } else {
          renderAll(out);
          const count = Array.isArray(out?.squad?.friends) ? out.squad.friends.length : allFriends.length;
          say(t.socialRefreshed(count), false);
        }
      } catch (err) {
        say(err instanceof Error ? err.message : String(err), true);
      } finally {
        off.dispose();
        refreshing = false;
      }
    }

    async function saveAll() {
      if (saving) return;
      saving = true;
      const off = ui.disable(saveBtn, resetBtn);
      try {
        const out = await ctx.invoke('social-save', [draftSquad.join(', '), draftAllow.join(', ')]);
        const bad = errorOf(out);
        if (bad) {
          say(bad, true);
        } else {
          savedSquad = [...draftSquad];
          savedAllow = [...draftAllow];
          renderAll(out);
          say(t.saved, false);
        }
      } catch (err) {
        say(err instanceof Error ? err.message : String(err), true);
      } finally {
        off.dispose();
        saving = false;
      }
    }

    void ctx.invoke('status').then(renderAll).catch(() => {});
  },
};

export default {
  panels: {
    apikey: proxyKeysPanel,
    account: accountPanel,
    social: socialPanel,
  },
};
