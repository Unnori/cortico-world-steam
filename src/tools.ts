/**
 * Steam World 工具集（14 个工具，紧凑声明 + 精简事实回执）。
 *
 * 数据优先级：
 *  - 本地客户端记录（注册表 / localconfig / appmanifest / librarycache / 截图目录 / 会话落盘）
 *  - 纯 HTTPS Steam 网页接口 + access_token（扫码登录后私密资料、副状态、好友与备注、私聊收件/历史、愿望单全通）
 *  - 可选 Steam Web API key / ITAD API key
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BlobInput, ToolCallContext, ToolDef, ToolOutcome } from 'cortico/core/types.ts';
import {
  DEFAULT_FRIEND_CHAT_DEBOUNCE_SECONDS,
  resolveFriendChatTrigger,
  type SteamConfigSection,
} from './config.ts';
import { crossCheck, type CrossCheck, type Verdict } from './cross-check.ts';
import { httpStatus, setProxy } from './http.ts';
import { isIgnoredApp } from './ignore.ts';
import type { MillenniumBridgeStatus } from './millennium-bridge.ts';
import {
  CURRENT_TTL_MS,
  HISTORY_TTL_MS,
  PriceCache,
  fetchSteamPrice,
  formatAmount,
  formatMinor,
  itadLookup,
  itadPrices,
  searchSteamAppId,
  storeCooldownLeft,
  type SteamPriceResult,
} from './price.ts';
import { MAX_BLOB_BYTES, listScreenshots, readScreenshotBytes } from './screenshots.ts';
import { SessionStore, formatDuration } from './sessions.ts';
import {
  addToWishlist,
  fetchAchievementSchema,
  fetchFriendIds,
  fetchGlobalAchievementPercents,
  fetchOwnProfile,
  fetchOwnedGames,
  fetchPlayerAchievements,
  fetchPlayerSummaries,
  fetchRecentlyPlayed,
  fetchWishlist,
  probeApiKey,
  removeFromWishlist,
  resetSteamApiCooldown,
  steamApiCooldownLeft,
  type KeyProbe,
  type OwnedGame,
  type WebApiConfig,
} from './steam-api.ts';
import { formatFriendDisplayName, matchesFriendTarget, parseTargetList, type SteamCmClient } from './steam-cm.ts';
import {
  detectSteamId,
  detectSteamPath,
  parsePlaytimes,
  readAchievements,
  readGameAchievements,
  readInstalled,
  readLoginUsers,
  readRegistry,
  readScreenshots,
  toAccountId,
  toSteamId64,
  type AppRecord,
  type GameAchievements,
  type RunningState,
  type SteamConfig,
} from './steam-local.ts';
import { fmtDateTime, parsePoint } from './time.ts';
import { MAX_ITAD_BATCH, MAX_WISHLIST_CHECK, WISHLIST_MIN_DISCOUNT, WatchlistStore, formatDealLine } from './wishlist.ts';

export interface ToolDeps {
  cfg: () => SteamConfigSection;
  timezone: string;
  itadKey?: () => string;
  dataDir?: string;
  getAccessToken?: () => Promise<string>;
  cm?: () => SteamCmClient | null;
  bridgeStatus?: () => MillenniumBridgeStatus;
  sessions?: SessionStore;
  watchlist?: WatchlistStore;
  modelAcceptsImage?: (mime: string) => boolean;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function asInt(value: unknown, fallback: number, min: number, max: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(num)));
}

function asNum(value: unknown): number | undefined {
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) && num > 0 ? num : undefined;
}

function localConfig(cfg: SteamConfigSection): SteamConfig {
  return {
    steamPath: (cfg.steamPath ?? '').trim(),
    steamId: (cfg.steamId ?? '').trim(),
    apiKey: (cfg.apiKey ?? '').trim(),
    timeoutMs: Number(cfg.timeoutMs) > 0 ? Number(cfg.timeoutMs) : 12000,
  };
}

function webConfig(cfg: SteamConfigSection, steamId: string, accessToken = ''): WebApiConfig {
  return {
    apiKey: (cfg.apiKey ?? '').trim(),
    ...(accessToken ? { accessToken } : {}),
    steamId,
    timeoutMs: Number(cfg.timeoutMs) > 0 ? Number(cfg.timeoutMs) : 12000,
  };
}

interface Library {
  steamPath: string;
  accountId: string;
  steamId64: string;
  running: RunningState;
  apps: AppRecord[];
  byId: Map<string, AppRecord>;
  hasApiKey: boolean;
  hasToken: boolean;
  missingNames: number;
}

const OWNED_TTL_MS = 10 * 60_000;
let ownedCache: { at: number; steamId: string; authKey: string; games: OwnedGame[] } | null = null;

async function ownedGames(cfg: SteamConfigSection, steamId: string, accessToken = ''): Promise<OwnedGame[] | null> {
  const authKey = accessToken ? `tok:${accessToken.slice(-12)}` : `key:${(cfg.apiKey ?? '').trim()}`;
  if (
    ownedCache &&
    ownedCache.steamId === steamId &&
    ownedCache.authKey === authKey &&
    Date.now() - ownedCache.at < OWNED_TTL_MS
  ) {
    return ownedCache.games;
  }
  const games = await fetchOwnedGames(webConfig(cfg, steamId, accessToken));
  if (games) ownedCache = { at: Date.now(), steamId, authKey, games };
  return games;
}

const KEY_STATE_TTL_MS = 5 * 60_000;
let keyStateCache: { at: number; steamId64: string; apiKey: string; state: KeyProbe } | null = null;

async function apiKeyState(cfg: SteamConfigSection, steamId64: string): Promise<KeyProbe> {
  if (!steamId64) return 'unknown';
  const apiKey = (cfg.apiKey ?? '').trim();
  if (
    keyStateCache &&
    keyStateCache.steamId64 === steamId64 &&
    keyStateCache.apiKey === apiKey &&
    Date.now() - keyStateCache.at < KEY_STATE_TTL_MS
  ) {
    return keyStateCache.state;
  }
  const state = await probeApiKey(webConfig(cfg, steamId64));
  keyStateCache = { at: Date.now(), steamId64, apiKey, state };
  return state;
}

/** 测试用:清掉 Web API 内存缓存与网络熔断冷却。 */
export function resetApiCaches(): void {
  ownedCache = null;
  keyStateCache = null;
  resetSteamApiCooldown();
}

async function loadLibrary(
  cfg: SteamConfigSection,
  accessToken = '',
  opts: { skipOnline?: boolean } = {},
): Promise<Library> {
  const local = localConfig(cfg);
  const steamPath = detectSteamPath(local);
  if (!steamPath || !existsSync(steamPath)) {
    throw new Error(`未找到 Steam 目录（${local.steamPath || '自动探测失败'}），请在配置中填写 worlds.steam.steamPath。`);
  }
  const accountId = toAccountId(detectSteamId(local, steamPath));
  const steamId64 = toSteamId64(accountId);
  const running = readRegistry();

  const installed = readInstalled(steamPath);
  const playtimes = new Map<string, { playtime: number; lastPlayed: number }>();
  if (accountId) {
    const file = join(steamPath, 'userdata', accountId, 'config', 'localconfig.vdf');
    if (existsSync(file)) {
      try {
        for (const [id, value] of parsePlaytimes(readFileSync(file, 'utf8'))) playtimes.set(id, value);
      } catch {
        // 忽略损坏配置
      }
    }
  }
  const achievements = readAchievements(steamPath, accountId);

  const apps: AppRecord[] = [];
  const seen = new Set<string>();
  for (const [appid, info] of installed) {
    seen.add(appid);
    apps.push({
      appid,
      name: info.name,
      playtime: playtimes.get(appid)?.playtime ?? 0,
      lastPlayed: playtimes.get(appid)?.lastPlayed ?? 0,
      installed: true,
      ...(achievements.get(appid) ? { achievements: achievements.get(appid) } : {}),
    });
  }
  for (const [appid, value] of playtimes) {
    if (seen.has(appid)) continue;
    seen.add(appid);
    apps.push({
      appid,
      name: '',
      playtime: value.playtime,
      lastPlayed: value.lastPlayed,
      installed: false,
      ...(achievements.get(appid) ? { achievements: achievements.get(appid) } : {}),
    });
  }

  const hasApiKey = Boolean(local.apiKey);
  const hasToken = Boolean(accessToken);
  if (!opts.skipOnline && (hasApiKey || hasToken) && steamId64) {
    const owned = await ownedGames(cfg, steamId64, accessToken);
    if (owned) {
      const ownedById = new Map(owned.map((game) => [game.appid, game]));
      for (const app of apps) {
        const hit = ownedById.get(app.appid);
        if (!hit) continue;
        if (!app.name && hit.name) app.name = hit.name;
        if (!app.playtime && hit.playtimeForever) app.playtime = hit.playtimeForever;
        if (!app.lastPlayed && hit.lastPlayed) app.lastPlayed = hit.lastPlayed;
      }
      for (const game of owned) {
        if (seen.has(game.appid)) continue;
        seen.add(game.appid);
        apps.push({
          appid: game.appid,
          name: game.name,
          playtime: game.playtimeForever,
          lastPlayed: game.lastPlayed,
          installed: false,
          ...(achievements.get(game.appid) ? { achievements: achievements.get(game.appid) } : {}),
        });
      }
    }
  }

  const byId = new Map(apps.map((app) => [app.appid, app]));
  return {
    steamPath,
    accountId,
    steamId64,
    running,
    apps,
    byId,
    hasApiKey,
    hasToken,
    missingNames: apps.filter((app) => !app.name).length,
  };
}

function filterGames(apps: readonly AppRecord[], ignoredApps?: string): AppRecord[] {
  return apps.filter((app) => !isIgnoredApp(app.appid, app.name, ignoredApps));
}

function findApps(library: Library, query: string): AppRecord[] {
  const lower = query.trim().toLowerCase();
  if (!lower) return [];
  const byId = library.apps.filter((app) => app.appid === lower);
  if (byId.length) return byId;
  return library.apps.filter((app) => app.name && app.name.toLowerCase().includes(lower));
}

async function resolveApps(cfg: SteamConfigSection, library: Library, query: string): Promise<AppRecord[]> {
  const local = findApps(library, query);
  if (local.length > 0) return local;
  if (/^\d{2,8}$/.test(query)) {
    const app = library.byId.get(query);
    return app ? [app] : [];
  }
  const found = await searchSteamAppId(query, ((cfg.priceCountry ?? 'CN').trim() || 'CN').toLowerCase());
  if (found.kind !== 'ok') return [];
  const known = library.byId.get(found.appid);
  if (known) return [known];
  return [{ appid: found.appid, name: found.name, playtime: 0, lastPlayed: 0, installed: false }];
}

function gameAchievements(library: Library, appid: string): GameAchievements | null {
  const detail = readGameAchievements(library.steamPath, library.accountId, appid);
  if (detail) return detail;
  const basic = library.byId.get(appid)?.achievements;
  return basic ? { ...basic, items: [] } : null;
}

function appLabel(app: AppRecord | undefined, appid: string): string {
  if (!app) return `appid ${appid}`;
  return app.name ? `${app.name}(${appid})` : `appid ${appid}`;
}

function hours(minutes: number): string {
  if (minutes <= 0) return '0 分钟';
  if (minutes < 60) return `${minutes} 分钟`;
  return `${Math.round((minutes / 60) * 10) / 10} 小时`;
}

const VERDICT_TEXT: Record<Verdict, string> = {
  confirmed: 'confirmed(确认在玩)',
  likely: 'likely(进程在跑，未抓到主窗口)',
  stale: 'stale(注册表残留，未在玩)',
  outside: 'outside(非 Steam 启动的进程在跑)',
  idle: 'idle(未在玩)',
};

function verdictTag(check: CrossCheck): string {
  const icon = check.verdict === 'confirmed' ? '✅' : check.verdict === 'likely' ? '🟡' : check.verdict === 'outside' ? '🔵' : '⚪';
  return `${icon} ${VERDICT_TEXT[check.verdict]}`;
}

async function achievementGaps(
  cfg: SteamConfigSection,
  steamId: string,
  appid: string,
  accessToken: string,
  limit = 10,
): Promise<string[]> {
  const web = webConfig(cfg, steamId, accessToken);
  const [schema, mine, rarity] = await Promise.all([
    fetchAchievementSchema(web, appid),
    fetchPlayerAchievements(web, appid),
    fetchGlobalAchievementPercents(appid),
  ]);
  if (!schema || schema.length === 0 || !mine) {
    if (!accessToken && cfg.apiKey) {
      const state = await apiKeyState(cfg, steamId);
      if (state === 'denied') return ['  (API key 无效 401/403)'];
      if (state === 'no-player') return ['  (查不到该玩家，检查 SteamID 或资料公开性)'];
    }
    return ['  (未返回成就明细，可能无成就或资料私密)'];
  }

  const unlocked = new Set(mine.filter((item) => item.achieved).map((item) => item.apiName));
  const missing = schema
    .filter((item) => item.apiName && !unlocked.has(item.apiName) && !item.hidden)
    .map((item) => ({ ...item, percent: rarity?.get(item.apiName) }));
  if (missing.length === 0) return ['  🎉 全成就'];

  missing.sort((a, b) => (a.percent ?? 101) - (b.percent ?? 101));
  const lines = [`  还差 ${missing.length} 个（由稀有到常见）:`];
  for (const item of missing.slice(0, limit)) {
    const rare = item.percent !== undefined ? `(${item.percent.toFixed(1)}%)` : '';
    lines.push(`    · ${item.name}${rare}${item.description ? ` — ${item.description}` : ''}`);
  }
  if (missing.length > limit) lines.push(`    …余 ${missing.length - limit} 个`);
  return lines;
}

const priceCaches = new Map<string, PriceCache>();
function priceCacheFor(dataDir: string | undefined): PriceCache {
  const key = dataDir ?? '';
  let cache = priceCaches.get(key);
  if (!cache) {
    cache = PriceCache.inDir(key);
    priceCaches.set(key, cache);
  }
  return cache;
}

function minutesAgo(at: number): string {
  const minutes = Math.max(0, Math.round((Date.now() - at) / 60_000));
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  return `${Math.round(minutes / 60)} 小时前`;
}

export const STEAM_TOOL_DECLS: ReadonlyArray<Omit<ToolDef, 'handler'>> = [
  {
    name: 'steam_now',
    tags: ['read', 'snapshot'],
    description: '查伙伴当前在玩的 Steam 游戏、本局时长、局内副状态（Rich Presence）、累计时长、成就与 verdict。',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'steam_profile',
    tags: ['read'],
    description: '查伙伴本机 Steam 账号：昵称、SteamID64、在线状态与资料可见性。',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'steam_playtime',
    tags: ['read'],
    description: '查指定游戏时长，或按总时长排行（自动过滤工具软件）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string', description: '游戏名片段或 appid（多个逗号分隔）；留空给排行。' },
        top: { type: 'integer', minimum: 1, maximum: 50, default: 10, description: '排行条数。' },
        since: { type: 'string', description: '筛选该时间后玩过的：YYYY-MM-DD / HH:mm / 7d / 12h / 2w。' },
      },
    },
  },
  {
    name: 'steam_library',
    tags: ['read'],
    description: '列出伙伴 Steam 库（自动过滤工具软件）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        filter: {
          type: 'string',
          enum: ['installed', 'played', 'untouched', 'all'],
          default: 'installed',
          description: 'installed=已装，played=玩过，untouched=未碰过，all=全部。',
        },
        limit: { type: 'integer', minimum: 1, maximum: 200, default: 25 },
      },
    },
  },
  {
    name: 'steam_pick',
    tags: ['read'],
    description: '吃灰游戏盲盒：按条件随机抽库里的吃灰或未玩游戏（自动过滤工具软件）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        mode: {
          type: 'string',
          enum: ['dusty', 'untouched', 'installed', 'any'],
          default: 'dusty',
          description: 'dusty=吃灰(默认≤2h或久未玩)，untouched=0时长，installed=已装随机，any=全库随机。',
        },
        max_hours: { type: 'number', minimum: 0, maximum: 500, default: 2, description: 'dusty 模式的累计时长上限（小时）。' },
        dormant_days: { type: 'integer', minimum: 0, maximum: 3650, description: '可选：至少多少天未玩过。' },
        installed_only: { type: 'boolean', default: false, description: '仅抽已安装游戏。' },
        count: { type: 'integer', minimum: 1, maximum: 5, default: 1, description: '抽取数量。' },
      },
    },
  },
  {
    name: 'steam_achievements',
    tags: ['read'],
    description: '查成就总览或单款进度；show_missing=true 按全服稀有度列未解锁项。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string', description: '游戏名或 appid；留空给总览。' },
        show_missing: { type: 'boolean', default: false, description: '列出未解锁成就与全服完成率（不含隐藏成就）。' },
      },
    },
  },
  {
    name: 'steam_recent',
    tags: ['read'],
    description: '查近两周（固定 14 天）游玩记录及本地记录的最近单次游玩会话。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 10 },
      },
    },
  },
  {
    name: 'steam_price',
    tags: ['read'],
    description: '查指定游戏在当前区的 Steam 现价、折扣与 ITAD 史低（未拥有也可查）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: {
        query: { type: 'string', description: '游戏名或 appid。' },
        refresh: { type: 'boolean', default: false, description: '忽略缓存现拉。' },
      },
    },
  },
  {
    name: 'steam_wishlist',
    tags: ['read', 'act'],
    description: '查看/增删 Steam 愿望单、增删降价盯梢与立刻检查打折/史低。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'watch', 'unwatch', 'add_wishlist', 'remove_wishlist', 'check_deals'],
          default: 'list',
          description: '操作类型。',
        },
        query: { type: 'string', description: '游戏名或 appid（watch/unwatch/add_wishlist/remove_wishlist 必填）。' },
        target_price: { type: 'number', minimum: 0.01, description: 'watch 可选：目标提醒价（本区货币）。' },
      },
    },
  },
  {
    name: 'steam_screenshots',
    tags: ['read'],
    description: '查本地 Steam 截图库；view=true 时附带最新原图（需开启截图隐私开关）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string', description: '可选：按游戏名或 appid 筛选。' },
        limit: { type: 'integer', minimum: 1, maximum: 20, default: 5, description: '列表条数。' },
        view: { type: 'boolean', default: false, description: 'true 时附带最新匹配原图（需开启截图隐私开关）。' },
      },
    },
  },
  {
    name: 'steam_friends',
    tags: ['read'],
    description:
      '查好友在线、在玩游戏与备注「真名(昵称)」；开黑搭子自动置顶并标 [开黑搭子]（问搭子动态直接调此工具；需开启好友隐私开关）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        only_online: { type: 'boolean', default: true, description: '仅列在线/游戏中好友（开黑搭子无论是否在线都置顶）。' },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
      },
    },
  },
  {
    name: 'steam_chat_send',
    tags: ['speak'],
    barrierAfter: true,
    description:
      '向已知 Steam 好友拟稿或直发私聊（本机 Millennium 桥接在线时直发，否则返回草稿；需开启好友私聊，relay 模式须跨轮 confirm_token）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['friend', 'message'],
      properties: {
        friend: { type: 'string', description: '好友真名、备注昵称或 SteamID64（须为当前好友）。' },
        message: { type: 'string', description: '发送内容。' },
        confirm_token: {
          type: 'string',
          description: 'relay 模式专用：传入首轮草稿口令（须在伙伴确认后的后续轮次使用）。',
        },
      },
    },
  },
  {
    name: 'steam_chat_history',
    tags: ['read'],
    description: '读已知 Steam 好友近期私聊记录（需登录并开启好友私聊，受白名单约束）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['friend'],
      properties: {
        friend: { type: 'string', description: '好友真名、备注昵称或 SteamID64。' },
        limit: { type: 'integer', minimum: 1, maximum: 30, default: 10 },
      },
    },
  },
  {
    name: 'steam_status',
    tags: ['read'],
    description: '查 Steam 接入状态：路径、账号、网页接口登录、代理、密钥、隐私开关与数据量。',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
  },
];

interface PendingChatDraft {
  token: string;
  steamId64: string;
  friendName: string;
  message: string;
  createdAt: number;
  createdRound?: number;
}

const DRAFT_TTL_MS = 10 * 60_000;
const MAX_PENDING_DRAFTS = 20;

export function steamTools(deps: ToolDeps): ToolDef[] {
  const getToken = async (): Promise<string> => (deps.getAccessToken ? await deps.getAccessToken() : '');
  const getWatchlist = (): WatchlistStore => deps.watchlist ?? WatchlistStore.inDir(deps.dataDir ?? '');
  const getSessions = (): SessionStore => deps.sessions ?? SessionStore.inDir(deps.dataDir ?? '');
  const pendingDrafts = new Map<string, PendingChatDraft>();

  const pruneDrafts = (now = Date.now()): void => {
    for (const [key, item] of pendingDrafts) {
      if (now - item.createdAt > DRAFT_TTL_MS) pendingDrafts.delete(key);
    }
    while (pendingDrafts.size > MAX_PENDING_DRAFTS) {
      const oldest = pendingDrafts.keys().next().value;
      if (!oldest) break;
      pendingDrafts.delete(oldest);
    }
  };

  const handlers: Record<string, ToolDef['handler']> = {
    steam_profile: async () => {
      try {
        const cfg = deps.cfg();
        const local = localConfig(cfg);
        const cm = deps.cm?.() ?? null;
        const token = await getToken();
        const steamPath = detectSteamPath(local);
        const accountId = steamPath && existsSync(steamPath) ? toAccountId(detectSteamId(local, steamPath)) : '';
        const derived = toSteamId64(accountId);
        const users = steamPath && existsSync(steamPath) ? readLoginUsers(steamPath) : [];
        const localUser =
          users.find((item) => item.steamId64 === derived) ?? [...users].sort((a, b) => b.lastLogin - a.lastLogin)[0];
        const cmId = cm?.status(false).steamId64 ?? '';
        const steamId64 = derived || cmId || localUser?.steamId64 || '';

        const localLines = (): string[] => {
          const lines: string[] = [];
          const name = cm?.status(false).personaName || localUser?.personaName;
          if (name) lines.push(`昵称: ${name}`);
          if (steamId64) lines.push(`SteamID64: ${steamId64}`);
          if (localUser?.lastLogin) lines.push(`本机最近登录: ${fmtDateTime(localUser.lastLogin, deps.timezone)}`);
          return lines;
        };

        if ((!local.apiKey && !token) || !steamId64) {
          const lines = localLines();
          return lines.length > 0 ? lines.join('\n') : '未读到 Steam 账号信息。';
        }

        const profile = await fetchOwnProfile(webConfig(cfg, steamId64, token));
        if (!profile) {
          let reason = '当前无法连接 Steam 在线档案接口（国内网络可在「代理与只读密钥」页签配置 HTTP/SOCKS5 代理）';
          if (!token && local.apiKey && steamApiCooldownLeft() === 0) {
            const state = await apiKeyState(cfg, steamId64);
            if (state === 'denied') reason = 'Steam API key 无效（401/403）';
            else if (state === 'no-player') reason = `在线接口查不到 ${steamId64}（检查账号 ID 或资料可见性）`;
          }
          // 联网失败时优雅降级返回本机已读到的昵称与账号信息，绝不丢弃本地事实
          const fallback = localLines();
          if (fallback.length > 0) {
            fallback.push(`(以上为本机 Steam 记录；${reason}，在线状态与注册日期暂缺)`);
            return fallback.join('\n');
          }
          return `${reason}，且本机未读到 Steam 登录记录。`;
        }

        const lines = [
          `昵称: ${profile.name || localUser?.personaName || '未知'}`,
          `SteamID64: ${profile.steamId}`,
          `状态: ${profile.gameName ? `游戏中·${profile.gameName}` : profile.state}`,
          `可见性: ${profile.visibility}`,
        ];
        if (profile.createdAt) lines.push(`注册: ${fmtDateTime(profile.createdAt, deps.timezone).slice(0, 10)}`);
        if (profile.countryCode) lines.push(`地区: ${profile.countryCode}`);
        if (profile.profileUrl) lines.push(`主页: ${profile.profileUrl}`);
        return lines.join('\n');
      } catch (error) {
        return `[tool failed] ${error instanceof Error ? error.message : String(error)}`;
      }
    },

    steam_now: async () => {
      try {
        const cfg = deps.cfg();
        // 当前在玩游戏以本机 appmanifest/注册表/进程 为准，不阻塞等待 GetOwnedGames
        const library = await loadLibrary(cfg, '', { skipOnline: true });
        const check = crossCheck({
          steamPath: library.steamPath,
          registryAppId: library.running.appid === '0' ? '' : library.running.appid,
          ignoredApps: cfg.ignoredApps,
        });

        if (check.verdict === 'idle') return '⚪ idle: 未在玩 Steam 游戏';

        if (check.verdict === 'stale') {
          const app = library.byId.get(check.registryAppId);
          const last = app?.lastPlayed ? `，上次玩 ${fmtDateTime(app.lastPlayed, deps.timezone)}` : '';
          return `${verdictTag(check)} · ${appLabel(app, check.registryAppId)}${last}`;
        }

        if (check.verdict === 'outside') {
          const appid = check.processes[0].appid;
          const app = library.byId.get(appid);
          return `${verdictTag(check)} · ${appLabel(app, appid)} (${check.processes[0].exe})`;
        }

        const appid = check.registryAppId || check.processes[0]?.appid || '';
        const app = library.byId.get(appid);
        const parts: string[] = [`${verdictTag(check)}: ${appLabel(app, appid)}`];

        const active = getSessions().active();
        if (active && active.appid === appid) {
          parts.push(`本局已玩 ${formatDuration(Date.now() - active.startedAt)}`);
        }
        const rp = deps.cm?.()?.getSelfRichPresence();
        if (rp && rp.appid === appid && rp.text) {
          parts.push(`副状态: ${rp.text}`);
        }
        if (app && app.playtime > 0) parts.push(`累计 ${hours(app.playtime)}`);
        const nowAch = gameAchievements(library, appid);
        if (nowAch) parts.push(`成就 ${nowAch.unlocked}/${nowAch.total}(${Math.round(nowAch.percentage)}%)`);
        return parts.join('\n');
      } catch (error) {
        return `[tool failed] ${error instanceof Error ? error.message : String(error)}`;
      }
    },

    steam_playtime: async (args) => {
      try {
        const cfg = deps.cfg();
        const library = await loadLibrary(cfg, await getToken());
        const query = asString(args.query);
        const top = asInt(args.top, 10, 1, 50);
        const sinceRaw = asString(args.since);
        const sinceParsed = sinceRaw ? parsePoint(sinceRaw, Date.now(), deps.timezone) : null;
        if (sinceRaw && sinceParsed === null) {
          return `无法识别时间「${sinceRaw}」，支持 YYYY-MM-DD / HH:mm / 7d / 12h / 2w。`;
        }
        const since = sinceParsed ?? 0;

        if (query) {
          const queries = query.split(/[,，、]/).map((part) => part.trim()).filter(Boolean);
          const lines: string[] = [];
          for (const part of queries) {
            const hits = await resolveApps(cfg, library, part);
            if (hits.length === 0) {
              lines.push(`- ${part}: 库里无匹配`);
              continue;
            }
            for (const app of hits.slice(0, 5)) {
              if (!library.byId.has(app.appid)) {
                lines.push(`- ${appLabel(app, app.appid)}: 未拥有/无记录`);
                continue;
              }
              const bits = [appLabel(app, app.appid), `累计 ${hours(app.playtime)}`];
              if (app.lastPlayed) bits.push(`最后 ${fmtDateTime(app.lastPlayed, deps.timezone).slice(0, 10)}`);
              if (!app.installed) bits.push('未装');
              const ach = gameAchievements(library, app.appid);
              if (ach) bits.push(`成就 ${ach.unlocked}/${ach.total}`);
              lines.push(`- ${bits.join(' · ')}`);
            }
          }
          return lines.join('\n');
        }

        let pool = filterGames(library.apps, cfg.ignoredApps);
        const ignoredCount = library.apps.length - pool.length;
        if (since > 0) pool = pool.filter((app) => app.lastPlayed >= since);
        const playedPool = pool.filter((app) => app.playtime > 0);
        const sorted = [...playedPool].sort((a, b) => b.playtime - a.playtime).slice(0, top);
        if (sorted.length === 0) return '无游玩记录。';
        const total = playedPool.reduce((sum, app) => sum + app.playtime, 0);
        const label = sinceRaw ? `筛出 ${playedPool.length} 款合计` : '全部累计';
        const lines = [`游玩排行 Top ${sorted.length}（${label} ${hours(total)}）:`];
        sorted.forEach((app, index) => {
          const last = app.lastPlayed ? ` · ${fmtDateTime(app.lastPlayed, deps.timezone).slice(0, 10)}` : '';
          lines.push(`${index + 1}. ${appLabel(app, app.appid)} — ${hours(app.playtime)}${last}`);
        });
        if (ignoredCount > 0) lines.push(`(已按忽略名单排除 ${ignoredCount} 项工具软件)`);
        if (library.missingNames > 0) lines.push(`(另有 ${library.missingNames} 款无名，登录或配 API key 可补)`);
        return lines.join('\n');
      } catch (error) {
        return `[tool failed] ${error instanceof Error ? error.message : String(error)}`;
      }
    },

    steam_library: async (args) => {
      try {
        const cfg = deps.cfg();
        const library = await loadLibrary(cfg, await getToken());
        const filter = asString(args.filter) ?? 'installed';
        const limit = asInt(args.limit, 25, 1, 200);

        const matchFilter = (list: readonly AppRecord[]): AppRecord[] => {
          if (filter === 'installed') return list.filter((app) => app.installed);
          if (filter === 'played') return list.filter((app) => app.playtime > 0);
          if (filter === 'untouched') return list.filter((app) => app.playtime === 0);
          return [...list];
        };

        const rawPool = matchFilter(library.apps);
        const pool = filterGames(rawPool, cfg.ignoredApps);
        const ignoredCount = rawPool.length - pool.length;

        const sorted = [...pool].sort((a, b) => (b.playtime || 0) - (a.playtime || 0));
        if (sorted.length === 0) {
          return ignoredCount > 0 ? `(${filter} 无游戏；已按忽略名单排除 ${ignoredCount} 项工具软件)` : `(${filter} 无游戏)`;
        }

        const labels: Record<string, string> = { installed: '已装', played: '玩过', untouched: '未碰过', all: '全部' };
        const lines = [`${labels[filter] ?? filter} ${sorted.length} 款:`];
        for (const app of sorted.slice(0, limit)) {
          lines.push(`- ${appLabel(app, app.appid)} · ${app.playtime > 0 ? hours(app.playtime) : '0h'}`);
        }
        if (sorted.length > limit) lines.push(`…余 ${sorted.length - limit} 款`);
        if (ignoredCount > 0) lines.push(`(已按忽略名单排除 ${ignoredCount} 项工具软件)`);
        return lines.join('\n');
      } catch (error) {
        return `[tool failed] ${error instanceof Error ? error.message : String(error)}`;
      }
    },

    steam_pick: async (args) => {
      try {
        const cfg = deps.cfg();
        const library = await loadLibrary(cfg, await getToken());
        const mode = asString(args.mode) ?? 'dusty';
        const maxHours = asNum(args.max_hours) ?? 2;
        const dormantDays = asInt(args.dormant_days, 0, 0, 3650);
        const installedOnly = args.installed_only === true || mode === 'installed';
        const count = asInt(args.count, 1, 1, 5);
        const now = Date.now();
        const dormantCutoff = dormantDays > 0 ? now - dormantDays * 86_400_000 : 0;

        const namedApps = library.apps.filter((app) => Boolean(app.name));
        let pool = filterGames(namedApps, cfg.ignoredApps);
        const ignoredCount = namedApps.length - pool.length;
        if (installedOnly) pool = pool.filter((app) => app.installed);

        if (mode === 'untouched') {
          pool = pool.filter((app) => app.playtime === 0);
        } else if (mode === 'dusty') {
          const maxMin = maxHours * 60;
          const ninetyDaysAgo = now - 90 * 86_400_000;
          pool = pool.filter(
            (app) => app.playtime <= maxMin || (app.lastPlayed > 0 && app.lastPlayed < ninetyDaysAgo),
          );
        }
        if (dormantCutoff > 0) {
          pool = pool.filter((app) => app.lastPlayed === 0 || app.lastPlayed <= dormantCutoff);
        }

        if (pool.length === 0) return '当前条件下没有可抽的游戏，试试放宽条件或登录后补全未安装库。';

        // Fisher-Yates 部分洗牌抽取
        const copy = [...pool];
        const picked: AppRecord[] = [];
        const pickCount = Math.min(count, copy.length);
        for (let i = 0; i < pickCount; i += 1) {
          const j = i + Math.floor(Math.random() * (copy.length - i));
          [copy[i], copy[j]] = [copy[j], copy[i]];
          picked.push(copy[i]);
        }

        const lines = [`盲盒候选（${pool.length} 选 ${picked.length}）:`];
        for (const app of picked) {
          const timeText = app.playtime > 0 ? `累计 ${hours(app.playtime)}` : '从未玩过';
          const lastText = app.lastPlayed ? ` · 上次 ${fmtDateTime(app.lastPlayed, deps.timezone).slice(0, 10)}` : '';
          const instText = app.installed ? '已装' : '未装';
          lines.push(`- ${app.name} · ${timeText}${lastText} · ${instText}`);
        }
        if (ignoredCount > 0) lines.push(`(已按忽略名单排除 ${ignoredCount} 项工具软件)`);
        return lines.join('\n');
      } catch (error) {
        return `[tool failed] ${error instanceof Error ? error.message : String(error)}`;
      }
    },

    steam_achievements: async (args) => {
      try {
        const cfg = deps.cfg();
        const token = await getToken();
        const library = await loadLibrary(cfg, token);
        const query = asString(args.query);

        if (query) {
          const hits = await resolveApps(cfg, library, query);
          if (hits.length === 0) return `库里无匹配「${query}」。`;
          const wantsMissing = args.show_missing === true;
          const lines: string[] = [];
          for (const app of hits.slice(0, 3)) {
            const label = appLabel(app, app.appid);
            const detail = gameAchievements(library, app.appid);
            if (!detail) {
              lines.push(`${label}: 无本地成就记录`);
              if (wantsMissing && (library.hasApiKey || library.hasToken) && library.steamId64) {
                lines.push(...(await achievementGaps(cfg, library.steamId64, app.appid, token)));
              }
              continue;
            }
            lines.push(`${label}: ${detail.unlocked}/${detail.total}(${Math.round(detail.percentage)}%)${detail.allUnlocked ? ' 🎉' : ''}`);
            if (!wantsMissing) continue;
            if (detail.allUnlocked) continue;

            const missing = detail.items.filter((item) => !item.achieved && !item.hidden);
            if (missing.length === 0) {
              if ((library.hasApiKey || library.hasToken) && library.steamId64) {
                lines.push(...(await achievementGaps(cfg, library.steamId64, app.appid, token)));
              } else {
                lines.push('  (缺明细，需登录 Steam 或配 API key)');
              }
              continue;
            }
            const needsGlobal = missing.some((item) => item.rarity <= 0);
            const rarity = needsGlobal ? await fetchGlobalAchievementPercents(app.appid) : null;
            const pctOf = (item: (typeof missing)[number]): number | undefined => {
              const remote = rarity?.get(item.id);
              return remote !== undefined ? remote : item.rarity > 0 ? item.rarity : undefined;
            };
            const sorted = [...missing].sort((a, b) => (pctOf(a) ?? 101) - (pctOf(b) ?? 101));
            lines.push(`  还差 ${missing.length} 个（由稀有到常见）:`);
            for (const item of sorted.slice(0, 10)) {
              const p = pctOf(item);
              const rare = p !== undefined ? `(全服 ${p.toFixed(1)}%)` : '';
              lines.push(`    · ${item.name}${rare}${item.description ? ` — ${item.description}` : ''}`);
            }
            if (sorted.length > 10) lines.push(`    …余 ${sorted.length - 10} 个`);
          }
          return lines.join('\n');
        }

        const withAch = library.apps.filter((app) => app.achievements);
        if (withAch.length === 0) return '暂无本地成就缓存。';
        const totalUnlocked = withAch.reduce((sum, app) => sum + (app.achievements?.unlocked ?? 0), 0);
        const totalAll = withAch.reduce((sum, app) => sum + (app.achievements?.total ?? 0), 0);
        const perfect = withAch.filter((app) => app.achievements?.allUnlocked);
        const lines = [
          `成就总览: ${withAch.length} 款 · ${totalUnlocked}/${totalAll}(${totalAll ? Math.round((totalUnlocked / totalAll) * 100) : 0}%) · 全成就 ${perfect.length} 款`,
        ];
        if (perfect.length > 0) {
          lines.push(`全成就: ${perfect.slice(0, 6).map((a) => a.name || a.appid).join('、')}`);
        }
        const ranked = [...withAch].sort((a, b) => (b.achievements?.percentage ?? 0) - (a.achievements?.percentage ?? 0)).slice(0, 6);
        for (const app of ranked) {
          const ach = app.achievements!;
          lines.push(`- ${appLabel(app, app.appid)}: ${ach.unlocked}/${ach.total}(${Math.round(ach.percentage)}%)`);
        }
        return lines.join('\n');
      } catch (error) {
        return `[tool failed] ${error instanceof Error ? error.message : String(error)}`;
      }
    },

    steam_recent: async (args) => {
      try {
        const cfg = deps.cfg();
        const limit = asInt(args.limit, 10, 1, 50);
        const token = await getToken();
        const local = localConfig(cfg);
        const lines: string[] = [];

        // 1. 本地记录的最近单次游玩会话
        const sessions = getSessions().recent(Math.min(limit, 8));
        if (sessions.length > 0) {
          lines.push(`近期单次会话（${sessions.length} 场）:`);
          for (const s of sessions) {
            const ach = s.achievements.length > 0 ? ` · 解锁 ${s.achievements.length} 成就` : '';
            lines.push(
              `- ${s.name || `appid ${s.appid}`} · ${fmtDateTime(s.startedAt, deps.timezone)} · 时长 ${formatDuration(s.durationMs)}${ach}`,
            );
          }
        }

        // 2. Steam 固定 14 天游玩汇总
        if (local.apiKey || token) {
          const steamPath = detectSteamPath(local);
          const steamId64 = toSteamId64(detectSteamId(local, steamPath)) || deps.cm?.()?.status(false).steamId64 || '';
          const recent = steamId64 ? await fetchRecentlyPlayed(webConfig(cfg, steamId64, token)) : null;
          if (recent) {
            const filtered = recent.filter((g) => !isIgnoredApp(g.appid, g.name, cfg.ignoredApps));
            if (filtered.length > 0) {
              const total = filtered.reduce((sum, g) => sum + g.playtimeTwoWeeks, 0);
              lines.push(`近两周 ${filtered.length} 款（合计 ${hours(total)}）:`);
              for (const g of [...filtered].sort((a, b) => b.playtimeTwoWeeks - a.playtimeTwoWeeks).slice(0, limit)) {
                lines.push(`- ${g.name || `appid ${g.appid}`} · 两周 ${hours(g.playtimeTwoWeeks)} · 共 ${hours(g.playtimeForever)}`);
              }
            } else if (lines.length === 0) {
              return '近两周无游玩记录。';
            }
            return lines.join('\n');
          }
        }

        const library = await loadLibrary(cfg, token);
        const since = Date.now() - 14 * 24 * 3_600_000;
        const pool = filterGames(library.apps, cfg.ignoredApps)
          .filter((app) => app.lastPlayed >= since)
          .sort((a, b) => b.lastPlayed - a.lastPlayed)
          .slice(0, limit);
        if (pool.length > 0) {
          lines.push(`近 14 天有记录 ${pool.length} 款（本地仅有最后游玩日期）:`);
          for (const app of pool) {
            lines.push(`- ${appLabel(app, app.appid)} · ${fmtDateTime(app.lastPlayed, deps.timezone).slice(0, 10)} · 共 ${hours(app.playtime)}`);
          }
        }
        return lines.length > 0 ? lines.join('\n') : '近两周无游玩记录。';
      } catch (error) {
        return `[tool failed] ${error instanceof Error ? error.message : String(error)}`;
      }
    },

    steam_price: async (args) => {
      try {
        const cfg = deps.cfg();
        const query = asString(args.query);
        if (!query) return '请提供游戏名或 appid。';
        const refresh = args.refresh === true;
        const country = ((cfg.priceCountry ?? 'CN').trim() || 'CN').toUpperCase();
        const cc = country.toLowerCase();

        let appid = /^\d{2,8}$/.test(query) ? query : '';
        let name = '';
        try {
          const library = await loadLibrary(cfg);
          if (appid) name = library.byId.get(appid)?.name ?? '';
          else {
            const hit = findApps(library, query)[0];
            if (hit) {
              appid = hit.appid;
              name = hit.name;
            }
          }
        } catch {
          // 忽略本地失败
        }
        if (!appid) {
          const found = await searchSteamAppId(query, cc);
          if (found.kind === 'failed') {
            const wait = Math.ceil(storeCooldownLeft() / 1000);
            return `Steam 商店暂不可用${wait > 0 ? `（冷却 ${wait}s）` : ''}，查不到「${query}」。`;
          }
          if (found.kind === 'none') return `Steam ${country} 商店未搜到「${query}」。`;
          appid = found.appid;
          name = found.name;
        }

        const cache = priceCacheFor(deps.dataDir);
        const cacheKey = `${appid}@${country}`;
        const cached = cache.get(cacheKey);
        const now = Date.now();

        let current: SteamPriceResult | undefined = cached.current;
        let currentFresh = false;
        if (!current || refresh || !cached.currentAt || now - cached.currentAt > CURRENT_TTL_MS) {
          const fetched = await fetchSteamPrice(appid, cc);
          if (fetched.kind !== 'failed') {
            current = fetched;
            currentFresh = true;
            cache.set(cacheKey, { name: name || cached.name, current, currentAt: now });
          }
        }

        const itadKey = (deps.itadKey?.() ?? '').trim();
        let history = cached.history;
        let historyFresh = false;
        if (itadKey && (!history || refresh || !cached.historyAt || now - cached.historyAt > HISTORY_TTL_MS)) {
          const looked = await itadLookup(appid, itadKey);
          if (!name && looked?.title) name = looked.title;
          const fetched = looked ? await itadPrices(looked.id, country, itadKey) : null;
          if (fetched) {
            history = fetched;
            historyFresh = true;
            cache.set(cacheKey, { name: name || cached.name, history, historyAt: now });
          }
        }

        const displayName = name || cached.name || `appid ${appid}`;
        const lines = [`《${displayName}》(${appid})`];
        const freeByItad = Boolean(history?.steamNow && history.steamNow.amount <= 0.004);
        const isFree = current?.kind === 'free' || ((!current || current.kind === 'failed') && freeByItad);

        if (!current || current.kind === 'failed') {
          lines.push(
            freeByItad
              ? 'Steam: 免费游戏'
              : history?.steamNow
                ? `Steam(ITAD兜底): ${formatAmount(history.steamNow.amount, history.steamNow.currency)}${history.steamNow.cut > 0 ? `(-${history.steamNow.cut}%)` : ''}`
                : 'Steam: 现价暂拉不到',
          );
        } else if (current.kind === 'free') {
          lines.push('Steam: 免费游戏');
        } else if (current.kind === 'unavailable') {
          lines.push(`Steam: ${country} 区不可售/未上架`);
        } else {
          const p = current.price;
          lines.push(
            p.discountPercent > 0
              ? `Steam ${country}: ${formatMinor(p.final, p.currency)} (-${p.discountPercent}%，原价 ${formatMinor(p.initial, p.currency)})`
              : `Steam ${country}: ${formatMinor(p.final, p.currency)} (无折扣)`,
          );
        }

        if (isFree) {
          lines.push('史低: 免费游戏无参考意义');
        } else if (!itadKey) {
          lines.push('史低: 未配 ITAD key');
        } else if (!history) {
          lines.push('史低: ITAD 无记录');
        } else {
          const bits = [`史低(${country}): ${formatAmount(history.all, history.currency)}`];
          if (history.y1 !== null) bits.push(`近1年 ${formatAmount(history.y1, history.currency)}`);
          if (history.m3 !== null) bits.push(`近3月 ${formatAmount(history.m3, history.currency)}`);
          lines.push(bits.join(' · '));

          if (current?.kind === 'priced' && current.price.currency === history.currency) {
            const diff = current.price.final / 100 - history.all;
            if (diff <= 0.01) lines.push('对比: 平/新史低');
            else if (history.all > 0) {
              lines.push(`对比: 高于史低 ${formatAmount(diff, history.currency)}(+${Math.round((diff / history.all) * 100)}%)`);
            }
          }

          const best = history.bestNow;
          const steamNow = current?.kind === 'priced' ? current.price.final / 100 : history.steamNow?.amount ?? null;
          if (best && (steamNow === null || best.amount < steamNow - 0.005)) {
            lines.push(`别处更低: ${formatAmount(best.amount, best.currency)} (${best.shop}${best.cut > 0 ? ` -${best.cut}%` : ''})`);
          }
        }

        const notes: string[] = [];
        if (current && !currentFresh && cached.currentAt) notes.push(`现价 ${minutesAgo(cached.currentAt)}`);
        if (history && !historyFresh && cached.historyAt) notes.push(`史低 ${minutesAgo(cached.historyAt)}`);
        if (notes.length > 0) lines.push(`缓存: ${notes.join('、')}${refresh ? '(刷新失败)' : ''}`);
        lines.push('来源: Steam / IsThereAnyDeal');
        return lines.join('\n');
      } catch (error) {
        return `[tool failed] ${error instanceof Error ? error.message : String(error)}`;
      }
    },

    steam_wishlist: async (args, ctx?: ToolCallContext) => {
      try {
        const cfg = deps.cfg();
        const action = asString(args.action) ?? 'list';
        const query = asString(args.query) ?? '';
        const country = ((cfg.priceCountry ?? 'CN').trim() || 'CN').toUpperCase();
        const cc = country.toLowerCase();
        const token = await getToken();
        const wl = getWatchlist();
        const local = localConfig(cfg);
        const steamPath = detectSteamPath(local);
        const steamId64 =
          deps.cm?.()?.status(false).steamId64 ||
          (steamPath && existsSync(steamPath) ? toSteamId64(detectSteamId(local, steamPath)) : '') ||
          toSteamId64(local.steamId);

        const resolveOne = async (q: string): Promise<{ appid: string; name: string } | null> => {
          if (/^\d{2,8}$/.test(q)) {
            const watched = wl.listWatched().find((w) => w.appid === q);
            if (watched) return { appid: q, name: watched.name };
            try {
              const lib = await loadLibrary(cfg);
              const hit = lib.byId.get(q);
              if (hit) return { appid: q, name: hit.name || `appid ${q}` };
            } catch {
              // ignore
            }
            return { appid: q, name: `appid ${q}` };
          }
          const matchedWatch = wl.listWatched().find((w) => w.name.toLowerCase().includes(q.toLowerCase()));
          if (matchedWatch) return { appid: matchedWatch.appid, name: matchedWatch.name };
          const found = await searchSteamAppId(q, cc);
          if (found.kind === 'ok') return { appid: found.appid, name: found.name };
          return null;
        };

        if (action === 'watch') {
          if (!query) return '请提供要盯梢的游戏名或 appid。';
          const hit = await resolveOne(query);
          if (!hit) return `没搜到「${query}」。`;
          const target = asNum(args.target_price);
          const entry = wl.addWatch(hit.appid, hit.name, target);
          return `已加入盯梢: ${entry.name}(${entry.appid})${entry.targetPrice ? `，目标价 ≤ ${entry.targetPrice}` : ''}`;
        }

        if (action === 'unwatch') {
          if (!query) return '请提供要取消盯梢的游戏名或 appid。';
          const hit = await resolveOne(query);
          if (!hit || !wl.removeWatch(hit.appid)) return `盯梢清单里没有「${query}」。`;
          return `已取消盯梢: ${hit.name}(${hit.appid})`;
        }

        if (action === 'add_wishlist') {
          if (ctx?.signal?.aborted) return { text: '操作已取消，未修改愿望单。', failed: true };
          if (!token) return '需要扫码登录 Steam 才能操作愿望单。';
          if (!query) return '请提供游戏名或 appid。';
          const hit = await resolveOne(query);
          if (!hit) return `没搜到「${query}」。`;
          if (ctx?.signal?.aborted) return { text: '操作已取消，未修改愿望单。', failed: true };
          const ok = await addToWishlist(hit.appid, token, local.timeoutMs);
          return ok ? `已加入 Steam 愿望单: ${hit.name}(${hit.appid})` : `加入愿望单失败: ${hit.name}`;
        }

        if (action === 'remove_wishlist') {
          if (ctx?.signal?.aborted) return { text: '操作已取消，未修改愿望单。', failed: true };
          if (!token) return '需要扫码登录 Steam 才能操作愿望单。';
          if (!query) return '请提供游戏名或 appid。';
          const hit = await resolveOne(query);
          if (!hit) return `没搜到「${query}」。`;
          if (ctx?.signal?.aborted) return { text: '操作已取消，未修改愿望单。', failed: true };
          const ok = await removeFromWishlist(hit.appid, token, local.timeoutMs);
          return ok ? `已移出 Steam 愿望单: ${hit.name}(${hit.appid})` : `移出愿望单失败: ${hit.name}`;
        }

        if (action === 'check_deals') {
          const res = await wl.checkDeals({
            steamId64,
            accessToken: token,
            country,
            itadKey: (deps.itadKey?.() ?? '').trim(),
            timeoutMs: local.timeoutMs,
            onlyFresh: false,
          });
          const limits: string[] = [
            `规则: 愿望单默认折扣 ≥${WISHLIST_MIN_DISCOUNT}% 或平史低才报，手动盯梢有折即报`,
          ];
          if (res.wishlistTotal > res.wishlistCount) {
            limits.push(`愿望单共 ${res.wishlistTotal} 款，仅巡检优先级前 ${res.wishlistCount} 款（上限 ${MAX_WISHLIST_CHECK}）`);
          }
          if (res.itadTotal > res.itadChecked) {
            limits.push(`ITAD 史低批量限查前 ${res.itadChecked}/${res.itadTotal} 款（上限 ${MAX_ITAD_BATCH}）`);
          }
          if (res.alerts.length === 0) {
            return `已巡检（愿望单 ${res.wishlistCount} 款 / 手动盯梢 ${res.watchedCount} 款），暂无命中项。\n(${limits.join('；')})`;
          }
          return [
            `降价/史低命中 ${res.alerts.length} 款（愿望单 ${res.wishlistCount} / 手动 ${res.watchedCount}）:`,
            ...res.alerts.slice(0, 15).map(formatDealLine),
            `(${limits.join('；')})`,
          ].join('\n');
        }

        // list
        const watched = wl.listWatched();
        const remote = steamId64 ? await fetchWishlist(steamId64, token, local.timeoutMs) : null;
        const lines: string[] = [];
        lines.push(`手动盯梢: ${watched.length} 款`);
        for (const w of watched.slice(0, 20)) {
          lines.push(`- ${w.name}(${w.appid})${w.targetPrice ? ` · 目标 ≤ ${w.targetPrice}` : ''}`);
        }
        if (remote) {
          lines.push(`Steam 愿望单: ${remote.length} 款${token ? '（已登录同步）' : '（公开读取）'}`);
          if (remote.length > MAX_WISHLIST_CHECK) {
            lines.push(`(降价巡检按优先级限前 ${MAX_WISHLIST_CHECK} 款，愿望单折扣 ≥${WISHLIST_MIN_DISCOUNT}% 或平史低才提醒)`);
          }
          if (remote.length > 0) {
            lines.push(`前几项 appid: ${remote.slice(0, 12).map((i) => i.appid).join(', ')}`);
          }
        } else {
          lines.push('Steam 愿望单: 未读到（可在「账号登录（高风险）」页签扫码读取私密愿望单）');
        }
        return lines.join('\n');
      } catch (error) {
        return `[tool failed] ${error instanceof Error ? error.message : String(error)}`;
      }
    },

    steam_screenshots: async (args): Promise<string | ToolOutcome> => {
      try {
        const cfg = deps.cfg();
        const local = localConfig(cfg);
        const steamPath = detectSteamPath(local);
        if (!steamPath || !existsSync(steamPath)) return '未找到 Steam 目录。';
        const accountId = toAccountId(detectSteamId(local, steamPath));
        if (!accountId) return '未识别 Steam 账号。';

        const query = asString(args.query);
        const limit = asInt(args.limit, 5, 1, 20);
        const wantsView = args.view === true;

        if (wantsView && cfg.screenshotReachOut !== true) {
          return '本地截图看图未开启（隐私开关默认关闭，需伙伴在 Steam 隐私设置中手动开启 worlds.steam.screenshotReachOut 后才可读取原图；不传 view=true 仍可查数量与时间列表）。';
        }

        const installed = readInstalled(steamPath);

        let appidFilter: string | undefined;
        if (query) {
          if (/^\d+$/.test(query)) appidFilter = query;
          else {
            const lower = query.toLowerCase();
            for (const [id, info] of installed) {
              if (info.name.toLowerCase().includes(lower)) {
                appidFilter = id;
                break;
              }
            }
            if (!appidFilter) {
              return `未在已装游戏中找到「${query}」（若查未装游戏的本地截图，请直接传 appid）。`;
            }
          }
        }

        const items = listScreenshots(steamPath, accountId, { appid: appidFilter, limit });
        if (items.length === 0) return query ? `未找到「${query}」的本地截图。` : '本地 Steam 截图库为空。';

        const lines = items.map((s, idx) => {
          const game = installed.get(s.appid)?.name || `appid ${s.appid}`;
          return `${idx + 1}. ${game} · ${fmtDateTime(s.mtimeMs, deps.timezone)} · ${Math.round(s.size / 1024)}KB`;
        });

        if (!wantsView) return `最近 ${items.length} 张截图:\n${lines.join('\n')}`;

        const target = items[0];
        const game = installed.get(target.appid)?.name || `appid ${target.appid}`;
        const blobs: BlobInput[] = [];
        const accepts = deps.modelAcceptsImage ? deps.modelAcceptsImage(target.mime) : true;
        let omitReason = '';
        if (!accepts) {
          omitReason = `当前模型不支持 ${target.mime} 图片输入`;
        } else if (target.size > MAX_BLOB_BYTES) {
          omitReason = `文件 ${Math.round(target.size / 1024)}KB 超过 ${Math.round(MAX_BLOB_BYTES / 1024 / 1024)}MB 上限`;
        } else {
          const bytes = readScreenshotBytes(target);
          if (bytes) {
            blobs.push({
              bytes,
              mime: target.mime,
              name: target.filename,
              fallbackText: `[Steam 截图: ${game} (${fmtDateTime(target.mtimeMs, deps.timezone)})]`,
            });
          } else {
            omitReason = '本地截图文件读取失败';
          }
        }
        const header = omitReason
          ? `最新截图: ${game} (${fmtDateTime(target.mtimeMs, deps.timezone)}) — 未附原图（${omitReason}）`
          : `最新截图: ${game} (${fmtDateTime(target.mtimeMs, deps.timezone)})`;
        return {
          text: `${header}\n${lines.join('\n')}`,
          ...(blobs.length > 0 ? { blobs } : {}),
        };
      } catch (error) {
        return `[tool failed] ${error instanceof Error ? error.message : String(error)}`;
      }
    },

    steam_friends: async (args) => {
      try {
        const cfg = deps.cfg();
        if (cfg.friendsEnabled !== true) {
          return '好友查询未开启（隐私开关默认关闭，需在 Steam 隐私设置里手动打开 worlds.steam.friendsEnabled）。';
        }
        const onlyOnline = args.only_online !== false;
        const limit = asInt(args.limit, 20, 1, 100);
        const squadTargets = parseTargetList(cfg.squadFriends);

        // 已启用好友开关且纯 HTTPS 网页接口已登录时，优先走实时好友列表（含备注昵称、游戏名与局内副状态）
        const cm = deps.cm?.();
        if (cm && cm.status(true).connected) {
          const all = cm.getFriendsList();
          if (all.length === 0) return '好友列表为空或尚未加载完。';
          const isInGame = (f: (typeof all)[number]): boolean =>
            Boolean(f.gameAppId && !isIgnoredApp(f.gameAppId, f.gameName, cfg.ignoredApps));
          const isOnline = (f: (typeof all)[number]): boolean =>
            !isInGame(f) && f.stateCode > 0 && f.stateCode !== 7;

          const inGame = all.filter(isInGame);
          const online = all.filter(isOnline);
          const offline = all.filter((f) => !isInGame(f) && !isOnline(f));

          const squad = squadTargets.length > 0 ? all.filter((f) => matchesFriendTarget(f, squadTargets)) : [];
          const squadSet = new Set(squad.map((f) => f.steamId64));
          const restInGame = inGame.filter((f) => !squadSet.has(f.steamId64));
          const restOnline = online.filter((f) => !squadSet.has(f.steamId64));
          const restOffline = offline.filter((f) => !squadSet.has(f.steamId64));

          const restPool = onlyOnline ? [...restInGame, ...restOnline] : [...restInGame, ...restOnline, ...restOffline];
          const remaining = Math.max(0, limit - squad.length);
          const shown = [...squad, ...restPool.slice(0, remaining)];

          const squadNote = squad.length > 0 ? `；固定开黑搭子 ${squad.length} 位已置顶` : '';
          const lines = [`好友 ${all.length} 位（游戏中 ${inGame.length} / 在线 ${online.length} / 离线 ${offline.length}${squadNote}）:`];
          if (shown.length === 0) return `${lines[0]}\n当前无人在线。`;
          for (const f of shown) {
            const tag = squadSet.has(f.steamId64) ? '[开黑搭子] ' : '';
            const label = formatFriendDisplayName(f);
            const gameText = f.gameName ? `游戏中·${f.gameName}` : '非Steam游戏中';
            const detail = isInGame(f)
              ? `${gameText}${f.richPresence ? `（${f.richPresence}）` : ''}`
              : f.state;
            lines.push(`- ${tag}${label} — ${detail}`);
          }
          return lines.join('\n');
        }

        const local = localConfig(cfg);
        if (!local.apiKey) return '未配 Steam API key（或在「账号登录（高风险）」页签扫码启用纯 HTTPS 网页接口）。';

        const steamPath = detectSteamPath(local);
        const steamId64 = toSteamId64(detectSteamId(local, steamPath));
        if (!steamId64) return '未识别 SteamID64。';

        const ids = await fetchFriendIds(webConfig(cfg, steamId64));
        if (!ids) return '拿不到好友列表（好友列表可能为私密，或 key 与账号不匹配）。';
        if (ids.length === 0) return '暂无好友。';

        const people = await fetchPlayerSummaries(webConfig(cfg, steamId64), ids);
        if (!people) return '好友资料拉取失败。';

        const isApiInGame = (p: (typeof people)[number]): boolean =>
          Boolean(p.gameName && !isIgnoredApp('', p.gameName, cfg.ignoredApps));
        const inGame = people.filter(isApiInGame);
        const online = people.filter((p) => !isApiInGame(p) && p.state !== '离线');
        const offline = people.filter((p) => !isApiInGame(p) && p.state === '离线');
        const ordered = [...inGame, ...online, ...offline];
        const squad =
          squadTargets.length > 0
            ? ordered.filter((p) => matchesFriendTarget({ steamId64: p.steamId, name: p.name }, squadTargets))
            : [];
        const squadSet = new Set(squad.map((p) => p.steamId));
        const restPool = (onlyOnline ? [...inGame, ...online] : ordered).filter((p) => !squadSet.has(p.steamId));
        const shown = [...squad, ...restPool.slice(0, Math.max(0, limit - squad.length))];
        const squadNote = squad.length > 0 ? `；固定开黑搭子 ${squad.length} 位已置顶` : '';
        const lines = [`好友 ${people.length} 位（游戏中 ${inGame.length} / 在线 ${online.length} / 离线 ${offline.length}${squadNote}）:`];
        if (shown.length === 0) return `${lines[0]}\n当前无人在线。`;
        for (const p of shown) {
          const tag = squadSet.has(p.steamId) ? '[开黑搭子] ' : '';
          lines.push(`- ${tag}${p.name || p.steamId} — ${isApiInGame(p) ? `游戏中·${p.gameName}` : p.state}`);
        }
        return lines.join('\n');
      } catch (error) {
        return `[tool failed] ${error instanceof Error ? error.message : String(error)}`;
      }
    },

    steam_chat_send: async (args, ctx?: ToolCallContext): Promise<string | ToolOutcome> => {
      try {
        if (ctx?.signal?.aborted) return { text: '操作已取消，未发送消息。', failed: true };
        const cfg = deps.cfg();
        const mode = cfg.friendChatMode ?? 'off';
        if (mode !== 'relay' && mode !== 'auto') {
          return {
            text: 'Steam 好友私聊已关闭（隐私开关默认关闭，需在 Steam 隐私设置中开启 worlds.steam.friendChatMode）。',
            failed: true,
          };
        }
        const cm = deps.cm?.();
        if (!cm || !cm.status(true).connected) {
          return { text: '未登录 Steam 网页接口（请先在「账号登录（高风险）」页签扫码登录）。', failed: true };
        }
        const friend = asString(args.friend) ?? '';
        const message = asString(args.message) ?? '';
        if (!message) return { text: '消息内容不能为空。', failed: true };

        const resolved = cm.resolveFriend(friend, { requireKnown: true });
        if (!resolved.ok) return { text: `发送被拒: ${resolved.error}`, failed: true };
        const friendLabel = formatFriendDisplayName(resolved.friend);

        const allowlist = parseTargetList(cfg.friendChatAllowlist);
        if (allowlist.length > 0 && !matchesFriendTarget(resolved.friend, allowlist)) {
          return {
            text: `发送被拒: ${friendLabel}(${resolved.friend.steamId64}) 不在好友私聊白名单内。`,
            failed: true,
          };
        }

        if (mode === 'relay') {
          pruneDrafts();
          const confirmToken = asString(args.confirm_token);
          if (!confirmToken) {
            const token = randomBytes(3).toString('hex');
            pendingDrafts.set(token, {
              token,
              steamId64: resolved.friend.steamId64,
              friendName: friendLabel,
              message,
              createdAt: Date.now(),
              ...(ctx?.round !== undefined ? { createdRound: ctx.round } : {}),
            });
            return `[未发送 · 已生成代回草稿] 对象: ${friendLabel}(${resolved.friend.steamId64}) · 内容: ${message} · confirm_token=${token}。请先向伙伴转述并征得明确同意，在伙伴确认后的后续轮次再带此 confirm_token 调用 steam_chat_send 发出。`;
          }
          const draft = pendingDrafts.get(confirmToken);
          if (!draft || Date.now() - draft.createdAt > DRAFT_TTL_MS) {
            pendingDrafts.delete(confirmToken);
            return { text: '确认口令无效或已过期，未发送消息；请重新生成草稿并请伙伴确认。', failed: true };
          }
          if (draft.steamId64 !== resolved.friend.steamId64 || draft.message !== message) {
            return {
              text: '确认口令与当前收件人或消息内容不一致，已拒绝发送（须与伙伴确认过的草稿完全一致）。',
              failed: true,
            };
          }
          if (ctx?.round !== undefined && draft.createdRound !== undefined && ctx.round <= draft.createdRound) {
            return {
              text: '不能在同一主循环轮次内同时生成草稿并确认发送；请先向伙伴转述并等待伙伴明确同意后再发送。',
              failed: true,
            };
          }
          pendingDrafts.delete(confirmToken);
        }

        if (ctx?.signal?.aborted) return { text: '操作已取消，未发送消息。', failed: true };
        const res = await cm.sendFriendMessage(resolved.friend.steamId64, message);
        if (!res.ok) return { text: `发送失败: ${res.error}`, failed: true };
        return `已发给 ${formatFriendDisplayName(res.friend)}(${res.friend.steamId64}): ${message}`;
      } catch (error) {
        return { text: `[tool failed] ${error instanceof Error ? error.message : String(error)}`, failed: true };
      }
    },

    steam_chat_history: async (args) => {
      try {
        const cfg = deps.cfg();
        const mode = cfg.friendChatMode ?? 'off';
        if (mode !== 'relay' && mode !== 'auto') {
          return 'Steam 好友私聊已关闭（隐私开关默认关闭，需在 Steam 隐私设置中开启 worlds.steam.friendChatMode）。';
        }
        const cm = deps.cm?.();
        if (!cm || !cm.status(true).connected) {
          return '未登录 Steam 网页接口（请先在「账号登录（高风险）」页签扫码登录）。';
        }
        const friend = asString(args.friend) ?? '';
        const resolved = cm.resolveFriend(friend, { requireKnown: true });
        if (!resolved.ok) return `读取失败: ${resolved.error}`;
        const friendLabel = formatFriendDisplayName(resolved.friend);
        const allowlist = parseTargetList(cfg.friendChatAllowlist);
        if (allowlist.length > 0 && !matchesFriendTarget(resolved.friend, allowlist)) {
          return `读取被拒: ${friendLabel}(${resolved.friend.steamId64}) 不在好友私聊白名单内。`;
        }
        const limit = asInt(args.limit, 10, 1, 30);
        const res = await cm.getFriendChatHistory(resolved.friend.steamId64, limit);
        if (!res.ok) return `读取失败: ${res.error}`;
        const resLabel = formatFriendDisplayName(res.friend);
        if (res.records.length === 0) return `与 ${resLabel} 暂无近期私聊记录。`;
        const lines = [`与 ${resLabel}(${res.friend.steamId64}) 近 ${res.records.length} 条私聊:`];
        for (const r of res.records) {
          const who = r.senderRole === 'assistant' ? '你(助手)' : r.fromSelf ? '伙伴本人' : r.senderName;
          lines.push(`- [${fmtDateTime(r.at, deps.timezone).slice(5)}] ${who}: ${r.message}`);
        }
        return lines.join('\n');
      } catch (error) {
        return `[tool failed] ${error instanceof Error ? error.message : String(error)}`;
      }
    },

    steam_status: async () => {
      try {
        const cfg = deps.cfg();
        const token = await getToken();
        const library = await loadLibrary(cfg, token);
        const shots = readScreenshots(library.steamPath, library.accountId);
        const check = crossCheck({
          steamPath: library.steamPath,
          registryAppId: library.running.appid === '0' ? '' : library.running.appid,
          ignoredApps: cfg.ignoredApps,
        });
        const net = await httpStatus();
        const cmStatus = deps.cm?.()?.status(Boolean(token));

        const nowText =
          check.verdict === 'idle'
            ? '未在玩'
            : `${verdictTag(check)} ${appLabel(library.byId.get(check.registryAppId || check.processes[0]?.appid || ''), check.registryAppId || check.processes[0]?.appid || '')}`;

        const allowlist = parseTargetList(cfg.friendChatAllowlist);
        const squadList = parseTargetList(cfg.squadFriends);
        const apiCoolSec = Math.ceil(steamApiCooldownLeft() / 1000);
        const bridge = deps.bridgeStatus?.();
        const bridgeText = !bridge
          ? '未启用'
          : bridge.bridgeOnline && bridge.friendsReady
            ? `已在线就绪(v${bridge.pluginVersion || bridge.latestVersion})`
            : bridge.bridgeOnline
              ? '已连接(等待 Steam 好友聊天就绪)'
              : bridge.pluginInstalled
                ? '已安装但当前离线(需运行 PC Steam)'
                : bridge.millenniumDetected
                  ? '检测到 Millennium(未安装桥接插件)'
                  : '未检测到 Millennium';
        const chatTrigger = resolveFriendChatTrigger(cfg.friendChatTrigger);
        const chatDebounce =
          typeof cfg.friendChatDebounceSeconds === 'number' && Number.isFinite(cfg.friendChatDebounceSeconds)
            ? Math.min(15, Math.max(0, Math.trunc(cfg.friendChatDebounceSeconds)))
            : DEFAULT_FRIEND_CHAT_DEBOUNCE_SECONDS;
        const lines = [
          `目录: ${library.steamPath}`,
          `账号: ${library.steamId64 || library.accountId || '未识别'}`,
          `网页接口登录: ${cmStatus?.connected ? `已连接(${cmStatus.personaName || cmStatus.steamId64} · 好友 ${cmStatus.friendsCount})` : cfg.cmEnabled !== true ? '已关闭' : cmStatus?.configured ? `未就绪(${cmStatus.lastError || '同步中'})` : '未登录'}`,
          `本机发信桥接(Millennium): ${bridgeText}`,
          `代理: ${net.proxy ? `${net.mode} (${net.proxy})` : `${net.mode} (直连)`}${apiCoolSec > 0 ? ` · Steam API 暂不可达(冷却 ${apiCoolSec}s)` : ''}`,
          `API key: ${library.hasApiKey ? '已配' : '未配'} · ITAD: ${deps.itadKey?.() ? '已配' : '未配'}`,
          `隐私开关: 截图看图=${cfg.screenshotReachOut === true ? '开' : '关'} · 查好友=${cfg.friendsEnabled === true ? '开' : '关'} · 私聊=${cfg.friendChatMode ?? 'off'}${allowlist.length > 0 ? `(白名单 ${allowlist.length} 人)` : ''}[${chatTrigger}/${chatDebounce}s] · 社区通知=${cfg.communityNotify === true ? '开' : '关'}`,
          `扩展开关: 降价盯梢=${cfg.dealWatchEnabled !== false ? '开' : '关'} · 开黑搭子=${squadList.length > 0 ? `${squadList.length} 人(15分钟冷却)` : '未配'}`,
          `库: ${library.apps.length} 款（已装 ${library.apps.filter((a) => a.installed).length}） · 截图: ${[...shots.values()].reduce((s, i) => s + i.count, 0)} 张 · 会话: ${getSessions().stat()}`,
          `当前: ${nowText}`,
        ];
        return lines.join('\n');
      } catch (error) {
        return `[tool failed] ${error instanceof Error ? error.message : String(error)}`;
      }
    },
  };

  return STEAM_TOOL_DECLS.map((decl) => ({
    ...decl,
    handler: (args, ctx) => {
      setProxy(deps.cfg().proxy);
      return handlers[decl.name]!(args, ctx);
    },
  }));
}
