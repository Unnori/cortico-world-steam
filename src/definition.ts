import { describeTools, type WorldDefinition } from 'cortico/world.ts';
import { STEAM_DEFAULTS, type SteamConfigSection } from './config.ts';
import { STEAM_TOOL_DECLS } from './tools.ts';
import { SteamWorld } from './world.ts';

export const STEAM: WorldDefinition<SteamConfigSection> = {
  id: 'steam',
  label: 'Steam',
  defaults: () => ({ ...STEAM_DEFAULTS }),
  create: (ctx) =>
    new SteamWorld(
      ctx.cfg,
      ctx.timezone,
      (name) => ctx.secret(name),
      (name, value) => ctx.storeSecret(name, value),
      ctx.botDir,
      ctx.dataDir,
      {},
      (patch) => ctx.persist(patch),
    ),
  describe: {
    tools: describeTools(STEAM_TOOL_DECLS, {
      steam_now: {
        zh: '看当前在玩的游戏、本局已玩时长、局内副状态与累计时长。',
        en: 'Reports the current game, session duration, Rich Presence and total playtime.',
      },
      steam_profile: {
        zh: '看 Steam 账号昵称、SteamID64、在线状态与资料可见性。',
        en: 'Reports Steam display name, SteamID64, online state and visibility.',
      },
      steam_playtime: {
        zh: '查指定游戏时长或总时长排行（自动过滤工具软件）。',
        en: 'Reports playtime for specific games or top-played rankings.',
      },
      steam_library: {
        zh: '列 Steam 游戏库（已装/玩过/未碰过/全部，过滤工具软件）。',
        en: 'Lists Steam library by installed, played, untouched or all.',
      },
      steam_pick: {
        zh: '吃灰游戏盲盒：按条件随机抽库里吃灰或未玩游戏。',
        en: 'Randomly picks dusty or untouched backlog games from the library.',
      },
      steam_achievements: {
        zh: '看成就总览或单款进度，可按全服稀有度列未解锁项。',
        en: 'Reports achievement progress and missing achievements sorted by rarity.',
      },
      steam_recent: {
        zh: '看近两周游玩记录与本地记录的最近单次游玩会话。',
        en: 'Reports last two weeks playtime and recent play sessions.',
      },
      steam_price: {
        zh: '查游戏在本区的 Steam 现价、折扣与 ITAD 史低。',
        en: 'Reports regional Steam price, discount and ITAD historical low.',
      },
      steam_wishlist: {
        zh: '查看/增删 Steam 愿望单、管理降价盯梢并查打折/史低。',
        en: 'Manages Steam wishlist, price watchlist and checks active deals.',
      },
      steam_screenshots: {
        zh: '查本地 Steam 截图库；开启截图隐私开关后可附带最新原图。',
        en: 'Lists local Steam screenshots and optionally attaches the latest image when enabled.',
      },
      steam_friends: {
        zh: '查好友在线、在玩游戏与备注昵称（开黑搭子自动置顶，需手动开启好友隐私开关）。',
        en: 'Reports online/in-game Steam friends with remarks and pinned squad mates when enabled.',
      },
      steam_chat_send: {
        zh: '拟定或发送给已知 Steam 好友的私聊回复（配置本机 Millennium 桥接插件后可直发，未配置时生成草稿）。',
        en: 'Drafts or sends a private message to a known Steam friend (direct send when local Millennium bridge is configured; drafts otherwise).',
      },
      steam_chat_history: {
        zh: '经纯 HTTPS 网页接口读取某位 Steam 好友的近期私聊记录（需开启好友私聊）。',
        en: 'Reads recent private chat messages with a Steam friend over HTTPS when enabled.',
      },
      steam_status: {
        zh: '查 Steam 目录、账号、网页接口登录、代理、密钥、隐私开关与数据状态。',
        en: 'Reports Steam path, account, web-API login, proxy, keys, privacy flags and data status.',
      },
    }),
    events: [
      {
        type: 'steam.activity',
        description: {
          zh: '伙伴开游戏、切换游戏或退游（退游附本局时长与新解锁成就）。',
          en: 'Partner started, switched, or quit a Steam game (with session duration and unlocked achievements).',
        },
        trigger: 'flush',
      },
      {
        type: 'steam.achievement',
        description: {
          zh: '伙伴解锁达到稀有度门槛的 Steam 成就（附全服完成率）。',
          en: 'Partner unlocked rare Steam achievements with global completion rates.',
        },
        trigger: 'flush',
      },
      {
        type: 'steam.screenshot',
        description: {
          zh: '本地 Steam 截图目录检测到新增截图（开启隐私开关后生效并附原图）。',
          en: 'Detected a new file in the local Steam screenshots directory (attaches image when enabled).',
        },
        trigger: 'flush',
      },
      {
        type: 'steam.chat_state',
        description: {
          zh: 'Steam 好友私聊模式（relay/auto）、白名单范围或本机发信桥接状态变更时的内部状态快照。',
          en: 'Internal snapshot emitted when Steam friend chat mode (relay/auto), allowlist scope, or local send bridge state changes.',
        },
        trigger: 'piggyback',
        tags: ['snapshot'],
      },
      {
        type: 'steam.partner_message',
        description: {
          zh: '伙伴本人在 Steam 客户端发给白名单好友的私聊同步（内部来源，已排除助手回声，随下一批事件顺带投递）。',
          en: 'Partner’s own manual message sent to a friend in Steam client (internal origin, assistant echoes excluded, piggybacked).',
        },
        trigger: 'piggyback',
      },
      {
        type: 'steam.message',
        description: {
          zh: '收到 Steam 好友私聊消息（外部来源，默认防抖合并连发消息；支持配置为 preempt 抢占等投递策略）。',
          en: 'Incoming Steam friend private message (external origin; coalesced with debounce by default, configurable trigger mode).',
        },
        trigger: 'debounce',
      },
      {
        type: 'steam.purchase',
        description: {
          zh: '检测到 Steam 账号新增游戏授权。',
          en: 'Detected newly added Steam game license on the account.',
        },
        trigger: 'flush',
      },
      {
        type: 'steam.squad',
        description: {
          zh: '固定开黑搭子公开广播上线或开玩游戏（外部来源）。',
          en: 'A watched squad friend publicly broadcast coming online or starting a game (external origin).',
        },
        trigger: 'flush',
      },
      {
        type: 'steam.deal',
        description: {
          zh: '愿望单或盯梢游戏降价、平史低或达到目标价。',
          en: 'A wishlist or watched game is on sale, at historical low, or hit target price.',
        },
        trigger: 'flush',
      },
      {
        type: 'steam.notification',
        description: {
          zh: 'Steam 社区通知：好友申请、礼物、库存掉落或新留言（开启通知隐私开关后生效）。',
          en: 'Steam community notifications: friend requests, gifts, item drops or comments (when enabled).',
        },
        trigger: 'debounce',
      },
    ],
  },
};
