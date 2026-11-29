/**
 * Steam 网页端扫码登录（steam-session WebBrowser）与纯 HTTPS 凭据换取。
 *
 * 为什么采用 WebBrowser 扫码 + 纯 HTTPS `access_token`（彻底零 CM 长连接）：
 *  - 建立任何 CM WebSocket 长连接（无论是 `SteamClient` 桌面令牌还是第三方 WebChat 令牌）都会与本机 Steam 桌面客户端抢占「好友与聊天」通道，导致本机被踢离线。
 *  - 仅用 `WebBrowser` 令牌通过纯 HTTPS 换取 `access_token` 后调用 Steam Web API，可获取好友在线/在玩/备注、局内副状态、私密愿望单、社区通知与好友私聊历史/收件，且物理上绝不挤掉本机桌面 Steam。
 *  - `refreshToken` 仅存部署 `.env`（STEAM_REFRESH_TOKEN），不存明文密码、不落 config.json。
 */
import QRCode from 'qrcode';
import { EAuthTokenPlatformType, LoginSession } from 'steam-session';
import { configuredProxy, currentProxy, httpRequest, isSocksProxy, systemProxy } from './http.ts';

/** refreshToken 在部署 `.env` 里的变量名。 */
export const STEAM_REFRESH_TOKEN_SECRET = 'STEAM_REFRESH_TOKEN';

export interface JwtPayload {
  sub?: string;
  iss?: string;
  aud?: string[];
  exp?: number;
  iat?: number;
}

/** 解码 JWT payload（仅解析字段，不做签名验签）。 */
export function decodeJwtPayload(token: string): JwtPayload | null {
  const parts = (token ?? '').trim().split('.');
  if (parts.length !== 3) return null;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
    const json = Buffer.from(b64 + pad, 'base64').toString('utf8');
    const parsed = JSON.parse(json) as JwtPayload;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/** 校验 refreshToken 形态是否合法且为 WebBrowser 共存令牌（同时识别旧版桌面端令牌以提示重扫升级）。 */
export function inspectRefreshToken(token: string): {
  valid: boolean;
  steamId64: string;
  expMs: number;
  expired: boolean;
  hasWebAudience: boolean;
  isLegacyClientToken: boolean;
} {
  const payload = decodeJwtPayload(token);
  if (!payload || payload.iss !== 'steam' || !payload.sub || !/^\d{17}$/.test(String(payload.sub))) {
    return {
      valid: false,
      steamId64: '',
      expMs: 0,
      expired: true,
      hasWebAudience: false,
      isLegacyClientToken: false,
    };
  }
  const expMs = typeof payload.exp === 'number' ? payload.exp * 1000 : 0;
  const aud = Array.isArray(payload.aud) ? payload.aud : [];
  const hasWebAudience = aud.includes('web');
  const isLegacyClientToken = !hasWebAudience && aud.includes('client');
  const expired = expMs > 0 && Date.now() >= expMs;
  return {
    valid: hasWebAudience && !expired,
    steamId64: String(payload.sub),
    expMs,
    expired,
    hasWebAudience,
    isLegacyClientToken,
  };
}

/** 从 steam-session 返回的 cookies 里提取 `steamLoginSecure` 中的 access_token（优先 steamcommunity.com）。 */
export function extractAccessTokenFromCookies(cookies: readonly string[]): {
  steamId64: string;
  accessToken: string;
  expMs: number;
} | null {
  let fallback: { steamId64: string; accessToken: string; expMs: number } | null = null;
  for (const cookie of cookies) {
    const idx = cookie.indexOf('=');
    if (idx < 0) continue;
    const name = cookie.slice(0, idx).trim();
    if (name !== 'steamLoginSecure') continue;
    const rawVal = cookie.slice(idx + 1).split(';')[0]?.trim() ?? '';
    let decoded = rawVal;
    try {
      decoded = decodeURIComponent(rawVal);
    } catch {
      // 原样尝试
    }
    const sep = decoded.indexOf('||');
    if (sep < 0) continue;
    const steamId64 = decoded.slice(0, sep).trim();
    const accessToken = decoded.slice(sep + 2).trim();
    if (!accessToken) continue;
    const payload = decodeJwtPayload(accessToken);
    const expMs = typeof payload?.exp === 'number' ? payload.exp * 1000 : Date.now() + 20 * 60 * 60_000;
    const item = { steamId64, accessToken, expMs };
    if (/domain=\.?steamcommunity\.com\b/i.test(cookie)) return item;
    if (!fallback) fallback = item;
  }
  return fallback;
}

/** 从多域名 Set-Cookie 列表中筛选出适用于 `steamcommunity.com` 的 Cookie 请求头。 */
export function buildCommunityCookieHeader(cookies: readonly string[]): string {
  const map = new Map<string, string>();
  for (const raw of cookies) {
    const parts = raw.split(';').map((p) => p.trim());
    const pair = parts[0];
    if (!pair || !pair.includes('=')) continue;
    const domainPart = parts.find((p) => /^domain=/i.test(p));
    if (domainPart) {
      const domain = domainPart.slice(7).trim().toLowerCase().replace(/^\./, '');
      if (domain !== 'steamcommunity.com') continue;
    }
    const eq = pair.indexOf('=');
    const name = pair.slice(0, eq).trim();
    const val = pair.slice(eq + 1).trim();
    if (name && val) map.set(name, val);
  }
  return [...map.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

export interface WebChatCredentials {
  steamId64: string;
  accountName: string;
  webLogonToken: string;
  accessToken: string;
  accessTokenExpMs: number;
}

/**
 * 纯 HTTPS 使用 WebBrowser `refreshToken` 换取：
 *  1. `steamLoginSecure` 里的 `access_token`（供纯 HTTPS Web API 好友、备注、副状态、私密愿望单、成就、通知与私聊历史接口）
 *  2. 可选 `steamcommunity.com/chat/clientjstoken`（默认 `needChatToken: false` 不再拉取，仅保留字段兼容）
 */
export async function exchangeWebChatCredentials(
  refreshToken: string,
  opts: { needChatToken?: boolean; timeoutMs?: number } = {},
): Promise<WebChatCredentials> {
  const token = refreshToken.trim();
  const info = inspectRefreshToken(token);
  if (!info.valid) {
    throw new Error(
      info.isLegacyClientToken
        ? '检测到旧版桌面端登录凭据（会与本机 Steam 抢好友聊天），请点「退出登录」后重新扫码升级为网页共存模式。'
        : info.expired
          ? 'Steam 登录凭据已过期，请重新扫码。'
          : 'Steam 登录凭据无效，请重新扫码。',
    );
  }

  if (configuredProxy().toLowerCase() === 'auto') systemProxy(true);
  const proxy = currentProxy();
  const sessionOpts: { httpProxy?: string; socksProxy?: string } = {};
  if (proxy) {
    if (isSocksProxy(proxy)) sessionOpts.socksProxy = proxy;
    else sessionOpts.httpProxy = proxy;
  }

  const session = new LoginSession(EAuthTokenPlatformType.WebBrowser, sessionOpts);
  session.refreshToken = token;

  const timeoutMs = opts.timeoutMs ?? 15_000;
  let cookieTimer: ReturnType<typeof setTimeout> | null = null;
  let cookies: string[];
  try {
    const cookiePromise = session.getWebCookies();
    cookiePromise.catch(() => {});
    cookies = await Promise.race([
      cookiePromise,
      new Promise<never>((_, reject) => {
        cookieTimer = setTimeout(() => {
          reject(new Error(`换取 Steam 网页会话 Cookie 超时（${Math.round(timeoutMs / 1000)} 秒），请检查代理连通性。`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (cookieTimer) clearTimeout(cookieTimer);
  }
  const extracted = extractAccessTokenFromCookies(cookies);
  if (!extracted || !extracted.accessToken) {
    throw new Error('未能从 Steam 网页 Cookie 中提取 access_token。');
  }

  if (opts.needChatToken === false) {
    return {
      steamId64: extracted.steamId64 || info.steamId64,
      accountName: '',
      webLogonToken: '',
      accessToken: extracted.accessToken,
      accessTokenExpMs: extracted.expMs,
    };
  }

  const cookieHeader = buildCommunityCookieHeader(cookies);
  if (!cookieHeader) {
    throw new Error('未能构造 steamcommunity.com 网页会话 Cookie。');
  }

  const res = await httpRequest('https://steamcommunity.com/chat/clientjstoken', {
    method: 'GET',
    headers: {
      Cookie: cookieHeader,
      Referer: 'https://steamcommunity.com/chat',
      Origin: 'https://steamcommunity.com',
      Accept: 'application/json, text/plain, */*',
    },
    timeoutMs: opts.timeoutMs ?? 12_000,
  });
  if (!res || !res.ok) {
    throw new Error(`换取 Steam 网页聊天凭据失败（${res ? `HTTP ${res.status}` : '网络不可达'}）。`);
  }

  let parsed: { logged_in?: boolean; steamid?: string; account_name?: string; token?: string };
  try {
    parsed = JSON.parse(res.text) as typeof parsed;
  } catch {
    throw new Error('Steam 网页聊天凭据响应格式异常。');
  }

  if (!parsed.logged_in || !parsed.token || !parsed.steamid || !parsed.account_name) {
    throw new Error('Steam 网页聊天会话未就绪（logged_in=false），请重新扫码登录。');
  }

  return {
    steamId64: String(parsed.steamid),
    accountName: String(parsed.account_name),
    webLogonToken: String(parsed.token),
    accessToken: extracted.accessToken,
    accessTokenExpMs: extracted.expMs,
  };
}

export type QrLoginStatus = 'idle' | 'pending' | 'scanned' | 'authenticated' | 'timeout' | 'error';

export interface QrLoginSnapshot {
  status: QrLoginStatus;
  qrDataUrl?: string;
  steamId64?: string;
  error?: string;
}

/** 管理单次 Steam 手机令牌网页端 QR 扫码登录流程（供 WebUI 面板调用）。 */
export class SteamQrAuthManager {
  private session: LoginSession | null = null;
  private snapshot: QrLoginSnapshot = { status: 'idle' };

  constructor(
    private readonly onAuthenticated: (result: { refreshToken: string; steamId64: string; accountName: string }) => void,
  ) {}

  getSnapshot(): QrLoginSnapshot {
    return { ...this.snapshot };
  }

  cancel(): void {
    if (this.session) {
      try {
        this.session.cancelLoginAttempt();
      } catch {
        // 忽略已取消状态
      }
      this.session.removeAllListeners();
      this.session = null;
    }
    this.snapshot = { status: 'idle' };
  }

  /** 启动一次网页端扫码登录，返回带 PNG data URL 的状态快照（含 15 秒连接超时保护）。 */
  async startQr(startTimeoutMs = 15_000): Promise<QrLoginSnapshot> {
    this.cancel();
    if (configuredProxy().toLowerCase() === 'auto') systemProxy(true);
    const proxy = currentProxy();
    const opts: { httpProxy?: string; socksProxy?: string } = {};
    if (proxy) {
      if (isSocksProxy(proxy)) opts.socksProxy = proxy;
      else opts.httpProxy = proxy;
    }

    // 使用 WebBrowser 平台扫码，避免与本机 PC Steam 桌面客户端抢占「好友与聊天」
    const session = new LoginSession(EAuthTokenPlatformType.WebBrowser, opts);
    session.loginTimeout = 180_000;
    this.session = session;

    session.on('remoteInteraction', () => {
      if (this.session !== session) return;
      this.snapshot = { ...this.snapshot, status: 'scanned' };
    });

    session.on('authenticated', () => {
      if (this.session !== session) return;
      const refreshToken = session.refreshToken;
      const steamId64 = session.steamID?.getSteamID64() ?? inspectRefreshToken(refreshToken).steamId64;
      const accountName = session.accountName ?? '';
      this.session = null;
      this.snapshot = { status: 'authenticated', steamId64 };
      if (refreshToken) {
        this.onAuthenticated({ refreshToken, steamId64, accountName });
      }
    });

    session.on('timeout', () => {
      if (this.session !== session) return;
      this.session = null;
      this.snapshot = { status: 'timeout', error: '二维码已过期，请重新生成。' };
    });

    session.on('error', (err: unknown) => {
      if (this.session !== session) return;
      this.session = null;
      this.snapshot = {
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      };
    });

    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const startPromise = session.startWithQR();
      // 防止超时丢弃后底层 promise 晚到报错引发 unhandledRejection
      startPromise.catch(() => {});
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`连接 Steam 登录服务器超时（${Math.round(startTimeoutMs / 1000)} 秒），请先在「代理与只读密钥」页签配置并测试代理连通性。`));
        }, startTimeoutMs);
      });
      const started = await Promise.race([startPromise, timeoutPromise]);
      if (this.session !== session) {
        return this.getSnapshot();
      }
      const challenge = started.qrChallengeUrl ?? '';
      if (!challenge) {
        this.cancel();
        this.snapshot = { status: 'error', error: 'Steam 未返回扫码链接。' };
        return this.getSnapshot();
      }
      const qrDataUrl = await QRCode.toDataURL(challenge, { margin: 1, width: 220 });
      if (this.session !== session) {
        return this.getSnapshot();
      }
      this.snapshot = { status: 'pending', qrDataUrl };
      return this.getSnapshot();
    } catch (err) {
      this.cancel();
      this.snapshot = {
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      };
      return this.getSnapshot();
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
