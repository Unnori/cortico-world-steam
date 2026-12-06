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
import { DEFAULT_STEAM_TOOLSET, type FriendChatMode, type SteamToolsetMode } from './config.ts';
import { configuredProxy, currentProxy, normalizeProxy, setProxy, testSteamConnectivity } from './http.ts';
import { steamI18n } from './locales/index.ts';
import {
  MILLENNIUM_PLUGIN_VERSION,
  type MillenniumBridgeStatus,
} from './millennium-bridge.ts';
import { STEAM_REFRESH_TOKEN_SECRET, type QrLoginSnapshot } from './steam-auth.ts';
import { formatFriendDisplayName, type CmFriendInfo, type CmStatusSnapshot } from './steam-cm.ts';
import type { SteamI18n } from './strings.ts';
import { STEAM_TOOL_DECLS } from './tools.ts';

/** 兼容 cortico@^0.2.7 类型定义与新版 WebUI 的 `x-warning` 警示扩展属性。 */
type WarningConfigProperty = ConfigProperty & { 'x-warning'?: boolean };

function warningProp(prop: WarningConfigProperty): ConfigProperty {
  return prop as ConfigProperty;
}

/** Steam Web API key 在部署 .env 里的变量名。 */
export const STEAM_SECRET_NAME = 'STEAM_API_KEY';
/** ITAD API key 在部署 .env 里的变量名（价格史低用）。 */
export const ITAD_SECRET_NAME = 'ITAD_API_KEY';
/** Steam 扫码登录 refreshToken 在部署 .env 里的变量名。 */
export { STEAM_REFRESH_TOKEN_SECRET };

/** 三个隔离页签的面板 ID，与 webUi().panels 和 client.ts 保持一致。 */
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

export interface SteamToolsetSummary {
  mode: SteamToolsetMode;
  activeCount: number;
  totalCount: number;
  activeTools: string[];
}

export interface SteamPanelDeps {
  secret: (name: string) => string;
  storeSecret: (name: string, value: string) => void;
  /** 部署 .env 的绝对路径，清除密钥时直接原子改写它 */
  envFile: () => string;
  /** 可选：读取/写回 config.json（面板改代理、搭子与私聊白名单用） */
  getProxy?: () => string;
  saveProxy?: (value: string) => void;
  getSquadFriends?: () => string;
  saveSquadFriends?: (value: string) => void;
  getFriendChatAllowlist?: () => string;
  saveFriendChatAllowlist?: (value: string) => void;
  getPrivacy?: () => SteamPrivacySummary;
  getToolsetSummary?: () => SteamToolsetSummary;
  getLocaleOverlay?: () => Record<string, string> | undefined;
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
  toolset: SteamToolsetSummary;
  localeOverlay?: Record<string, string>;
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
  const toolset: SteamToolsetSummary = deps.getToolsetSummary?.() ?? {
    mode: DEFAULT_STEAM_TOOLSET,
    activeCount: 10,
    totalCount: STEAM_TOOL_DECLS.length,
    activeTools: [],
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
  const localeOverlay = deps.getLocaleOverlay?.();
  return {
    steam: stateOf(deps, STEAM_SECRET_NAME, STEAM_APPLY_URL),
    itad: stateOf(deps, ITAD_SECRET_NAME, ITAD_APPLY_URL),
    proxy: proxyStateOf(deps),
    privacy,
    toolset,
    ...(localeOverlay ? { localeOverlay } : {}),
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
    if (!arg) return { error: 'key 不能为空。要清除请点清除按钮。' };
    if (!/^[0-9A-Fa-f]{32}$/.test(arg)) {
      return { error: '格式不是 Steam Web API key（应为 32 位十六进制）。可在 https://steamcommunity.com/dev/apikey 申请。' };
    }
    deps.storeSecret(STEAM_SECRET_NAME, arg);
    return keyState(deps);
  }

  if (method === 'clear') {
    if (!removeEnvLine(deps.envFile(), STEAM_SECRET_NAME)) {
      return { error: '未找到 .env，或其中本来就没有 STEAM_API_KEY。' };
    }
    return keyState(deps);
  }

  if (method === 'save-itad') {
    if (!arg) return { error: 'key 不能为空。要清除请点清除按钮。' };
    if (!/^[A-Za-z0-9]{16,64}$/.test(arg)) {
      return { error: '格式不是 ITAD API key（应为 16–64 位字母数字）。可在 https://isthereanydeal.com/apps/my/ 申请。' };
    }
    deps.storeSecret(ITAD_SECRET_NAME, arg);
    return keyState(deps);
  }

  if (method === 'clear-itad') {
    if (!removeEnvLine(deps.envFile(), ITAD_SECRET_NAME)) {
      return { error: '未找到 .env，或其中本来就没有 ITAD_API_KEY。' };
    }
    return keyState(deps);
  }

  if (method === 'proxy-save') {
    const val = arg || 'auto';
    const lower = val.toLowerCase();
    if (lower !== 'auto' && lower !== 'direct' && lower !== 'none' && lower !== 'off') {
      const normalized = normalizeProxy(val);
      if (!normalized) {
        return { error: '代理地址格式无效，请填写 http://127.0.0.1:7897 或 socks5://127.0.0.1:7897（或 auto / direct）。' };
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

  return { error: `不支持的方法：${method}` };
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
  if (!allowed) throw new Error(`未知面板：${panel}`);
  if (!allowed.has(method)) {
    return { error: `面板「${panel}」不支持方法：${method}` };
  }
  return invokeSteamPanelAsync(deps, method, args);
}

/**
 * 配置组拆分为两组（全部采用双层 i18n 与描述分层，标题末尾零解释括号）：
 *  1. `world:steam`         : 基础与本地读取（含 toolset 工具集档位兜底）
 *  2. `world:steam:privacy` : 隐私与账号联动（默认关闭，高风险项标 x-warning）
 */
export function steamConfigGroups(language: Language = 'zh', i18n: SteamI18n = steamI18n): ConfigGroup[] {
  const d = i18n.resolve(language);

  const basic: ConfigGroup = {
    id: 'world:steam',
    owner: 'world:steam',
    schema: {
      type: 'object',
      title: d['cfg.basic.title'],
      description: d['cfg.basic.desc'],
      properties: {
        'worlds.steam.toolset': {
          type: 'string',
          title: d['cfg.toolset.title'],
          description: d['cfg.toolset.desc'],
          enum: ['auto', 'minimal', 'full'],
          'x-hot': true,
        },
        'worlds.steam.steamPath': {
          type: 'string',
          title: d['cfg.steamPath.title'],
          description: d['cfg.steamPath.desc'],
          'x-path': { kind: 'directory' },
          'x-hot': true,
        },
        'worlds.steam.steamId': {
          type: 'string',
          title: d['cfg.steamId.title'],
          description: d['cfg.steamId.desc'],
          'x-hot': true,
        },
        'worlds.steam.proxy': {
          type: 'string',
          title: d['cfg.proxy.title'],
          description: d['cfg.proxy.desc'],
          'x-hot': true,
        },
        'worlds.steam.priceCountry': {
          type: 'string',
          title: d['cfg.priceCountry.title'],
          description: d['cfg.priceCountry.desc'],
          'x-hot': true,
        },
        'worlds.steam.ignoredApps': {
          type: 'string',
          title: d['cfg.ignoredApps.title'],
          description: d['cfg.ignoredApps.desc'],
          'x-hot': true,
        },
        'worlds.steam.reachOut': {
          type: 'boolean',
          title: d['cfg.reachOut.title'],
          description: d['cfg.reachOut.desc'],
          'x-hot': true,
        },
        'worlds.steam.pollSeconds': {
          type: 'integer',
          title: d['cfg.pollSeconds.title'],
          description: d['cfg.pollSeconds.desc'],
          minimum: 1,
          maximum: 30,
          'x-suffix': 's',
          'x-hot': false,
        },
        'worlds.steam.achievementReachOut': {
          type: 'boolean',
          title: d['cfg.achievementReachOut.title'],
          description: d['cfg.achievementReachOut.desc'],
          'x-hot': true,
        },
        'worlds.steam.achievementThreshold': {
          type: 'integer',
          title: d['cfg.achievementThreshold.title'],
          description: d['cfg.achievementThreshold.desc'],
          minimum: 1,
          maximum: 100,
          'x-suffix': '%',
          'x-hot': true,
        },
        'worlds.steam.dealWatchEnabled': {
          type: 'boolean',
          title: d['cfg.dealWatchEnabled.title'],
          description: d['cfg.dealWatchEnabled.desc'],
          'x-hot': true,
        },
        'worlds.steam.dealCheckHours': {
          type: 'integer',
          title: d['cfg.dealCheckHours.title'],
          description: d['cfg.dealCheckHours.desc'],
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
      title: d['cfg.privacy.title'],
      description: d['cfg.privacy.desc'],
      properties: {
        'worlds.steam.screenshotReachOut': warningProp({
          type: 'boolean',
          title: d['cfg.screenshotReachOut.title'],
          description: d['cfg.screenshotReachOut.desc'],
          'x-warning': true,
          'x-hot': true,
        }),
        'worlds.steam.friendsEnabled': warningProp({
          type: 'boolean',
          title: d['cfg.friendsEnabled.title'],
          description: d['cfg.friendsEnabled.desc'],
          'x-warning': true,
          'x-hot': true,
        }),
        'worlds.steam.cmEnabled': warningProp({
          type: 'boolean',
          title: d['cfg.cmEnabled.title'],
          description: d['cfg.cmEnabled.desc'],
          'x-warning': true,
          'x-hot': true,
        }),
        'worlds.steam.richPresenceEnabled': {
          type: 'boolean',
          title: d['cfg.richPresenceEnabled.title'],
          description: d['cfg.richPresenceEnabled.desc'],
          'x-hot': true,
        },
        'worlds.steam.purchaseReachOut': {
          type: 'boolean',
          title: d['cfg.purchaseReachOut.title'],
          description: d['cfg.purchaseReachOut.desc'],
          'x-hot': true,
        },
        'worlds.steam.communityNotify': warningProp({
          type: 'boolean',
          title: d['cfg.communityNotify.title'],
          description: d['cfg.communityNotify.desc'],
          'x-warning': true,
          'x-hot': true,
        }),
        'worlds.steam.squadFriends': {
          type: 'string',
          title: d['cfg.squadFriends.title'],
          description: d['cfg.squadFriends.desc'],
          'x-hot': true,
        },
        'worlds.steam.friendChatMode': warningProp({
          type: 'string',
          title: d['cfg.friendChatMode.title'],
          description: d['cfg.friendChatMode.desc'],
          enum: ['off', 'relay', 'auto'],
          'x-warning': true,
          'x-hot': true,
        }),
        'worlds.steam.friendChatTrigger': {
          type: 'string',
          title: d['cfg.friendChatTrigger.title'],
          description: d['cfg.friendChatTrigger.desc'],
          enum: ['debounce', 'preempt', 'flush', 'interrupt', 'piggyback'],
          'x-hot': true,
        },
        'worlds.steam.friendChatDebounceSeconds': {
          type: 'integer',
          title: d['cfg.friendChatDebounceSeconds.title'],
          description: d['cfg.friendChatDebounceSeconds.desc'],
          minimum: 0,
          maximum: 15,
          'x-suffix': 's',
          'x-hot': true,
        },
        'worlds.steam.friendChatAllowlist': {
          type: 'string',
          title: d['cfg.friendChatAllowlist.title'],
          description: d['cfg.friendChatAllowlist.desc'],
          'x-hot': true,
        },
      },
    },
  };

  return [basic, privacy];
}

/** 兼容旧导出名，返回基础配置组。 */
export function steamConfigGroup(language: Language = 'zh', i18n: SteamI18n = steamI18n): ConfigGroup {
  return steamConfigGroups(language, i18n)[0];
}
