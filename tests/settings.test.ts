import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { STEAM_DEFAULTS } from '../src/config.ts';
import { EN_LOCALE, ZH_LOCALE, createSteamI18n, validateLocaleParity } from '../src/locales/index.ts';
import {
  ITAD_SECRET_NAME,
  STEAM_ACCOUNT_PANEL_ID,
  STEAM_PANEL_ID,
  STEAM_SECRET_NAME,
  STEAM_SOCIAL_PANEL_ID,
  invokePanelScoped,
  invokeSteamPanel,
  keyState,
  steamConfigGroups,
} from '../src/settings.ts';

function makeDeps(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    deps: {
      secret: (name: string) => store.get(name) ?? '',
      storeSecret: (name: string, value: string) => {
        store.set(name, value);
      },
      envFile: () => '',
    },
  };
}

describe('面板:两个 key 的状态', () => {
  it('未配置时两个都是 false,并带各自的申请地址', () => {
    const { deps } = makeDeps();
    const state = keyState(deps);
    expect(state.steam.configured).toBe(false);
    expect(state.itad.configured).toBe(false);
    expect(state.steam.applyUrl).toContain('steamcommunity.com');
    expect(state.itad.applyUrl).toContain('isthereanydeal.com');
  });

  it('已配置时只回掩码,不回明文', () => {
    const { deps } = makeDeps({ [STEAM_SECRET_NAME]: 'A'.repeat(32), [ITAD_SECRET_NAME]: 'abcdefghijklmnop1234' });
    const state = keyState(deps);
    expect(state.steam.masked).toBe('AAAA…AAAA');
    expect(JSON.stringify(state)).not.toContain('A'.repeat(32));
  });
});

describe('面板:保存与校验', () => {
  it('Steam key 必须是 32 位十六进制', () => {
    const { deps } = makeDeps();
    const bad = invokeSteamPanel(deps, 'save', ['not-a-key']);
    expect('error' in bad).toBe(true);
    const good = invokeSteamPanel(deps, 'save', ['f'.repeat(32)]);
    expect('error' in good).toBe(false);
    if (!('error' in good)) expect(good.steam.configured).toBe(true);
  });

  it('ITAD key 走 save-itad,写进 ITAD_API_KEY', () => {
    const { deps, store } = makeDeps();
    const bad = invokeSteamPanel(deps, 'save-itad', ['short']);
    expect('error' in bad).toBe(true);
    const good = invokeSteamPanel(deps, 'save-itad', ['abcd1234efgh5678ijkl']);
    expect('error' in good).toBe(false);
    expect(store.get(ITAD_SECRET_NAME)).toBe('abcd1234efgh5678ijkl');
  });

  it('没有 .env 时清除会给出可读错误,而不是崩', () => {
    const { deps } = makeDeps({ [ITAD_SECRET_NAME]: 'abcd1234efgh5678ijkl' });
    const out = invokeSteamPanel(deps, 'clear-itad', []);
    expect('error' in out).toBe(true);
  });

  it('CRLF 换行的 .env 清除指定 key 不破坏其他行', () => {
    const dir = mkdtempSync(join(tmpdir(), 'steam-env-'));
    const envPath = join(dir, '.env');
    writeFileSync(envPath, `OTHER_KEY=123\r\n${STEAM_SECRET_NAME}=${'a'.repeat(32)}\r\nTAIL_KEY=456\r\n`, 'utf8');
    const deps = {
      secret: () => '',
      storeSecret: () => {},
      envFile: () => envPath,
    };
    const out = invokeSteamPanel(deps, 'clear', []);
    const after = readFileSync(envPath, 'utf8');
    rmSync(dir, { recursive: true, force: true });
    expect('error' in out).toBe(false);
    expect(after).toBe('OTHER_KEY=123\r\nTAIL_KEY=456\r\n');
  });

  it('面板支持手动代理保存、直连/自动切换与格式校验', () => {
    let savedProxy = 'auto';
    let reconnected = 0;
    const { deps } = makeDeps();
    const extDeps = {
      ...deps,
      getProxy: () => savedProxy,
      saveProxy: (v: string) => {
        savedProxy = v;
      },
      cmReconnect: () => {
        reconnected += 1;
      },
    };
    const bad = invokeSteamPanel(extDeps, 'proxy-save', ['ftp://127.0.0.1:21']);
    expect('error' in bad).toBe(true);

    const okHttp = invokeSteamPanel(extDeps, 'proxy-save', ['127.0.0.1:7897']);
    expect('error' in okHttp).toBe(false);
    expect(savedProxy).toBe('http://127.0.0.1:7897');

    const okSocks = invokeSteamPanel(extDeps, 'proxy-save', ['socks5://127.0.0.1:7897']);
    expect('error' in okSocks).toBe(false);
    expect(savedProxy).toBe('socks5://127.0.0.1:7897');

    const okDirect = invokeSteamPanel(extDeps, 'proxy-save', ['direct']);
    expect('error' in okDirect).toBe(false);
    expect(savedProxy).toBe('direct');
    expect(reconnected).toBe(3);
  });

  it('面板支持保存固定搭子名单与登出清 token', () => {
    const dir = mkdtempSync(join(tmpdir(), 'steam-auth-env-'));
    const envPath = join(dir, '.env');
    writeFileSync(envPath, 'STEAM_REFRESH_TOKEN=dummy.jwt.token\nOTHER=1\n', 'utf8');
    let savedSquad = '';
    let loggedOut = false;
    const outSquad = invokeSteamPanel(
      {
        secret: () => '',
        storeSecret: () => {},
        envFile: () => envPath,
        getSquadFriends: () => savedSquad,
        saveSquadFriends: (v) => {
          savedSquad = v;
        },
        cmLogout: () => {
          loggedOut = true;
        },
      },
      'squad-save',
      ['Alice, 76561198083722517'],
    );
    expect('error' in outSquad).toBe(false);
    expect(savedSquad).toBe('Alice, 76561198083722517');

    invokeSteamPanel(
      {
        secret: () => '',
        storeSecret: () => {},
        envFile: () => envPath,
        cmLogout: () => {
          loggedOut = true;
        },
      },
      'auth-logout',
      [],
    );
    const after = readFileSync(envPath, 'utf8');
    rmSync(dir, { recursive: true, force: true });
    expect(loggedOut).toBe(true);
    expect(after).not.toContain('STEAM_REFRESH_TOKEN');
    expect(after).toContain('OTHER=1');
  });

  it('未知方法返回错误', () => {
    const { deps } = makeDeps();
    expect('error' in invokeSteamPanel(deps, 'nope', [])).toBe(true);
  });

  it('三页签隔离：各面板仅允许调用自身风险域内的方法，且支持私聊白名单与合并保存', async () => {
    let savedSquad = '';
    let savedAllowlist = '';
    const { deps } = makeDeps();
    const fullDeps = {
      ...deps,
      getSquadFriends: () => savedSquad,
      saveSquadFriends: (v: string) => {
        savedSquad = v;
      },
      getFriendChatAllowlist: () => savedAllowlist,
      saveFriendChatAllowlist: (v: string) => {
        savedAllowlist = v;
      },
    };

    // apikey 面板不能调账号扫码或社交名单
    const blockedQr = (await invokePanelScoped(STEAM_PANEL_ID, fullDeps, 'qr-start', [])) as { error?: string };
    expect(blockedQr.error).toBeTruthy();
    const blockedSquad = (await invokePanelScoped(STEAM_PANEL_ID, fullDeps, 'squad-save', ['Alice'])) as { error?: string };
    expect(blockedSquad.error).toBeTruthy();

    // account 面板不能调写 API key 或社交名单
    const blockedSave = (await invokePanelScoped(STEAM_ACCOUNT_PANEL_ID, fullDeps, 'save', ['a'.repeat(32)])) as { error?: string };
    expect(blockedSave.error).toBeTruthy();

    // social 面板可以单独保存白名单或合并保存搭子+白名单，但不能扫码登录
    const okAllow = (await invokePanelScoped(STEAM_SOCIAL_PANEL_ID, fullDeps, 'allowlist-save', ['Alice, 76561198083722517'])) as { error?: string };
    expect(okAllow.error).toBeUndefined();
    expect(savedAllowlist).toBe('Alice, 76561198083722517');

    const okBoth = (await invokePanelScoped(STEAM_SOCIAL_PANEL_ID, fullDeps, 'social-save', ['Bob', 'Alice'])) as { error?: string };
    expect(okBoth.error).toBeUndefined();
    expect(savedSquad).toBe('Bob');
    expect(savedAllowlist).toBe('Alice');

    const blockedSocialQr = (await invokePanelScoped(STEAM_SOCIAL_PANEL_ID, fullDeps, 'qr-start', [])) as { error?: string };
    expect(blockedSocialQr.error).toBeTruthy();

    // Millennium 桥接方法仅允许在 account 高风险页签调用；好友刷新仅允许在 social 页签调用
    const blockedBridgeOnApi = (await invokePanelScoped(STEAM_PANEL_ID, fullDeps, 'bridge-install', [])) as { error?: string };
    expect(blockedBridgeOnApi.error).toBeTruthy();
    const blockedBridgeOnSocial = (await invokePanelScoped(STEAM_SOCIAL_PANEL_ID, fullDeps, 'bridge-install', [])) as { error?: string };
    expect(blockedBridgeOnSocial.error).toBeTruthy();
    const okBridgeStatus = (await invokePanelScoped(STEAM_ACCOUNT_PANEL_ID, fullDeps, 'bridge-status', [])) as { error?: string; bridge?: unknown };
    expect(okBridgeStatus.error).toBeUndefined();
    expect(okBridgeStatus.bridge).toBeTruthy();

    let refreshed = 0;
    const refreshDeps = {
      ...fullDeps,
      refreshFriends: async () => {
        refreshed += 1;
        return { ok: true, count: 3 };
      },
    };
    const blockedRefreshOnApi = (await invokePanelScoped(STEAM_PANEL_ID, refreshDeps, 'friends-refresh', [])) as { error?: string };
    expect(blockedRefreshOnApi.error).toBeTruthy();
    const okRefresh = (await invokePanelScoped(STEAM_SOCIAL_PANEL_ID, refreshDeps, 'friends-refresh', [])) as { error?: string };
    expect(okRefresh.error).toBeUndefined();
    expect(refreshed).toBe(1);
  });

  it('基础配置组包含 toolset 兜底开关且不重复暴露宿主接管的 enabled 项，隐私默认值全部关闭并标 x-warning', () => {
    expect(STEAM_DEFAULTS.enabled).toBe(false);
    expect(STEAM_DEFAULTS.toolset).toBe('auto');
    expect(STEAM_DEFAULTS.screenshotReachOut).toBe(false);
    expect(STEAM_DEFAULTS.friendsEnabled).toBe(false);
    expect(STEAM_DEFAULTS.cmEnabled).toBe(false);
    expect(STEAM_DEFAULTS.communityNotify).toBe(false);
    expect(STEAM_DEFAULTS.friendChatMode).toBe('off');

    const groups = steamConfigGroups('zh');
    expect(groups.map((g) => g.id)).toEqual(['world:steam', 'world:steam:privacy']);
    const basicProps = groups[0].schema.properties as unknown as Record<string, Record<string, unknown>>;
    expect(basicProps['worlds.steam.enabled']).toBeUndefined();
    expect(basicProps['worlds.steam.toolset'].enum).toEqual(['auto', 'minimal', 'full']);
    expect(basicProps['worlds.steam.toolset']['x-hot']).toBe(true);

    const privProps = groups[1].schema.properties as unknown as Record<string, Record<string, unknown>>;
    expect(privProps['worlds.steam.screenshotReachOut']['x-warning']).toBe(true);
    expect(privProps['worlds.steam.friendsEnabled']['x-warning']).toBe(true);
    expect(privProps['worlds.steam.cmEnabled']['x-warning']).toBe(true);
    expect(privProps['worlds.steam.friendChatMode']['x-warning']).toBe(true);
    expect(privProps['worlds.steam.communityNotify']['x-warning']).toBe(true);
  });

  it('前端 client.ts 正确识别后端 QrLoginStatus、具备高危动作前置风险确认门且产物含哈希与零 cortico 运行时 import', () => {
    const clientSrc = readFileSync(join(process.cwd(), 'src', 'webui', 'client.ts'), 'utf8');
    expect(clientSrc).toContain("qr.status === 'pending'");
    expect(clientSrc).toContain("qr.status === 'scanned'");
    expect(clientSrc).toContain("qr.status === 'timeout'");
    expect(clientSrc).toContain("qr.status === 'authenticated'");
    expect(clientSrc).toContain("qr.status === 'error'");
    // 高危动作（扫码登录、安装桥接）必须经过强制前置风险确认门，不可因页面折叠而绕过风险告知
    expect(clientSrc).toContain('requestQrWithRiskGate');
    expect(clientSrc).toContain('requestInstallWithRiskGate');
    expect(clientSrc).toContain('openRiskGate');
    expect(clientSrc).toContain('ui.drawer(');

    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as {
      cortico: { webUiClient: string; webUiStyle: string };
    };
    expect(pkg.cortico.webUiClient).toMatch(/^dist\/webui-[a-f0-9]{12}\.js$/);
    expect(pkg.cortico.webUiStyle).toMatch(/^dist\/webui-[a-f0-9]{12}\.css$/);
    const builtJs = readFileSync(join(process.cwd(), pkg.cortico.webUiClient), 'utf8');
    expect(builtJs).not.toMatch(/\bfrom\s*['"]cortico\//);
  });

  it('双层 i18n：zh/en 键集与占位符 100% 对齐，且外部用户翻译文件具备 5 道防呆回退护栏', () => {
    const parity = validateLocaleParity(ZH_LOCALE, EN_LOCALE);
    expect(parity).toEqual({ ok: true, missingInEn: [], extraInEn: [], placeholderMismatches: [] });

    const dir = mkdtempSync(join(tmpdir(), 'steam-i18n-'));
    try {
      const localesDir = join(dir, 'steam', 'locales');
      mkdirSync(localesDir, { recursive: true });
      // 合法覆盖 + 占位符错误键 + 未知键 + 空串 + 原型污染键
      writeFileSync(
        join(localesDir, 'ja.json'),
        JSON.stringify({
          'panel.save': '保存する',
          'panel.social.refreshed': '占位符少了括号',
          'unknown.extra.key': 'ignored',
          'panel.clear': '   ',
          __proto__: { polluted: true },
        }),
        'utf8',
      );
      writeFileSync(join(localesDir, 'ko.json'), '{not-valid-json', 'utf8');

      const i18n = createSteamI18n(dir);
      const ja = i18n.resolve('ja');
      expect(ja['panel.save']).toBe('保存する');
      // 占位符不匹配自动回退官方英文
      expect(ja['panel.social.refreshed']).toBe(EN_LOCALE['panel.social.refreshed']);
      // 空白串自动回退官方英文
      expect(ja['panel.clear']).toBe(EN_LOCALE['panel.clear']);
      // 损坏 JSON 静默回退官方英文不抛错
      expect(i18n.resolve('ko')['panel.save']).toBe(EN_LOCALE['panel.save']);
      // 浏览器端透传仅含清洗后的 panel.* 合法覆盖
      expect(i18n.clientOverlay('ja', 'panel.')).toEqual({ 'panel.save': '保存する' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
