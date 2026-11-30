/**
 * Steam 网页端纯 HTTPS 状态同步客户端（基于 WebBrowser refreshToken + Steam Web API access_token）。
 *
 * 为什么彻底放弃 CM WebSocket 长连接、改用 100% 纯 HTTPS Web API：
 *  - Valve 对同一账号的 CM 会话（含桌面端与第三方 WebChat Socket）会强制抢占「好友与聊天」通道，
 *    无论是否发 setPersona 或换 logonID，都会导致本机 PC Steam 立刻弹出「已退出好友与聊天」。
 *  - 改用 `EAuthTokenPlatformType.WebBrowser` 扫码拿到的 `refreshToken`，仅通过纯 HTTPS 换取 `access_token`
 *    并轮询 Steam 官方 HTTPS 接口：
 *      1. `IFriendsListService/GetFriendsList/v1/` — 完整好友列表
 *      2. `IPlayerService/GetPlayerLinkDetails/v1/` — 自己与全部好友实时在线/在玩/局内副状态（rich_presence_kv）
 *      3. `ICommunityService/GetAppRichPresenceLocalization/v1/` — 局内副状态中文本地化
 *      4. `IFriendMessagesService/GetActiveMessageSessions/v1/` + `GetRecentMessages/v1/` — 好友私聊收件与历史记录
 *      5. `ISteamNotificationService/GetSteamNotifications/v1/` — 礼物、好友申请、库存掉落、社区留言通知
 *      6. `IPlayerService/GetOwnedGames/v1/` — 5 分钟低频增量比对新增游戏授权
 *  - 全程零 CM Socket、零 ClientLogon、零 setPersona，物理上绝不会挤掉本机 PC Steam 或改变在线/隐身态。
 */
import { currentProxy, httpRequest } from './http.ts';
import { isIgnoredApp } from './ignore.ts';
import { fetchOwnedGames } from './steam-api.ts';
import { exchangeWebChatCredentials, inspectRefreshToken } from './steam-auth.ts';

const STEAM_ID64_BASE = 76561197960265728n;

const PERSONA_STATE_TEXT: Record<number, string> = {
  0: '离线',
  1: '在线',
  2: '忙碌',
  3: '离开',
  4: '打盹',
  5: '想交易',
  6: '想玩游戏',
  7: '隐身',
};

/** 已知好友列表的轻量视图（仅含 Steam 广播的公开可见状态）。 */
export interface CmFriendInfo {
  steamId64: string;
  name: string;
  /** 伙伴在 Steam 中为该好友设置的备注昵称（未设时为空串）。 */
  nickname?: string;
  stateCode: number;
  state: string;
  gameAppId: string;
  gameName: string;
  richPresence: string;
}

/** 判断 Steam game_id 是否为非标准 32 位 AppID（如 64 位非 Steam 快捷方式 GameID）。 */
export function isNonSteamGameId(appId: string | undefined): boolean {
  const s = String(appId ?? '').trim();
  if (!s || s === '0') return false;
  if (!/^\d+$/.test(s)) return true;
  try {
    const v = BigInt(s);
    return v <= 0n || v > 0xffffffffn;
  } catch {
    return true;
  }
}

/** 按 Steam 规则拼接好友展示名：有备注时为「真名(昵称)」，无备注或与真名相同时直接返回真名。 */
export function formatFriendDisplayName(friend: {
  name?: string;
  nickname?: string;
  steamId64?: string;
}): string {
  const base = (friend.name ?? '').trim() || (friend.steamId64 ?? '').trim();
  const nick = (friend.nickname ?? '').trim();
  if (nick && nick.toLowerCase() !== base.toLowerCase()) {
    return `${base}(${nick})`;
  }
  return base;
}

export interface CmRichPresence {
  appid: string;
  gameName: string;
  text: string;
  updatedAt: number;
}

export type ChatSenderRole = 'friend' | 'partner' | 'assistant';

export interface CmChatRecord {
  steamId64: string;
  senderName: string;
  fromSelf: boolean;
  /** 区分发送者角色：friend=好友，partner=伙伴本人在 Steam 客户端发出，assistant=助手经 steam_chat_send 发出。 */
  senderRole?: ChatSenderRole;
  message: string;
  at: number;
}

export interface CmPartnerMessageEvent {
  steamId64: string;
  friendName: string;
  message: string;
  at: number;
}

export interface CmPurchaseEvent {
  packageIds: number[];
  apps: Array<{ appid: string; name: string }>;
}

export interface CmSquadEvent {
  steamId64: string;
  name: string;
  kind: 'online' | 'game';
  gameAppId: string;
  gameName: string;
}

export interface CmFriendMessageEvent {
  steamId64: string;
  senderName: string;
  message: string;
  at: number;
}

export interface CmNotificationEvent {
  kind: 'friend_request' | 'gift' | 'item_drop' | 'comment';
  external: boolean;
  summary: string;
  at: number;
}

export interface CmStatusSnapshot {
  configured: boolean;
  connected: boolean;
  connecting: boolean;
  steamId64: string;
  personaName: string;
  hasAccessToken: boolean;
  friendsCount: number;
  richPresence: CmRichPresence | null;
  lastError: string;
}

export interface SteamCmCallbacks {
  getIgnoredApps: () => string;
  getSquadFriends: () => string;
  isRichPresenceEnabled: () => boolean;
  isPurchaseEnabled: () => boolean;
  isCommunityNotifyEnabled: () => boolean;
  isFriendChatEnabled?: () => boolean;
  onRefreshToken?: (newToken: string) => void;
  onSelfRichPresence?: (rp: CmRichPresence) => void;
  onPurchase?: (event: CmPurchaseEvent) => void;
  onSquadActivity?: (event: CmSquadEvent) => void;
  onFriendMessage?: (event: CmFriendMessageEvent) => void;
  /** 伙伴本人在本机/手机 Steam 客户端发给好友的私聊（已排除助手自己 via steam_chat_send 发出的回声）。 */
  onPartnerMessage?: (event: CmPartnerMessageEvent) => void;
  onNotification?: (event: CmNotificationEvent) => void;
  /** 可选：经本机 Millennium 插件桥接发出好友私聊（仍受上层私聊开关、白名单与确认门约束）。 */
  sendViaBridge?: (
    steamId64: string,
    message: string,
    selfSteamId64: string,
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
}

/** 兼容旧单测与 persona 对象的副状态文本提取。 */
export function extractRichPresenceText(persona: {
  rich_presence?: Array<{ key: string; value: string }> | null;
  rich_presence_string?: string | null;
} | undefined): string {
  if (!persona) return '';
  const localized = (persona.rich_presence_string ?? '').trim();
  if (localized && !localized.startsWith('#')) return localized;
  if (Array.isArray(persona.rich_presence)) {
    const status = persona.rich_presence.find((kv) => kv.key === 'status')?.value?.trim() ?? '';
    if (status && !status.startsWith('#')) return status;
    const display = persona.rich_presence.find((kv) => kv.key === 'steam_display')?.value?.trim() ?? '';
    if (display && !display.startsWith('#')) return display;
  }
  return '';
}

/** 判断 64 位 SteamID 是否属于个人账号（type === 1，排除群组/Clan 等）。 */
export function isIndividualSteamId64(raw: string | number | undefined): boolean {
  const s = String(raw ?? '').trim();
  if (!/^\d{17}$/.test(s)) return false;
  try {
    const id = BigInt(s);
    const type = Number((id >> 52n) & 0xfn);
    const universe = Number((id >> 56n) & 0xffn);
    return universe === 1 && type === 1;
  } catch {
    return false;
  }
}

/** 32 位 accountId 转 64 位个人 SteamID64。 */
export function accountIdToSteamId64(accountId: number | string): string {
  const n = Number(accountId);
  if (!Number.isInteger(n) || n <= 0) return '';
  return (STEAM_ID64_BASE + BigInt(n)).toString();
}

/** 64 位个人 SteamID64 转 32 位 accountId。 */
export function steamId64ToAccountId(steamId64: string): number {
  if (!isIndividualSteamId64(steamId64)) return 0;
  return Number(BigInt(steamId64) - STEAM_ID64_BASE);
}

/**
 * 解析 `GetPlayerLinkDetails` 返回的 `rich_presence_kv` 字符串。
 * 兼容文本 VDF（`"key"\t"val"`）、`key=val` 行格式与 `\0` 分隔格式。
 */
export function parseRichPresenceKv(raw: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'string') return out;

  // 1. 优先匹配引号 VDF 键值对："key" "value"
  const quoted = /"([^"\r\n]+)"[ \t]+"([^"\r\n]*)"/g;
  let m: RegExpExecArray | null;
  let hits = 0;
  while ((m = quoted.exec(raw)) !== null) {
    const k = m[1].trim();
    const v = m[2].trim();
    if (k) {
      out[k] = v;
      hits += 1;
    }
  }
  if (hits > 0) return out;

  // 2. 兼容 \0 分隔键值对
  if (raw.includes('\0')) {
    const parts = raw.split('\0').map((s) => s.trim()).filter(Boolean);
    for (let i = 0; i + 1 < parts.length; i += 2) {
      out[parts[i]] = parts[i + 1];
    }
    if (Object.keys(out).length > 0) return out;
  }

  // 3. 兼容 key=value 行格式
  for (const line of raw.split(/\r?\n/)) {
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const k = line.slice(0, eq).trim();
    const v = line.slice(eq + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

/**
 * 结合游戏的 Rich Presence 本地化词典，将 `steam_display` / `status` 渲染为可读文本。
 */
export function formatLocalizedRichPresence(
  kv: Record<string, string>,
  locMap?: ReadonlyMap<string, string>,
): string {
  const display = (kv.steam_display ?? '').trim();
  if (display) {
    let text = locMap?.get(display.toLowerCase()) ?? display;
    const resolvedTokens: Record<string, string> = {};
    for (const [k, v] of Object.entries(kv)) {
      resolvedTokens[k.toLowerCase()] = locMap?.get(v.toLowerCase()) ?? v;
    }
    for (let pass = 0; pass < 4; pass++) {
      let next = text.replace(/%([^%\s]+)%/g, (whole, key: string) => {
        const val = resolvedTokens[key.toLowerCase()];
        return val !== undefined ? val : whole;
      });
      if (locMap) {
        next = next.replace(/\{(#[^}]+)\}/g, (whole, token: string) => {
          return locMap.get(token.toLowerCase()) ?? whole;
        });
      }
      if (next === text) break;
      text = next;
    }
    const clean = text.trim();
    if (clean && !clean.startsWith('#')) return clean;
  }
  const status = (kv.status ?? '').trim();
  if (status && !status.startsWith('#')) return status;
  return '';
}

/** 解析逗号分隔的名单（SteamID64 或昵称片段）。 */
export function parseTargetList(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(/[,，;；\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 判断某位好友是否命中目标名单（支持 SteamID64、真名、Steam 备注昵称及「真名(昵称)」不区分大小写匹配）。 */
export function matchesFriendTarget(
  friend: { steamId64: string; name: string; nickname?: string },
  targets: readonly string[],
): boolean {
  if (targets.length === 0) return false;
  const lowerName = friend.name.trim().toLowerCase();
  const lowerNick = (friend.nickname ?? '').trim().toLowerCase();
  const lowerDisplay = formatFriendDisplayName(friend).trim().toLowerCase();
  for (const t of targets) {
    if (/^\d{17}$/.test(t)) {
      if (friend.steamId64 === t) return true;
    } else {
      const q = t.toLowerCase();
      if ((lowerName && lowerName === q) || (lowerNick && lowerNick === q) || (lowerDisplay && lowerDisplay === q)) {
        return true;
      }
    }
  }
  return false;
}

/** 纯逻辑：比对新旧好友状态，判断是否应触发固定开黑搭子提醒（仅看对方公开广播的上线/开游戏状态）。 */
export function detectSquadTransition(
  prev: { stateCode: number; gameAppId: string } | undefined,
  next: { steamId64: string; name: string; stateCode: number; gameAppId: string; gameName: string },
  ignoredApps: string,
): CmSquadEvent | null {
  if (!prev) return null;
  // 对方开了隐身/离线不广播状态，直接忽略
  if (next.stateCode <= 0 || next.stateCode === 7) return null;

  const nextGame =
    next.gameAppId && next.gameAppId !== '0' && !isIgnoredApp(next.gameAppId, next.gameName, ignoredApps)
      ? next.gameAppId
      : '';
  const prevGame = prev.gameAppId && prev.gameAppId !== '0' ? prev.gameAppId : '';

  if (nextGame && nextGame !== prevGame) {
    return {
      steamId64: next.steamId64,
      name: next.name || next.steamId64,
      kind: 'game',
      gameAppId: nextGame,
      gameName: next.gameName || '非Steam游戏',
    };
  }
  if (prev.stateCode <= 0 && next.stateCode > 0 && !nextGame) {
    return {
      steamId64: next.steamId64,
      name: next.name || next.steamId64,
      kind: 'online',
      gameAppId: '',
      gameName: '',
    };
  }
  return null;
}

/** 纯逻辑：比对已拥有游戏基线，找出新增项。首次调用返回空数组（仅建基线）。 */
export function diffNewLicensePackages(
  known: Set<number> | null,
  current: readonly number[],
): { nextKnown: Set<number>; added: number[] } {
  const nextKnown = new Set<number>(current);
  if (!known) return { nextKnown, added: [] };
  const added: number[] = [];
  for (const pkg of nextKnown) {
    if (!known.has(pkg)) added.push(pkg);
  }
  return { nextKnown, added };
}

interface FriendsListApiResponse {
  response?: {
    friendslist?: {
      friends?: Array<{ ulfriendid?: string; efriendrelationship?: number }>;
    };
    friends?: Array<{ ulfriendid?: string; efriendrelationship?: number }>;
  };
}

interface PlayerLinkDetailsApiResponse {
  response?: {
    accounts?: Array<{
      public_data?: {
        steamid?: string;
        persona_name?: string;
      };
      private_data?: {
        persona_state?: number;
        game_id?: string | number;
        game_extra_info?: string;
        rich_presence_kv?: string;
      };
    }>;
  };
}

interface ActiveMessageSessionsApiResponse {
  response?: {
    message_sessions?: Array<{
      accountid_friend?: number;
      last_message?: number;
      last_view?: number;
      unread_message_count?: number;
    }>;
    timestamp?: number;
  };
}

interface RecentMessagesApiResponse {
  response?: {
    messages?: Array<{
      accountid?: number;
      timestamp?: number;
      message?: string;
      ordinal?: number;
    }>;
  };
}

interface SteamNotificationsApiResponse {
  response?: {
    notifications?: Array<{
      notification_id?: string;
      notification_type?: number;
      body_data?: string;
      read?: boolean;
      timestamp?: number;
    }>;
  };
}

interface RichPresenceLocApiResponse {
  response?: {
    token_lists?: Array<{
      language?: string;
      tokens?: Array<{ name?: string; value?: string }>;
    }>;
  };
}

interface NicknameListApiResponse {
  response?: {
    nicknames?: Array<{
      accountid?: number;
      nickname?: string;
    }>;
  };
}

interface StoreBrowseItemsApiResponse {
  response?: {
    store_items?: Array<{
      appid?: number;
      name?: string;
    }>;
  };
}

const SQUAD_COOLDOWN_MS = 15 * 60_000;
const CHAT_HISTORY_LIMIT = 30;
const PRESENCE_POLL_MS = 30_000;
const CHAT_POLL_ACTIVE_MS = 3_000;
const CHAT_POLL_IDLE_MS = 10_000;
const CHAT_ACTIVE_WINDOW_MS = 3 * 60_000;
const BOT_SENT_TTL_MS = 10 * 60_000;
const MAX_BOT_SENT_RECORDS = 80;
const MAX_ASSISTANT_MSG_KEYS = 500;
const NOTIFY_POLL_MS = 60_000;
const OWNED_CHECK_MS = 5 * 60_000;
const FRIENDS_LIST_REFRESH_MS = 5 * 60_000;
const RP_LOC_TTL_MS = 12 * 60 * 60_000;
const APP_NAME_TTL_MS = 24 * 60 * 60_000;
const APP_NAME_MISS_TTL_MS = 30 * 60_000;
const LINK_DETAILS_BATCH_SIZE = 50;
const STORE_BROWSE_BATCH_SIZE = 80;

/** 归一化私聊正文用于助手回声指纹比对（容忍 Steam 折叠换行/首尾空白）。 */
export function normalizeChatText(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

interface BotSentFingerprint {
  id: number;
  steamId64: string;
  normalized: string;
  sentAt: number;
  consumed: boolean;
}

interface ChatWatermark {
  ts: number;
  ordinal: number;
}

export class SteamCmClient {
  private generation = 0;
  private connected = false;
  private connecting = false;
  private authInvalidPaused = false;
  private nextReconnectAt = 0;
  private consecutiveErrors = 0;

  private steamId64 = '';
  private personaName = '';
  private accessToken = '';
  private accessTokenExpMs = 0;
  private lastError = '';
  private activeToken = '';
  private activeProxy = '';

  private selfRichPresence: CmRichPresence | null = null;
  private friendIds: string[] = [];
  private friendIdsUpdatedAt = 0;
  private friendNicknames = new Map<string, string>();
  private friends = new Map<string, CmFriendInfo>();
  private friendsBaselineReady = false;
  private squadCooldowns = new Map<string, number>();

  private knownOwnedAppIds: Set<number> | null = null;
  private seenNotificationIds = new Set<string>();
  private notifyBaselineReady = false;
  private chatHistory = new Map<string, CmChatRecord[]>();
  private seenChatKeys = new Set<string>();
  private chatSessionWatermarks = new Map<string, ChatWatermark>();
  private chatPollSince = 0;
  private chatBaselineReady = false;
  private lastChatActivityAt = 0;
  private botSentSeq = 0;
  private botSentFingerprints: BotSentFingerprint[] = [];
  private assistantMsgKeys = new Set<string>();

  private rpLocCache = new Map<string, { at: number; map: Map<string, string> }>();
  private appNameCache = new Map<string, { at: number; name: string }>();

  private presenceTimer: ReturnType<typeof setInterval> | null = null;
  private presencePollPromise: Promise<boolean> | null = null;
  private chatTimer: ReturnType<typeof setTimeout> | null = null;
  private notifyTimer: ReturnType<typeof setInterval> | null = null;
  private ownedPollTimer: ReturnType<typeof setInterval> | null = null;
  private tokenRefreshingPromise: Promise<string> | null = null;
  private presencePolling = false;
  private chatPolling = false;
  private notifyPolling = false;

  constructor(
    _dataDir: string,
    private readonly callbacks: SteamCmCallbacks,
  ) {}

  status(hasSavedToken: boolean): CmStatusSnapshot {
    return {
      configured: hasSavedToken,
      connected: this.connected,
      connecting: this.connecting,
      steamId64: this.steamId64,
      personaName: this.personaName,
      hasAccessToken: Boolean(this.accessToken && Date.now() < this.accessTokenExpMs),
      friendsCount: this.friends.size,
      richPresence: this.selfRichPresence ? { ...this.selfRichPresence } : null,
      lastError: this.lastError,
    };
  }

  getSelfRichPresence(): CmRichPresence | null {
    return this.selfRichPresence ? { ...this.selfRichPresence } : null;
  }

  getFriendsList(): CmFriendInfo[] {
    const ignored = this.callbacks.getIgnoredApps();
    const score = (f: CmFriendInfo): number => {
      if (f.gameAppId && !isIgnoredApp(f.gameAppId, f.gameName, ignored)) return 3;
      if (f.stateCode === 1 || f.stateCode === 2 || f.stateCode === 5 || f.stateCode === 6) return 2;
      if (f.stateCode === 3 || f.stateCode === 4) return 1;
      return 0;
    };
    return [...this.friends.values()].sort(
      (a, b) => score(b) - score(a) || formatFriendDisplayName(a).localeCompare(formatFriendDisplayName(b)),
    );
  }

  /** 按 SteamID64、真名、备注昵称或「真名(昵称)」查找好友（唯一匹配；requireKnown=true 时拒绝非好友）。 */
  resolveFriend(
    target: string,
    opts?: { requireKnown?: boolean },
  ): { ok: true; friend: CmFriendInfo } | { ok: false; error: string } {
    const q = target.trim();
    if (!q) return { ok: false, error: '请提供好友昵称、备注或 SteamID64。' };
    if (/^\d{17}$/.test(q)) {
      const hit = this.friends.get(q);
      if (hit) return { ok: true, friend: hit };
      if (opts?.requireKnown) {
        return { ok: false, error: `SteamID64 ${q} 不在当前账号的好友列表中，拒绝操作。` };
      }
      return {
        ok: true,
        friend: { steamId64: q, name: q, nickname: '', stateCode: 0, state: '未知', gameAppId: '', gameName: '', richPresence: '' },
      };
    }
    const lower = q.toLowerCase();
    const candidates = [...this.friends.values()];
    const exact = candidates.filter((f) => {
      const n = f.name.trim().toLowerCase();
      const nick = (f.nickname ?? '').trim().toLowerCase();
      const disp = formatFriendDisplayName(f).trim().toLowerCase();
      return n === lower || (nick && nick === lower) || disp === lower;
    });
    if (exact.length === 1) return { ok: true, friend: exact[0] };
    const partial = candidates.filter((f) => {
      const n = f.name.trim().toLowerCase();
      const nick = (f.nickname ?? '').trim().toLowerCase();
      const disp = formatFriendDisplayName(f).trim().toLowerCase();
      return n.includes(lower) || (nick && nick.includes(lower)) || disp.includes(lower);
    });
    if (partial.length === 1) return { ok: true, friend: partial[0] };
    if (partial.length > 1) {
      const list = partial.slice(0, 5).map((f) => `${formatFriendDisplayName(f)}(${f.steamId64})`).join('、');
      return { ok: false, error: `匹配到多位好友：${list}，请指定更准确的名字、备注或 SteamID64。` };
    }
    return { ok: false, error: `好友列表里没找到「${q}」。` };
  }

  /**
   * 启动纯 HTTPS Steam 网页接口同步（绝不建立 CM WebSocket，不与本机 Steam 客户端冲突）。
   * 仅接受 `WebBrowser` 类型的 refreshToken；若检测到旧版桌面端令牌直接拦截并提示重扫升级。
   */
  connect(refreshToken: string, opts: { force?: boolean } = {}): void {
    const token = refreshToken.trim();
    if (!token) {
      this.stop();
      return;
    }
    const info = inspectRefreshToken(token);
    if (!info.valid) {
      this.stop();
      this.authInvalidPaused = true;
      this.lastError = info.isLegacyClientToken
        ? '检测到旧版桌面端登录凭据，请点「退出登录」后重新扫码升级为纯网页 HTTPS 共存模式。'
        : info.expired
          ? 'Steam 登录凭据已过期，请重新扫码。'
          : 'Steam 登录凭据无效，请重新扫码。';
      return;
    }

    const proxy = currentProxy();
    const configChanged = this.activeToken !== token || this.activeProxy !== proxy;
    if (!configChanged && (this.connected || this.connecting)) {
      return;
    }
    if (!opts.force && !configChanged) {
      if (this.authInvalidPaused) return;
      if (Date.now() < this.nextReconnectAt) return;
    }

    this.stop();
    const gen = ++this.generation;
    this.activeToken = token;
    this.activeProxy = proxy;
    this.steamId64 = info.steamId64;
    this.connecting = true;
    this.lastError = '';

    void this.connectWebApiAsync(gen, token);
  }

  private async connectWebApiAsync(gen: number, token: string): Promise<void> {
    try {
      const creds = await exchangeWebChatCredentials(token, { needChatToken: false, timeoutMs: 15_000 });
      if (this.generation !== gen) return;
      this.steamId64 = creds.steamId64 || this.steamId64;
      this.accessToken = creds.accessToken;
      this.accessTokenExpMs = creds.accessTokenExpMs;
    } catch (err) {
      if (this.generation !== gen) return;
      this.connecting = false;
      this.connected = false;
      this.consecutiveErrors += 1;
      this.nextReconnectAt = Date.now() + Math.min(120_000, 15_000 * 2 ** (this.consecutiveErrors - 1));
      this.lastError = err instanceof Error ? err.message : String(err);
      return;
    }

    if (this.generation !== gen) return;
    const synced = await this.pollFriendsAndPresence(gen, true);
    if (this.generation !== gen) return;
    if (!synced) {
      this.connecting = false;
      this.connected = false;
      this.consecutiveErrors += 1;
      this.nextReconnectAt = Date.now() + Math.min(120_000, 15_000 * 2 ** (this.consecutiveErrors - 1));
      if (!this.lastError) this.lastError = '同步 Steam 网页好友状态失败，请检查代理连通性后重试。';
      return;
    }

    this.connected = true;
    this.connecting = false;
    this.consecutiveErrors = 0;
    this.nextReconnectAt = 0;
    this.lastError = '';

    // 1. 好友与自己实时状态/副状态轮询（30s）
    this.presenceTimer = setInterval(() => {
      if (this.generation === gen && this.connected) {
        void this.pollFriendsAndPresence(gen, false);
      }
    }, PRESENCE_POLL_MS);

    // 2. 好友私聊收件自适应轮询（热聊期 3s / 空闲 10s，仅私聊模式开启时请求）
    if (this.callbacks.isFriendChatEnabled?.()) {
      void this.pollFriendMessages(gen);
    }
    this.scheduleNextChatPoll(gen);

    // 3. 社区通知轮询（60s，仅社区通知开关开启时请求）
    if (this.callbacks.isCommunityNotifyEnabled()) {
      void this.pollNotifications(gen);
    }
    this.notifyTimer = setInterval(() => {
      if (this.generation === gen && this.connected && this.callbacks.isCommunityNotifyEnabled()) {
        void this.pollNotifications(gen);
      }
    }, NOTIFY_POLL_MS);

    // 4. 新增游戏授权低频增量比对（5min）
    if (this.callbacks.isPurchaseEnabled()) {
      void this.pollOwnedGamesForPurchases(gen);
    }
    this.ownedPollTimer = setInterval(() => {
      if (this.generation === gen && this.connected && this.callbacks.isPurchaseEnabled()) {
        void this.pollOwnedGamesForPurchases(gen);
      }
    }, OWNED_CHECK_MS);
  }

  /** 获取当前可用的 access_token（纯 HTTPS 刷新，永不触碰 CM）。 */
  async getAccessToken(_waitMs = 6000): Promise<string> {
    if (this.accessToken && Date.now() < this.accessTokenExpMs - 60_000) {
      return this.accessToken;
    }
    if (!this.activeToken) return this.accessToken || '';
    if (this.tokenRefreshingPromise) return this.tokenRefreshingPromise;
    this.tokenRefreshingPromise = exchangeWebChatCredentials(this.activeToken, { needChatToken: false, timeoutMs: 12_000 })
      .then((creds) => {
        this.accessToken = creds.accessToken;
        this.accessTokenExpMs = creds.accessTokenExpMs;
        return creds.accessToken;
      })
      .catch(() => this.accessToken || '')
      .finally(() => {
        this.tokenRefreshingPromise = null;
      });
    return this.tokenRefreshingPromise;
  }

  /** 拉取游戏 Rich Presence 本地化词典（schinese，12h 内存缓存）。 */
  private async getRpLocalization(appid: string): Promise<Map<string, string>> {
    const cached = this.rpLocCache.get(appid);
    if (cached && Date.now() - cached.at < RP_LOC_TTL_MS) return cached.map;
    const map = new Map<string, string>();
    try {
      const res = await httpRequest(
        `https://api.steampowered.com/ICommunityService/GetAppRichPresenceLocalization/v1/?appid=${encodeURIComponent(appid)}&language=schinese`,
        { method: 'GET', timeoutMs: 8000 },
      );
      const data = res?.ok ? (JSON.parse(res.text) as RichPresenceLocApiResponse) : null;
      for (const list of data?.response?.token_lists ?? []) {
        for (const tok of list.tokens ?? []) {
          if (tok.name && tok.value !== undefined) {
            map.set(tok.name.toLowerCase(), tok.value);
          }
        }
      }
    } catch {
      // 忽略词典失败，回退原始字段
    }
    this.rpLocCache.set(appid, { at: Date.now(), map });
    return map;
  }

  /** 带 401 自动换新 access_token 的 Steam HTTPS Web API GET 封装。 */
  private async steamWebGet<T>(
    gen: number,
    buildUrl: (accessToken: string) => string,
    timeoutMs = 12_000,
  ): Promise<T | null> {
    let token = await this.getAccessToken();
    if (!token || this.generation !== gen) return null;

    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await httpRequest(buildUrl(token), { method: 'GET', timeoutMs });
      if (this.generation !== gen) return null;
      if (!res) return null;
      if (res.status === 401 && attempt === 0) {
        this.accessToken = '';
        this.accessTokenExpMs = 0;
        token = await this.getAccessToken();
        if (!token || this.generation !== gen) {
          this.lastError = 'Steam 网页登录凭据已失效，请点「退出登录」后重新扫码。';
          return null;
        }
        continue;
      }
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          this.lastError = `Steam 网页接口鉴权失败（HTTP ${res.status}），请重新扫码登录。`;
        }
        return null;
      }
      try {
        return JSON.parse(res.text) as T;
      } catch {
        return null;
      }
    }
    return null;
  }

  /** 批量查询 Steam 商店 AppID 中文名称（24h 内存缓存；未命中的标准 ID 短期负缓存，非 Steam 64 位快捷方式直接跳过）。 */
  private async resolveAppNames(gen: number, rawAppIds: readonly string[]): Promise<void> {
    const now = Date.now();
    const missing: number[] = [];
    const seen = new Set<number>();
    for (const raw of rawAppIds) {
      if (isNonSteamGameId(raw)) continue;
      const n = Number(raw);
      if (!Number.isSafeInteger(n) || n <= 0 || n > 0xffffffff || seen.has(n)) continue;
      const cached = this.appNameCache.get(raw);
      if (cached) {
        const ttl = cached.name ? APP_NAME_TTL_MS : APP_NAME_MISS_TTL_MS;
        if (now - cached.at < ttl) continue;
      }
      seen.add(n);
      missing.push(n);
    }
    if (missing.length === 0) return;

    for (let i = 0; i < missing.length; i += STORE_BROWSE_BATCH_SIZE) {
      if (this.generation !== gen) return;
      const batch = missing.slice(i, i + STORE_BROWSE_BATCH_SIZE);
      const input = JSON.stringify({
        ids: batch.map((appid) => ({ appid })),
        context: { language: 'schinese', country_code: 'CN' },
        data_request: { include_basic_info: false },
      });
      try {
        const res = await httpRequest(
          `https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json=${encodeURIComponent(input)}`,
          { method: 'GET', timeoutMs: 8000 },
        );
        if (this.generation !== gen || !res?.ok) continue;
        const data = JSON.parse(res.text) as StoreBrowseItemsApiResponse;
        const returned = new Set<string>();
        for (const item of data?.response?.store_items ?? []) {
          const id = item.appid ? String(item.appid) : '';
          const name = (item.name ?? '').trim();
          if (id && name) {
            this.appNameCache.set(id, { at: now, name });
            returned.add(id);
          }
        }
        // 标准 AppID 在 Steam 商店接口无结果时记录负缓存，展示层回落为「非Steam游戏中」
        for (const appid of batch) {
          const id = String(appid);
          if (!returned.has(id)) {
            this.appNameCache.set(id, { at: now, name: '' });
          }
        }
      } catch {
        // 忽略单批名称解析失败，后续轮询可重试
      }
    }
  }

  /** 手动触发一次好友列表、备注与在线/游戏状态刷新（供 WebUI 刷新按钮调用）。 */
  async refreshFriendsNow(): Promise<{ ok: boolean; count: number; error?: string }> {
    if (!this.connected) {
      return {
        ok: false,
        count: this.friends.size,
        error: this.lastError || '尚未完成 Steam 网页接口同步，请先在「账号登录（高风险）」页签登录。',
      };
    }
    const gen = this.generation;
    if (this.presencePollPromise) {
      await this.presencePollPromise.catch(() => false);
      if (this.generation !== gen) {
        return { ok: false, count: this.friends.size, error: '登录态已变更，刷新已中止。' };
      }
    }
    const ok = await this.pollFriendsAndPresence(gen, true);
    if (!ok) {
      return { ok: false, count: this.friends.size, error: this.lastError || '好友状态拉取失败，请检查代理或网络后重试。' };
    }
    return { ok: true, count: this.friends.size };
  }

  /** 纯 HTTPS 拉取好友列表、备注昵称与自己/全部好友实时在线、游戏中与局内副状态。 */
  private async pollFriendsAndPresence(gen: number, forceFriendsList: boolean): Promise<boolean> {
    if (this.presencePolling || this.generation !== gen) return true;
    this.presencePolling = true;
    const task = this.runPollFriendsAndPresence(gen, forceFriendsList);
    this.presencePollPromise = task;
    try {
      return await task;
    } finally {
      if (this.presencePollPromise === task) this.presencePollPromise = null;
      this.presencePolling = false;
    }
  }

  private async runPollFriendsAndPresence(gen: number, forceFriendsList: boolean): Promise<boolean> {
    try {
      const now = Date.now();
      if (forceFriendsList || this.friendIds.length === 0 || now - this.friendIdsUpdatedAt >= FRIENDS_LIST_REFRESH_MS) {
        const [fl, nickResp] = await Promise.all([
          this.steamWebGet<FriendsListApiResponse>(
            gen,
            (tok) => `https://api.steampowered.com/IFriendsListService/GetFriendsList/v1/?access_token=${encodeURIComponent(tok)}`,
            12_000,
          ),
          this.steamWebGet<NicknameListApiResponse>(
            gen,
            (tok) => `https://api.steampowered.com/IPlayerService/GetNicknameList/v1/?access_token=${encodeURIComponent(tok)}`,
            10_000,
          ),
        ]);
        if (this.generation !== gen) return false;
        if (!fl || !fl.response) return false;
        const rawFriends = fl.response.friendslist?.friends ?? fl.response.friends ?? [];
        const ids: string[] = [];
        for (const item of rawFriends) {
          const sid = String(item.ulfriendid ?? '').trim();
          const rel = Number(item.efriendrelationship ?? 0);
          if (!isIndividualSteamId64(sid)) continue;
          if (rel === 3) ids.push(sid);
        }
        this.friendIds = ids;
        this.friendIdsUpdatedAt = now;
        const validSet = new Set(ids);
        for (const existing of this.friends.keys()) {
          if (!validSet.has(existing)) this.friends.delete(existing);
        }

        if (nickResp?.response) {
          const nextNicks = new Map<string, string>();
          for (const item of nickResp.response.nicknames ?? []) {
            const sid64 = accountIdToSteamId64(item.accountid ?? 0);
            const nick = (item.nickname ?? '').trim();
            if (sid64 && nick) nextNicks.set(sid64, nick);
          }
          this.friendNicknames = nextNicks;
        }
      }

      const allIds = this.steamId64 ? [this.steamId64, ...this.friendIds] : [...this.friendIds];
      if (allIds.length === 0) {
        if (!this.friendsBaselineReady) this.friendsBaselineReady = true;
        return true;
      }

      type LinkAccount = NonNullable<NonNullable<PlayerLinkDetailsApiResponse['response']>['accounts']>[number];
      const collected: LinkAccount[] = [];
      let anyDetailsOk = false;
      for (let i = 0; i < allIds.length; i += LINK_DETAILS_BATCH_SIZE) {
        if (this.generation !== gen) return false;
        const batch = allIds.slice(i, i + LINK_DETAILS_BATCH_SIZE);
        const query = batch.map((id, idx) => `steamids[${idx}]=${encodeURIComponent(id)}`).join('&');
        const details = await this.steamWebGet<PlayerLinkDetailsApiResponse>(
          gen,
          (tok) => `https://api.steampowered.com/IPlayerService/GetPlayerLinkDetails/v1/?access_token=${encodeURIComponent(tok)}&${query}`,
          12_000,
        );
        if (this.generation !== gen) return false;
        if (details?.response) {
          anyDetailsOk = true;
          collected.push(...(details.response.accounts ?? []));
        }
      }

      // 批量补齐 Steam 官方游戏名（GetPlayerLinkDetails 对 Steam 游戏常仅返回 game_id、不带 game_extra_info）
      const missingNameAppIds: string[] = [];
      for (const acc of collected) {
        const gid = String(acc.private_data?.game_id ?? '').trim();
        const extra = (acc.private_data?.game_extra_info ?? '').trim();
        if (gid && gid !== '0' && !extra) missingNameAppIds.push(gid);
      }
      if (missingNameAppIds.length > 0) {
        await this.resolveAppNames(gen, missingNameAppIds);
        if (this.generation !== gen) return false;
      }

      for (const acc of collected) {
        await this.applyLinkDetails(gen, acc);
      }

      if (anyDetailsOk && !this.friendsBaselineReady) {
        this.friendsBaselineReady = true;
      }
      return anyDetailsOk;
    } catch {
      return false;
    }
  }

  private async applyLinkDetails(
    gen: number,
    acc: NonNullable<NonNullable<PlayerLinkDetailsApiResponse['response']>['accounts']>[number],
  ): Promise<void> {
    if (this.generation !== gen) return;
    const sid64 = String(acc.public_data?.steamid ?? '').trim();
    if (!sid64) return;
    const playerName = (acc.public_data?.persona_name ?? '').trim();
    const priv = acc.private_data;
    const stateCode = Number(priv?.persona_state ?? 0);
    const rawGameId = String(priv?.game_id ?? '').trim();
    const gameAppId = rawGameId && rawGameId !== '0' ? rawGameId : '';
    const extraGameName = (priv?.game_extra_info ?? '').trim();
    const cachedGameName = gameAppId ? (this.appNameCache.get(gameAppId)?.name ?? '') : '';
    const gameName = extraGameName || cachedGameName;
    const kv = parseRichPresenceKv(priv?.rich_presence_kv);

    let rpText = '';
    if (gameAppId && Object.keys(kv).length > 0) {
      const needsLoc =
        (kv.steam_display ?? '').includes('#') ||
        Object.values(kv).some((v) => v.startsWith('#'));
      const locMap = needsLoc ? await this.getRpLocalization(gameAppId) : undefined;
      if (this.generation !== gen) return;
      rpText = formatLocalizedRichPresence(kv, locMap);
    }

    if (sid64 === this.steamId64) {
      if (playerName) this.personaName = playerName;
      if (!this.callbacks.isRichPresenceEnabled()) return;
      const ignoredApps = this.callbacks.getIgnoredApps();
      if (!gameAppId || isIgnoredApp(gameAppId, gameName, ignoredApps)) {
        this.selfRichPresence = null;
        return;
      }
      if (rpText) {
        const prevText = this.selfRichPresence?.text ?? '';
        const prevApp = this.selfRichPresence?.appid ?? '';
        const next: CmRichPresence = {
          appid: gameAppId,
          gameName,
          text: rpText,
          updatedAt: Date.now(),
        };
        this.selfRichPresence = next;
        if (rpText !== prevText || gameAppId !== prevApp) {
          this.callbacks.onSelfRichPresence?.(next);
        }
      }
      return;
    }

    const prev = this.friends.get(sid64);
    const nickname = this.friendNicknames.get(sid64) ?? prev?.nickname ?? '';
    const resolvedGameName =
      gameName || (gameAppId && gameAppId === prev?.gameAppId ? prev.gameName : '');
    const next: CmFriendInfo = {
      steamId64: sid64,
      name: playerName || prev?.name || sid64,
      nickname,
      stateCode,
      state: PERSONA_STATE_TEXT[stateCode] ?? '未知',
      gameAppId,
      gameName: resolvedGameName,
      richPresence: rpText,
    };
    this.friends.set(sid64, next);

    if (!this.friendsBaselineReady) return;
    const squadTargets = parseTargetList(this.callbacks.getSquadFriends());
    if (!matchesFriendTarget(next, squadTargets)) return;

    const event = detectSquadTransition(
      prev,
      { ...next, name: formatFriendDisplayName(next) },
      this.callbacks.getIgnoredApps(),
    );
    if (!event) return;

    const cooldownKey = `${event.steamId64}:${event.kind}:${event.gameAppId}`;
    const lastAt = this.squadCooldowns.get(cooldownKey) ?? 0;
    const now = Date.now();
    if (now - lastAt < SQUAD_COOLDOWN_MS) return;
    this.squadCooldowns.set(cooldownKey, now);
    this.callbacks.onSquadActivity?.(event);
  }

  /** 根据最近聊天活跃度自适应排期下一次私聊轮询（热聊期 3s，空闲 10s）。 */
  private scheduleNextChatPoll(gen: number, immediateMs?: number): void {
    if (this.chatTimer) {
      clearTimeout(this.chatTimer);
      this.chatTimer = null;
    }
    if (this.generation !== gen || !this.connected) return;
    const isHot = this.lastChatActivityAt > 0 && Date.now() - this.lastChatActivityAt < CHAT_ACTIVE_WINDOW_MS;
    const delay = immediateMs ?? (isHot ? CHAT_POLL_ACTIVE_MS : CHAT_POLL_IDLE_MS);
    this.chatTimer = setTimeout(() => {
      this.chatTimer = null;
      if (this.generation !== gen || !this.connected) return;
      if (!this.callbacks.isFriendChatEnabled?.()) {
        this.scheduleNextChatPoll(gen);
        return;
      }
      void this.pollFriendMessages(gen).finally(() => {
        if (this.generation === gen && this.connected) {
          this.scheduleNextChatPoll(gen);
        }
      });
    }, delay);
  }

  private pruneBotSent(now = Date.now()): void {
    this.botSentFingerprints = this.botSentFingerprints.filter((item) => now - item.sentAt <= BOT_SENT_TTL_MS);
    if (this.botSentFingerprints.length > MAX_BOT_SENT_RECORDS) {
      this.botSentFingerprints.splice(0, this.botSentFingerprints.length - MAX_BOT_SENT_RECORDS);
    }
  }

  private rememberAssistantMsgKey(key: string): void {
    this.assistantMsgKeys.add(key);
    if (this.assistantMsgKeys.size > MAX_ASSISTANT_MSG_KEYS) {
      const oldest = this.assistantMsgKeys.values().next().value;
      if (oldest) this.assistantMsgKeys.delete(oldest);
    }
  }

  /**
   * 判定一条来自当前账号（accId === selfAccId）的 Steam 私聊是助手通过 steam_chat_send 发出的，
   * 还是伙伴本人在 Steam 客户端手动输入的。
   * consume=true（轮询消费）时会消耗一次指纹，防止同名短句被重复归为助手。
   */
  classifySelfMessage(
    steamId64: string,
    text: string,
    tsSec: number,
    ordinal: number,
    opts: { consume?: boolean } = {},
  ): 'assistant' | 'partner' {
    const msgKey = `${steamId64}:${tsSec}:${ordinal}`;
    if (this.assistantMsgKeys.has(msgKey)) return 'assistant';
    const now = Date.now();
    this.pruneBotSent(now);
    const norm = normalizeChatText(text);
    const atMs = tsSec > 0 ? tsSec * 1000 : now;
    const hit = this.botSentFingerprints.find(
      (fp) =>
        fp.steamId64 === steamId64 &&
        fp.normalized === norm &&
        (!opts.consume || !fp.consumed) &&
        Math.abs(atMs - fp.sentAt) <= 3 * 60_000,
    );
    if (hit) {
      if (opts.consume) {
        hit.consumed = true;
        if (tsSec > 0) this.rememberAssistantMsgKey(msgKey);
      }
      return 'assistant';
    }
    return 'partner';
  }

  /** 纯 HTTPS 轮询好友私聊新消息（首次只建水位线，绝不把老聊天当新消息播报）。 */
  private async pollFriendMessages(gen: number): Promise<void> {
    if (this.chatPolling || this.generation !== gen || !this.steamId64) return;
    this.chatPolling = true;
    try {
      const sinceParam = this.chatBaselineReady && this.chatPollSince > 0
        ? `&lastmessage_since=${Math.max(0, this.chatPollSince - 2)}`
        : '';
      const data = await this.steamWebGet<ActiveMessageSessionsApiResponse>(
        gen,
        (tok) =>
          `https://api.steampowered.com/IFriendMessagesService/GetActiveMessageSessions/v1/?access_token=${encodeURIComponent(tok)}&only_sessions_with_messages=1${sinceParam}`,
        10_000,
      );
      if (!data?.response || this.generation !== gen) return;
      const sessions = data.response.message_sessions ?? [];

      if (!this.chatBaselineReady) {
        let maxTs = Math.floor(Date.now() / 1000);
        for (const s of sessions) {
          const sid64 = accountIdToSteamId64(s.accountid_friend ?? 0);
          const lastMsg = Number(s.last_message ?? 0);
          if (sid64 && lastMsg > 0) {
            this.chatSessionWatermarks.set(sid64, { ts: lastMsg, ordinal: Number.MAX_SAFE_INTEGER });
            if (lastMsg > maxTs) maxTs = lastMsg;
          }
        }
        this.chatPollSince = maxTs;
        this.chatBaselineReady = true;
        return;
      }

      const selfAccId = steamId64ToAccountId(this.steamId64);
      let nextSince = this.chatPollSince;
      let sawAnyNew = false;
      for (const s of sessions) {
        if (this.generation !== gen) return;
        const sid64 = accountIdToSteamId64(s.accountid_friend ?? 0);
        const lastMsg = Number(s.last_message ?? 0);
        if (!sid64 || lastMsg <= 0) continue;
        const prevWm = this.chatSessionWatermarks.get(sid64) ?? { ts: this.chatPollSince, ordinal: Number.MAX_SAFE_INTEGER };
        // 同秒多条消息（ordinal 递增）可能保持相同 last_message，热聊期放宽 >= 判断并靠 seenChatKeys 严格去重
        if (lastMsg < prevWm.ts) continue;
        if (lastMsg === prevWm.ts && prevWm.ordinal === Number.MAX_SAFE_INTEGER) continue;

        const hist = await this.steamWebGet<RecentMessagesApiResponse>(
          gen,
          (tok) =>
            `https://api.steampowered.com/IFriendMessagesService/GetRecentMessages/v1/?access_token=${encodeURIComponent(tok)}&steamid1=${encodeURIComponent(this.steamId64)}&steamid2=${encodeURIComponent(sid64)}&count=20&rtime32_start_time=${Math.max(0, prevWm.ts - 2)}`,
          10_000,
        );
        if (this.generation !== gen) return;
        const msgs = [...(hist?.response?.messages ?? [])].sort(
          (a, b) => Number(a.timestamp ?? 0) - Number(b.timestamp ?? 0) || Number(a.ordinal ?? 0) - Number(b.ordinal ?? 0),
        );

        let maxTs = prevWm.ts;
        let maxOrd = prevWm.ordinal;
        for (const m of msgs) {
          const ts = Number(m.timestamp ?? 0);
          const ord = Number(m.ordinal ?? 0);
          const text = (m.message ?? '').trim();
          if (!text || ts <= 0) continue;
          if (ts < prevWm.ts || (ts === prevWm.ts && ord <= prevWm.ordinal)) continue;
          if (ts > maxTs || (ts === maxTs && ord > maxOrd)) {
            maxTs = ts;
            maxOrd = ord;
          }
          const accId = Number(m.accountid ?? 0);
          const at = ts * 1000;
          const dedupeKey = `${sid64}:${accId}:${ts}:${ord}:${text.slice(0, 48)}`;
          if (this.seenChatKeys.has(dedupeKey)) continue;
          this.rememberSeenChatKey(dedupeKey);
          sawAnyNew = true;

          if (accId === selfAccId) {
            const role = this.classifySelfMessage(sid64, text, ts, ord, { consume: true });
            const hitFriend = this.friends.get(sid64);
            const friendName = hitFriend ? formatFriendDisplayName(hitFriend) : sid64;
            if (role === 'assistant') {
              // 助手刚通过 steam_chat_send 发出的回声：只做历史标签归档，不伪装成伙伴发言再次推送
              continue;
            }
            this.appendChatHistory({
              steamId64: sid64,
              senderName: '伙伴本人',
              fromSelf: true,
              senderRole: 'partner',
              message: text,
              at,
            });
            this.callbacks.onPartnerMessage?.({ steamId64: sid64, friendName, message: text, at });
          } else {
            this.ingestIncomingFriendMessage(sid64, text, at, ord);
          }
        }
        if (lastMsg > maxTs) {
          maxTs = lastMsg;
          maxOrd = -1;
        }
        this.chatSessionWatermarks.set(sid64, { ts: maxTs, ordinal: maxOrd });
        if (maxTs > nextSince) nextSince = maxTs;
      }
      this.chatPollSince = nextSince;
      if (sawAnyNew) {
        this.lastChatActivityAt = Date.now();
      }
    } finally {
      this.chatPolling = false;
    }
  }

  /** 纯 HTTPS 轮询 Steam 社区通知（礼物、好友申请、库存掉落、社区留言）。 */
  private async pollNotifications(gen: number): Promise<void> {
    if (this.notifyPolling || this.generation !== gen) return;
    this.notifyPolling = true;
    try {
      const data = await this.steamWebGet<SteamNotificationsApiResponse>(
        gen,
        (tok) =>
          `https://api.steampowered.com/ISteamNotificationService/GetSteamNotifications/v1/?access_token=${encodeURIComponent(tok)}&include_read=0`,
        10_000,
      );
      if (!data?.response || this.generation !== gen) return;
      const list = data.response.notifications ?? [];

      if (!this.notifyBaselineReady) {
        for (const n of list) {
          const id = String(n.notification_id ?? '');
          if (id) this.seenNotificationIds.add(id);
        }
        this.notifyBaselineReady = true;
        return;
      }

      for (const n of list) {
        const id = String(n.notification_id ?? '');
        if (!id || n.read || this.seenNotificationIds.has(id)) continue;
        this.seenNotificationIds.add(id);
        if (this.seenNotificationIds.size > 500) {
          const oldest = this.seenNotificationIds.values().next().value;
          if (oldest) this.seenNotificationIds.delete(oldest);
        }
        const type = Number(n.notification_type ?? 0);
        const at = n.timestamp ? Number(n.timestamp) * 1000 : Date.now();
        if (type === 2) {
          this.callbacks.onNotification?.({ kind: 'gift', external: true, summary: '收到一份新的 Steam 礼物通知', at });
        } else if (type === 3) {
          this.callbacks.onNotification?.({ kind: 'comment', external: true, summary: 'Steam 社区收到一条新的留言/回复', at });
        } else if (type === 4) {
          this.callbacks.onNotification?.({ kind: 'item_drop', external: false, summary: 'Steam 库存新增了一件物品（卡牌/饰品/掉落）', at });
        } else if (type === 5) {
          this.callbacks.onNotification?.({ kind: 'friend_request', external: true, summary: '收到一条新的 Steam 好友申请', at });
        }
      }
    } finally {
      this.notifyPolling = false;
    }
  }

  /** 低频检查 GetOwnedGames 增量，发现账号新增游戏授权。 */
  private async pollOwnedGamesForPurchases(gen: number): Promise<void> {
    if (this.generation !== gen || !this.steamId64) return;
    const accessToken = await this.getAccessToken();
    if (!accessToken || this.generation !== gen) return;
    try {
      const owned = await fetchOwnedGames({
        apiKey: '',
        accessToken,
        steamId: this.steamId64,
        timeoutMs: 12_000,
      });
      if (!owned || this.generation !== gen) return;
      const ids = owned.map((g) => Number(g.appid)).filter((n) => Number.isInteger(n) && n > 0);
      const { nextKnown, added } = diffNewLicensePackages(this.knownOwnedAppIds, ids);
      this.knownOwnedAppIds = nextKnown;
      if (added.length === 0) return;

      const byId = new Map(owned.map((g) => [Number(g.appid), g.name]));
      const ignored = this.callbacks.getIgnoredApps();
      const apps = added
        .map((id) => ({ appid: String(id), name: (byId.get(id) ?? '').trim() || `appid ${id}` }))
        .filter((a) => !isIgnoredApp(a.appid, a.name, ignored));
      if (apps.length > 0) {
        this.callbacks.onPurchase?.({ packageIds: added, apps });
      }
    } catch {
      // 忽略单次巡检失败
    }
  }

  private rememberSeenChatKey(key: string): void {
    this.seenChatKeys.add(key);
    if (this.seenChatKeys.size > 500) {
      const oldest = this.seenChatKeys.values().next().value;
      if (oldest) this.seenChatKeys.delete(oldest);
    }
  }

  /** 分发收到的好友私聊消息并记入本地缓存。 */
  private ingestIncomingFriendMessage(sid64: string, text: string, at: number, ordinal: number): void {
    const key = `${sid64}:in:${Math.floor(at / 1000)}:${ordinal}:${text.slice(0, 48)}`;
    if (this.seenChatKeys.has(key)) return;
    this.rememberSeenChatKey(key);
    const hitFriend = this.friends.get(sid64);
    const senderName = hitFriend ? formatFriendDisplayName(hitFriend) : sid64;
    this.appendChatHistory({ steamId64: sid64, senderName, fromSelf: false, senderRole: 'friend', message: text, at });
    this.callbacks.onFriendMessage?.({ steamId64: sid64, senderName, message: text, at });
  }

  private appendChatHistory(record: CmChatRecord): void {
    const list = this.chatHistory.get(record.steamId64) ?? [];
    list.push(record);
    if (list.length > CHAT_HISTORY_LIMIT) list.splice(0, list.length - CHAT_HISTORY_LIMIT);
    this.chatHistory.set(record.steamId64, list);
  }

  /**
   * 发出好友私聊：
   *  - 若本机已配置并连接 Millennium 桥接插件，则通过本机 PC Steam 既有连接直接发送（不另建长连接、不顶号）；
   *  - 否则保留纯 HTTPS 共存模式，返回拟好的回复草稿供伙伴在本机 Steam 手动发送。
   */
  async sendFriendMessage(target: string, message: string): Promise<{ ok: true; friend: CmFriendInfo } | { ok: false; error: string }> {
    if (!this.connected) {
      return { ok: false, error: '未登录 Steam 网页接口（请先在「账号登录（高风险）」页签扫码登录）。' };
    }
    const text = message.trim();
    if (!text) return { ok: false, error: '消息内容不能为空。' };
    const resolved = this.resolveFriend(target, { requireKnown: true });
    if (!resolved.ok) return resolved;

    if (this.callbacks.sendViaBridge) {
      // 发送前先预登记助手指纹，防止轮询在桥接回执返回前的极短窗口里把助手回声误判成伙伴本人发言
      const fp: BotSentFingerprint = {
        id: ++this.botSentSeq,
        steamId64: resolved.friend.steamId64,
        normalized: normalizeChatText(text),
        sentAt: Date.now(),
        consumed: false,
      };
      this.botSentFingerprints.push(fp);
      this.pruneBotSent();

      const bridgeRes = await this.callbacks.sendViaBridge(resolved.friend.steamId64, text, this.steamId64);
      if (bridgeRes.ok) {
        const now = Date.now();
        fp.sentAt = now;
        this.lastChatActivityAt = now;
        this.appendChatHistory({
          steamId64: resolved.friend.steamId64,
          senderName: '你(助手)',
          fromSelf: true,
          senderRole: 'assistant',
          message: text,
          at: now,
        });
        // 刚发完私聊切入热聊轮询（3s），更快拿到对方回复
        this.scheduleNextChatPoll(this.generation, CHAT_POLL_ACTIVE_MS);
        return { ok: true, friend: resolved.friend };
      }
      // 发送失败撤销预登记指纹
      this.botSentFingerprints = this.botSentFingerprints.filter((item) => item.id !== fp.id);
      return {
        ok: false,
        error: `${bridgeRes.error} 回复草稿（发给 ${formatFriendDisplayName(resolved.friend)}）：${text}`,
      };
    }

    return {
      ok: false,
      error: `未配置本机 Millennium 发信桥接（可在「账号登录（高风险）」页签配置）。回复草稿（发给 ${formatFriendDisplayName(resolved.friend)}）：${text}`,
    };
  }

  /** 读某位好友的最近私聊记录（纯 HTTPS `IFriendMessagesService/GetRecentMessages/v1/`，区分好友/伙伴本人/助手）。 */
  async getFriendChatHistory(target: string, limit = 10): Promise<{ ok: true; friend: CmFriendInfo; records: CmChatRecord[] } | { ok: false; error: string }> {
    const resolved = this.resolveFriend(target);
    if (!resolved.ok) return resolved;
    const sid64 = resolved.friend.steamId64;
    const local = this.chatHistory.get(sid64) ?? [];
    if (!this.connected || !this.steamId64) {
      return { ok: true, friend: resolved.friend, records: local.slice(-limit) };
    }
    const gen = this.generation;
    try {
      const hist = await this.steamWebGet<RecentMessagesApiResponse>(
        gen,
        (tok) =>
          `https://api.steampowered.com/IFriendMessagesService/GetRecentMessages/v1/?access_token=${encodeURIComponent(tok)}&steamid1=${encodeURIComponent(this.steamId64)}&steamid2=${encodeURIComponent(sid64)}&count=${Math.max(1, Math.min(30, limit))}`,
        10_000,
      );
      const selfAccId = steamId64ToAccountId(this.steamId64);
      const records: CmChatRecord[] = (hist?.response?.messages ?? [])
        .filter((m) => (m.message ?? '').trim())
        .map((m) => {
          const fromSelf = Number(m.accountid ?? 0) === selfAccId;
          const ts = Number(m.timestamp ?? 0);
          const ord = Number(m.ordinal ?? 0);
          const text = (m.message ?? '').trim();
          const role: ChatSenderRole = fromSelf
            ? this.classifySelfMessage(sid64, text, ts, ord, { consume: false })
            : 'friend';
          const senderName =
            role === 'assistant'
              ? '你(助手)'
              : role === 'partner'
                ? '伙伴本人'
                : formatFriendDisplayName(resolved.friend);
          return {
            steamId64: sid64,
            senderName,
            fromSelf,
            senderRole: role,
            message: text,
            at: ts > 0 ? ts * 1000 : Date.now(),
          };
        })
        .sort((a, b) => a.at - b.at)
        .slice(-limit);
      return { ok: true, friend: resolved.friend, records: records.length > 0 ? records : local.slice(-limit) };
    } catch {
      return { ok: true, friend: resolved.friend, records: local.slice(-limit) };
    }
  }

  stop(): void {
    this.generation += 1;
    if (this.presenceTimer) clearInterval(this.presenceTimer);
    if (this.chatTimer) clearTimeout(this.chatTimer);
    if (this.notifyTimer) clearInterval(this.notifyTimer);
    if (this.ownedPollTimer) clearInterval(this.ownedPollTimer);
    this.presenceTimer = null;
    this.chatTimer = null;
    this.notifyTimer = null;
    this.ownedPollTimer = null;
    this.connected = false;
    this.connecting = false;
    this.authInvalidPaused = false;
    this.nextReconnectAt = 0;
    this.consecutiveErrors = 0;
    this.activeToken = '';
    this.activeProxy = '';
    this.steamId64 = '';
    this.personaName = '';
    this.lastError = '';
    this.accessToken = '';
    this.accessTokenExpMs = 0;
    this.selfRichPresence = null;
    this.friendIds = [];
    this.friendIdsUpdatedAt = 0;
    this.friendNicknames.clear();
    this.friends.clear();
    this.friendsBaselineReady = false;
    this.knownOwnedAppIds = null;
    this.seenNotificationIds.clear();
    this.notifyBaselineReady = false;
    this.chatSessionWatermarks.clear();
    this.chatPollSince = 0;
    this.chatBaselineReady = false;
    this.lastChatActivityAt = 0;
    this.botSentFingerprints = [];
    this.assistantMsgKeys.clear();
    this.tokenRefreshingPromise = null;
    this.presencePolling = false;
    this.chatPolling = false;
    this.notifyPolling = false;
  }
}
