/**
 * 本机 Millennium 桥接插件安装器与受鉴权回环桥接服务（可选 · 高风险）。
 *
 * 为什么通过 Millennium 插件在本机 Steam 客户端内发私聊：
 *  - 外部进程建立 Steam CM 长连接会与本机 PC Steam 抢占「好友与聊天」通道导致顶号；
 *  - Millennium 运行在本机已登录的 PC Steam 客户端内部，插件通过回环地址 `127.0.0.1` 向本扩展轮询待发指令，
 *    并在 Steam SharedJSContext 内调用客户端既有的 `g_FriendsUIApp.ChatStore.GetFriendChat().SendChatMessageInternal()`，
 *    完全复用 PC Steam 自己的登录态，不另建连接、绝不顶号。
 *
 * 安全边界：
 *  - 严格 opt-in：仅在用户于「账号登录（高风险）」页签主动点击安装时写入 Millennium 插件目录与启用列表；
 *  - 回环隔离：HTTP 服务仅监听 `127.0.0.1` 随机空闲端口，拒绝任何携带 `Origin` 头的请求（防浏览器 CSRF）；
 *  - 每次启动生成独立 256-bit 随机 Bearer Token（仅落盘到插件目录 `bridge.json`，停止时立即清理，不进 config.json）；
 *  - 安装插件仅提供「本机发信通道」，是否允许收发私聊仍完全由 `worlds.steam.friendChatMode`（默认 off）、白名单与确认门控制。
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { dirname, join } from 'node:path';

export const MILLENNIUM_PLUGIN_ID = 'cortico-steam-bridge';
export const MILLENNIUM_PLUGIN_VERSION = '1.0.0';

const HEARTBEAT_TTL_MS = 15_000;
const SEND_TIMEOUT_MS = 12_000;
const MAX_BODY_BYTES = 16 * 1024;

export interface MillenniumDetection {
  steamPath: string;
  millenniumDetected: boolean;
  millenniumPath: string;
  configPath: string;
  pluginDir: string;
  pluginInstalled: boolean;
  pluginEnabled: boolean;
  pluginVersion: string;
  latestVersion: string;
  needsUpdate: boolean;
}

export interface MillenniumBridgeStatus extends MillenniumDetection {
  serverListening: boolean;
  bridgeOnline: boolean;
  friendsReady: boolean;
  selfSteamId64: string;
  lastHeartbeatAt: number;
}

interface PendingCommand {
  id: string;
  type: 'send_friend_message';
  steamId64: string;
  message: string;
  dispatched: boolean;
  timer: ReturnType<typeof setTimeout>;
  resolve: (result: { ok: true } | { ok: false; error: string }) => void;
}

/** 原子写入 UTF-8 文本文件，避免中途中断写坏 Millennium 配置。 */
function atomicWriteText(filePath: string, content: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, content, 'utf8');
  renameSync(tmp, filePath);
}

/** 检测本机 Steam 目录是否安装了 Millennium 及本扩展桥接插件。 */
export function detectMillennium(steamPathRaw: string): MillenniumDetection {
  const steamPath = (steamPathRaw ?? '').trim();
  const millenniumPath = steamPath ? join(steamPath, 'millennium') : '';
  const configPath = millenniumPath ? join(millenniumPath, 'config', 'config.json') : '';
  const pluginDir = millenniumPath ? join(millenniumPath, 'plugins', MILLENNIUM_PLUGIN_ID) : '';

  const isDir = (p: string): boolean => {
    try {
      return Boolean(p) && existsSync(p) && statSync(p).isDirectory();
    } catch {
      return false;
    }
  };

  const hasMillenniumDir = isDir(millenniumPath);
  const hasMarker =
    hasMillenniumDir &&
    (existsSync(configPath) ||
      existsSync(join(millenniumPath, 'lib', 'millennium.dll')) ||
      existsSync(join(millenniumPath, 'bin', 'millennium.luavm64.exe')) ||
      existsSync(join(steamPath, 'wsock32.dll')));

  let pluginInstalled = false;
  let pluginVersion = '';
  if (hasMarker && isDir(pluginDir)) {
    const manifestPath = join(pluginDir, 'plugin.json');
    const backendPath = join(pluginDir, 'backend', 'main.lua');
    const frontendPath = join(pluginDir, '.millennium', 'Dist', 'index.js');
    if (existsSync(manifestPath) && existsSync(backendPath) && existsSync(frontendPath)) {
      pluginInstalled = true;
      try {
        const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as { version?: unknown };
        if (typeof parsed?.version === 'string') pluginVersion = parsed.version.trim();
      } catch {
        // 忽略损坏版本号，标记为待更新
      }
    }
  }

  let pluginEnabled = false;
  if (hasMarker && existsSync(configPath)) {
    try {
      const cfg = JSON.parse(readFileSync(configPath, 'utf8')) as {
        plugins?: { enabledPlugins?: unknown };
      };
      const list = cfg?.plugins?.enabledPlugins;
      if (Array.isArray(list)) {
        pluginEnabled = list.some((item) => String(item) === MILLENNIUM_PLUGIN_ID);
      }
    } catch {
      // 忽略
    }
  }

  return {
    steamPath,
    millenniumDetected: hasMarker,
    millenniumPath,
    configPath,
    pluginDir,
    pluginInstalled,
    pluginEnabled,
    pluginVersion,
    latestVersion: MILLENNIUM_PLUGIN_VERSION,
    needsUpdate: pluginInstalled && pluginVersion !== MILLENNIUM_PLUGIN_VERSION,
  };
}

/** 生成 Millennium 插件的 `plugin.json`。 */
export function buildMillenniumPluginManifest(): string {
  return `${JSON.stringify(
    {
      $schema: 'https://raw.githubusercontent.com/SteamClientHomebrew/Millennium/main/src/sys/plugin-schema.json',
      name: MILLENNIUM_PLUGIN_ID,
      common_name: 'Cortico Steam Chat Bridge',
      description:
        'Local loopback bridge for Cortico Steam World to deliver friend chat messages through the local Steam client without kicking desktop chat.',
      version: MILLENNIUM_PLUGIN_VERSION,
      backendType: 'lua',
    },
    null,
    2,
  )}\n`;
}

/** 生成 Millennium 插件的 Lua 后端（仅向 127.0.0.1 发起受 Bearer Token 保护的本地回环请求）。 */
export function buildMillenniumBackendLua(): string {
  return `local logger = require("logger")
local millennium = require("millennium")
local http = require("http")
local json = require("json")
local fs = require("fs")
local utils = require("utils")

local function get_plugin_dir()
  local backend_path = utils.get_backend_path()
  if not backend_path or backend_path == "" then
    return nil
  end
  return fs.parent_path(backend_path)
end

local function read_bridge_config()
  local dir = get_plugin_dir()
  if not dir then
    return nil, "plugin_dir_unavailable"
  end
  local cfg_path = fs.join(dir, "bridge.json")
  if not fs.exists(cfg_path) then
    return nil, "bridge_not_configured"
  end
  local content, err = utils.read_file(cfg_path)
  if not content or content == "" then
    return nil, err or "empty_bridge_config"
  end
  local ok, parsed = pcall(json.decode, content)
  if not ok or type(parsed) ~= "table" or type(parsed.url) ~= "string" or type(parsed.token) ~= "string" then
    return nil, "invalid_bridge_config"
  end
  -- 防御性约束：仅允许连接本机 127.0.0.1 回环地址
  if not parsed.url:match("^http://127%.0%.0%.1:%d+$") then
    return nil, "non_loopback_url_rejected"
  end
  return parsed, nil
end

local function post_json(path, payload_str, timeout_sec)
  local cfg, err = read_bridge_config()
  if not cfg then
    return json.encode({ ok = false, offline = true, error = err })
  end
  local url = cfg.url .. path
  local headers = {
    ["Content-Type"] = "application/json",
    ["Authorization"] = "Bearer " .. cfg.token,
  }
  local body = type(payload_str) == "string" and payload_str ~= "" and payload_str or "{}"
  local res, req_err
  if http.request then
    res, req_err = http.request(url, {
      method = "POST",
      data = body,
      headers = headers,
      timeout = timeout_sec or 2,
      verify_ssl = false,
    })
  elseif http.post then
    res, req_err = http.post(url, body, {
      headers = headers,
      timeout = timeout_sec or 2,
      verify_ssl = false,
    })
  else
    return json.encode({ ok = false, offline = true, error = "http_module_unavailable" })
  end
  if not res then
    return json.encode({ ok = false, offline = true, error = tostring(req_err or "connect_failed") })
  end
  if res.status ~= 200 then
    return json.encode({
      ok = false,
      offline = res.status == 401 or res.status == 403,
      status = res.status,
      error = tostring(res.body or ("HTTP " .. tostring(res.status))),
    })
  end
  if type(res.body) == "string" and res.body ~= "" then
    return res.body
  end
  return json.encode({ ok = true })
end

function PollBridge(payload)
  return post_json("/poll", payload, 2)
end

function ReportResult(payload)
  return post_json("/result", payload, 5)
end

local function on_load()
  logger:info("[cortico-steam-bridge] Backend loaded (v${MILLENNIUM_PLUGIN_VERSION})")
  millennium.ready()
end

local function on_frontend_loaded()
  logger:info("[cortico-steam-bridge] Frontend loaded")
end

local function on_unload()
  logger:info("[cortico-steam-bridge] Unloading")
end

return {
  on_load = on_load,
  on_frontend_loaded = on_frontend_loaded,
  on_unload = on_unload,
}
`;
}

/** 生成 Millennium 插件的 Steam SharedJSContext 前端脚本（.millennium/Dist/index.js）。 */
export function buildMillenniumFrontendJs(): string {
  return `const MILLENNIUM_IS_CLIENT_MODULE = !0, pluginName = "${MILLENNIUM_PLUGIN_ID}";
function InitializePlugins() {
  var e;
  (e = window.PLUGIN_LIST || (window.PLUGIN_LIST = {}))[pluginName] || (e[pluginName] = {});
  window.MILLENNIUM_SIDEBAR_NAVIGATION_PANELS || (window.MILLENNIUM_SIDEBAR_NAVIGATION_PANELS = {});
}
InitializePlugins();
const __call_server_method__ = (methodName, args) => Millennium.callServerMethod(pluginName, methodName, args);

let PluginEntryPointMain = function () {
  return (function (exports, api) {
    "use strict";
    const STEAM_ID64_BASE = 76561197960265728n;
    const PLUGIN_VERSION = "${MILLENNIUM_PLUGIN_VERSION}";

    async function callLua(methodName, payloadObj) {
      const raw = await __call_server_method__(methodName, { payload: JSON.stringify(payloadObj || {}) });
      if (typeof raw === "string") {
        try {
          return JSON.parse(raw);
        } catch {
          return { ok: false, offline: true, error: "invalid_json" };
        }
      }
      return raw && typeof raw === "object" ? raw : { ok: false, offline: true, error: "empty_response" };
    }

    function inspectFriendsUi() {
      const app = window.g_FriendsUIApp;
      const chatStore = app && (app.ChatStore || app.m_ChatStore);
      const friendStore = app && (app.FriendStore || app.m_FriendStore);
      const selfAccId = friendStore && friendStore.self ? Number(friendStore.self.accountid || 0) : 0;
      const selfSteamId64 =
        Number.isSafeInteger(selfAccId) && selfAccId > 0
          ? (STEAM_ID64_BASE + BigInt(selfAccId)).toString()
          : "";
      const friendsReady = Boolean(
        chatStore && typeof chatStore.GetFriendChat === "function" && Number.isSafeInteger(selfAccId) && selfAccId > 0
      );
      return { app, chatStore, friendStore, selfAccId, selfSteamId64, friendsReady };
    }

    async function sendFriendMessage(steamId64, text) {
      const state = inspectFriendsUi();
      if (!state.friendsReady) {
        return { ok: false, error: "本机 Steam 好友与聊天尚未就绪或处于离线状态。" };
      }
      const sid = String(steamId64 || "").trim();
      if (!/^\\d{17}$/.test(sid)) {
        return { ok: false, error: "无效的目标 SteamID64。" };
      }
      const msg = String(text || "").trim();
      if (!msg) {
        return { ok: false, error: "消息内容不能为空。" };
      }
      let accountId = 0;
      try {
        accountId = Number(BigInt(sid) - STEAM_ID64_BASE);
      } catch {
        return { ok: false, error: "无法解析目标好友 AccountID。" };
      }
      if (!Number.isSafeInteger(accountId) || accountId <= 0 || accountId === state.selfAccId) {
        return { ok: false, error: "目标账号 ID 无效或指向当前账号自身。" };
      }

      const chat = state.chatStore.GetFriendChat(accountId, true);
      if (!chat) {
        return { ok: false, error: "无法获取该好友的 Steam 本地聊天会话。" };
      }
      if (chat.chat_partner && chat.chat_partner.is_friend === false) {
        return { ok: false, error: "目标不在本机 Steam 好友列表中，已拒绝发送。" };
      }
      if (chat.is_blocked_friend) {
        return { ok: false, error: "目标已被屏蔽，已拒绝发送。" };
      }

      try {
        if (typeof chat.SendChatMessageInternal === "function") {
          const code = await chat.SendChatMessageInternal(msg);
          if (code === 0) return { ok: true };
          const map = {
            1: "Steam 客户端返回通用发送失败（Generic）。",
            2: "目标不是你的 Steam 好友（NotFriends）。",
            3: "没有聊天发送权限（NoChatPermission）。",
            4: "发送过于频繁被 Steam 限流（RateLimitExceeded）。",
          };
          return { ok: false, error: map[code] || ("Steam 返回错误码 " + String(code)) };
        }
        if (typeof chat.SendChatMessage === "function") {
          await chat.SendChatMessage(msg);
          return { ok: true };
        }
        return { ok: false, error: "当前 Steam 客户端前端未暴露可用的 SendChatMessage 接口。" };
      } catch (err) {
        return { ok: false, error: err && err.message ? String(err.message) : String(err) };
      }
    }

    function startLoop() {
      if (typeof window.__CORTICO_STEAM_BRIDGE_STOP__ === "function") {
        try {
          window.__CORTICO_STEAM_BRIDGE_STOP__();
        } catch {
          // ignore
        }
      }
      let stopped = false;
      let timer = null;
      let offlineStreak = 0;

      const schedule = (ms) => {
        if (stopped) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(tick, ms);
      };

      const tick = async () => {
        if (stopped) return;
        let nextDelay = 1200;
        try {
          const state = inspectFriendsUi();
          const res = await callLua("PollBridge", {
            pluginVersion: PLUGIN_VERSION,
            friendsReady: state.friendsReady,
            selfSteamId64: state.selfSteamId64,
          });
          if (!res || res.ok !== true) {
            offlineStreak = Math.min(offlineStreak + 1, 6);
            nextDelay = offlineStreak <= 1 ? 2500 : offlineStreak <= 3 ? 5000 : 8000;
          } else {
            offlineStreak = 0;
            const cmd = res.command;
            if (cmd && cmd.id && cmd.type === "send_friend_message") {
              const out = await sendFriendMessage(cmd.steamId64, cmd.message);
              await callLua("ReportResult", {
                id: String(cmd.id),
                ok: Boolean(out.ok),
                error: out.ok ? "" : String(out.error || "发送失败"),
              }).catch(() => {});
              nextDelay = 200;
            }
          }
        } catch {
          offlineStreak = Math.min(offlineStreak + 1, 6);
          nextDelay = offlineStreak <= 1 ? 2500 : offlineStreak <= 3 ? 5000 : 8000;
        }
        schedule(nextDelay);
      };

      const stop = () => {
        stopped = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      };
      window.__CORTICO_STEAM_BRIDGE_STOP__ = stop;
      schedule(600);
      return stop;
    }

    const plugin =
      api && typeof api.definePlugin === "function"
        ? api.definePlugin(async () => {
            const stop = startLoop();
            return {
              onDismount: () => stop(),
            };
          })
        : async () => {
            const stop = startLoop();
            return { onDismount: () => stop() };
          };

    exports.default = plugin;
    Object.defineProperty(exports, "__esModule", { value: !0 });
    return exports;
  })({}, window.MILLENNIUM_API);
};

async function ExecutePluginModule() {
  let mod = PluginEntryPointMain();
  Object.assign(window.PLUGIN_LIST[pluginName], {
    ...mod,
    __millennium_internal_plugin_name_do_not_use_or_change__: pluginName,
  });
  if (typeof mod.default === "function") {
    await mod.default();
  }
  if (typeof MILLENNIUM_BACKEND_IPC !== "undefined" && MILLENNIUM_BACKEND_IPC.postMessage) {
    MILLENNIUM_BACKEND_IPC.postMessage(1, { pluginName: pluginName });
  }
}
ExecutePluginModule();
`;
}

/** 安全更新 Millennium `config.json` 中的 `plugins.enabledPlugins` 列表。 */
function setPluginEnabledInMillenniumConfig(configPath: string, enabled: boolean): void {
  let root: Record<string, unknown> = {};
  if (existsSync(configPath)) {
    const raw = readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      root = parsed as Record<string, unknown>;
    }
  }
  const pluginsObj =
    root.plugins && typeof root.plugins === 'object' && !Array.isArray(root.plugins)
      ? ({ ...(root.plugins as Record<string, unknown>) } as Record<string, unknown>)
      : {};
  const current = Array.isArray(pluginsObj.enabledPlugins)
    ? pluginsObj.enabledPlugins.map((x) => String(x)).filter(Boolean)
    : [];
  const next = enabled
    ? current.includes(MILLENNIUM_PLUGIN_ID)
      ? current
      : [...current, MILLENNIUM_PLUGIN_ID]
    : current.filter((name) => name !== MILLENNIUM_PLUGIN_ID);
  pluginsObj.enabledPlugins = next;
  root.plugins = pluginsObj;
  atomicWriteText(configPath, `${JSON.stringify(root, null, 2)}\n`);
}

/** 安装或更新 Millennium 插件并在 Millennium 配置中启用它。 */
export function installMillenniumPlugin(steamPathRaw: string): { ok: true; detection: MillenniumDetection } | { ok: false; error: string } {
  const det = detectMillennium(steamPathRaw);
  if (!det.steamPath) {
    return { ok: false, error: '未检测到本机 Steam 安装目录，请先在「配置」页确认 Steam 目录。' };
  }
  if (!det.millenniumDetected) {
    return {
      ok: false,
      error: `未在 Steam 目录（${det.steamPath}）检测到 Millennium 安装（缺少 millennium 目录或核心组件）。`,
    };
  }
  try {
    mkdirSync(join(det.pluginDir, 'backend'), { recursive: true });
    mkdirSync(join(det.pluginDir, '.millennium', 'Dist'), { recursive: true });
    atomicWriteText(join(det.pluginDir, 'plugin.json'), buildMillenniumPluginManifest());
    atomicWriteText(
      join(det.pluginDir, 'metadata.json'),
      `${JSON.stringify({ id: MILLENNIUM_PLUGIN_ID, local: true }, null, 2)}\n`,
    );
    atomicWriteText(join(det.pluginDir, 'backend', 'main.lua'), buildMillenniumBackendLua());
    atomicWriteText(join(det.pluginDir, '.millennium', 'Dist', 'index.js'), buildMillenniumFrontendJs());
    setPluginEnabledInMillenniumConfig(det.configPath, true);
    return { ok: true, detection: detectMillennium(det.steamPath) };
  } catch (err) {
    return {
      ok: false,
      error: `写入 Millennium 插件失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/** 卸载 Millennium 插件并从 Millennium 启用列表中移除。 */
export function uninstallMillenniumPlugin(steamPathRaw: string): { ok: true; detection: MillenniumDetection } | { ok: false; error: string } {
  const det = detectMillennium(steamPathRaw);
  if (!det.steamPath) {
    return { ok: false, error: '未检测到本机 Steam 安装目录。' };
  }
  try {
    if (existsSync(det.configPath)) {
      setPluginEnabledInMillenniumConfig(det.configPath, false);
    }
    if (det.pluginDir && existsSync(det.pluginDir)) {
      rmSync(det.pluginDir, { recursive: true, force: true });
    }
    return { ok: true, detection: detectMillennium(det.steamPath) };
  } catch (err) {
    return {
      ok: false,
      error: `卸载 Millennium 插件失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

function readJsonBody(req: IncomingMessage): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; status: number; error: string }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const done = (val: { ok: true; body: Record<string, unknown> } | { ok: false; status: number; error: string }) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        req.destroy();
        done({ ok: false, status: 413, error: 'payload_too_large' });
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        done({ ok: true, body: {} });
        return;
      }
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          done({ ok: false, status: 400, error: 'invalid_json_object' });
          return;
        }
        done({ ok: true, body: parsed as Record<string, unknown> });
      } catch {
        done({ ok: false, status: 400, error: 'invalid_json' });
      }
    });
    req.on('error', () => done({ ok: false, status: 400, error: 'stream_error' }));
  });
}

function writeJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

/**
 * 本机回环桥接服务：仅在 Millennium 桥接插件已安装且启用时启动监听 `127.0.0.1` 随机端口，
 * 通过每次启动生成的随机 Bearer Token 与 Steam 内的 Millennium 插件通信。
 */
export class MillenniumBridgeServer {
  private server: Server | null = null;
  private port = 0;
  private token = '';
  private bridgeConfigFile = '';

  private lastHeartbeatAt = 0;
  private friendsReady = false;
  private selfSteamId64 = '';
  private queue: PendingCommand[] = [];
  private inflight = new Map<string, PendingCommand>();

  private readonly getSteamPath: () => string;

  constructor(getSteamPath: () => string) {
    this.getSteamPath = getSteamPath;
  }

  /** 当前桥接状态快照（只读，不泄露 token）。 */
  status(now = Date.now()): MillenniumBridgeStatus {
    const det = detectMillennium(this.getSteamPath());
    const serverListening = Boolean(this.server && this.port > 0);
    const bridgeOnline = serverListening && det.pluginInstalled && this.lastHeartbeatAt > 0 && now - this.lastHeartbeatAt <= HEARTBEAT_TTL_MS;
    return {
      ...det,
      serverListening,
      bridgeOnline,
      friendsReady: bridgeOnline && this.friendsReady,
      selfSteamId64: bridgeOnline ? this.selfSteamId64 : '',
      lastHeartbeatAt: this.lastHeartbeatAt,
    };
  }

  /** 若插件已安装且在 Millennium 中启用，则启动回环服务并刷新 `bridge.json`。 */
  async startIfInstalled(): Promise<boolean> {
    const det = detectMillennium(this.getSteamPath());
    if (!det.millenniumDetected || !det.pluginInstalled || !det.pluginEnabled) {
      return false;
    }
    await this.ensureListening(det.pluginDir);
    return true;
  }

  /** 一键安装/更新 Millennium 插件并立即启动回环服务。 */
  async installAndStart(): Promise<{ ok: true; status: MillenniumBridgeStatus } | { ok: false; error: string }> {
    const res = installMillenniumPlugin(this.getSteamPath());
    if (!res.ok) return res;
    try {
      await this.ensureListening(res.detection.pluginDir);
      return { ok: true, status: this.status() };
    } catch (err) {
      return {
        ok: false,
        error: `插件已写入，但启动本地回环服务失败：${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  /** 停止回环服务并卸载 Millennium 插件。 */
  async uninstallAndStop(): Promise<{ ok: true; status: MillenniumBridgeStatus } | { ok: false; error: string }> {
    await this.stop();
    const res = uninstallMillenniumPlugin(this.getSteamPath());
    if (!res.ok) return res;
    return { ok: true, status: this.status() };
  }

  /** 仅用于测试/运维：返回当前监听的回环地址与令牌（未监听时为空）。 */
  endpointInfo(): { url: string; token: string } | null {
    if (!this.server || !this.port || !this.token) return null;
    return { url: `http://127.0.0.1:${this.port}`, token: this.token };
  }

  private async ensureListening(pluginDir: string): Promise<void> {
    const cfgFile = join(pluginDir, 'bridge.json');
    if (this.server && this.port > 0 && this.token) {
      this.bridgeConfigFile = cfgFile;
      this.writeBridgeConfig(cfgFile);
      return;
    }

    this.token = randomBytes(32).toString('hex');
    const srv = createServer((req, res) => {
      void this.handleHttp(req, res);
    });

    await new Promise<void>((resolve, reject) => {
      srv.once('error', reject);
      srv.listen(0, '127.0.0.1', () => {
        srv.off('error', reject);
        resolve();
      });
    });

    const addr = srv.address();
    if (!addr || typeof addr === 'string') {
      srv.close();
      throw new Error('无法获取回环监听端口');
    }
    this.server = srv;
    this.port = addr.port;
    this.bridgeConfigFile = cfgFile;
    this.writeBridgeConfig(cfgFile);
  }

  private writeBridgeConfig(filePath: string): void {
    atomicWriteText(
      filePath,
      `${JSON.stringify(
        {
          url: `http://127.0.0.1:${this.port}`,
          token: this.token,
          pid: process.pid,
          updatedAt: Date.now(),
        },
        null,
        2,
      )}\n`,
    );
  }

  private checkAuth(req: IncomingMessage): boolean {
    if (!this.token) return false;
    const header = String(req.headers.authorization ?? '');
    if (!header.startsWith('Bearer ')) return false;
    const candidate = header.slice(7);
    const a = Buffer.from(candidate, 'utf8');
    const b = Buffer.from(this.token, 'utf8');
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  }

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // 严格拒绝浏览器发起的跨域请求（防本地网页 CSRF）
    if (req.headers.origin) {
      writeJson(res, 403, { ok: false, error: 'origin_not_allowed' });
      return;
    }
    if (req.method !== 'POST') {
      writeJson(res, 405, { ok: false, error: 'method_not_allowed' });
      return;
    }
    if (!this.checkAuth(req)) {
      writeJson(res, 401, { ok: false, error: 'unauthorized' });
      return;
    }

    const parsed = await readJsonBody(req);
    if (!parsed.ok) {
      writeJson(res, parsed.status, { ok: false, error: parsed.error });
      return;
    }

    const path = (req.url ?? '').split('?')[0];
    if (path === '/poll') {
      this.lastHeartbeatAt = Date.now();
      this.friendsReady = Boolean(parsed.body.friendsReady);
      const sid = typeof parsed.body.selfSteamId64 === 'string' ? parsed.body.selfSteamId64.trim() : '';
      if (/^\d{17}$/.test(sid)) this.selfSteamId64 = sid;

      const next = this.queue.shift();
      if (next) {
        next.dispatched = true;
        this.inflight.set(next.id, next);
        writeJson(res, 200, {
          ok: true,
          command: {
            id: next.id,
            type: next.type,
            steamId64: next.steamId64,
            message: next.message,
          },
        });
        return;
      }
      writeJson(res, 200, { ok: true, command: null });
      return;
    }

    if (path === '/result') {
      this.lastHeartbeatAt = Date.now();
      const id = typeof parsed.body.id === 'string' ? parsed.body.id : '';
      const cmd = id ? this.inflight.get(id) : undefined;
      if (cmd) {
        this.inflight.delete(id);
        clearTimeout(cmd.timer);
        if (parsed.body.ok === true) {
          cmd.resolve({ ok: true });
        } else {
          const errMsg = typeof parsed.body.error === 'string' && parsed.body.error.trim()
            ? parsed.body.error.trim()
            : 'Steam 客户端发送失败';
          cmd.resolve({ ok: false, error: errMsg });
        }
      }
      writeJson(res, 200, { ok: true });
      return;
    }

    writeJson(res, 404, { ok: false, error: 'not_found' });
  }

  /** 通过本机 Millennium 桥接向指定好友发私聊（超时 12 秒）。 */
  async sendFriendMessage(
    steamId64: string,
    message: string,
    expectedSelfSteamId64 = '',
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    const st = this.status();
    if (!st.millenniumDetected || !st.pluginInstalled || !st.pluginEnabled) {
      return {
        ok: false,
        error: '未配置本机 Millennium 桥接插件（可在「账号登录（高风险）」页签一键安装以启用直发）。',
      };
    }
    if (!st.bridgeOnline) {
      return {
        ok: false,
        error: '本机 Millennium 桥接当前离线（请确认 PC Steam 正在运行，首次安装后需重启一次 Steam）。',
      };
    }
    if (!st.friendsReady) {
      return {
        ok: false,
        error: '本机 Steam「好友与聊天」当前未就绪或处于离线状态，无法代发消息。',
      };
    }
    if (expectedSelfSteamId64 && st.selfSteamId64 && expectedSelfSteamId64 !== st.selfSteamId64) {
      return {
        ok: false,
        error: `本机 PC Steam 当前登录账号（${st.selfSteamId64}）与已扫码网页账号（${expectedSelfSteamId64}）不一致，已拒绝跨账号发送。`,
      };
    }

    const id = randomBytes(8).toString('hex');
    return await new Promise<{ ok: true } | { ok: false; error: string }>((resolve) => {
      const timer = setTimeout(() => {
        this.queue = this.queue.filter((item) => item.id !== id);
        this.inflight.delete(id);
        resolve({ ok: false, error: '等待本机 Steam（Millennium 桥接）响应超时。' });
      }, SEND_TIMEOUT_MS);

      this.queue.push({
        id,
        type: 'send_friend_message',
        steamId64,
        message,
        dispatched: false,
        timer,
        resolve,
      });
    });
  }

  /** 停止回环服务，拒绝未完成指令并清理临时 `bridge.json`。 */
  async stop(): Promise<void> {
    for (const cmd of [...this.queue, ...this.inflight.values()]) {
      clearTimeout(cmd.timer);
      cmd.resolve({ ok: false, error: '本机 Millennium 桥接服务已停止。' });
    }
    this.queue = [];
    this.inflight.clear();
    this.lastHeartbeatAt = 0;
    this.friendsReady = false;
    this.selfSteamId64 = '';

    const srv = this.server;
    this.server = null;
    this.port = 0;
    this.token = '';

    if (this.bridgeConfigFile) {
      try {
        if (existsSync(this.bridgeConfigFile)) rmSync(this.bridgeConfigFile, { force: true });
      } catch {
        // ignore
      }
      this.bridgeConfigFile = '';
    }

    if (srv) {
      await new Promise<void>((resolve) => {
        srv.close(() => resolve());
      });
    }
  }
}
