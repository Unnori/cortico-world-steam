/**
 * 所有对外 HTTP 请求统一出口。
 *
 * Node 原生 fetch 不读 Windows 系统代理；本模块支持：
 *  - `auto`：自动读取 Windows 系统代理与环境变量
 *  - `direct` / `none` / `off`：强制直连
 *  - 手动填写 `http(s)://...`（走 undici ProxyAgent）或 `socks4/5(h)://...`（走 socks-proxy-agent）
 */
import { execFileSync } from 'node:child_process';
import { request as httpNodeRequest } from 'node:http';
import { request as httpsNodeRequest } from 'node:https';
import { ProxyAgent, fetch as undiciFetch } from 'undici';
import { SocksProxyAgent } from 'socks-proxy-agent';

export interface HttpInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs: number;
}

export interface HttpResult {
  ok: boolean;
  status: number;
  text: string;
}

/** 用户配置的代理:`auto` 自动读系统代理,`direct`/`none`/`off` 直连,其余当地址。 */
let configured = 'auto';
/** 代理配置或系统代理变化时递增，供上层网络熔断器即时失效重试。 */
let revision = 0;

export function proxyRevision(): number {
  return revision;
}

export function setProxy(value: string | undefined): void {
  const text = (value ?? '').trim();
  const next = text || 'auto';
  if (next !== configured) {
    configured = next;
    revision += 1;
    disposeCachedAgents();
  }
}

/** 当前原始配置值(`auto` / `direct` / 代理地址)。 */
export function configuredProxy(): string {
  return configured;
}

/** 当前实际生效的代理地址;空串=直连。 */
export function currentProxy(): string {
  const value = configured.toLowerCase();
  if (value === 'direct' || value === 'none' || value === 'off') return '';
  if (value !== 'auto') return normalizeProxy(configured);
  return systemProxy();
}

/** 判断代理地址是否属于 SOCKS 协议。 */
export function isSocksProxy(proxy: string): boolean {
  return /^socks[45]h?:\/\//i.test(proxy.trim());
}

let proxyCache: { at: number; value: string } | null = null;
let lastForceProbeAt = 0;
const FORCE_PROBE_MIN_GAP_MS = 5_000;

/** 读 Windows 系统代理(Clash / v2ray 之类会写这里),5 分钟内复用；force=true 时立即重探。 */
export function systemProxy(force = false): string {
  const now = Date.now();
  if (!force && proxyCache && now - proxyCache.at < 5 * 60_000) return proxyCache.value;
  if (force && proxyCache && now - lastForceProbeAt < FORCE_PROBE_MIN_GAP_MS) return proxyCache.value;
  if (force) lastForceProbeAt = now;

  const prev = proxyCache?.value ?? '';
  let value = '';
  if (process.platform === 'win32') value = registryProxy('reg') || registryProxy('ps');
  if (!value) value = envProxy();
  proxyCache = { at: now, value };
  if (value !== prev) {
    revision += 1;
    disposeCachedAgents();
  }
  return value;
}

function envProxy(): string {
  for (const name of ['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'HTTP_PROXY', 'http_proxy']) {
    const value = (process.env[name] ?? '').trim();
    if (value) return normalizeProxy(value);
  }
  return '';
}

const PROXY_REG_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';

function registryProxy(via: 'reg' | 'ps'): string {
  try {
    if (via === 'reg') {
      const out = execFileSync('reg', ['query', PROXY_REG_KEY], {
        encoding: 'utf8',
        timeout: 4000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const enabled = /ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(out);
      const server = /ProxyServer\s+REG_SZ\s+([^\r\n]+)/i.exec(out)?.[1]?.trim() ?? '';
      return enabled && server ? pickProxy(server) : '';
    }
    const psKey = PROXY_REG_KEY.replace(/^HKCU\\/, 'HKCU:\\');
    const script =
      `Get-ItemProperty '${psKey}' | Select-Object ProxyEnable,ProxyServer | ConvertTo-Json -Compress`;
    const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      timeout: 6000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const parsed = JSON.parse(out) as { ProxyEnable?: number; ProxyServer?: string };
    return Number(parsed.ProxyEnable ?? 0) === 1 && parsed.ProxyServer ? pickProxy(parsed.ProxyServer) : '';
  } catch {
    return '';
  }
}

function pickProxy(server: string): string {
  const parts = server
    .split(';')
    .map((item) => item.trim())
    .filter(Boolean);
  const https = parts.find((item) => /^https=/i.test(item));
  const http = parts.find((item) => /^http=/i.test(item));
  const socks = parts.find((item) => /^socks=/i.test(item));
  const plain = parts.find((item) => !item.includes('='));
  const chosen = https ?? http ?? plain ?? (socks ? `socks5://${socks.replace(/^socks=/i, '')}` : '');
  return normalizeProxy(chosen.replace(/^[a-z]+=/i, ''));
}

/** 补 scheme 与默认端口,校验一下能不能当 URL 用(支持 http/https/socks4/socks5 及可选认证段)。 */
export function normalizeProxy(value: string): string {
  const text = (value ?? '').trim();
  if (!text) return '';
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`;
  try {
    const url = new URL(withScheme);
    if (!url.hostname) return '';
    const proto = url.protocol.toLowerCase();
    if (!['http:', 'https:', 'socks:', 'socks4:', 'socks4a:', 'socks5:', 'socks5h:'].includes(proto)) return '';
    if (!url.port && proto === 'http:') url.port = '80';
    const finalProto = proto === 'socks:' ? 'socks5:' : proto;
    const auth = url.username
      ? `${url.username}${url.password ? `:${url.password}` : ''}@`
      : '';
    return `${finalProto}//${auth}${url.host}`;
  } catch {
    return '';
  }
}

let cachedHttpAgent: { url: string; agent: ProxyAgent } | null = null;
let cachedSocksAgent: { url: string; agent: SocksProxyAgent } | null = null;

function disposeCachedAgents(): void {
  if (cachedHttpAgent) {
    const old = cachedHttpAgent;
    cachedHttpAgent = null;
    void old.agent.close().catch(() => {});
  }
  if (cachedSocksAgent) {
    const old = cachedSocksAgent;
    cachedSocksAgent = null;
    try {
      old.agent.destroy();
    } catch {
      // 忽略
    }
  }
}

function getHttpProxyAgent(proxy: string): ProxyAgent {
  if (cachedHttpAgent && cachedHttpAgent.url === proxy) return cachedHttpAgent.agent;
  if (cachedHttpAgent) void cachedHttpAgent.agent.close().catch(() => {});
  const agent = new ProxyAgent(proxy);
  cachedHttpAgent = { url: proxy, agent };
  return agent;
}

function getSocksProxyAgent(proxy: string): SocksProxyAgent {
  if (cachedSocksAgent && cachedSocksAgent.url === proxy) return cachedSocksAgent.agent;
  if (cachedSocksAgent) {
    try {
      cachedSocksAgent.agent.destroy();
    } catch {
      // 忽略
    }
  }
  const agent = new SocksProxyAgent(proxy);
  cachedSocksAgent = { url: proxy, agent };
  return agent;
}

/** 测试用:清掉系统代理缓存与已缓存的代理连接池。 */
export function resetProxyCache(): void {
  proxyCache = null;
  lastForceProbeAt = 0;
  configured = 'auto';
  revision += 1;
  disposeCachedAgents();
}

/** 经 SOCKS 代理发一次 HTTP(S) 请求。 */
function requestViaSocks(urlStr: string, init: HttpInit, headers: Record<string, string>, proxy: string): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const url = new URL(urlStr);
    const fn = url.protocol === 'http:' ? httpNodeRequest : httpsNodeRequest;
    const agent = getSocksProxyAgent(proxy);
    const req = fn(
      url,
      {
        method: init.method ?? 'GET',
        headers,
        agent,
        timeout: init.timeoutMs || 12000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const status = res.statusCode ?? 0;
          resolve({
            ok: status >= 200 && status < 300,
            status,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
        res.on('error', reject);
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error('timeout'));
    });
    req.on('error', reject);
    if (init.body) req.write(init.body);
    req.end();
  });
}

/** 当前实际生效的网络方式,给状态页与面板用。 */
export interface HttpStatus {
  mode: 'auto' | 'direct' | 'manual';
  /** 配置/系统代理地址;空串=直连 */
  proxy: string;
  /** 代理是否可用 */
  usable: boolean;
}

export async function httpStatus(): Promise<HttpStatus> {
  const lower = configured.toLowerCase();
  const mode: HttpStatus['mode'] =
    lower === 'direct' || lower === 'none' || lower === 'off'
      ? 'direct'
      : lower === 'auto'
        ? 'auto'
        : 'manual';
  const proxy = currentProxy();
  return { mode, proxy, usable: Boolean(proxy) };
}

async function sendViaProxy(url: string, init: HttpInit, headers: Record<string, string>, budget: number, proxy: string): Promise<HttpResult> {
  if (isSocksProxy(proxy)) {
    return await requestViaSocks(url, init, headers, proxy);
  }
  const response = await undiciFetch(url, {
    method: init.method ?? 'GET',
    headers,
    signal: AbortSignal.timeout(budget),
    ...(init.body ? { body: init.body } : {}),
    dispatcher: getHttpProxyAgent(proxy),
  });
  return { ok: response.ok, status: response.status, text: await response.text() };
}

/** 发起一次请求;网络层失败返回 null(HTTP 4xx/5xx 不算失败,返回 ok=false)。 */
export async function httpRequest(url: string, init: HttpInit): Promise<HttpResult | null> {
  const method = init.method ?? 'GET';
  const headers: Record<string, string> = { 'User-Agent': 'cortico-world-steam/2.0', ...init.headers };
  const budget = init.timeoutMs || 12000;
  const proxy = currentProxy();

  if (proxy) {
    try {
      return await sendViaProxy(url, init, headers, budget, proxy);
    } catch {
      // 代理不通或超时时使用新的超时信号直连兜底
    }
  }

  try {
    const response = await fetch(url, {
      method,
      headers,
      signal: AbortSignal.timeout(budget),
      ...(init.body ? { body: init.body } : {}),
    });
    return { ok: response.ok, status: response.status, text: await response.text() };
  } catch {
    // auto 模式下直连失败时立即重探系统代理（适配「先启应用、后开代理软件」）
    if (configured.toLowerCase() === 'auto') {
      const refreshed = systemProxy(true);
      if (refreshed && refreshed !== proxy) {
        try {
          return await sendViaProxy(url, init, headers, budget, refreshed);
        } catch {
          // 仍失败则返回 null
        }
      }
    }
    return null;
  }
}

/** 测试当前（或指定）代理到 Steam API 的连通性与延迟，供面板「测试连通」使用。 */
export async function testSteamConnectivity(overrideProxy?: string): Promise<{
  ok: boolean;
  proxy: string;
  latencyMs: number;
  status?: number;
  error?: string;
}> {
  const prev = configured;
  if (overrideProxy !== undefined) setProxy(overrideProxy);
  // 点击测速时强制刷新系统代理缓存并递增版本号以清除上层熔断
  if (configured.toLowerCase() === 'auto') systemProxy(true);
  revision += 1;
  const proxy = currentProxy();
  const started = Date.now();
  try {
    const url = 'https://api.steampowered.com/ISteamWebAPIUtil/GetServerInfo/v1/';
    const budget = 8000;
    const headers = { 'User-Agent': 'cortico-world-steam/2.0' };
    let res: HttpResult;
    if (proxy) {
      res = await sendViaProxy(url, { method: 'GET', timeoutMs: budget }, headers, budget, proxy);
    } else {
      const response = await fetch(url, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(budget),
      });
      res = { ok: response.ok, status: response.status, text: await response.text() };
    }
    const latencyMs = Date.now() - started;
    if (!res.ok) return { ok: false, proxy, latencyMs, status: res.status, error: `HTTP ${res.status}` };
    return { ok: true, proxy, latencyMs, status: res.status };
  } catch (err) {
    return {
      ok: false,
      proxy,
      latencyMs: Date.now() - started,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (overrideProxy !== undefined) setProxy(prev);
  }
}
