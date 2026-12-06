import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';
import { isIgnoredApp } from '../src/ignore.ts';
import {
  MILLENNIUM_PLUGIN_ID,
  MillenniumBridgeServer,
  buildMillenniumFrontendJs,
  detectMillennium,
} from '../src/millennium-bridge.ts';
import { ScreenshotWatcher, listScreenshots } from '../src/screenshots.ts';
import { SessionStore, formatDuration } from '../src/sessions.ts';
import {
  SteamQrAuthManager,
  buildCommunityCookieHeader,
  decodeJwtPayload,
  extractAccessTokenFromCookies,
  inspectRefreshToken,
} from '../src/steam-auth.ts';
import {
  SteamCmClient,
  accountIdToSteamId64,
  detectSquadTransition,
  diffNewLicensePackages,
  extractRichPresenceText,
  formatFriendDisplayName,
  formatLocalizedRichPresence,
  isIndividualSteamId64,
  isNonSteamGameId,
  matchesFriendTarget,
  parseRichPresenceKv,
  steamId64ToAccountId,
} from '../src/steam-cm.ts';
import { steamTools } from '../src/tools.ts';
import { WatchlistStore, formatDealLine } from '../src/wishlist.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function mkTmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

describe('工具软件忽略名单 (ignore.ts)', () => {
  it('默认过滤 OBS、Wallpaper Engine、Lossless Scaling 等软件，不误杀正常游戏', () => {
    expect(isIgnoredApp('431960', 'Wallpaper Engine')).toBe(true);
    expect(isIgnoredApp('993090', 'Lossless Scaling')).toBe(true);
    expect(isIgnoredApp('1905180', 'OBS Studio')).toBe(true);
    expect(isIgnoredApp('999999', 'Lossless Scaling Beta')).toBe(true);
    expect(isIgnoredApp('1245620', 'ELDEN RING')).toBe(false);
  });

  it('支持用户额外配置自定义忽略 AppID 或名称', () => {
    expect(isIgnoredApp('123456', 'MyTool', '123456, BenchMark')).toBe(true);
    expect(isIgnoredApp('888888', 'GPU Benchmark Pro', '123456, benchmark')).toBe(true);
    expect(isIgnoredApp('413150', 'Stardew Valley', '123456, benchmark')).toBe(false);
  });
});

describe('F12 截图库与监听 (screenshots.ts)', () => {
  it('列出截图按新到旧排序并排除 thumbnails 子目录', () => {
    const root = mkTmp('steam-shots-');
    const shots = join(root, 'userdata', '123', '760', 'remote', '570', 'screenshots');
    mkdirSync(join(shots, 'thumbnails'), { recursive: true });
    writeFileSync(join(shots, 'a.jpg'), Buffer.from([1, 2, 3]));
    writeFileSync(join(shots, 'thumbnails', 'a.jpg'), Buffer.from([1, 2]));
    writeFileSync(join(shots, 'notes.txt'), 'not an image');

    const list = listScreenshots(root, '123');
    expect(list).toHaveLength(1);
    expect(list[0].filename).toBe('a.jpg');
    expect(list[0].mime).toBe('image/jpeg');
  });

  it('ScreenshotWatcher 首次 seed 不报老图，后续新增稳定后只推一次', () => {
    const root = mkTmp('steam-watch-');
    const shots = join(root, 'userdata', '123', '760', 'remote', '570', 'screenshots');
    mkdirSync(shots, { recursive: true });
    writeFileSync(join(shots, 'old.png'), Buffer.from([1, 2, 3, 4]));

    const watcher = new ScreenshotWatcher();
    watcher.seed(root, '123');
    expect(watcher.poll(root, '123', Date.now())).toHaveLength(0);

    const t0 = Date.now();
    writeFileSync(join(shots, 'new.jpg'), Buffer.from([1, 2, 3, 4, 5]));
    expect(watcher.poll(root, '123', t0, 400)).toHaveLength(0); // 首轮等待稳定
    const ready = watcher.poll(root, '123', t0 + 500, 400);
    expect(ready).toHaveLength(1);
    expect(ready[0].filename).toBe('new.jpg');
    expect(watcher.poll(root, '123', t0 + 1000, 400)).toHaveLength(0); // 不重复推
  });
});

describe('单次游玩会话 (sessions.ts)', () => {
  it('记录起止时长、副状态与退游后延迟刷回的成就并持久化', () => {
    const dir = mkTmp('steam-sess-');
    const store = SessionStore.inDir(dir);
    store.start('1245620', 'ELDEN RING', 1_750_000_000_000);
    store.setRichPresence('1245620', '在宁姆格福探索');
    const finished = store.finish(1_750_003_600_000);
    expect(finished?.durationMs).toBe(3_600_000);
    expect(finished?.richPresence).toBe('在宁姆格福探索');

    // 退游 2 分钟后成就缓存才写回
    store.recordAchievements('1245620', [{ id: 'ACH_1', name: 'First Boss', rarity: 4.5 }], 1_750_003_720_000);
    // 重载磁盘确认已落盘且防重
    const reloaded = SessionStore.inDir(dir);
    reloaded.recordAchievements('1245620', [{ id: 'ACH_1', name: 'First Boss', rarity: 4.5 }], 1_750_003_730_000);
    const recent = reloaded.recent(5);
    expect(recent).toHaveLength(1);
    expect(recent[0].achievements).toHaveLength(1);
    expect(formatDuration(3_660_000)).toBe('1 小时 1 分钟');
  });
});

describe('吃灰游戏盲盒 (steam_pick)', () => {
  it('过滤忽略名单软件并按条件随机抽选', async () => {
    const root = mkTmp('steam-pick-');
    mkdirSync(join(root, 'steamapps'), { recursive: true });
    mkdirSync(join(root, 'userdata', '123456', 'config'), { recursive: true });
    writeFileSync(
      join(root, 'steamapps', 'appmanifest_431960.acf'),
      `"AppState"\n{\n  "appid" "431960"\n  "name" "Wallpaper Engine"\n  "installdir" "we"\n}\n`,
    );
    writeFileSync(
      join(root, 'steamapps', 'appmanifest_413150.acf'),
      `"AppState"\n{\n  "appid" "413150"\n  "name" "Stardew Valley"\n  "installdir" "sv"\n}\n`,
    );
    const tools = steamTools({
      cfg: () => ({ enabled: true, steamPath: root, steamId: '123456', apiKey: '', timeoutMs: 3000, proxy: 'direct' }),
      timezone: 'Asia/Shanghai',
    });
    const pick = tools.find((t) => t.name === 'steam_pick')!;
    const out = await (pick.handler as (a: Record<string, unknown>) => Promise<string>)({ mode: 'untouched', count: 3 });
    expect(out).toContain('Stardew Valley');
    expect(out).not.toContain('Wallpaper Engine');
  });
});

describe('愿望单与降价盯梢 (wishlist.ts)', () => {
  it('准确识别到目标价、平史低与显著折扣，且币种不符不误判史低', () => {
    const alerts = WatchlistStore.evaluateDeals({
      targets: [
        { appid: '100', name: 'TargetGame', source: 'watch', targetPrice: 50 },
        { appid: '200', name: 'HistLowGame', source: 'wishlist' },
        { appid: '300', name: 'TinySaleWish', source: 'wishlist' },
        { appid: '400', name: 'DiffCurrency', source: 'wishlist' },
      ],
      prices: new Map([
        ['100', { appid: '100', currency: 'CNY', initial: 10000, final: 4900, discountPercent: 51 }],
        ['200', { appid: '200', currency: 'CNY', initial: 20000, final: 10000, discountPercent: 50 }],
        ['300', { appid: '300', currency: 'CNY', initial: 10000, final: 9000, discountPercent: 10 }],
        ['400', { appid: '400', currency: 'CNY', initial: 10000, final: 8500, discountPercent: 15 }],
      ]),
      lows: new Map([
        ['200', { currency: 'CNY', all: 100, y1: 100, m3: 120, bestNow: null, steamNow: null }],
        ['400', { currency: 'USD', all: 100, y1: null, m3: null, bestNow: null, steamNow: null }],
      ]),
    });

    expect(alerts.map((a) => a.appid)).toEqual(['100', '200']);
    expect(alerts[0].hitTarget).toBe(true);
    expect(alerts[1].isHistoricalLow).toBe(true);
    expect(formatDealLine(alerts[1])).toContain('平/新史低');
  });
});

describe('Token 解析与 CM 纯逻辑 (steam-auth.ts & steam-cm.ts)', () => {
  function fakeJwt(payload: Record<string, unknown>): string {
    const h = Buffer.from(JSON.stringify({ alg: 'EdDSA', typ: 'JWT' })).toString('base64url');
    const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${h}.${p}.sig`;
  }

  it('校验 WebBrowser refreshToken 的 audience、拦截旧版桌面 client token，并解析 Cookie 与 access_token', () => {
    const webToken = fakeJwt({ iss: 'steam', sub: '76561198083722517', aud: ['web', 'derive'], exp: Math.floor(Date.now() / 1000) + 3600 });
    expect(decodeJwtPayload(webToken)?.sub).toBe('76561198083722517');
    const webInfo = inspectRefreshToken(webToken);
    expect(webInfo.valid).toBe(true);
    expect(webInfo.hasWebAudience).toBe(true);
    expect(webInfo.isLegacyClientToken).toBe(false);

    // 旧版桌面 client token 会导致本机 Steam 退出好友与聊天，必须拦截并标记 isLegacyClientToken
    const legacyClient = fakeJwt({ iss: 'steam', sub: '76561198083722517', aud: ['client', 'derive'], exp: Math.floor(Date.now() / 1000) + 3600 });
    const legacyInfo = inspectRefreshToken(legacyClient);
    expect(legacyInfo.valid).toBe(false);
    expect(legacyInfo.isLegacyClientToken).toBe(true);

    const access = fakeJwt({ sub: '76561198083722517', exp: Math.floor(Date.now() / 1000) + 7200 });
    const cookies = [
      `steamLoginSecure=76561198083722517%7C%7C${access}; Path=/; Domain=steamcommunity.com`,
      `steamLoginSecure=other; Path=/; Domain=store.steampowered.com`,
      `sessionid=abc123; Path=/; Domain=steamcommunity.com`,
    ];
    const parsed = extractAccessTokenFromCookies(cookies);
    expect(parsed?.accessToken).toBe(access);
    expect(parsed?.steamId64).toBe('76561198083722517');

    const header = buildCommunityCookieHeader(cookies);
    expect(header).toContain(`steamLoginSecure=76561198083722517%7C%7C${access}`);
    expect(header).toContain('sessionid=abc123');
    expect(header).not.toContain('steamLoginSecure=other');
    // 退出登录 cancel() 必须把 authenticated 等终态也重置回 idle，避免页面残留绿色成功文案
    const qrMgr = new SteamQrAuthManager(() => {});
    (qrMgr as unknown as { snapshot: { status: string; steamId64: string } }).snapshot = {
      status: 'authenticated',
      steamId64: '76561198083722517',
    };
    qrMgr.cancel();
    expect(qrMgr.getSnapshot().status).toBe('idle');
  });

  it('副状态解析与本地化、个人 SteamID 过滤、开黑搭子隐私边界、纯 HTTPS 零 CM 防回归', () => {
    expect(extractRichPresenceText({ rich_presence_string: '竞技排位 · 10:12' })).toBe('竞技排位 · 10:12');
    expect(extractRichPresenceText({ rich_presence_string: '#Status_Unresolved', rich_presence: [{ key: 'status', value: '大厅等人' }] })).toBe('大厅等人');

    // rich_presence_kv VDF / key=value 解析 + 本地化渲染
    const kv = parseRichPresenceKv('"RP"\n{\n\t"steam_display"\t"#Status_InMatch"\n\t"map"\t"#Map_Dust2"\n\t"score"\t"10:8"\n}\n');
    expect(kv.steam_display).toBe('#Status_InMatch');
    expect(kv.score).toBe('10:8');
    const loc = new Map<string, string>([
      ['#status_inmatch', '竞技模式 · %map%（%score%）'],
      ['#map_dust2', '炙热沙城 II'],
    ]);
    expect(formatLocalizedRichPresence(kv, loc)).toBe('竞技模式 · 炙热沙城 II（10:8）');
    expect(formatLocalizedRichPresence(parseRichPresenceKv('status=在宁姆格福探索'))).toBe('在宁姆格福探索');

    // SteamID64 个人账号过滤（排除群组 Clan type=7）与 accountId 互转
    expect(isIndividualSteamId64('76561198083722517')).toBe(true);
    expect(isIndividualSteamId64('103582791429521412')).toBe(false);
    const accId = steamId64ToAccountId('76561198083722517');
    expect(accountIdToSteamId64(accId)).toBe('76561198083722517');

    expect(matchesFriendTarget({ steamId64: '76561198000000001', name: 'Alice', nickname: '阿狸' }, ['alice'])).toBe(true);
    expect(matchesFriendTarget({ steamId64: '76561198000000001', name: 'Alice', nickname: '阿狸' }, ['阿狸'])).toBe(true);
    expect(matchesFriendTarget({ steamId64: '76561198000000001', name: 'Alice', nickname: '阿狸' }, ['Alice(阿狸)'])).toBe(true);
    expect(matchesFriendTarget({ steamId64: '76561198000000001', name: 'Alice' }, ['76561198000000001'])).toBe(true);
    expect(formatFriendDisplayName({ name: '舒浅SANAY', nickname: '小舒' })).toBe('舒浅SANAY(小舒)');
    expect(formatFriendDisplayName({ name: 'inna', nickname: 'inna' })).toBe('inna');
    expect(formatFriendDisplayName({ name: 'inna', nickname: '' })).toBe('inna');

    // 对方隐身(7)或离线(0)绝不触发
    expect(
      detectSquadTransition(
        { stateCode: 0, gameAppId: '' },
        { steamId64: '76561198000000001', name: 'Alice', stateCode: 7, gameAppId: '', gameName: '' },
        '',
      ),
    ).toBeNull();
    // 对方公开上线 → 触发 online
    expect(
      detectSquadTransition(
        { stateCode: 0, gameAppId: '' },
        { steamId64: '76561198000000001', name: 'Alice', stateCode: 1, gameAppId: '', gameName: '' },
        '',
      )?.kind,
    ).toBe('online');
    // 对方开工具软件 Wallpaper Engine → 忽略
    expect(
      detectSquadTransition(
        { stateCode: 1, gameAppId: '' },
        { steamId64: '76561198000000001', name: 'Alice', stateCode: 1, gameAppId: '431960', gameName: 'Wallpaper Engine' },
        '',
      ),
    ).toBeNull();
    // 新增游戏授权首次只建基线，第二次返回新增
    const first = diffNewLicensePackages(null, [10, 20]);
    expect(first.added).toEqual([]);
    const second = diffNewLicensePackages(first.nextKnown, [10, 20, 30]);
    expect(second.added).toEqual([30]);

    // 零 CM 冲突防回归：steam-cm.ts 绝不引入 steam-user、绝不建 CM 连接、绝不调用 setPersona
    const cmSrc = readFileSync(fileURLToPath(new URL('../src/steam-cm.ts', import.meta.url)), 'utf8');
    expect(cmSrc).not.toContain("require('steam-user')");
    expect(cmSrc).not.toContain("from 'steam-user'");
    expect(cmSrc).not.toMatch(/\.logOn\s*\(/);
    expect(cmSrc).not.toMatch(/\.setPersona\s*\(/);
    expect(cmSrc).toContain('IPlayerService/GetPlayerLinkDetails/v1/');
    expect(cmSrc).toContain('IFriendsListService/GetFriendsList/v1/');
  });
});

describe('环境提示词风格约束 (ENV_PROMPT.md)', () => {
  it('遵循三无原则：中性无预设称呼、保留不行动自由、精简行数与低 Token 预算', () => {
    const promptPath = fileURLToPath(new URL('../src/ENV_PROMPT.md', import.meta.url));
    const content = readFileSync(promptPath, 'utf8');
    expect(content).toContain('保持沉默');
    expect(content).not.toContain('伙伴');
    expect(content).not.toContain('主人');
    expect(content).not.toContain('这人');
    expect(content).not.toContain('桌宠');
    expect(content).not.toContain('微信');
    expect(content).not.toContain('F12');
    expect(content).not.toContain('喜加一');
    expect(content).not.toContain('工具速查');
    expect(content.split(/\r?\n/).length).toBeLessThanOrEqual(16);
  });
});

describe('安全边界：私聊确认门、好友隐私开关与截图看图开关', () => {
  const ctxOf = (extra: { round?: number; signal?: AbortSignal } = {}) =>
    ({
      role: 'main',
      log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
      ...extra,
    }) as never;

  function makeMockCm() {
    const sent: Array<{ to: string; message: string }> = [];
    const alice = {
      steamId64: '76561198000000001',
      name: 'Alice',
      stateCode: 1,
      state: '在线',
      gameAppId: '',
      gameName: '',
      richPresence: '',
    };
    const bob = {
      steamId64: '76561198000000002',
      name: 'Bob',
      stateCode: 1,
      state: '在线',
      gameAppId: '',
      gameName: '',
      richPresence: '',
    };
    const cm = {
      status: () => ({
        configured: true,
        connected: true,
        connecting: false,
        steamId64: '76561198083722517',
        personaName: 'Partner',
        hasAccessToken: true,
        friendsCount: 2,
        richPresence: null,
        lastError: '',
      }),
      getFriendsList: () => [alice, bob],
      resolveFriend: (q: string, opts?: { requireKnown?: boolean }) => {
        const hit = [alice, bob].find((f) => f.steamId64 === q || f.name.toLowerCase() === q.toLowerCase());
        if (hit) return { ok: true as const, friend: hit };
        if (opts?.requireKnown) return { ok: false as const, error: `${q} 不在好友列表中` };
        return { ok: false as const, error: `没找到 ${q}` };
      },
      sendFriendMessage: async (to: string, message: string) => {
        sent.push({ to, message });
        return { ok: true as const, friend: to === alice.steamId64 ? alice : bob };
      },
      getFriendChatHistory: async (to: string) => ({
        ok: true as const,
        friend: to === alice.steamId64 ? alice : bob,
        records: [{ steamId64: to, senderName: 'Alice', fromSelf: false, message: 'hi', at: Date.now() }],
      }),
    };
    return { cm, sent };
  }

  it('CM 已连接时 steam_friends 在 auto 模式默认隐藏，在 full 兜底模式仍受 friendsEnabled 开关约束', async () => {
    const { cm } = makeMockCm();
    const toolsAutoOff = steamTools({
      cfg: () => ({ enabled: true, steamPath: '', steamId: '', apiKey: '', timeoutMs: 3000, friendsEnabled: false }),
      timezone: 'Asia/Shanghai',
      cm: () => cm as never,
    });
    expect(toolsAutoOff.find((t) => t.name === 'steam_friends')).toBeUndefined();

    const toolsFullOff = steamTools({
      cfg: () => ({ enabled: true, toolset: 'full', steamPath: '', steamId: '', apiKey: '', timeoutMs: 3000, friendsEnabled: false }),
      timezone: 'Asia/Shanghai',
      cm: () => cm as never,
    });
    const fnOff = toolsFullOff.find((t) => t.name === 'steam_friends')!;
    const outOff = await fnOff.handler({}, ctxOf());
    expect(typeof outOff === 'object' && outOff.failed).toBe(true);
    expect(typeof outOff === 'string' ? outOff : outOff.text).toContain('未开启');

    const toolsOn = steamTools({
      cfg: () => ({ enabled: true, steamPath: '', steamId: '', apiKey: '', timeoutMs: 3000, friendsEnabled: true }),
      timezone: 'Asia/Shanghai',
      cm: () => cm as never,
    });
    const fnOn = toolsOn.find((t) => t.name === 'steam_friends')!;
    const outOn = await fnOn.handler({}, ctxOf());
    expect(typeof outOn === 'string' ? outOn : outOn.text).toContain('Alice');
  });

  it('steam_friends 正确列出游戏中好友（未命中标准游戏名标注为「非Steam游戏中」）、展示「真名(昵称)」并将固定开黑搭子置顶', async () => {
    expect(isNonSteamGameId('15244648441914064896')).toBe(true);
    expect(isNonSteamGameId('730')).toBe(false);
    expect(isNonSteamGameId('0')).toBe(false);

    const friendsList = [
      {
        steamId64: '76561198000000011',
        name: 'GamerOne',
        nickname: '一号玩家',
        stateCode: 1,
        state: '在线',
        gameAppId: '1245620',
        gameName: '艾尔登法环',
        richPresence: '在宁姆格福探索',
      },
      {
        steamId64: '76561198000000012',
        name: 'CustomShortcutPlayer',
        nickname: '',
        stateCode: 1,
        state: '在线',
        gameAppId: '15244648441914064896',
        gameName: '',
        richPresence: '',
      },
      {
        steamId64: '76561198000000013',
        name: '舒浅SANAY',
        nickname: '小舒',
        stateCode: 0,
        state: '离线',
        gameAppId: '',
        gameName: '',
        richPresence: '',
      },
    ];
    const mockCm = {
      status: () => ({
        configured: true,
        connected: true,
        connecting: false,
        steamId64: '76561198083722517',
        personaName: 'Partner',
        hasAccessToken: true,
        friendsCount: friendsList.length,
        richPresence: null,
        lastError: '',
      }),
      getFriendsList: () => friendsList,
    };
    const tools = steamTools({
      cfg: () => ({
        enabled: true,
        steamPath: '',
        steamId: '',
        apiKey: '',
        timeoutMs: 3000,
        friendsEnabled: true,
        squadFriends: '小舒',
      }),
      timezone: 'Asia/Shanghai',
      cm: () => mockCm as never,
    });
    const fn = tools.find((t) => t.name === 'steam_friends')!;
    const out = String(await fn.handler({ only_online: true }, ctxOf()));
    const lines = out.split('\n');
    expect(lines[0]).toContain('游戏中 2');
    expect(lines[0]).toContain('固定开黑搭子 1 位已置顶');
    // 第一条必须是固定开黑搭子（即使当前离线且 only_online=true，也置顶展示备注）
    expect(lines[1]).toBe('- [开黑搭子] 舒浅SANAY(小舒) — 离线');
    // 游戏中好友必须展示游戏中与游戏名（含备注与副状态），非 Steam 自定义游戏标注为「非Steam游戏中」不暴露裸 AppID
    expect(out).toContain('- GamerOne(一号玩家) — 游戏中·艾尔登法环（在宁姆格福探索）');
    expect(out).toContain('- CustomShortcutPlayer — 非Steam游戏中');
    expect(out).not.toContain('15244648441914064896');
  });

  it('steam_chat_send 在 off 拒发、强制校验白名单与已知好友，relay 模式强制跨轮 confirm_token 确认门', async () => {
    const { cm, sent } = makeMockCm();
    const cfg: Record<string, unknown> = {
      enabled: true,
      toolset: 'full',
      steamPath: '',
      steamId: '',
      apiKey: '',
      timeoutMs: 3000,
      friendChatMode: 'off',
      friendChatAllowlist: 'Alice',
    };
    const tools = steamTools({
      cfg: () => cfg as never,
      timezone: 'Asia/Shanghai',
      cm: () => cm as never,
    });
    const sendTool = tools.find((t) => t.name === 'steam_chat_send')!;
    const histTool = tools.find((t) => t.name === 'steam_chat_history')!;
    expect(sendTool.barrierAfter).toBe(true);

    // off 模式同时拦截发与读
    const offRes = await sendTool.handler({ friend: 'Alice', message: 'hello' }, ctxOf({ round: 1 }));
    expect(typeof offRes === 'object' && offRes.failed).toBe(true);
    const offHist = await histTool.handler({ friend: 'Alice' }, ctxOf({ round: 1 }));
    expect(typeof offHist === 'object' && offHist.failed).toBe(true);
    expect(typeof offHist === 'string' ? offHist : offHist.text).toContain('已关闭');

    // 切到 relay 模式
    cfg.friendChatMode = 'relay';
    // 非白名单好友被拒
    const notAllowed = await sendTool.handler({ friend: 'Bob', message: 'hi' }, ctxOf({ round: 2 }));
    expect(typeof notAllowed === 'object' && notAllowed.failed).toBe(true);
    const notAllowedHist = await histTool.handler({ friend: 'Bob' }, ctxOf({ round: 2 }));
    expect(typeof notAllowedHist === 'object' && notAllowedHist.failed).toBe(true);
    expect(typeof notAllowedHist === 'string' ? notAllowedHist : notAllowedHist.text).toContain('白名单');

    // 陌生 17 位 SteamID64 被拒
    const unknownId = await sendTool.handler({ friend: '76561199999999999', message: 'hi' }, ctxOf({ round: 2 }));
    expect(typeof unknownId === 'object' && unknownId.failed).toBe(true);

    // 首次不带 confirm_token → 只生成草稿，不实际发出
    const draft = await sendTool.handler({ friend: 'Alice', message: '稍等五分钟' }, ctxOf({ round: 3 }));
    const draftText = typeof draft === 'string' ? draft : draft.text;
    expect(draftText).toContain('未发送');
    expect(sent).toHaveLength(0);
    const token = draftText.match(/confirm_token=([0-9a-f]+)/)?.[1];
    expect(token).toBeTruthy();

    // 同一 round 直接拿口令确认 → 拒绝
    const sameRound = await sendTool.handler({ friend: 'Alice', message: '稍等五分钟', confirm_token: token }, ctxOf({ round: 3 }));
    expect(typeof sameRound === 'object' && sameRound.failed).toBe(true);
    expect(sent).toHaveLength(0);

    // 内容被篡改 → 拒绝
    const tampered = await sendTool.handler({ friend: 'Alice', message: '改掉内容', confirm_token: token }, ctxOf({ round: 4 }));
    expect(typeof tampered === 'object' && tampered.failed).toBe(true);
    expect(sent).toHaveLength(0);

    // 后续轮次携带原口令与原内容 → 成功发出，且口令一次性失效
    const okSend = await sendTool.handler({ friend: 'Alice', message: '稍等五分钟', confirm_token: token }, ctxOf({ round: 4 }));
    expect(typeof okSend === 'string' ? okSend : okSend.text).toContain('已发给 Alice');
    expect(sent).toHaveLength(1);

    const replay = await sendTool.handler({ friend: 'Alice', message: '稍等五分钟', confirm_token: token }, ctxOf({ round: 5 }));
    expect(typeof replay === 'object' && replay.failed).toBe(true);
    expect(sent).toHaveLength(1);

    // 已取消信号直接拒发
    cfg.friendChatMode = 'auto';
    const ac = new AbortController();
    ac.abort();
    const aborted = await sendTool.handler({ friend: 'Alice', message: 'test' }, ctxOf({ round: 6, signal: ac.signal }));
    expect(typeof aborted === 'object' && aborted.failed).toBe(true);
    expect(sent).toHaveLength(1);
  });

  it('steam_screenshots 未开启 screenshotReachOut 时 auto 隐藏、full 兜底拒看原图，开启但模型不支持图片时明示未附原图', async () => {
    const root = mkTmp('steam-shot-gate-');
    const shots = join(root, 'userdata', '123', '760', 'remote', '570', 'screenshots');
    mkdirSync(shots, { recursive: true });
    writeFileSync(join(shots, 'shot.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

    const toolsAutoClosed = steamTools({
      cfg: () => ({ enabled: true, steamPath: root, steamId: '123', apiKey: '', timeoutMs: 3000, screenshotReachOut: false }),
      timezone: 'Asia/Shanghai',
    });
    expect(toolsAutoClosed.find((t) => t.name === 'steam_screenshots')).toBeUndefined();

    const toolsClosed = steamTools({
      cfg: () => ({ enabled: true, toolset: 'full', steamPath: root, steamId: '123', apiKey: '', timeoutMs: 3000, screenshotReachOut: false }),
      timezone: 'Asia/Shanghai',
    });
    const shotToolClosed = toolsClosed.find((t) => t.name === 'steam_screenshots')!;
    const listOnly = await shotToolClosed.handler({ view: false }, ctxOf());
    expect(String(listOnly)).toContain('最近 1 张截图');
    const denied = await shotToolClosed.handler({ view: true }, ctxOf());
    expect(typeof denied === 'object' && denied.failed).toBe(true);
    expect(typeof denied === 'string' ? denied : denied.text).toContain('未开启');

    const toolsNoVision = steamTools({
      cfg: () => ({ enabled: true, steamPath: root, steamId: '123', apiKey: '', timeoutMs: 3000, screenshotReachOut: true }),
      timezone: 'Asia/Shanghai',
      modelAcceptsImage: () => false,
    });
    const shotToolNoVision = toolsNoVision.find((t) => t.name === 'steam_screenshots')!;
    const out = await shotToolNoVision.handler({ view: true }, ctxOf());
    expect(typeof out === 'object' && out.text.includes('未附原图')).toBe(true);
    expect(typeof out === 'object' && !out.blobs).toBe(true);
  });
});

describe('Millennium 本机桥接插件与受鉴权回环服务 (millennium-bridge.ts)', () => {
  it('能检测、安装、更新配置、校验前端 JS 语法、完成回环鉴权收发并彻底卸载', async () => {
    const steamRoot = mkTmp('steam-millennium-');
    const cfgDir = join(steamRoot, 'millennium', 'config');
    mkdirSync(cfgDir, { recursive: true });
    const cfgPath = join(cfgDir, 'config.json');
    writeFileSync(
      cfgPath,
      JSON.stringify(
        {
          plugins: { enabledPlugins: ['size-on-disk'] },
          themes: { activeTheme: 'NEVKO-UI' },
        },
        null,
        2,
      ),
      'utf8',
    );

    // 1. 生成的前端注入脚本本身必须通过 JS 语法解析
    expect(() => new Script(buildMillenniumFrontendJs())).not.toThrow();

    // 2. 安装前可识别出本机 Millennium 且未安装桥接插件
    const before = detectMillennium(steamRoot);
    expect(before.millenniumDetected).toBe(true);
    expect(before.pluginInstalled).toBe(false);
    expect(before.pluginEnabled).toBe(false);

    // 3. 一键安装并启动本地回环服务
    const bridge = new MillenniumBridgeServer(() => steamRoot);
    try {
      const installed = await bridge.installAndStart();
      expect(installed.ok).toBe(true);
      if (!installed.ok) return;
      expect(installed.status.pluginInstalled).toBe(true);
      expect(installed.status.pluginEnabled).toBe(true);
      expect(installed.status.serverListening).toBe(true);

      // 不破坏原有主题与其他插件配置
      const savedCfg = JSON.parse(readFileSync(cfgPath, 'utf8')) as {
        plugins: { enabledPlugins: string[] };
        themes: { activeTheme: string };
      };
      expect(savedCfg.themes.activeTheme).toBe('NEVKO-UI');
      expect(savedCfg.plugins.enabledPlugins).toEqual(['size-on-disk', MILLENNIUM_PLUGIN_ID]);

      const ep = bridge.endpointInfo();
      expect(ep).toBeTruthy();
      if (!ep) return;
      expect(ep.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

      // 4. 安全边界：无令牌 401，带 Origin 头（浏览器 CSRF）403
      const noAuth = await fetch(`${ep.url}/poll`, { method: 'POST', body: '{}' });
      expect(noAuth.status).toBe(401);
      const csrf = await fetch(`${ep.url}/poll`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ep.token}`, Origin: 'https://evil.example' },
        body: '{}',
      });
      expect(csrf.status).toBe(403);

      // 5. 模拟 Steam Millennium 插件心跳上线
      const hb = await fetch(`${ep.url}/poll`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ep.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ friendsReady: true, selfSteamId64: '76561198083722517' }),
      });
      expect(hb.status).toBe(200);
      expect(bridge.status().bridgeOnline).toBe(true);
      expect(bridge.status().friendsReady).toBe(true);

      // 6. 跨账号校验拦截
      const wrongAccount = await bridge.sendFriendMessage('76561198000000001', 'hi', '76561198000000999');
      expect(wrongAccount.ok).toBe(false);
      if (!wrongAccount.ok) expect(wrongAccount.error).toContain('不一致');

      // 7. 正常发信：入队 -> Steam /poll 领单 -> /result 回执 -> sendFriendMessage 返回 ok
      const sendPromise = bridge.sendFriendMessage('76561198000000001', '开黑吗', '76561198083722517');
      const pollCmdRes = await fetch(`${ep.url}/poll`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ep.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ friendsReady: true, selfSteamId64: '76561198083722517' }),
      });
      const pollData = (await pollCmdRes.json()) as {
        ok: boolean;
        command?: { id: string; type: string; steamId64: string; message: string };
      };
      expect(pollData.ok).toBe(true);
      expect(pollData.command?.steamId64).toBe('76561198000000001');
      expect(pollData.command?.message).toBe('开黑吗');

      const reportRes = await fetch(`${ep.url}/result`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ep.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: pollData.command?.id, ok: true }),
      });
      expect(reportRes.status).toBe(200);

      const finalSend = await sendPromise;
      expect(finalSend).toEqual({ ok: true });

      // 8. 卸载彻底清理插件目录、bridge.json 与 enabledPlugins
      const uninstalled = await bridge.uninstallAndStop();
      expect(uninstalled.ok).toBe(true);
      expect(existsSync(installed.status.pluginDir)).toBe(false);
      const afterCfg = JSON.parse(readFileSync(cfgPath, 'utf8')) as { plugins: { enabledPlugins: string[] } };
      expect(afterCfg.plugins.enabledPlugins).toEqual(['size-on-disk']);
    } finally {
      await bridge.stop();
    }
  });

  it('三方发言角色区分：助手经 steam_chat_send 发出的消息与伙伴本人手动发出的消息绝不混淆', async () => {
    const cm = new SteamCmClient('', {
      getIgnoredApps: () => '',
      getSquadFriends: () => '',
      isRichPresenceEnabled: () => false,
      isPurchaseEnabled: () => false,
      isCommunityNotifyEnabled: () => false,
      sendViaBridge: async () => ({ ok: true as const }),
    });
    const friendSid = '76561199073329632';
    const internal = cm as unknown as {
      connected: boolean;
      steamId64: string;
      friends: Map<string, { steamId64: string; name: string; nickname: string; stateCode: number; state: string; gameAppId: string; gameName: string; richPresence: string }>;
    };
    internal.connected = true;
    internal.steamId64 = '76561198083722517';
    internal.friends.set(friendSid, {
      steamId64: friendSid,
      name: '舒浅SANAY',
      nickname: '小舒',
      stateCode: 1,
      state: '在线',
      gameAppId: '',
      gameName: '',
      richPresence: '',
    });

    // 1. 助手经桥接发出「在呢」
    const sendRes = await cm.sendFriendMessage(friendSid, '在呢');
    expect(sendRes.ok).toBe(true);

    const ts1 = Math.floor(Date.now() / 1000);
    // 2. 轮询收到第一条同文回声 → 识别为 assistant 并消耗一次指纹
    expect(cm.classifySelfMessage(friendSid, '在呢', ts1, 0, { consume: true })).toBe('assistant');
    // 历史查询再次查同一条 (ts1, 0) → 依然保持 assistant
    expect(cm.classifySelfMessage(friendSid, '在呢', ts1, 0, { consume: false })).toBe('assistant');
    // 3. 伙伴本人稍后在 PC Steam 也手动发了一句相同的「在呢」 → 指纹已消耗，准确归为 partner
    expect(cm.classifySelfMessage(friendSid, '在呢', ts1 + 5, 0, { consume: true })).toBe('partner');
    // 4. 伙伴手动发的其他话「截个图让我看看」 → partner
    expect(cm.classifySelfMessage(friendSid, '截个图让我看看', ts1 + 8, 0, { consume: true })).toBe('partner');

    // 5. steam_chat_history 明确渲染「你(助手)」「伙伴本人」「舒浅SANAY(小舒)」三方标签
    const mockCm = {
      status: () => ({ connected: true }),
      resolveFriend: () => ({
        ok: true as const,
        friend: { steamId64: friendSid, name: '舒浅SANAY', nickname: '小舒', stateCode: 1, state: '在线', gameAppId: '', gameName: '', richPresence: '' },
      }),
      getFriendChatHistory: async () => ({
        ok: true as const,
        friend: { steamId64: friendSid, name: '舒浅SANAY', nickname: '小舒', stateCode: 1, state: '在线', gameAppId: '', gameName: '', richPresence: '' },
        records: [
          { steamId64: friendSid, senderName: '你(助手)', fromSelf: true, senderRole: 'assistant' as const, message: '在呢', at: Date.now() - 3000 },
          { steamId64: friendSid, senderName: '本人', fromSelf: true, senderRole: 'partner' as const, message: '截个图让我看看', at: Date.now() - 2000 },
          { steamId64: friendSid, senderName: '舒浅SANAY(小舒)', fromSelf: false, senderRole: 'friend' as const, message: '关了', at: Date.now() - 1000 },
        ],
      }),
    };
    const tools = steamTools({
      cfg: () => ({ enabled: true, steamPath: '', steamId: '', apiKey: '', timeoutMs: 3000, friendChatMode: 'auto' }),
      timezone: 'Asia/Shanghai',
      cm: () => mockCm as never,
    });
    const histTool = tools.find((t) => t.name === 'steam_chat_history')!;
    const out = String(
      await histTool.handler(
        { friend: '小舒' },
        { role: 'main', log: { debug() {}, info() {}, warn() {}, error() {}, emit() {} } } as never,
      ),
    );
    expect(out).toContain('你(助手): 在呢');
    expect(out).toContain('本人: 截个图让我看看');
    expect(out).toContain('舒浅SANAY(小舒): 关了');

    cm.stop();
  });
});
