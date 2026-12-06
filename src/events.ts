/**
 * Steam World 单一事件目录（Single Source of Truth）。
 * 同时驱动 WorldDefinition.describe.events 与运行时事件推送的 type / trigger / origin / tags。
 */
import type { EventDescribe, EventOrigin, TriggerMode } from 'cortico/core/types.ts';

export interface SteamEventSpec extends EventDescribe {
  readonly type: SteamEventType;
  readonly trigger: TriggerMode;
  readonly origin: EventOrigin;
}

export type SteamEventType =
  | 'steam.activity'
  | 'steam.achievement'
  | 'steam.screenshot'
  | 'steam.chat_state'
  | 'steam.partner_message'
  | 'steam.message'
  | 'steam.purchase'
  | 'steam.squad'
  | 'steam.deal'
  | 'steam.notification';

export const STEAM_EVENTS: readonly SteamEventSpec[] = [
  {
    type: 'steam.activity',
    origin: 'internal',
    trigger: 'flush',
    description: {
      zh: '本机 Steam 开始游玩、切换游戏或退游（退游附单次时长与新解锁成就）。',
      en: 'Local Steam started, switched, or quit a game (with session duration and newly unlocked achievements).',
    },
  },
  {
    type: 'steam.achievement',
    origin: 'internal',
    trigger: 'flush',
    description: {
      zh: '解锁达到稀有度门槛的 Steam 成就（附全服完成率）。',
      en: 'Unlocked rare Steam achievements below the rarity threshold (with global completion rate).',
    },
  },
  {
    type: 'steam.screenshot',
    origin: 'internal',
    trigger: 'flush',
    description: {
      zh: '本地 Steam 截图目录检测到新增截图（开启截图隐私开关后生效并附原图）。',
      en: 'Detected a new file in the local Steam screenshots folder (attaches image when enabled).',
    },
  },
  {
    type: 'steam.chat_state',
    origin: 'internal',
    trigger: 'piggyback',
    tags: ['snapshot'],
    description: {
      zh: 'Steam 好友私聊模式（relay/auto）、白名单范围或本机发信桥接状态变更时的内部状态快照。',
      en: 'Internal snapshot emitted when Steam friend chat mode (relay/auto), allowlist scope, or local send bridge state changes.',
    },
  },
  {
    type: 'steam.partner_message',
    origin: 'internal',
    trigger: 'piggyback',
    description: {
      zh: '用户本人在 Steam 客户端发给白名单好友的私聊同步（内部来源，已排除助手回声，搭车投递）。',
      en: 'User’s own manual message sent to a friend in the Steam client (internal origin, assistant echoes excluded, piggybacked).',
    },
  },
  {
    type: 'steam.message',
    origin: 'external',
    trigger: 'debounce',
    description: {
      zh: '收到 Steam 好友私聊消息（外部来源，默认防抖合并连发消息，可配置投递策略）。',
      en: 'Incoming Steam friend private message (external origin; coalesced with debounce by default, configurable trigger mode).',
    },
  },
  {
    type: 'steam.purchase',
    origin: 'internal',
    trigger: 'flush',
    description: {
      zh: '检测到 Steam 账号新增游戏授权。',
      en: 'Detected newly added Steam game licenses on the account.',
    },
  },
  {
    type: 'steam.squad',
    origin: 'external',
    trigger: 'flush',
    description: {
      zh: '固定开黑搭子公开广播上线或开始游玩游戏（外部来源）。',
      en: 'A watched squad friend publicly broadcast coming online or starting a game (external origin).',
    },
  },
  {
    type: 'steam.deal',
    origin: 'internal',
    trigger: 'flush',
    description: {
      zh: '愿望单或盯梢游戏降价、平史低或达到目标价。',
      en: 'A wishlist or watched game went on sale, hit historical low, or reached the target price.',
    },
  },
  {
    type: 'steam.notification',
    origin: 'external',
    trigger: 'debounce',
    description: {
      zh: 'Steam 社区通知：好友申请、礼物、库存掉落或新留言（开启通知隐私开关后生效）。',
      en: 'Steam community notifications: friend requests, gifts, item drops, or comments (when enabled).',
    },
  },
] as const;

export const STEAM_EVENT_BY_TYPE: Readonly<Record<SteamEventType, SteamEventSpec>> = Object.fromEntries(
  STEAM_EVENTS.map((spec) => [spec.type, spec]),
) as Record<SteamEventType, SteamEventSpec>;

/** 导出供 WorldDefinition.describe.events 使用的标准 EventDescribe 列表。 */
export function describeSteamEvents(): EventDescribe[] {
  return STEAM_EVENTS.map(({ type, description, trigger, tags }) => ({
    type,
    description,
    trigger,
    ...(tags ? { tags } : {}),
  }));
}
