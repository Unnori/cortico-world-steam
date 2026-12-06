import { describeTools, type WorldDefinition } from 'cortico/world.ts';
import { STEAM_DEFAULTS, type SteamConfigSection } from './config.ts';
import { describeSteamEvents } from './events.ts';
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
        zh: '查看当前在玩的游戏、本局已玩时长、局内副状态与累计时长（minimal 极简档唯一保留工具）。',
        en: 'Reports the current game, session duration, Rich Presence, and total playtime (retained in minimal toolset).',
      },
      steam_profile: {
        zh: '查看 Steam 账号昵称、SteamID64、在线状态与资料可见性。',
        en: 'Reports Steam display name, SteamID64, online state, and visibility.',
      },
      steam_playtime: {
        zh: '查询指定游戏时长或总时长排行（自动过滤工具软件）。',
        en: 'Reports playtime for specific games or top-played rankings (filters utility apps).',
      },
      steam_library: {
        zh: '列出 Steam 游戏库（已装/玩过/未碰过/全部，自动过滤工具软件）。',
        en: 'Lists Steam library by installed, played, untouched, or all.',
      },
      steam_pick: {
        zh: '吃灰游戏盲盒：按模式随机抽选库内吃灰或未玩游戏。',
        en: 'Randomly picks dusty or untouched backlog games from the library.',
      },
      steam_achievements: {
        zh: '查看成就总览或单款进度，可按全服稀有度列出未解锁项。',
        en: 'Reports achievement progress and missing achievements sorted by global rarity.',
      },
      steam_recent: {
        zh: '查看近两周游玩汇总与本机记录的近期单次游玩会话。',
        en: 'Reports last two weeks playtime and recent local play sessions.',
      },
      steam_price: {
        zh: '查询游戏在当前区的 Steam 现价、折扣与 ITAD 历史最低价。',
        en: 'Reports regional Steam price, discount, and ITAD historical low.',
      },
      steam_wishlist: {
        zh: '查看或增删 Steam 愿望单、管理降价盯梢并检查打折/史低。',
        en: 'Manages Steam wishlist, price watchlist, and checks active deals.',
      },
      steam_screenshots: {
        zh: '查询本机 Steam 截图库并可附最新原图（auto 档下随截图隐私开关自动启停）。',
        en: 'Lists local Steam screenshots and optionally attaches the latest image (auto-gated by screenshotReachOut).',
      },
      steam_friends: {
        zh: '查询好友在线、在玩与备注昵称并置顶开黑搭子（auto 档下随好友隐私开关自动启停）。',
        en: 'Reports Steam friends with remarks and pinned squad mates (auto-gated by friendsEnabled).',
      },
      steam_chat_send: {
        zh: '向已知好友拟稿或经本机 Millennium 桥接直发私聊（auto 档下随私聊模式自动启停）。',
        en: 'Drafts or sends a DM to a known Steam friend via optional Millennium bridge (auto-gated by friendChatMode).',
      },
      steam_chat_history: {
        zh: '经纯 HTTPS 网页接口读取某位好友的近期私聊记录（auto 档下随私聊模式自动启停）。',
        en: 'Reads recent private chat messages with a Steam friend over HTTPS (auto-gated by friendChatMode).',
      },
      steam_status: {
        zh: '查看 Steam 目录、账号、网页登录、桥接、代理、工具集与开关状态。',
        en: 'Reports Steam path, account, web-API login, bridge, proxy, toolset tier, and privacy switches.',
      },
    }),
    events: describeSteamEvents(),
  },
};
