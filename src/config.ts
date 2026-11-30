/** 好友私聊模式:off=关闭(默认),relay=转述给伙伴经确认后代回,auto=自动回复。 */
export type FriendChatMode = 'off' | 'relay' | 'auto';

/** 好友私聊入站投递触发策略（对齐 Cortico TriggerMode）。 */
export type FriendChatTrigger = 'debounce' | 'flush' | 'preempt' | 'interrupt' | 'piggyback';

export const DEFAULT_FRIEND_CHAT_TRIGGER: FriendChatTrigger = 'debounce';
export const DEFAULT_FRIEND_CHAT_DEBOUNCE_SECONDS = 3;

export function resolveFriendChatTrigger(raw: unknown): FriendChatTrigger {
  if (raw === 'debounce' || raw === 'flush' || raw === 'preempt' || raw === 'interrupt' || raw === 'piggyback') {
    return raw;
  }
  return DEFAULT_FRIEND_CHAT_TRIGGER;
}

/** 默认配置;`enabled` 由部署的 worlds.steam.enabled 决定;隐私与账号联动开关默认全关。 */
export const STEAM_DEFAULTS = {
  enabled: false,
  /** Steam 安装目录;留空自动从注册表探测 */
  steamPath: '',
  /** 要读哪个账号的 userdata;留空自动取当前登录的 */
  steamId: '',
  /** Steam Web API key;留空只用本地/登录态(实际优先读 .env) */
  apiKey: '',
  timeoutMs: 12_000,
  /** 开局/换游戏/退游时主动推事件 */
  reachOut: true,
  /** 主动检测间隔(秒),1–30,默认 3 */
  pollSeconds: 3,
  /** 解锁成就时通知:只在足够稀有才推事件 */
  achievementReachOut: true,
  /** 成就稀有度门槛:全服完成率低于该百分比才通知 */
  achievementThreshold: 35,
  /** 允许读取并实时推送本地截图原图(隐私开关,默认关闭) */
  screenshotReachOut: false,
  /** 允许查好友在线与在玩状态(隐私开关,默认关闭;纯 HTTPS 网页接口与 API key 均受控) */
  friendsEnabled: false,
  /** 价格查询的地区(ISO 3166-1 alpha-2) */
  priceCountry: 'CN',
  /** 网络代理:auto=跟随系统代理,direct=直连,或填 http:// / socks5:// 地址 */
  proxy: 'auto',
  /** 额外忽略的工具软件(AppID 或名称,逗号分隔);已内置 OBS/Wallpaper Engine/Lossless Scaling 等 */
  ignoredApps: '',
  /** 启用纯 HTTPS Steam 网页接口同步(隐私/高风险开关,默认关闭;扫码登录时或手动开启;不建长连接) */
  cmEnabled: false,
  /** 局内副状态(Rich Presence)感知(网页接口启用并登录后生效) */
  richPresenceEnabled: true,
  /** 账号新增游戏授权提醒(网页接口启用并登录后生效) */
  purchaseReachOut: true,
  /** 固定开黑搭子名单(真名、Steam 备注昵称或 SteamID64,逗号分隔;仅观测对方未隐身时公开广播的上线/开玩状态) */
  squadFriends: '',
  /** 好友私聊模式:off(默认关闭) / relay(转述并经伙伴确认后代回) / auto(自动回复,高风险) */
  friendChatMode: 'off' as FriendChatMode,
  /** 好友私聊入站投递策略:debounce(默认防抖合并) / preempt(抢占尚未输出的回复) / flush / interrupt / piggyback */
  friendChatTrigger: DEFAULT_FRIEND_CHAT_TRIGGER as FriendChatTrigger,
  /** 同一好友连发消息合并防抖窗口(秒),0–15,默认 3 */
  friendChatDebounceSeconds: DEFAULT_FRIEND_CHAT_DEBOUNCE_SECONDS,
  /** 好友私聊白名单(留空=受模式与确认门约束;填写后仅收发白名单内好友) */
  friendChatAllowlist: '',
  /** Steam 社区通知(好友申请、礼物、库存掉落、留言;隐私开关,默认关闭) */
  communityNotify: false,
  /** 愿望单与指定游戏降价/史低后台盯梢 */
  dealWatchEnabled: true,
  /** 降价巡检间隔(小时),1–24,默认 6 */
  dealCheckHours: 6,
} as const;

/** config.json 的 `worlds.steam` 节。 */
export interface SteamConfigSection {
  enabled: boolean;
  steamPath: string;
  steamId: string;
  apiKey: string;
  timeoutMs: number;
  reachOut?: boolean;
  pollSeconds?: number;
  achievementReachOut?: boolean;
  achievementThreshold?: number;
  screenshotReachOut?: boolean;
  friendsEnabled?: boolean;
  priceCountry?: string;
  proxy?: string;
  ignoredApps?: string;
  cmEnabled?: boolean;
  richPresenceEnabled?: boolean;
  purchaseReachOut?: boolean;
  squadFriends?: string;
  friendChatMode?: FriendChatMode;
  friendChatTrigger?: FriendChatTrigger;
  friendChatDebounceSeconds?: number;
  friendChatAllowlist?: string;
  communityNotify?: boolean;
  dealWatchEnabled?: boolean;
  dealCheckHours?: number;
}
