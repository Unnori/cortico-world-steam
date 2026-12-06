/**
 * Steam World：本机监听（开退游/会话/成就/截图）+ 可选纯 HTTPS 网页接口同步（副状态/好友与备注/私聊收件/搭子/授权/通知）+ 愿望单降价盯梢。
 */
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BlobInput, StoragePart, ToolDef, World, WorldHost, WorldWebUiDecl } from 'cortico/core/types.ts';
import type { Language } from 'cortico/core/language.ts';
import { candidateAppIds, newUnlocks, readItems, snapshotOf, type AchievementSnapshot } from './achievements.ts';
import {
  DEFAULT_FRIEND_CHAT_DEBOUNCE_SECONDS,
  resolveFriendChatTrigger,
  resolveSteamToolset,
  type SteamConfigSection,
} from './config.ts';
import { crossCheck, hasProcessFor, resetScanCache } from './cross-check.ts';
import { STEAM_EVENT_BY_TYPE } from './events.ts';
import { configuredProxy, currentProxy, setProxy } from './http.ts';
import { isIgnoredApp } from './ignore.ts';
import { createSteamI18n } from './locales/index.ts';
import { MillenniumBridgeServer } from './millennium-bridge.ts';
import { MAX_BLOB_BYTES, ScreenshotWatcher, readScreenshotBytes } from './screenshots.ts';
import { SessionStore, formatDuration } from './sessions.ts';
import {
  ITAD_SECRET_NAME,
  STEAM_ACCOUNT_PANEL_ID,
  STEAM_PANEL_ID,
  STEAM_REFRESH_TOKEN_SECRET,
  STEAM_SECRET_NAME,
  STEAM_SOCIAL_PANEL_ID,
  invokePanelScoped,
  steamConfigGroups,
} from './settings.ts';
import { SteamQrAuthManager } from './steam-auth.ts';
import { SteamCmClient, matchesFriendTarget, parseTargetList } from './steam-cm.ts';
import { detectSteamId, detectSteamPath, readInstalled, readLoginUsers, readRegistry, toAccountId, toSteamId64, type SteamConfig } from './steam-local.ts';
import { text, type SteamI18n } from './strings.ts';
import { fmtDateTime } from './time.ts';
import { STEAM_TOOL_DECLS, resolveActiveToolNames, steamTools } from './tools.ts';
import { WatchlistStore, formatDealLine } from './wishlist.ts';

const ENV_PROMPT_FILE = fileURLToPath(new URL('./ENV_PROMPT.md', import.meta.url));
const PROCESS_LIVENESS_MS = 15_000;
const RECENT_SESSION_TTL_MS = 2 * 60 * 60_000;
const FIRST_DEAL_CHECK_DELAY_MS = 60_000;

export interface SteamWorldProbes {
  currentAppId?: () => string;
  isRunning?: (appid: string) => boolean;
  now?: () => number;
  resetScanCache?: () => void;
}

export class SteamWorld implements World {
  readonly id = 'steam';

  private host: WorldHost | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private kickoff: ReturnType<typeof setTimeout> | null = null;
  private dealTimer: ReturnType<typeof setTimeout> | null = null;

  private lastAppId = '';
  private lastRegistryAppId = '';
  private runningStartedAt = 0;
  private lastLivenessCheckAt = 0;
  private staleRegistryAppId = '';
  private recentSessions = new Map<string, { startedAt: number; endedAt: number }>();
  private ticking = false;
  private checkingDeals = false;
  private lastDeliveredChatMode = '';
  private pendingFriendBursts = new Map<
    string,
    {
      senderName: string;
      items: Array<{ message: string; at: number }>;
      firstAt: number;
      timer: ReturnType<typeof setTimeout> | null;
    }
  >();
  private achievementBaseline = new Map<string, AchievementSnapshot>();

  private readonly i18n: SteamI18n;
  private readonly sessions: SessionStore;
  private readonly watchlist: WatchlistStore;
  private readonly screenshots = new ScreenshotWatcher();
  private readonly cm: SteamCmClient;
  private readonly qrAuth: SteamQrAuthManager;
  private readonly bridge: MillenniumBridgeServer;

  constructor(
    private readonly cfg: SteamConfigSection,
    private readonly timezone: string,
    private readonly secret: (name: string) => string = () => '',
    private readonly storeSecret: (name: string, value: string) => void = () => {},
    private readonly botDir: string = '',
    private readonly dataDir: string = '',
    private readonly probes: SteamWorldProbes = {},
    private readonly persistCfg: (patch: Partial<SteamConfigSection>) => void = () => {},
  ) {
    this.i18n = createSteamI18n(dataDir);
    this.sessions = SessionStore.inDir(dataDir);
    this.watchlist = WatchlistStore.inDir(dataDir);
    this.bridge = new MillenniumBridgeServer(() => this.identity().steamPath);

    this.cm = new SteamCmClient(dataDir, {
      getIgnoredApps: () => this.cfg.ignoredApps ?? '',
      getSquadFriends: () => this.cfg.squadFriends ?? '',
      isRichPresenceEnabled: () => this.cfg.richPresenceEnabled !== false,
      isPurchaseEnabled: () => this.cfg.purchaseReachOut !== false,
      isCommunityNotifyEnabled: () => this.cfg.communityNotify === true,
      isFriendChatEnabled: () => this.cfg.friendChatMode === 'relay' || this.cfg.friendChatMode === 'auto',
      onRefreshToken: (newToken) => {
        try {
          this.storeSecret(STEAM_REFRESH_TOKEN_SECRET, newToken);
        } catch {
          // 写盘失败不影响当前会话
        }
      },
      onSelfRichPresence: (rp) => {
        this.promptNowCache = null;
        this.sessions.setRichPresence(rp.appid, rp.text);
      },
      onPurchase: (ev) => this.handlePurchase(ev.apps),
      onSquadActivity: (ev) => this.handleSquadActivity(ev),
      onFriendMessage: (ev) => this.handleFriendMessage(ev),
      onPartnerMessage: (ev) => this.handlePartnerMessage(ev),
      onNotification: (ev) => this.handleNotification(ev),
      sendViaBridge: (steamId64, message, selfSteamId64) =>
        this.bridge.sendFriendMessage(steamId64, message, selfSteamId64),
    });

    this.qrAuth = new SteamQrAuthManager(({ refreshToken }) => {
      try {
        this.storeSecret(STEAM_REFRESH_TOKEN_SECRET, refreshToken);
      } catch {
        // ignore
      }
      this.identityCache = null;
      this.promptAccountCache = null;
      // 用户在隔离页签主动完成扫码登录，明确启用纯 HTTPS 网页接口同步
      this.cfg.cmEnabled = true;
      this.persistCfg({ cmEnabled: true });
      setProxy(this.cfg.proxy);
      this.cm.connect(refreshToken, { force: true });
    });
  }

  private apiKey(): string {
    const fromSecret = (this.secret(STEAM_SECRET_NAME) ?? '').trim();
    if (fromSecret) return fromSecret;
    return (this.cfg.apiKey ?? '').trim();
  }

  private itadKey(): string {
    return (this.secret(ITAD_SECRET_NAME) ?? '').trim();
  }

  private refreshToken(): string {
    return (this.secret(STEAM_REFRESH_TOKEN_SECRET) ?? '').trim();
  }

  envPromptVars(): Record<string, string> {
    return {
      'steam.now': this.promptNow(),
      'steam.account': this.promptAccount(),
      'steam.capabilities': this.promptCapabilities(),
      'steam.chat_mode': this.promptChatMode(),
    };
  }

  private promptCapabilities(): string {
    const mode = resolveSteamToolset(this.cfg.toolset);
    const notes: string[] = [];
    if (mode === 'minimal') {
      notes.push('工具集：minimal（仅注册 steam_now，不提供库/价格/好友等额外查询工具）');
    } else if (mode === 'full') {
      notes.push('工具集：full（兜底模式，注册全部 14 个工具，未开启隐私项调用时拦回）');
    }
    if (this.cfg.screenshotReachOut === true) {
      notes.push('本地截图已开启（仅陈述原图实际内容，不念路径，不断言触发按键，未附原图如实说明）');
    }
    if (this.cfg.friendsEnabled === true || parseTargetList(this.cfg.squadFriends).length > 0) {
      notes.push('好友与搭子感知已开启（查搭子动态调 steam_friends，已自动置顶并带备注）');
    }
    if (notes.length === 0) return '';
    return `${notes.join('；')}。`;
  }

  private promptChatMode(): string {
    const mode = this.cfg.friendChatMode ?? 'off';
    if (mode !== 'relay' && mode !== 'auto') return '';
    const allowlist = parseTargetList(this.cfg.friendChatAllowlist);
    const scope = allowlist.length > 0 ? `（仅限白名单 ${allowlist.length} 位好友）` : '';
    const st = this.bridge.status();
    const canDirectSend = st.bridgeOnline && st.friendsReady;
    const delivery = canDirectSend
      ? '本机 Millennium 桥接在线，可直发私聊'
      : st.pluginInstalled
        ? '本机 Millennium 桥接离线，暂仅生成草稿'
        : '未配置本机 Millennium 桥接插件，暂仅生成草稿';
    const speakers = '发言区分：[Steam私聊]=好友、[本人在Steam发给 ...]/本人=用户客户端插话、你(助手)=助手经 steam_chat_send 发出；状态变动以内部事件 [Steam 私聊当前状态] 为准';
    if (mode === 'relay') {
      return `好友私聊模式：relay${scope}（${delivery}）— 先转述给用户，绝不擅自回复；代回须先经 steam_chat_send 生成草稿，待用户明确同意后再于后续轮次带同一 confirm_token 发出。${speakers}。`;
    }
    if (canDirectSend) {
      return `好友私聊模式：auto${scope}（${delivery}）— 已开启自动回复，命中范围的好友私聊可直接调 steam_chat_send 回复（涉钱款、隐私或重要约定仍先确认）。${speakers}。`;
    }
    return `好友私聊模式：auto${scope}（${delivery}）— 暂无法直发，可先转述给用户或生成草稿。${speakers}。`;
  }

  private localCfg(): SteamConfig {
    return {
      steamPath: (this.cfg.steamPath ?? '').trim(),
      steamId: (this.cfg.steamId ?? '').trim(),
      apiKey: '',
      timeoutMs: Number(this.cfg.timeoutMs) > 0 ? Number(this.cfg.timeoutMs) : 12000,
    };
  }

  private identityCfgKey(): string {
    return `${(this.cfg.steamPath ?? '').trim()}|${(this.cfg.steamId ?? '').trim()}|${(this.cfg.ignoredApps ?? '').trim()}`;
  }

  private identityCache: { at: number; cfgKey: string; steamPath: string; accountId: string } | null = null;

  private identity(): { steamPath: string; accountId: string } {
    const cfgKey = this.identityCfgKey();
    if (this.identityCache && this.identityCache.cfgKey === cfgKey && Date.now() - this.identityCache.at < 10 * 60_000) {
      return this.identityCache;
    }
    let steamPath = '';
    let accountId = '';
    try {
      const local = this.localCfg();
      steamPath = detectSteamPath(local);
      accountId = toAccountId(detectSteamId(local, steamPath));
    } catch {
      // 读不到当空
    }
    this.identityCache = { at: Date.now(), cfgKey, steamPath, accountId };
    return this.identityCache;
  }

  private promptNowCache: { at: number; cfgKey: string; text: string } | null = null;

  private promptNow(): string {
    const cfgKey = this.identityCfgKey();
    if (this.promptNowCache && this.promptNowCache.cfgKey === cfgKey && Date.now() - this.promptNowCache.at < 60_000) {
      return this.promptNowCache.text;
    }
    let out = '';
    try {
      const { steamPath } = this.identity();
      if (steamPath) {
        const registryAppId = readRegistry().appid;
        const check = crossCheck({
          steamPath,
          registryAppId: registryAppId === '0' ? '' : registryAppId,
          ignoredApps: this.cfg.ignoredApps,
        });
        if (check.verdict !== 'idle' && check.verdict !== 'stale') {
          const appid = check.registryAppId || check.processes[0]?.appid || '';
          const name = appid ? readInstalled(steamPath).get(appid)?.name ?? '' : '';
          if (name && !isIgnoredApp(appid, name, this.cfg.ignoredApps)) {
            // 不往系统前缀注入按分钟跳动的本局时长以保 KV Cache，实时时长由 steam_now 工具与退游事件提供
            const rp = this.cm.getSelfRichPresence();
            out = rp && rp.appid === appid && rp.text ? `当前正在玩 ${name}（${rp.text}）。` : `当前正在玩 ${name}。`;
          }
        }
      }
    } catch {
      // 不阻塞前缀组装
    }
    this.promptNowCache = { at: Date.now(), cfgKey, text: out };
    return out;
  }

  private promptAccountCache: { at: number; cfgKey: string; text: string } | null = null;

  private promptAccount(): string {
    const cfgKey = this.identityCfgKey();
    if (
      this.promptAccountCache &&
      this.promptAccountCache.cfgKey === cfgKey &&
      Date.now() - this.promptAccountCache.at < 10 * 60_000
    ) {
      return this.promptAccountCache.text;
    }
    let out = '';
    try {
      const cmName = this.cm.status(false).personaName;
      if (cmName) {
        out = `Steam 昵称：${cmName}。`;
      } else {
        const { steamPath, accountId } = this.identity();
        if (steamPath && accountId) {
          const steamId64 = toSteamId64(accountId);
          const mine = readLoginUsers(steamPath).find((user) => user.steamId64 === steamId64);
          if (mine?.personaName) out = `Steam 昵称：${mine.personaName}。`;
        }
      }
    } catch {
      // 同上
    }
    this.promptAccountCache = { at: Date.now(), cfgKey, text: out };
    return out;
  }

  async start(host: WorldHost): Promise<void> {
    this.host = host;
    setProxy(this.cfg.proxy);
    if (this.timer) return;

    const now = this.nowMs();
    const { steamPath, accountId } = this.identity();
    const installed = steamPath ? readInstalled(steamPath) : new Map<string, { name: string; dir: string }>();

    // 开局核对真正运行且不在忽略名单里的游戏
    const reg = this.currentAppId();
    this.lastRegistryAppId = reg;
    const regIgnored = reg ? isIgnoredApp(reg, installed.get(reg)?.name, this.cfg.ignoredApps) : false;
    if (reg && !regIgnored && this.isRunning(reg)) {
      this.lastAppId = reg;
      this.runningStartedAt = now;
      this.staleRegistryAppId = '';
      this.sessions.start(reg, installed.get(reg)?.name ?? '', now);
      this.ensureAchievementBaseline(reg);
    } else {
      this.lastAppId = '';
      this.runningStartedAt = 0;
      this.staleRegistryAppId = reg;
      if (this.sessions.active()) this.sessions.finish(now);
    }
    this.lastLivenessCheckAt = now;

    // 静默建成就与截图基线
    if (this.cfg.achievementReachOut !== false) {
      try {
        this.checkAchievements(true);
      } catch {
        // 跳过
      }
    }
    if (steamPath && accountId) {
      this.screenshots.seed(steamPath, accountId);
    }

    // 仅在显式开启 cmEnabled 且已有扫码 refreshToken 时启动纯 HTTPS 同步
    const token = this.refreshToken();
    if (token && this.cfg.cmEnabled === true) {
      this.cm.connect(token);
    }

    // 仅在用户此前已主动安装并启用本机 Millennium 桥接插件时启动回环监听（绝不自动修改 Millennium 目录）
    void this.bridge.startIfInstalled().catch(() => {});

    const intervalMs = this.pollMs();
    this.timer = setInterval(() => this.tick(), intervalMs);
    if (intervalMs > 3000) {
      this.kickoff = setTimeout(() => {
        this.kickoff = null;
        this.tick();
      }, 3000);
    }

    // 延迟启动降价巡检，避免阻塞启动
    this.scheduleNextDealCheck(FIRST_DEAL_CHECK_DELAY_MS);
  }

  private pollMs(): number {
    const raw = Number(this.cfg.pollSeconds);
    const seconds = Number.isFinite(raw) && raw >= 1 ? Math.min(30, Math.trunc(raw)) : 3;
    return seconds * 1000;
  }

  private dealIntervalMs(): number {
    const raw = Number(this.cfg.dealCheckHours);
    const hours = Number.isFinite(raw) && raw >= 1 ? Math.min(24, Math.trunc(raw)) : 6;
    return hours * 3_600_000;
  }

  private scheduleNextDealCheck(delayMs: number): void {
    if (this.dealTimer) clearTimeout(this.dealTimer);
    if (!this.host) return;
    this.dealTimer = setTimeout(() => {
      this.dealTimer = null;
      void this.runDealCheck().finally(() => {
        if (this.host) this.scheduleNextDealCheck(this.dealIntervalMs());
      });
    }, delayMs);
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    if (this.kickoff) clearTimeout(this.kickoff);
    if (this.dealTimer) clearTimeout(this.dealTimer);
    this.timer = null;
    this.kickoff = null;
    this.dealTimer = null;
    this.qrAuth.cancel();
    this.cm.stop();
    await this.bridge.stop();
    for (const burst of this.pendingFriendBursts.values()) {
      if (burst.timer) clearTimeout(burst.timer);
    }
    this.pendingFriendBursts.clear();
    this.lastDeliveredChatMode = '';
    this.host = null;
  }

  /** 会话交接/压缩完成后重置已投递私聊状态标记，确保新会话首条私聊能同步当前实时模式。 */
  onHandoffEnded(): void {
    this.lastDeliveredChatMode = '';
  }

  private storageParts(language: Language): StoragePart[] {
    const t = text(language, this.i18n);
    const pricesFile = this.dataDir ? join(this.dataDir, 'steam-prices.json') : '';
    const cmDir = this.dataDir ? join(this.dataDir, 'steam-cm') : '';
    return [
      {
        key: 'steam-prices',
        label: t.storagePrices,
        kind: pricesFile ? 'disk' : 'memory',
        ...(pricesFile ? { location: pricesFile } : {}),
        stat: () => (pricesFile && existsSync(pricesFile) ? t.storagePricesHasData : t.storagePricesEmpty),
        clear: () => {
          if (!pricesFile || !existsSync(pricesFile)) return t.storagePricesAlreadyEmpty;
          rmSync(pricesFile, { force: true });
          return t.storagePricesCleared;
        },
      },
      {
        key: 'steam-sessions',
        label: t.storageSessions,
        kind: this.sessions.path ? 'disk' : 'memory',
        ...(this.sessions.path ? { location: this.sessions.path } : {}),
        stat: () => this.sessions.stat(),
        clear: () => this.sessions.clear(),
      },
      {
        key: 'steam-watchlist',
        label: t.storageWatchlist,
        kind: this.watchlist.path ? 'disk' : 'memory',
        ...(this.watchlist.path ? { location: this.watchlist.path } : {}),
        stat: () => this.watchlist.stat(),
        clear: () => this.watchlist.clear(),
      },
      {
        key: 'steam-cm',
        label: t.storageCmCache,
        kind: cmDir ? 'disk' : 'memory',
        ...(cmDir ? { location: cmDir } : {}),
        stat: () => {
          if (!cmDir || !existsSync(cmDir)) return t.storageCmEmpty;
          try {
            const count = readdirSync(cmDir).length;
            return count > 0 ? t.storageCmCount(count) : t.storageCmEmpty;
          } catch {
            return t.storageCmExists;
          }
        },
        clear: () => {
          if (!cmDir || !existsSync(cmDir)) return t.storageCmAlreadyEmpty;
          rmSync(cmDir, { recursive: true, force: true });
          return t.storageCmCleared;
        },
      },
    ];
  }

  webUi(language: Language = 'zh'): WorldWebUiDecl {
    const t = text(language, this.i18n);
    const hasKey = Boolean(this.apiKey());
    const hasItad = Boolean(this.itadKey());
    const hasToken = Boolean(this.refreshToken());
    const cmOn = this.cfg.cmEnabled === true;
    const cmStat = this.cm.status(hasToken);
    const toolsetMode = resolveSteamToolset(this.cfg.toolset);
    const activeTools = resolveActiveToolNames(this.cfg);
    setProxy(this.cfg.proxy);
    const effProxy = currentProxy();
    const rawProxy = configuredProxy();

    return {
      label: t.moduleLabel,
      lamps: [
        cmStat.connected
          ? { label: t.cmAuth, state: 'online' as const, hint: `${t.cmConnected}${cmStat.personaName ? ` (${cmStat.personaName})` : ''}` }
          : cmStat.connecting
            ? { label: t.cmAuth, state: 'loading' as const, hint: t.cmConnecting }
            : { label: t.cmAuth, state: 'offline' as const, hint: !cmOn ? t.cmDisabled : cmStat.lastError || t.cmOffline },
        {
          label: t.proxy,
          state: effProxy ? ('online' as const) : ('offline' as const),
          hint: effProxy ? `${rawProxy === 'auto' ? t.proxyAuto : rawProxy} → ${effProxy}` : t.proxyDirect,
        },
        hasKey
          ? { label: t.apiKey, state: 'online' as const, hint: t.apiKeySet }
          : { label: t.apiKey, state: 'offline' as const, hint: t.apiKeyUnset },
        hasItad
          ? { label: t.itadKey, state: 'online' as const, hint: t.itadKeySet }
          : { label: t.itadKey, state: 'offline' as const, hint: t.itadKeyUnset },
      ],
      badges: [
        {
          label: t.toolset,
          value: t.toolsetBadge(toolsetMode, activeTools.length, STEAM_TOOL_DECLS.length),
          tone: toolsetMode === 'minimal' ? ('plain' as const) : ('on' as const),
        },
        cmStat.connected
          ? { label: t.cmAuth, value: cmStat.personaName || t.cmConnected, tone: 'on' as const }
          : { label: t.cmAuth, value: !cmOn ? t.cmDisabled : hasToken ? t.cmConnecting : t.cmOfflineBadge, tone: 'off' as const },
        effProxy
          ? { label: t.proxy, value: effProxy, tone: 'on' as const }
          : { label: t.proxy, value: t.proxyDirect, tone: 'plain' as const },
        hasItad
          ? { label: t.itadKey, value: t.itadKeySet, tone: 'on' as const }
          : { label: t.itadKey, value: t.itadKeyUnsetBadge, tone: 'off' as const },
      ],
      panels: [
        {
          id: STEAM_PANEL_ID,
          title: t.panelProxyKeysTitle,
          description: t.panelProxyKeysDesc,
          getMethods: ['status'],
        },
        {
          id: STEAM_ACCOUNT_PANEL_ID,
          title: t.panelAccountTitle,
          description: t.panelAccountDesc,
          getMethods: ['status'],
        },
        {
          id: STEAM_SOCIAL_PANEL_ID,
          title: t.panelSocialTitle,
          description: t.panelSocialDesc,
          getMethods: ['status'],
        },
      ],
      invoke: async (panel, method, args) =>
        invokePanelScoped(
          panel,
          {
            secret: this.secret,
            storeSecret: this.storeSecret,
            envFile: () => (this.botDir ? join(this.botDir, '.env') : ''),
            getProxy: () => this.cfg.proxy ?? 'auto',
            saveProxy: (val) => {
              this.cfg.proxy = val;
              this.persistCfg({ proxy: val });
            },
            getSquadFriends: () => this.cfg.squadFriends ?? '',
            saveSquadFriends: (val) => {
              this.cfg.squadFriends = val;
              this.persistCfg({ squadFriends: val });
            },
            getFriendChatAllowlist: () => this.cfg.friendChatAllowlist ?? '',
            saveFriendChatAllowlist: (val) => {
              this.cfg.friendChatAllowlist = val;
              this.persistCfg({ friendChatAllowlist: val });
            },
            getPrivacy: () => ({
              cmEnabled: this.cfg.cmEnabled === true,
              screenshotReachOut: this.cfg.screenshotReachOut === true,
              friendsEnabled: this.cfg.friendsEnabled === true,
              friendChatMode: this.cfg.friendChatMode ?? 'off',
              communityNotify: this.cfg.communityNotify === true,
            }),
            getToolsetSummary: () => {
              const active = resolveActiveToolNames(this.cfg);
              return {
                mode: resolveSteamToolset(this.cfg.toolset),
                activeCount: active.length,
                totalCount: STEAM_TOOL_DECLS.length,
                activeTools: active,
              };
            },
            getLocaleOverlay: () => this.i18n.clientOverlay(language, 'panel.'),
            startQr: () => this.qrAuth.startQr(),
            pollQr: () => this.qrAuth.getSnapshot(),
            cancelQr: () => this.qrAuth.cancel(),
            cmStatus: () => this.cm.status(Boolean(this.refreshToken())),
            cmFriends: () => this.cm.getFriendsList(),
            refreshFriends: () => this.cm.refreshFriendsNow(),
            cmReconnect: () => {
              setProxy(this.cfg.proxy);
              const tok = this.refreshToken();
              if (tok && this.cfg.cmEnabled === true) this.cm.connect(tok, { force: true });
            },
            cmLogout: () => {
              this.cm.stop();
              this.promptAccountCache = null;
              this.cfg.cmEnabled = false;
              this.persistCfg({ cmEnabled: false });
            },
            bridgeStatus: () => this.bridge.status(),
            bridgeInstall: () => this.bridge.installAndStart(),
            bridgeUninstall: () => this.bridge.uninstallAndStop(),
          },
          method,
          args,
        ),
      config: steamConfigGroups(language, this.i18n),
      storage: this.storageParts(language),
      promptDocs: [
        {
          key: 'worlds.steam.envPrompt',
          title: t.promptDocTitle,
          description: t.promptDocDescription,
          path: ENV_PROMPT_FILE,
          role: 'envPrompt',
          vars: [
            { name: 'steam.now', description: t.nowVarDescription },
            { name: 'steam.account', description: t.accountVarDescription },
            { name: 'steam.capabilities', description: t.capabilitiesVarDescription },
            { name: 'steam.chat_mode', description: t.chatModeVarDescription },
          ],
        },
      ],
    };
  }

  tools(): ToolDef[] {
    return steamTools({
      cfg: () => ({ ...this.cfg, apiKey: this.apiKey() }),
      timezone: this.timezone,
      itadKey: () => this.itadKey(),
      dataDir: this.dataDir,
      getAccessToken: () => this.cm.getAccessToken(),
      cm: () => this.cm,
      bridgeStatus: () => this.bridge.status(),
      sessions: this.sessions,
      watchlist: this.watchlist,
      modelAcceptsImage: (mime) => this.host?.modelFacts?.accepts?.(mime) ?? true,
    });
  }

  private nowMs(): number {
    return this.probes.now ? this.probes.now() : Date.now();
  }

  private clearScanCache(): void {
    if (this.probes.resetScanCache) this.probes.resetScanCache();
    else resetScanCache();
  }

  private currentAppId(): string {
    if (this.probes.currentAppId) return this.probes.currentAppId();
    try {
      const state = readRegistry();
      return state.appid && state.appid !== '0' ? state.appid : '';
    } catch {
      return '';
    }
  }

  tick(): void {
    if (!this.host || this.ticking) return;
    this.ticking = true;
    try {
      setProxy(this.cfg.proxy);

      // 热改 cmEnabled 时按需启停纯 HTTPS 网页同步（默认 false；tick 走非强制同步，尊重指数退避）
      const token = this.refreshToken();
      if (this.cfg.cmEnabled !== true) {
        if (this.cm.status(Boolean(token)).connected || this.cm.status(Boolean(token)).connecting) {
          this.cm.stop();
        }
      } else if (token) {
        this.cm.connect(token, { force: false });
      }

      if (this.cfg.reachOut !== false) {
        try {
          this.tickActivity();
        } catch {
          // 跳过
        }
      }
      if (this.cfg.achievementReachOut !== false) {
        try {
          this.checkAchievements();
        } catch {
          // 跳过
        }
      }
      if (this.cfg.screenshotReachOut === true) {
        try {
          this.checkScreenshots();
        } catch {
          // 跳过
        }
      }
    } finally {
      this.ticking = false;
    }
  }

  private ensureAchievementBaseline(appid: string): void {
    if (!appid || this.achievementBaseline.has(appid)) return;
    try {
      const { steamPath, accountId } = this.identity();
      if (!steamPath || !accountId) return;
      const items = readItems(steamPath, accountId, appid);
      this.achievementBaseline.set(appid, items ? snapshotOf(items) : new Map());
    } catch {
      // 跳过
    }
  }

  private tickActivity(): void {
    const host = this.host;
    if (!host) return;

    const now = this.nowMs();
    const { steamPath } = this.identity();
    const installed = steamPath ? readInstalled(steamPath) : new Map<string, { name: string; dir: string }>();

    const rawReg = this.currentAppId();
    const regAppId = rawReg && !isIgnoredApp(rawReg, installed.get(rawReg)?.name, this.cfg.ignoredApps) ? rawReg : '';
    const regChanged = regAppId !== this.lastRegistryAppId;
    this.lastRegistryAppId = regAppId;
    if (regChanged && regAppId !== this.staleRegistryAppId) {
      this.staleRegistryAppId = '';
    }

    let nextAppId = this.lastAppId;
    if (regAppId && regAppId !== this.lastAppId) {
      const isKnownStale = regAppId === this.staleRegistryAppId;
      if (!isKnownStale || now - this.lastLivenessCheckAt >= PROCESS_LIVENESS_MS) {
        if (regChanged || isKnownStale) this.clearScanCache();
        this.lastLivenessCheckAt = now;
        if (this.isRunning(regAppId)) {
          nextAppId = regAppId;
          this.staleRegistryAppId = '';
        }
      }
    } else if (this.lastAppId) {
      if (!regAppId) {
        nextAppId = '';
      } else if (now - this.lastLivenessCheckAt >= PROCESS_LIVENESS_MS) {
        this.lastLivenessCheckAt = now;
        this.clearScanCache();
        if (!this.isRunning(this.lastAppId)) {
          nextAppId = '';
          this.staleRegistryAppId = regAppId;
        }
      }
    }

    if (nextAppId === this.lastAppId) return;

    const previous = this.lastAppId;
    const prevStartedAt = this.runningStartedAt;
    this.lastAppId = nextAppId;
    this.runningStartedAt = nextAppId ? now : 0;
    this.lastLivenessCheckAt = now;
    this.promptNowCache = null;

    let endedSession = null;
    if (previous) {
      if (prevStartedAt > 0) this.recentSessions.set(previous, { startedAt: prevStartedAt, endedAt: now });
      endedSession = this.sessions.finish(now);
    }
    if (nextAppId) {
      const nextName = installed.get(nextAppId)?.name ?? '';
      this.sessions.start(nextAppId, nextName, now);
      this.ensureAchievementBaseline(nextAppId);
    }

    const nameOf = (id: string): string => installed.get(id)?.name || `appid ${id}`;

    const body = (() => {
      if (!nextAppId) {
        const dur = endedSession ? `，本局时长 ${formatDuration(endedSession.durationMs)}` : '';
        const ach =
          endedSession && endedSession.achievements.length > 0
            ? `，解锁成就：${endedSession.achievements.map((a) => a.name).join('、')}`
            : '';
        return `[Steam] 退出了 ${nameOf(previous)}${dur}${ach}（${fmtDateTime(now, this.timezone)}）。`;
      }
      const action = previous
        ? `切换游戏至 ${nameOf(nextAppId)}（退出 ${nameOf(previous)}${endedSession ? `，玩了 ${formatDuration(endedSession.durationMs)}` : ''}）`
        : `开始游玩 ${nameOf(nextAppId)}`;
      return `[Steam] ${action}（${fmtDateTime(now, this.timezone)}）。`;
    })();

    const spec = STEAM_EVENT_BY_TYPE['steam.activity'];
    host.pushDeferred?.(
      { type: spec.type, origin: spec.origin, senderKey: 'steam.self', render: () => body },
      { trigger: spec.trigger },
    );
  }

  private checkAchievements(seedOnly = false): void {
    if (this.cfg.achievementReachOut === false) return;
    const host = this.host;
    if (!host) return;

    const local = this.localCfg();
    const steamPath = detectSteamPath(local);
    if (!steamPath) return;
    const accountId = toAccountId(detectSteamId(local, steamPath));
    if (!accountId) return;

    const windowMs = Math.max(10 * 60_000, this.pollMs() * 4);
    const appids = candidateAppIds(steamPath, accountId, this.lastAppId || this.currentAppId(), windowMs);
    if (appids.length === 0) return;

    const threshold = Number(this.cfg.achievementThreshold);
    const cutoff = Number.isFinite(threshold) && threshold > 0 ? threshold : 35;
    const installed = readInstalled(steamPath);
    const now = this.nowMs();

    for (const [id, session] of this.recentSessions) {
      if (now - session.endedAt > RECENT_SESSION_TTL_MS) this.recentSessions.delete(id);
    }

    for (const appid of appids) {
      const items = readItems(steamPath, accountId, appid);
      if (!items) continue;

      const baseline = this.achievementBaseline.get(appid);
      let maxAgeMs = windowMs;
      if (appid === this.lastAppId && this.runningStartedAt > 0) {
        maxAgeMs = Math.max(maxAgeMs, now - this.runningStartedAt + 60_000);
      } else {
        const recent = this.recentSessions.get(appid);
        if (recent && now - recent.endedAt <= RECENT_SESSION_TTL_MS) {
          maxAgeMs = Math.max(maxAgeMs, now - recent.startedAt + 60_000);
        }
      }

      const fresh = seedOnly ? [] : newUnlocks(appid, installed.get(appid)?.name ?? '', items, baseline, now, maxAgeMs);
      this.achievementBaseline.set(appid, snapshotOf(items));

      if (seedOnly || !baseline) continue;
      if (fresh.length > 0) {
        this.sessions.recordAchievements(
          appid,
          fresh.map((f) => ({ id: f.id, name: f.name, rarity: f.rarity })),
          now,
        );
      }

      const worth = fresh.filter((item) => item.rarity > 0 && item.rarity < cutoff);
      if (worth.length === 0) continue;

      const lines = worth
        .sort((a, b) => a.rarity - b.rarity)
        .map((item) => `· ${item.name}【${item.tier} · ${item.rarity.toFixed(1)}%】`);
      const game = installed.get(appid)?.name;
      const body = [
        `[Steam] 解锁 ${worth.length} 个成就${game ? `（${game}）` : ''}：`,
        ...lines,
      ].join('\n');

      const achSpec = STEAM_EVENT_BY_TYPE['steam.achievement'];
      host.pushDeferred?.(
        { type: achSpec.type, origin: achSpec.origin, senderKey: 'steam.self', render: () => body },
        { trigger: achSpec.trigger },
      );
    }
  }

  private checkScreenshots(): void {
    const host = this.host;
    if (!host) return;
    const { steamPath, accountId } = this.identity();
    if (!steamPath || !accountId) return;

    const fresh = this.screenshots.poll(steamPath, accountId, this.nowMs());
    if (fresh.length === 0) return;

    const installed = readInstalled(steamPath);
    for (const entry of fresh.slice(-3)) {
      const game = installed.get(entry.appid)?.name || `appid ${entry.appid}`;
      const accepts = host.modelFacts?.accepts?.(entry.mime) ?? true;
      let omitReason = '';
      const blobs: BlobInput[] = [];
      if (!accepts) {
        omitReason = `当前模型不支持 ${entry.mime} 图片输入`;
      } else if (entry.size > MAX_BLOB_BYTES) {
        omitReason = `文件超过 ${Math.round(MAX_BLOB_BYTES / 1024 / 1024)}MB 上限`;
      } else {
        const bytes = readScreenshotBytes(entry);
        if (bytes) {
          blobs.push({
            bytes,
            mime: entry.mime,
            name: entry.filename,
            fallbackText: `[Steam 截图: ${game}]`,
          });
        } else {
          omitReason = '本地文件读取失败';
        }
      }
      const suffix = omitReason ? `（未附原图：${omitReason}）` : '';
      const textBody = `[Steam] 本地 Steam 截图目录新增一张《${game}》截图（${fmtDateTime(entry.mtimeMs, this.timezone)}）${suffix}。`;
      const shotSpec = STEAM_EVENT_BY_TYPE['steam.screenshot'];
      host.pushDeferred?.(
        {
          type: shotSpec.type,
          origin: shotSpec.origin,
          senderKey: 'steam.self',
          render: () => (blobs.length > 0 ? { text: textBody, blobs } : textBody),
        },
        { trigger: shotSpec.trigger },
      );
    }
  }

  private handlePurchase(apps: Array<{ appid: string; name: string }>): void {
    const host = this.host;
    if (!host || apps.length === 0) return;
    const names = apps.map((a) => {
      const fromWatch = this.watchlist.isWatched(a.appid);
      if (fromWatch) this.watchlist.removeWatch(a.appid);
      return fromWatch ? `《${a.name}》（命中盯梢清单，已自动移出）` : `《${a.name}》`;
    });
    const body = `[Steam] 账号新增游戏授权：${names.join('、')}。`;
    const purchaseSpec = STEAM_EVENT_BY_TYPE['steam.purchase'];
    host.pushDeferred?.(
      { type: purchaseSpec.type, origin: purchaseSpec.origin, senderKey: 'steam.self', render: () => body },
      { trigger: purchaseSpec.trigger },
    );
  }

  private handleSquadActivity(ev: { steamId64: string; name: string; kind: 'online' | 'game'; gameAppId: string; gameName: string }): void {
    const host = this.host;
    if (!host) return;
    const { steamPath } = this.identity();
    const ownedLocal = steamPath && ev.gameAppId ? readInstalled(steamPath).has(ev.gameAppId) : false;
    const detail =
      ev.kind === 'game'
        ? `公开广播开始游玩《${ev.gameName}》${ownedLocal ? '（本机已安装）' : ''}`
        : '公开广播上线 Steam';
    const body = `[Steam 搭子] ${ev.name}(${ev.steamId64}) ${detail}。`;
    const squadSpec = STEAM_EVENT_BY_TYPE['steam.squad'];
    host.pushDeferred?.(
      {
        type: squadSpec.type,
        origin: squadSpec.origin,
        senderKey: `steam.friend.${ev.steamId64}`,
        render: () => body,
      },
      { trigger: squadSpec.trigger },
    );
  }

  private friendChatDebounceMs(): number {
    const raw = this.cfg.friendChatDebounceSeconds;
    const sec =
      typeof raw === 'number' && Number.isFinite(raw)
        ? Math.min(15, Math.max(0, raw))
        : DEFAULT_FRIEND_CHAT_DEBOUNCE_SECONDS;
    return Math.round(sec * 1000);
  }

  private isAllowedChatFriend(steamId64: string, fallbackName: string): boolean {
    const allowlist = parseTargetList(this.cfg.friendChatAllowlist);
    if (allowlist.length === 0) return true;
    const hitFriend = this.cm.getFriendsList().find((f) => f.steamId64 === steamId64);
    const target = hitFriend ?? { steamId64, name: fallbackName };
    return matchesFriendTarget(target, allowlist);
  }

  /**
   * 伙伴本人在本机/手机 Steam 发给好友的消息（已排除助手自己发出的回声）：
   * 以可信 internal + piggyback 顺带同步进上下文，不单独唤醒助手，但保证后续好友回复到达时上下文连贯不错位。
   */
  private handlePartnerMessage(ev: { steamId64: string; friendName: string; message: string; at: number }): void {
    const host = this.host;
    if (!host) return;
    const mode = this.cfg.friendChatMode ?? 'off';
    if (mode !== 'relay' && mode !== 'auto') return;
    if (!this.isAllowedChatFriend(ev.steamId64, ev.friendName)) return;

    // 若该好友此前有尚未发出的防抖缓冲消息，先冲刷出去，保证严格按时间顺序不倒挂
    if (this.pendingFriendBursts.has(ev.steamId64)) {
      this.flushFriendBurst(ev.steamId64);
    }

    const body = `[本人在Steam发给 ${ev.friendName}(${ev.steamId64})] ${ev.message}`;
    const partnerSpec = STEAM_EVENT_BY_TYPE['steam.partner_message'];
    host.pushDeferred?.(
      {
        type: partnerSpec.type,
        origin: partnerSpec.origin,
        senderKey: 'steam.self',
        render: () => body,
      },
      { trigger: partnerSpec.trigger },
    );
  }

  private handleFriendMessage(ev: { steamId64: string; senderName: string; message: string; at: number }): void {
    const host = this.host;
    if (!host) return;
    const mode = this.cfg.friendChatMode ?? 'off';
    if (mode !== 'relay' && mode !== 'auto') return;
    if (!this.isAllowedChatFriend(ev.steamId64, ev.senderName)) return;

    const now = this.nowMs();
    const existing = this.pendingFriendBursts.get(ev.steamId64);
    const burst = existing ?? {
      senderName: ev.senderName,
      items: [],
      firstAt: now,
      timer: null,
    };
    burst.senderName = ev.senderName;
    burst.items.push({ message: ev.message, at: ev.at });
    this.pendingFriendBursts.set(ev.steamId64, burst);

    const debounceMs = this.friendChatDebounceMs();
    if (debounceMs <= 0) {
      this.flushFriendBurst(ev.steamId64);
      return;
    }

    if (burst.timer) clearTimeout(burst.timer);
    const maxWaitMs = Math.min(10_000, Math.max(debounceMs, Math.round(debounceMs * 2.5)));
    const delay = Math.max(0, Math.min(debounceMs, burst.firstAt + maxWaitMs - now));
    if (delay <= 0) {
      this.flushFriendBurst(ev.steamId64);
      return;
    }
    burst.timer = setTimeout(() => this.flushFriendBurst(ev.steamId64), delay);
  }

  private flushFriendBurst(steamId64: string): void {
    const burst = this.pendingFriendBursts.get(steamId64);
    if (!burst) return;
    if (burst.timer) clearTimeout(burst.timer);
    this.pendingFriendBursts.delete(steamId64);

    const host = this.host;
    if (!host || burst.items.length === 0) return;
    const mode = this.cfg.friendChatMode ?? 'off';
    if (mode !== 'relay' && mode !== 'auto') return;

    // 热改 friendChatMode / 白名单 / Millennium 桥接上线后，系统前缀不会自动重建；
    // 先附带一条可信内部状态快照（origin: 'internal', trigger: 'piggyback'），再紧跟外部私聊正文（origin: 'external'），
    // 既保证模型实时知晓当前 auto/relay 与桥接状态，又严格保持内外信任边界分离。
    const chatState = this.promptChatMode();
    if (chatState && chatState !== this.lastDeliveredChatMode) {
      this.lastDeliveredChatMode = chatState;
      const stateSpec = STEAM_EVENT_BY_TYPE['steam.chat_state'];
      host.pushDeferred?.(
        {
          type: stateSpec.type,
          origin: stateSpec.origin,
          senderKey: 'steam.self',
          ...(stateSpec.tags ? { tags: [...stateSpec.tags] } : {}),
          render: () => `[Steam 私聊当前状态] ${chatState}`,
        },
        { trigger: stateSpec.trigger },
      );
    }

    // 外部事件正文只放外人原话与发件人标识，不混写系统规则（模式状态由上方 internal 事件与系统前缀承载）
    const body =
      burst.items.length === 1
        ? `[Steam私聊] ${burst.senderName}(${steamId64}): ${burst.items[0].message}`
        : `[Steam私聊] ${burst.senderName}(${steamId64})（连发 ${burst.items.length} 条）:\n${burst.items.map((x) => `- ${x.message}`).join('\n')}`;
    const trigger = resolveFriendChatTrigger(this.cfg.friendChatTrigger);
    const msgSpec = STEAM_EVENT_BY_TYPE['steam.message'];
    host.pushDeferred?.(
      {
        type: msgSpec.type,
        origin: msgSpec.origin,
        senderKey: `steam.friend.${steamId64}`,
        render: () => body,
      },
      { trigger },
    );
  }

  private handleNotification(ev: { kind: string; external: boolean; summary: string; at: number }): void {
    const host = this.host;
    if (!host) return;
    const body = `[Steam 通知] ${ev.summary}。`;
    const notifySpec = STEAM_EVENT_BY_TYPE['steam.notification'];
    host.pushDeferred?.(
      {
        type: notifySpec.type,
        origin: ev.external ? 'external' : 'internal',
        senderKey: ev.external ? 'steam.community' : 'steam.self',
        render: () => body,
      },
      { trigger: notifySpec.trigger },
    );
  }

  private async runDealCheck(): Promise<void> {
    if (!this.host || this.checkingDeals || this.cfg.dealWatchEnabled === false) return;
    const token = await this.cm.getAccessToken(3000);
    const hasManual = this.watchlist.listWatched().length > 0;
    if (!token && !hasManual) return;

    const { steamPath, accountId } = this.identity();
    const steamId64 = this.cm.status(false).steamId64 || toSteamId64(accountId);
    if (!steamId64 && !hasManual) return;

    this.checkingDeals = true;
    try {
      setProxy(this.cfg.proxy);
      const installed = steamPath ? readInstalled(steamPath) : new Map<string, { name: string; dir: string }>();
      const knownNames = new Map([...installed.entries()].map(([id, info]) => [id, info.name]));
      const res = await this.watchlist.checkDeals({
        steamId64,
        accessToken: token,
        country: ((this.cfg.priceCountry ?? 'CN').trim() || 'CN').toUpperCase(),
        itadKey: this.itadKey(),
        timeoutMs: this.localCfg().timeoutMs,
        onlyFresh: true,
        knownNames,
      });
      if (res.alerts.length === 0 || !this.host) return;
      const lines = [
        `[Steam 降价提醒] 发现 ${res.alerts.length} 款愿望单/盯梢游戏降价或平史低：`,
        ...res.alerts.slice(0, 10).map(formatDealLine),
      ];
      if (res.wishlistTotal > res.wishlistCount) {
        lines.push(`（说明：愿望单共 ${res.wishlistTotal} 款，按优先级巡检前 ${res.wishlistCount} 款）`);
      }
      const body = lines.join('\n');
      const dealSpec = STEAM_EVENT_BY_TYPE['steam.deal'];
      this.host.pushDeferred?.(
        { type: dealSpec.type, origin: dealSpec.origin, senderKey: 'steam.store', render: () => body },
        { trigger: dealSpec.trigger },
      );
    } catch {
      // 巡检失败留待下一周期
    } finally {
      this.checkingDeals = false;
    }
  }

  private isRunning(appid: string): boolean {
    if (this.probes.isRunning) return this.probes.isRunning(appid);
    const steamPath = detectSteamPath({
      steamPath: (this.cfg.steamPath ?? '').trim(),
      steamId: '',
      apiKey: '',
      timeoutMs: 8000,
    });
    if (!steamPath) return false;
    return hasProcessFor(steamPath, appid);
  }
}
