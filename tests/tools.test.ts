import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { STEAM_TOOL_DECLS, resetApiCaches, resolveActiveToolNames, steamTools } from '../src/tools.ts';

afterEach(() => {
  vi.unstubAllGlobals();
  resetApiCaches();
});

/** 只测不碰文件系统与网络的分支:好友开关与 key 的两道闸。 */
function toolsWith(cfg: Record<string, unknown>) {
  const tools = steamTools({
    cfg: () => ({ enabled: true, steamPath: '', steamId: '', apiKey: '', timeoutMs: 12000, pollSeconds: 3, ...cfg }),
    timezone: 'Asia/Shanghai',
  });
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<string> => {
    const tool = tools.find((item) => item.name === name)!;
    const out = await (tool.handler as unknown as (a: Record<string, unknown>) => Promise<string | { text: string }>)(args);
    return typeof out === 'string' ? out : out.text;
  };
  const callRaw = async (name: string, args: Record<string, unknown> = {}): Promise<string | { text: string; failed?: boolean }> => {
    const tool = tools.find((item) => item.name === name)!;
    return await (tool.handler as unknown as (a: Record<string, unknown>) => Promise<string | { text: string; failed?: boolean }>)(args);
  };
  return { call, callRaw, tools };
}

describe('toolset 随模块开关自动启停与兜底模式', () => {
  it('默认 auto 模式只注册 10 个基础工具，隐藏 4 个默认关闭的隐私/联动工具', () => {
    const { tools } = toolsWith({});
    const names = tools.map((t) => t.name);
    expect(names).toHaveLength(10);
    expect(names).toContain('steam_now');
    expect(names).not.toContain('steam_screenshots');
    expect(names).not.toContain('steam_friends');
    expect(names).not.toContain('steam_chat_send');
    expect(names).not.toContain('steam_chat_history');
  });

  it('auto 模式下各隐私/联动工具随对应开关自动开启', () => {
    expect(resolveActiveToolNames({ enabled: true, steamPath: '', steamId: '', apiKey: '', timeoutMs: 3000, screenshotReachOut: true })).toContain('steam_screenshots');
    expect(resolveActiveToolNames({ enabled: true, steamPath: '', steamId: '', apiKey: '', timeoutMs: 3000, friendsEnabled: true })).toContain('steam_friends');

    const withChat = resolveActiveToolNames({
      enabled: true,
      steamPath: '',
      steamId: '',
      apiKey: '',
      timeoutMs: 3000,
      friendChatMode: 'relay',
    });
    expect(withChat).toContain('steam_chat_send');
    expect(withChat).toContain('steam_chat_history');

    const allOn = resolveActiveToolNames({
      enabled: true,
      steamPath: '',
      steamId: '',
      apiKey: '',
      timeoutMs: 3000,
      screenshotReachOut: true,
      friendsEnabled: true,
      friendChatMode: 'auto',
    });
    expect(allOn).toHaveLength(14);
  });

  it('minimal 模式无论开关如何仅注册 steam_now（极省 Token）', () => {
    const { tools } = toolsWith({
      toolset: 'minimal',
      screenshotReachOut: true,
      friendsEnabled: true,
      friendChatMode: 'auto',
    });
    expect(tools.map((t) => t.name)).toEqual(['steam_now']);
  });

  it('full 兜底模式即使关闭全部隐私开关也注册全部 14 个工具，且调用时由 handler 拦回', async () => {
    const { tools, callRaw } = toolsWith({ toolset: 'full' });
    expect(tools).toHaveLength(14);
    const out = await callRaw('steam_friends');
    expect(typeof out === 'object' && out.failed).toBe(true);
    const text = typeof out === 'string' ? out : out.text;
    expect(text).toContain('未开启');
    expect(text).toContain('friendsEnabled');
  });

  it('steam_pick 参数收敛为 mode + count 两个字段', () => {
    const pick = STEAM_TOOL_DECLS.find((t) => t.name === 'steam_pick')!;
    const props = Object.keys((pick.parameters as { properties: Record<string, unknown> }).properties);
    expect(props).toEqual(['mode', 'count']);
  });
});

describe('steam_friends 的两道闸', () => {
  it('开了开关但没配 key 时，提示需要 key 并标 failed', async () => {
    const { callRaw } = toolsWith({ friendsEnabled: true });
    const out = await callRaw('steam_friends');
    expect(typeof out === 'object' && out.failed).toBe(true);
    expect(typeof out === 'string' ? out : out.text).toContain('API key');
  });
});

describe('工具清单与 Cortico 契约校验', () => {
  it('STEAM_TOOL_DECLS 共 14 个工具，名字都带 steam_ 前缀且不重复', () => {
    const names = STEAM_TOOL_DECLS.map((tool) => tool.name);
    expect(names).toHaveLength(14);
    expect(new Set(names).size).toBe(14);
    for (const name of names) expect(name.startsWith('steam_')).toBe(true);
  });

  it('每个工具都在 describe 里有一份非空 summary', async () => {
    const { STEAM } = await import('../src/definition.ts');
    const byName = new Map((STEAM.describe?.tools ?? []).map((tool) => [tool.name, tool]));
    for (const tool of STEAM_TOOL_DECLS) {
      const desc = byName.get(tool.name);
      expect(desc, `缺少 ${tool.name} 的 describe`).toBeTruthy();
      expect(desc?.summary, `缺少 ${tool.name} 的 summary`).toBeTruthy();
    }
  });

  it('通过 Cortico dryMountWorld 与 checkDescribe（0 失败 0 告警）', async () => {
    const { dryMountWorld } = await import('cortico/extensions/dry-mount.ts');
    const { checkDescribe } = await import('cortico/extensions/describe-export.ts');
    const { STEAM } = await import('../src/definition.ts');
    const scratchDir = mkdtempSync(join(tmpdir(), 'steam-drymount-'));
    try {
      const mount = await dryMountWorld(STEAM, { scratchDir, packageDir: process.cwd(), hasWebUiClient: true });
      expect(mount.failures).toEqual([]);
      expect(mount.warnings).toEqual([]);
      const desc = await checkDescribe('world', STEAM, 'describe.json', { scratchDir, packageDir: process.cwd() });
      expect(desc.failures).toEqual([]);
      expect(desc.warnings).toEqual([]);
    } finally {
      rmSync(scratchDir, { recursive: true, force: true });
    }
  });
});

describe('回归:库合并、成就稀有度与 playtime 参数', () => {
  it('未配 API key 时 steam_achievements show_missing 仍展示本地缓存稀有度', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'steam-tools-ach-'));
    try {
      mkdirSync(join(dir, 'steamapps'), { recursive: true });
      mkdirSync(join(dir, 'userdata', '123456789', 'config', 'librarycache'), { recursive: true });
      writeFileSync(
        join(dir, 'steamapps', 'appmanifest_413150.acf'),
        `"AppState"\n{\n  "appid" "413150"\n  "name" "Stardew Valley"\n  "installdir" "Stardew Valley"\n}\n`,
        'utf8',
      );
      writeFileSync(
        join(dir, 'userdata', '123456789', 'config', 'librarycache', '413150.json'),
        JSON.stringify([
          [
            'achievements',
            {
              data: {
                nTotal: 2,
                nAchieved: 1,
                vecHighlight: [{ strID: 'A1', strName: 'Done', bAchieved: true, flAchieved: 50 }],
                vecUnachieved: [{ strID: 'A2', strName: 'Rare One', strDescription: 'Hard', flAchieved: 2.3 }],
              },
            },
          ],
        ]),
        'utf8',
      );
      const { call } = toolsWith({ steamPath: dir, steamId: '123456789', proxy: 'direct' });
      const text = await call('steam_achievements', { query: 'Stardew', show_missing: true });
      expect(text).toContain('Rare One(全服 2.3%)');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('配了 API key 时 steam_library untouched 包含 GetOwnedGames 里未安装的 0 时长游戏,换 key 刷新缓存', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'steam-tools-owned-'));
    try {
      mkdirSync(join(dir, 'steamapps'), { recursive: true });
      mkdirSync(join(dir, 'userdata', '123456789', 'config'), { recursive: true });
      let currentKey = 'a'.repeat(32);
      const seenKeys: string[] = [];
      vi.stubGlobal('fetch', async (input: string | URL) => {
        const url = String(input);
        const key = new URL(url).searchParams.get('key') ?? '';
        seenKeys.push(key);
        const games =
          key === 'a'.repeat(32)
            ? [{ appid: 620, name: 'Portal 2', playtime_forever: 0, rtime_last_played: 0 }]
            : [{ appid: 400, name: 'Portal', playtime_forever: 0, rtime_last_played: 0 }];
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ response: { games } }),
        } as unknown as Response;
      });
      const tools = steamTools({
        cfg: () => ({
          enabled: true,
          steamPath: dir,
          steamId: '123456789',
          apiKey: currentKey,
          timeoutMs: 3000,
          proxy: 'direct',
        }),
        timezone: 'Asia/Shanghai',
      });
      const libTool = tools.find((t) => t.name === 'steam_library')!;
      const first = await (libTool.handler as (a: Record<string, unknown>) => Promise<string>)({ filter: 'untouched' });
      expect(first).toContain('Portal 2');

      currentKey = 'b'.repeat(32);
      const second = await (libTool.handler as (a: Record<string, unknown>) => Promise<string>)({ filter: 'untouched' });
      expect(second).toContain('Portal(400)');
      expect(seenKeys).toEqual(['a'.repeat(32), 'b'.repeat(32)]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('steam_playtime 收到非法 since 格式时直接提示错误而非静默忽略', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'steam-tools-since-'));
    try {
      mkdirSync(join(dir, 'steamapps'), { recursive: true });
      const { call } = toolsWith({ steamPath: dir, steamId: '123456789', proxy: 'direct' });
      const text = await call('steam_playtime', { since: '昨天' });
      expect(text).toContain('无法识别时间');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('配了 API key 但国内网络不可达时，steam_profile 降级返回本机昵称且后续请求命中短熔断不重复卡死', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'steam-tools-offline-'));
    try {
      mkdirSync(join(dir, 'steamapps'), { recursive: true });
      mkdirSync(join(dir, 'config'), { recursive: true });
      mkdirSync(join(dir, 'userdata', '123456789', 'config'), { recursive: true });
      writeFileSync(
        join(dir, 'config', 'loginusers.vdf'),
        `"users"\n{\n  "76561198083722517"\n  {\n    "PersonaName" "LocalPlayerCN"\n    "Timestamp" "1792924628"\n  }\n}\n`,
        'utf8',
      );
      writeFileSync(
        join(dir, 'steamapps', 'appmanifest_413150.acf'),
        `"AppState"\n{\n  "appid" "413150"\n  "name" "Stardew Valley"\n  "installdir" "Stardew Valley"\n}\n`,
        'utf8',
      );

      let fetchCalls = 0;
      vi.stubGlobal('fetch', async () => {
        fetchCalls += 1;
        throw new Error('connect ETIMEDOUT');
      });

      const { call } = toolsWith({
        steamPath: dir,
        steamId: '123456789',
        apiKey: 'a'.repeat(32),
        timeoutMs: 3000,
        proxy: 'direct',
      });

      // 1. steam_profile 联网失败后仍返回本机昵称与 SteamID64，而不是只报「档案拉取失败」
      const profile = await call('steam_profile');
      expect(profile).toContain('LocalPlayerCN');
      expect(profile).toContain('76561198083722517');
      expect(profile).toContain('本机 Steam 记录');
      const callsAfterProfile = fetchCalls;
      expect(callsAfterProfile).toBeGreaterThan(0);

      // 2. 已触发短熔断，后续 steam_library 直接用本地数据、不再发起联网等待
      const lib = await call('steam_library', { filter: 'installed' });
      expect(lib).toContain('Stardew Valley');
      expect(fetchCalls).toBe(callsAfterProfile);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
