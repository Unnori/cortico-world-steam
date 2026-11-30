/**
 * Steam 面板 RPC 与配置组声明。
 *
 * 密钥与登录凭据不进 config.json：
 *  - STEAM_API_KEY / ITAD_API_KEY / STEAM_REFRESH_TOKEN 均经 storeSecret 写入部署 `.env`
 *  - 面板只回掩码或登录状态，不回明文凭据
 * 面板分为 3 个隔离页签：
 *  - `apikey`  : 代理与只读密钥（无需登录 Steam 账号）
 *  - `account` : 账号登录（高风险，纯 HTTPS 网页接口扫码隔离区）
 *  - `social`  : 搭子与私聊（需登录，社交名单与私聊白名单隔离区）
 */
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ConfigGroup, ConfigProperty } from 'cortico/core/types.ts';
import type { Language } from 'cortico/core/language.ts';

/** 兼容 cortico@^0.2.7 类型定义与新版 WebUI 的 `x-warning` 警示扩展属性。 */
type WarningConfigProperty = ConfigProperty & { 'x-warning'?: boolean };

function warningProp(prop: WarningConfigProperty): ConfigProperty {
  return prop as ConfigProperty;
}
import type { FriendChatMode } from './config.ts';
import { configuredProxy, currentProxy, normalizeProxy, setProxy, testSteamConnectivity } from './http.ts';
import {
  MILLENNIUM_PLUGIN_VERSION,
  type MillenniumBridgeStatus,
} from './millennium-bridge.ts';
import { STEAM_REFRESH_TOKEN_SECRET, type QrLoginSnapshot } from './steam-auth.ts';
import { formatFriendDisplayName, type CmFriendInfo, type CmStatusSnapshot } from './steam-cm.ts';

/** Steam Web API key 在部署 .env 里的变量名。 */
export const STEAM_SECRET_NAME = 'STEAM_API_KEY';
/** ITAD API key 在部署 .env 里的变量名(价格史低用)。 */
export const ITAD_SECRET_NAME = 'ITAD_API_KEY';
/** Steam 扫码登录 refreshToken 在部署 .env 里的变量名。 */
export { STEAM_REFRESH_TOKEN_SECRET };

/** 三个隔离页签的面板 ID，与 webUi().panels 和 client.js 保持一致。 */
export const STEAM_PANEL_ID = 'apikey';
export const STEAM_ACCOUNT_PANEL_ID = 'account';
export const STEAM_SOCIAL_PANEL_ID = 'social';

/** 各页签允许调用的 RPC 方法白名单，实现按风险域隔离。 */
export const PANEL_METHODS: Record<string, ReadonlySet<string>> = {
  [STEAM_PANEL_ID]: new Set(['status', 'save', 'clear', 'save-itad', 'clear-itad', 'proxy-save', 'proxy-test']),
  [STEAM_ACCOUNT_PANEL_ID]: new Set([
    'status',
    'qr-start',
    'qr-poll',
    'qr-cancel',
    'cm-reconnect',
    'auth-logout',
    'bridge-install',
    'bridge-uninstall',
    'bridge-status',
  ]),
  [STEAM_SOCIAL_PANEL_ID]: new Set(['status', 'squad-save', 'allowlist-save', 'social-save', 'friends-refresh']),
};

const STEAM_APPLY_URL = 'https://steamcommunity.com/dev/apikey';
const ITAD_APPLY_URL = 'https://isthereanydeal.com/apps/my/';

export interface SteamPrivacySummary {
  cmEnabled: boolean;
  screenshotReachOut: boolean;
  friendsEnabled: boolean;
  friendChatMode: FriendChatMode;
  communityNotify: boolean;
}

export interface SteamPanelDeps {
  secret: (name: string) => string;
  storeSecret: (name: string, value: string) => void;
  /** 部署 .env 的绝对路径,清除密钥时直接改它 */
  envFile: () => string;
  /** 可选：读取/写回 config.json（面板改代理、搭子与私聊白名单用） */
  getProxy?: () => string;
  saveProxy?: (value: string) => void;
  getSquadFriends?: () => string;
  saveSquadFriends?: (value: string) => void;
  getFriendChatAllowlist?: () => string;
  saveFriendChatAllowlist?: (value: string) => void;
  getPrivacy?: () => SteamPrivacySummary;
  /** 可选：QR 扫码登录与纯 HTTPS 同步控制 */
  startQr?: () => Promise<QrLoginSnapshot>;
  pollQr?: () => QrLoginSnapshot;
  cancelQr?: () => void;
  cmStatus?: () => CmStatusSnapshot;
  cmFriends?: () => CmFriendInfo[];
  refreshFriends?: () => Promise<{ ok: boolean; count: number; error?: string }>;
  cmReconnect?: () => void;
  cmLogout?: () => void;
  /** 可选：本机 Millennium 桥接插件检测、安装、卸载 */
  bridgeStatus?: () => MillenniumBridgeStatus;
  bridgeInstall?: () => Promise<{ ok: true; status: MillenniumBridgeStatus } | { ok: false; error: string }>;
  bridgeUninstall?: () => Promise<{ ok: true; status: MillenniumBridgeStatus } | { ok: false; error: string }>;
}

/** 从 .env 里原子删掉某个变量（兼容 LF 与 Windows CRLF，保留原文件权限）。 */
export function removeEnvLine(file: string, name: string): boolean {
  if (!file) return false;
  try {
    if (!existsSync(file)) return false;
    const prevMode = statSync(file).mode;
    const text = readFileSync(file, 'utf8');
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const pattern = new RegExp(`^[ \\t]*${name}\\s*=`);
    const lines = text.split(/\r?\n/);
    const filtered = lines.filter((line) => !pattern.test(line));
    if (filtered.length === lines.length) return false;
    const next = filtered.join(eol).replace(/(\r?\n){3,}/g, `${eol}${eol}`).replace(/^\s*\r?\n/, '');
    const tmp = join(dirname(file), `.env.${process.pid}.${Date.now()}.tmp`);
    writeFileSync(tmp, next, { encoding: 'utf8', mode: prevMode });
    renameSync(tmp, file);
    delete process.env[name];
    return true;
  } catch {
    return false;
  }
}

export interface KeyState {
  configured: boolean;
  masked: string;
  applyUrl: string;
}

export interface ProxyPanelState {
  configured: string;
  effective: string;
  mode: 'auto' | 'direct' | 'manual';
}

export interface SteamPanelFriend {
  steamId64: string;
  name: string;
  nickname: string;
  displayName: string;
  state: string;
  stateCode: number;
  gameAppId: string;
  gameName: string;
  richPresence: string;
}

export interface SteamPanelState {
  steam: KeyState;
  itad: KeyState;
  proxy: ProxyPanelState;
  privacy: SteamPrivacySummary;
  auth: {
    loggedIn: boolean;
    cmEnabled: boolean;
    connected: boolean;
    connecting: boolean;
    steamId64: string;
    personaName: string;
    hasAccessToken: boolean;
    friendsCount: number;
    lastError: string;
    qr: QrLoginSnapshot;
  };
  squad: {
    configured: string;
    friends: SteamPanelFriend[];
  };
  social: {
    friendChatMode: FriendChatMode;
    allowlist: string;
    friends: SteamPanelFriend[];
  };
  bridge: MillenniumBridgeStatus;
}

/** 兼容旧类型名导出。 */
export type ApiKeyState = SteamPanelState;

function mask(value: string): string {
  const text = value.trim();
  if (!text) return '';
  if (text.length <= 8) return '****';
  return `${text.slice(0, 4)}…${text.slice(-4)}`;
}

function stateOf(deps: SteamPanelDeps, name: string, applyUrl: string): KeyState {
  const value = (deps.secret(name) ?? '').trim();
  return { configured: Boolean(value), masked: mask(value), applyUrl };
}

function proxyStateOf(deps: SteamPanelDeps): ProxyPanelState {
  const raw = (deps.getProxy?.() ?? configuredProxy() ?? 'auto').trim() || 'auto';
  setProxy(raw);
  const lower = raw.toLowerCase();
  const mode: ProxyPanelState['mode'] =
    lower === 'direct' || lower === 'none' || lower === 'off'
      ? 'direct'
      : lower === 'auto'
        ? 'auto'
        : 'manual';
  return {
    configured: raw,
    effective: currentProxy(),
    mode,
  };
}

/** 面板完整状态快照（不返回任何明文密钥或 token）。 */
export function keyState(deps: SteamPanelDeps): SteamPanelState {
  const cm = deps.cmStatus?.();
  const hasToken = Boolean((deps.secret(STEAM_REFRESH_TOKEN_SECRET) ?? '').trim());
  const privacy: SteamPrivacySummary = deps.getPrivacy?.() ?? {
    cmEnabled: false,
    screenshotReachOut: false,
    friendsEnabled: false,
    friendChatMode: 'off',
    communityNotify: false,
  };
  const friends: SteamPanelFriend[] = (deps.cmFriends?.() ?? []).slice(0, 1000).map((f) => ({
    steamId64: f.steamId64,
    name: f.name,
    nickname: f.nickname ?? '',
    displayName: formatFriendDisplayName(f),
    state: f.state,
    stateCode: f.stateCode,
    gameAppId: f.gameAppId,
    gameName: f.gameName,
    richPresence: f.richPresence,
  }));
  const defaultBridge: MillenniumBridgeStatus = {
    steamPath: '',
    millenniumDetected: false,
    millenniumPath: '',
    configPath: '',
    pluginDir: '',
    pluginInstalled: false,
    pluginEnabled: false,
    pluginVersion: '',
    latestVersion: MILLENNIUM_PLUGIN_VERSION,
    needsUpdate: false,
    serverListening: false,
    bridgeOnline: false,
    friendsReady: false,
    selfSteamId64: '',
    lastHeartbeatAt: 0,
  };
  return {
    steam: stateOf(deps, STEAM_SECRET_NAME, STEAM_APPLY_URL),
    itad: stateOf(deps, ITAD_SECRET_NAME, ITAD_APPLY_URL),
    proxy: proxyStateOf(deps),
    privacy,
    auth: {
      loggedIn: hasToken,
      cmEnabled: privacy.cmEnabled,
      connected: Boolean(cm?.connected),
      connecting: Boolean(cm?.connecting),
      steamId64: cm?.steamId64 ?? '',
      personaName: cm?.personaName ?? '',
      hasAccessToken: Boolean(cm?.hasAccessToken),
      friendsCount: cm?.friendsCount ?? 0,
      lastError: cm?.lastError ?? '',
      qr: deps.pollQr?.() ?? { status: 'idle' },
    },
    squad: {
      configured: deps.getSquadFriends?.() ?? '',
      friends,
    },
    social: {
      friendChatMode: privacy.friendChatMode,
      allowlist: deps.getFriendChatAllowlist?.() ?? '',
      friends,
    },
    bridge: deps.bridgeStatus?.() ?? defaultBridge,
  };
}

/** 同步面板方法（保留供既有单测与同步路径使用）。 */
export function invokeSteamPanel(
  deps: SteamPanelDeps,
  method: string,
  args: unknown[],
): SteamPanelState | { error: string } {
  const arg = typeof args[0] === 'string' ? args[0].trim() : '';

  if (method === 'status') return keyState(deps);

  if (method === 'save') {
    if (!arg) return { error: 'key 不能为空。要清掉请用 clear。' };
    if (!/^[0-9A-Fa-f]{32}$/.test(arg)) {
      return { error: '看起来不是 Steam Web API key(应为 32 位十六进制)。在 https://steamcommunity.com/dev/apikey 申请。' };
    }
    deps.storeSecret(STEAM_SECRET_NAME, arg);
    return keyState(deps);
  }

  if (method === 'clear') {
    if (!removeEnvLine(deps.envFile(), STEAM_SECRET_NAME)) {
      return { error: '没找到 .env,或者里面本来就没有 STEAM_API_KEY。' };
    }
    return keyState(deps);
  }

  if (method === 'save-itad') {
    if (!arg) return { error: 'key 不能为空。要清掉请用 clear-itad。' };
    if (!/^[A-Za-z0-9]{16,64}$/.test(arg)) {
      return { error: '看起来不是 ITAD API key(应为 16–64 位字母数字)。在 https://isthereanydeal.com/apps/my/ 建一个应用就能拿到。' };
    }
    deps.storeSecret(ITAD_SECRET_NAME, arg);
    return keyState(deps);
  }

  if (method === 'clear-itad') {
    if (!removeEnvLine(deps.envFile(), ITAD_SECRET_NAME)) {
      return { error: '没找到 .env,或者里面本来就没有 ITAD_API_KEY。' };
    }
    return keyState(deps);
  }

  if (method === 'proxy-save') {
    const val = arg || 'auto';
    const lower = val.toLowerCase();
    if (lower !== 'auto' && lower !== 'direct' && lower !== 'none' && lower !== 'off') {
      const normalized = normalizeProxy(val);
      if (!normalized) {
        return { error: '代理地址格式无效，请填 http://127.0.0.1:7897 或 socks5://127.0.0.1:7897（或 auto / direct）。' };
      }
      setProxy(normalized);
      deps.saveProxy?.(normalized);
    } else {
      const canonical = lower === 'auto' ? 'auto' : 'direct';
      setProxy(canonical);
      deps.saveProxy?.(canonical);
    }
    deps.cmReconnect?.();
    return keyState(deps);
  }

  if (method === 'squad-save') {
    deps.saveSquadFriends?.(arg);
    return keyState(deps);
  }

  if (method === 'allowlist-save') {
    deps.saveFriendChatAllowlist?.(arg);
    return keyState(deps);
  }

  if (method === 'social-save') {
    const squadArg = typeof args[0] === 'string' ? args[0].trim() : '';
    const allowArg = typeof args[1] === 'string' ? args[1].trim() : '';
    deps.saveSquadFriends?.(squadArg);
    deps.saveFriendChatAllowlist?.(allowArg);
    return keyState(deps);
  }

  if (method === 'qr-poll') {
    return keyState(deps);
  }

  if (method === 'qr-cancel') {
    deps.cancelQr?.();
    return keyState(deps);
  }

  if (method === 'cm-reconnect') {
    deps.cmReconnect?.();
    return keyState(deps);
  }

  if (method === 'auth-logout') {
    deps.cancelQr?.();
    deps.cmLogout?.();
    removeEnvLine(deps.envFile(), STEAM_REFRESH_TOKEN_SECRET);
    return keyState(deps);
  }

  return { error: `没有这个方法:${method}` };
}

/** 异步面板方法入口（支持 QR 发起与代理连通测速）。 */
export async function invokeSteamPanelAsync(
  deps: SteamPanelDeps,
  method: string,
  args: unknown[],
): Promise<unknown> {
  if (method === 'qr-start') {
    if (!deps.startQr) return { error: '当前环境未启用扫码登录。' };
    const qr = await deps.startQr();
    const state = keyState(deps);
    return { ...state, auth: { ...state.auth, qr } };
  }

  if (method === 'friends-refresh') {
    if (!deps.refreshFriends) return keyState(deps);
    const res = await deps.refreshFriends();
    if (!res.ok) return { error: res.error || '好友状态刷新失败。' };
    return keyState(deps);
  }

  if (method === 'bridge-status') {
    return keyState(deps);
  }

  if (method === 'bridge-install') {
    if (!deps.bridgeInstall) return { error: '当前环境不支持本机 Millennium 桥接插件安装。' };
    const res = await deps.bridgeInstall();
    if (!res.ok) return { error: res.error };
    return keyState(deps);
  }

  if (method === 'bridge-uninstall') {
    if (!deps.bridgeUninstall) return { error: '当前环境不支持卸载本机 Millennium 桥接插件。' };
    const res = await deps.bridgeUninstall();
    if (!res.ok) return { error: res.error };
    return keyState(deps);
  }

  if (method === 'proxy-test') {
    const raw = typeof args[0] === 'string' ? args[0].trim() : '';
    const override = raw ? raw : undefined;
    if (override) {
      const lower = override.toLowerCase();
      if (lower !== 'auto' && lower !== 'direct' && lower !== 'none' && lower !== 'off' && !normalizeProxy(override)) {
        return { error: '代理地址格式无效。' };
      }
    }
    return await testSteamConnectivity(override);
  }

  return invokeSteamPanel(deps, method, args);
}

/** 按面板 ID 做方法隔离分发。 */
export async function invokePanelScoped(
  panel: string,
  deps: SteamPanelDeps,
  method: string,
  args: unknown[],
): Promise<unknown> {
  const allowed = PANEL_METHODS[panel];
  if (!allowed) throw new Error(`没有这个面板:${panel}`);
  if (!allowed.has(method)) {
    return { error: `面板「${panel}」不支持方法：${method}` };
  }
  return invokeSteamPanelAsync(deps, method, args);
}

/**
 * 配置组拆分为两组：
 *  1. `world:steam`         : 基础与本地读取（无隐私/登录风险）
 *  2. `world:steam:privacy` : 隐私与账号联动（默认关闭，高风险项标 x-warning）
 */
export function steamConfigGroups(language: Language = 'zh'): ConfigGroup[] {
  const en = language !== 'zh';

  const basic: ConfigGroup = {
    id: 'world:steam',
    owner: 'world:steam',
    schema: {
      type: 'object',
      title: en ? 'Steam · Local & Basic' : 'Steam · 基础与本地读取',
      description: en
        ? 'Local Steam client reading, proxy, utility filter, activity/achievement events, and deal watch. Keys are managed in the Proxy & Read-only Keys tab.'
        : '本机 Steam 状态读取、代理、工具过滤、开退游/成就事件与降价盯梢。密钥请在「代理与只读密钥」页签管理，不写入 config.json。',
      properties: {
        'worlds.steam.enabled': {
          type: 'boolean',
          title: en ? 'Enabled' : '启用',
          description: en ? 'Mounts the Steam World and its tools.' : '关掉后 World 不挂载，工具不可用。',
          'x-hot': false,
        },
        'worlds.steam.steamPath': {
          type: 'string',
          title: en ? 'Steam install directory' : 'Steam 安装目录',
          description: en ? 'Leave empty to auto-detect from the Windows registry.' : '留空自动从注册表探测，热生效。',
          'x-path': { kind: 'directory' },
          'x-hot': true,
        },
        'worlds.steam.steamId': {
          type: 'string',
          title: 'SteamID64',
          description: en ? 'Account to read; leave empty for the active login.' : '指定读取哪个账号；留空自动取当前登录账号。',
          'x-hot': true,
        },
        'worlds.steam.proxy': {
          type: 'string',
          title: en ? 'Network proxy' : '网络代理',
          description: en
            ? 'auto (system proxy), direct, or manual http:// / socks5:// URL.'
            : 'auto=跟随系统代理，direct=直连，也可填 http://127.0.0.1:7897 或 socks5://127.0.0.1:7897。',
          'x-hot': true,
        },
        'worlds.steam.priceCountry': {
          type: 'string',
          title: en ? 'Store region' : '价格地区',
          description: en ? 'ISO 3166-1 alpha-2 country code (default CN).' : '两位国家码（默认 CN），现价与史低均按该区算。',
          'x-hot': true,
        },
        'worlds.steam.ignoredApps': {
          type: 'string',
          title: en ? 'Ignored utility software' : '工具软件忽略名单',
          description: en
            ? 'Extra AppIDs or names (comma-separated). OBS, Wallpaper Engine, Lossless Scaling, etc. are built in.'
            : '额外忽略的 AppID 或名称（逗号分隔）。已内置 OBS、Wallpaper Engine、Lossless Scaling 等。',
          'x-hot': true,
        },
        'worlds.steam.reachOut': {
          type: 'boolean',
          title: en ? 'Game start/quit events' : '开/换/退游事件推送',
          description: en ? 'Emit steam.activity events with play session duration on game transitions.' : '游戏切换或退游时推送事件并附单次游玩时长。',
          'x-hot': true,
        },
        'worlds.steam.pollSeconds': {
          type: 'integer',
          title: en ? 'Poll interval' : '本机检测间隔',
          description: en ? 'Seconds between local checks (1–30). Requires restart.' : '检测游戏/成就/截图的间隔（1–30 秒），改完需重启 World。',
          minimum: 1,
          maximum: 30,
          'x-suffix': 's',
          'x-hot': false,
        },
        'worlds.steam.achievementReachOut': {
          type: 'boolean',
          title: en ? 'Rare achievement events' : '稀有成就解锁事件',
          description: en ? 'Emit events when unlocking achievements rarer than the threshold.' : '本机比对成就缓存，低于稀有度门槛时推送事件。',
          'x-hot': true,
        },
        'worlds.steam.achievementThreshold': {
          type: 'integer',
          title: en ? 'Achievement rarity threshold' : '成就稀有度门槛',
          description: en ? 'Emit only when global completion is below this percent.' : '全服完成率低于该百分比才推（35=普通以上，15=稀有以上）。',
          minimum: 1,
          maximum: 100,
          'x-suffix': '%',
          'x-hot': true,
        },
        'worlds.steam.dealWatchEnabled': {
          type: 'boolean',
          title: en ? 'Wishlist & deal watcher' : '愿望单与降价/史低盯梢',
          description: en ? 'Periodically check wishlist and manually watched games for discounts and historical lows.' : '定时巡检愿望单及手动盯梢游戏，打折或平史低时推送事件。',
          'x-hot': true,
        },
        'worlds.steam.dealCheckHours': {
          type: 'integer',
          title: en ? 'Deal check interval' : '降价巡检间隔',
          description: en ? 'Hours between price checks (1–24).' : '每隔多少小时巡检一次愿望单与盯梢游戏（1–24 小时）。',
          minimum: 1,
          maximum: 24,
          'x-suffix': 'h',
          'x-hot': true,
        },
      },
    },
  };

  const privacy: ConfigGroup = {
    id: 'world:steam:privacy',
    owner: 'world:steam',
    schema: {
      type: 'object',
      title: en ? 'Steam · Privacy & Account (High Risk)' : 'Steam · 隐私与账号联动（高风险）',
      description: en
        ? 'All privacy-sensitive features are OFF by default. Enable explicitly only when you understand that images, friend statuses, or private chats may be sent to your configured model provider.'
        : '所有隐私与账号敏感能力默认关闭。手动开启后，本地截图原图、好友状态或私聊内容将进入模型上下文；账号登录采用纯 HTTPS 网页接口（不建长连接、不顶掉本机 Steam），请在「账号登录（高风险）」页签管理登录态。',
      properties: {
        'worlds.steam.screenshotReachOut': warningProp({
          type: 'boolean',
          title: en ? 'Allow reading & pushing local screenshots' : '允许读取与推送本地截图原图',
          description: en
            ? 'OFF by default. When enabled, watches the local Steam screenshots folder and allows sending screenshot images to the model.'
            : '默认关闭。手动开启后才会轮询本地 Steam 截图目录，并允许将截图原图发送给当前模型。',
          'x-warning': true,
          'x-hot': true,
        }),
        'worlds.steam.friendsEnabled': warningProp({
          type: 'boolean',
          title: en ? 'Allow reading friends list' : '允许查询好友在线与在玩状态',
          description: en
            ? 'OFF by default. Controls both logged-in Web API and public API key friend list lookups.'
            : '默认关闭。手动开启后才允许读取好友在线、在玩状态与备注昵称（网页登录接口与 API key 均受此开关约束）。',
          'x-warning': true,
          'x-hot': true,
        }),
        'worlds.steam.cmEnabled': warningProp({
          type: 'boolean',
          title: en ? 'Enable Steam Web API account sync (HTTPS)' : '启用 Steam 网页接口同步（纯 HTTPS）',
          description: en
            ? 'OFF by default. Uses pure HTTPS Steam Web APIs via the WebBrowser QR refreshToken stored in .env (zero desktop conflict).'
            : '默认关闭。使用部署 .env 中的 WebBrowser 扫码 refreshToken 通过纯 HTTPS 网页接口同步副状态、好友与备注、私密愿望单、搭子、通知与私聊收件（不建长连接，绝不挤掉本机 Steam）。',
          'x-warning': true,
          'x-hot': true,
        }),
        'worlds.steam.richPresenceEnabled': {
          type: 'boolean',
          title: en ? 'In-game Rich Presence (requires login)' : '局内副状态感知（需网页登录）',
          description: en ? 'Read live in-game sub-status (lobby, ranked, map) over HTTPS once signed in.' : '网页登录后经纯 HTTPS 接口读取游戏上报的局内副状态（排位/大厅/副本等）。',
          'x-hot': true,
        },
        'worlds.steam.purchaseReachOut': {
          type: 'boolean',
          title: en ? 'New license alerts (requires login)' : '账号新增游戏授权提醒（需网页登录）',
          description: en ? 'Emit an event when a new game license appears on the account.' : '网页登录后低频比对库列表，检测到账号新增游戏授权时推送事件。',
          'x-hot': true,
        },
        'worlds.steam.communityNotify': warningProp({
          type: 'boolean',
          title: en ? 'Community notifications (requires login)' : '社区通知与库存掉落提醒（需网页登录）',
          description: en
            ? 'OFF by default. Emits events for Steam gifts, friend requests, item drops, and comments over HTTPS.'
            : '默认关闭。手动开启后经纯 HTTPS 接口监听好友申请、礼物、库存掉落与社区留言。',
          'x-warning': true,
          'x-hot': true,
        }),
        'worlds.steam.squadFriends': {
          type: 'string',
          title: en ? 'Squad radar friends (requires login)' : '固定开黑搭子名单（需网页登录）',
          description: en
            ? 'Comma-separated friend names, remarks, or SteamID64. Observes public online/in-game state only and pins squad mates at the top of steam_friends.'
            : '逗号分隔搭子真名、Steam 备注昵称或 SteamID64。仅在对方未隐身时观测公开上线/开玩状态，并在 steam_friends 结果中自动置顶。',
          'x-hot': true,
        },
        'worlds.steam.friendChatMode': warningProp({
          type: 'string',
          title: en ? 'Friend private chat mode (requires login)' : '好友私聊模式（需网页登录）',
          description: en
            ? 'off = disabled (default); relay = report incoming DMs and draft/confirm before sending; auto = automatic reply (high risk). Direct sending requires configuring the optional local Millennium bridge plugin on the Account tab.'
            : 'off=关闭（默认）；relay=收件转述并经草稿与确认口令核验后再发出；auto=自动回复（高风险，慎用）。直接发信需在「账号登录（高风险）」页签配置本机 Millennium 桥接插件，未配置时默认生成回复草稿。',
          enum: ['off', 'relay', 'auto'],
          'x-warning': true,
          'x-hot': true,
        }),
        'worlds.steam.friendChatTrigger': {
          type: 'string',
          title: en ? 'Incoming chat delivery strategy' : '好友私聊入站投递策略',
          description: en
            ? 'debounce = batch with WakeBus (default); preempt = cancel un-emitted in-flight thinking when a new message arrives; flush = deliver immediately after local merge; interrupt = hard interrupt; piggyback = ride on next event.'
            : 'debounce=合并防抖投递（默认，防连发排队）；preempt=抢占尚未开口的在途思考并合并新消息重答；flush=本地合并后立刻投递；interrupt=硬打断当前轮；piggyback=随下一批事件顺带投递。',
          enum: ['debounce', 'preempt', 'flush', 'interrupt', 'piggyback'],
          'x-hot': true,
        },
        'worlds.steam.friendChatDebounceSeconds': {
          type: 'integer',
          title: en ? 'Burst merge window' : '好友连发消息合并防抖窗口',
          description: en
            ? 'Seconds to wait for consecutive lines from the same friend before merging into one event (0–15, default 3; 0 disables extra merge).'
            : '同一好友连续拆条发言时的安静等待秒数（0–15 秒，默认 3 秒；设 0 关闭额外合并）。配合 preempt 也可先合并完一句再抢占。',
          minimum: 0,
          maximum: 15,
          'x-suffix': 's',
          'x-hot': true,
        },
        'worlds.steam.friendChatAllowlist': {
          type: 'string',
          title: en ? 'Friend chat allowlist' : '好友私聊白名单',
          description: en
            ? 'Optional comma-separated names, remarks, or SteamID64. When set, only listed friends can be read or messaged.'
            : '可选，逗号分隔好友真名、备注昵称或 SteamID64。填写后仅收发白名单内好友私聊，也可在「搭子与私聊」页签勾选。',
          'x-hot': true,
        },
      },
    },
  };

  return [basic, privacy];
}

/** 兼容旧导出名，返回基础配置组。 */
export function steamConfigGroup(language: Language = 'zh'): ConfigGroup {
  return steamConfigGroups(language)[0];
}
