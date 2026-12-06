/**
 * Steam World 浏览器端 3 页签隔离面板（TypeScript + Unnori 轻融合样式 + 本地 Phosphor SVG 图标）。
 *
 * 页签风险域隔离：
 *  1. `apikey`  — 代理与只读密钥（无需登录 Steam 账号）
 *  2. `account` — 账号登录（默认折叠风险说明减轻视觉压力 + 高危动作强制前置风险确认门）
 *  3. `social`  — 搭子与私聊（冻结排序防跳行、实时计数筛选、双角色切换胶囊与双向手动编辑）
 *
 * 严守边界：仅 import type 引用 cortico/*；只挂载于 ctx.root（浮层经 ctx.ui.drawer 由宿主托管）；
 * 零 innerHTML；所有事件挂 ctx.signal；所有 await 后校验 ctx.signal.aborted；异步按钮防连点与序号守卫。
 */
import type { Disposable, WebUi, WebUiPanelContext } from 'cortico/web/shared/client-panel.ts';
import zhJson from '../locales/zh.json' with { type: 'json' };
import enJson from '../locales/en.json' with { type: 'json' };
import { svgIcon, type IconId } from './icons.ts';

type PanelDict = Record<string, string>;

interface KeyState {
  configured: boolean;
  masked: string;
  applyUrl: string;
}

interface ProxyState {
  configured: string;
  effective: string;
  mode: 'auto' | 'direct' | 'manual';
}

interface PrivacySummary {
  cmEnabled: boolean;
  screenshotReachOut: boolean;
  friendsEnabled: boolean;
  friendChatMode: 'off' | 'relay' | 'auto';
  communityNotify: boolean;
}

interface ToolsetSummary {
  mode: 'auto' | 'minimal' | 'full';
  activeCount: number;
  totalCount: number;
  activeTools: string[];
}

interface QrSnapshot {
  status: string;
  qrDataUrl?: string;
  error?: string;
}

interface AuthState {
  loggedIn: boolean;
  cmEnabled: boolean;
  connected: boolean;
  connecting: boolean;
  steamId64: string;
  personaName: string;
  hasAccessToken: boolean;
  friendsCount: number;
  lastError: string;
  qr?: QrSnapshot;
}

interface FriendItem {
  steamId64: string;
  name: string;
  nickname?: string;
  displayName?: string;
  state: string;
  stateCode?: number;
  gameAppId?: string;
  gameName?: string;
  richPresence?: string;
  manualOnly?: boolean;
}

interface BridgeState {
  steamPath: string;
  millenniumDetected: boolean;
  millenniumPath: string;
  pluginDir: string;
  pluginInstalled: boolean;
  pluginEnabled: boolean;
  pluginVersion: string;
  latestVersion: string;
  needsUpdate: boolean;
  bridgeOnline: boolean;
  friendsReady: boolean;
  selfSteamId64: string;
}

interface PanelState {
  steam?: KeyState;
  itad?: KeyState;
  proxy?: ProxyState;
  privacy?: PrivacySummary;
  toolset?: ToolsetSummary;
  localeOverlay?: Record<string, string>;
  auth?: AuthState;
  squad?: { configured: string; friends: FriendItem[] };
  social?: { friendChatMode: 'off' | 'relay' | 'auto'; allowlist: string; friends: FriendItem[] };
  bridge?: BridgeState;
  error?: string;
}

interface ProxyTestResult {
  ok?: boolean;
  latencyMs?: number;
  proxy?: string;
  error?: string;
}

type SocialFilter = 'all' | 'online' | 'squad' | 'allow';

const PLACEHOLDER_RE = /\{([A-Za-z0-9_.-]+)\}/g;

function extractPanelKeys(src: Record<string, string>): PanelDict {
  const out: PanelDict = {};
  for (const [k, v] of Object.entries(src)) {
    if (k.startsWith('panel.')) out[k] = v;
  }
  return out;
}

const ZH_PANEL = extractPanelKeys(zhJson);
const EN_PANEL = extractPanelKeys(enJson);

function createClientLocale(language: string) {
  const dict: PanelDict = language === 'zh' || language === 'zh-Hant' ? { ...ZH_PANEL } : { ...EN_PANEL };
  return {
    applyOverlay(overlay?: Record<string, string>): void {
      if (!overlay) return;
      for (const [k, v] of Object.entries(overlay)) {
        if (k.startsWith('panel.') && typeof v === 'string' && v.trim()) {
          dict[k] = v;
        }
      }
    },
    t(key: string, vars?: Record<string, string | number>): string {
      const tpl = dict[key] ?? ZH_PANEL[key] ?? key;
      if (!vars) return tpl;
      return tpl.replace(PLACEHOLDER_RE, (raw, name: string) =>
        Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : raw,
      );
    },
  };
}

type ClientLocale = ReturnType<typeof createClientLocale>;

function errorOf(out: unknown): string | null {
  return out && typeof out === 'object' && typeof (out as { error?: unknown }).error === 'string'
    ? (out as { error: string }).error
    : null;
}

function parseCsv(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of String(raw || '').split(/[,，;；\r\n]+/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

function friendDisplayName(f: FriendItem): string {
  if (f.displayName) return f.displayName;
  const base = (f.name || '').trim() || f.steamId64 || '';
  const nick = (f.nickname || '').trim();
  if (nick && nick.toLowerCase() !== base.toLowerCase()) return `${base}(${nick})`;
  return base;
}

function friendKey(f: FriendItem): string {
  return (f.steamId64 || f.name || '').trim().toLowerCase();
}

function isFriendInGame(f: FriendItem): boolean {
  if (f.manualOnly) return false;
  return Boolean((f.gameAppId && f.gameAppId !== '0') || f.gameName);
}

function isFriendOnline(f: FriendItem): boolean {
  if (f.manualOnly) return false;
  if (isFriendInGame(f)) return true;
  if (typeof f.stateCode === 'number') return f.stateCode > 0 && f.stateCode !== 7;
  return f.state !== '离线' && f.state !== '隐身' && f.state !== 'Offline';
}

function isFriendAway(f: FriendItem): boolean {
  if (f.manualOnly) return false;
  if (typeof f.stateCode === 'number') return f.stateCode === 3 || f.stateCode === 4;
  return f.state === '离开' || f.state === '打盹';
}

function setButtonWithIcon(btn: HTMLButtonElement, icon: IconId, label: string): void {
  const doc = btn.ownerDocument;
  const wrap = doc.createElement('span');
  wrap.className = 'un-steam-btn-inner';
  wrap.append(svgIcon(doc, icon, 14, 'un-steam-icon'), doc.createTextNode(label));
  btn.replaceChildren(wrap);
}

function makeIconButton(
  ctx: WebUiPanelContext,
  icon: IconId,
  tooltip: string,
  onClick: () => void,
  variant: 'plain' | 'primary' | 'danger' = 'plain',
): HTMLButtonElement {
  const btn = ctx.ui.button('', { variant, size: 'sm', onClick });
  btn.classList.add('un-steam-icon-btn');
  btn.title = tooltip;
  btn.setAttribute('aria-label', tooltip);
  btn.replaceChildren(svgIcon(ctx.root.ownerDocument, icon, 15, 'un-steam-icon'));
  return btn;
}

function makeTonePill(
  ui: WebUi,
  doc: Document,
  label: string,
  tone: 'mint' | 'sky' | 'amber' | 'lavender' | 'slate',
  icon?: IconId,
): HTMLSpanElement {
  const pill = ui.h('span', 'un-steam-pill');
  pill.dataset.tone = tone;
  if (icon) pill.append(svgIcon(doc, icon, 13, 'un-steam-icon'));
  pill.append(doc.createTextNode(label));
  return pill;
}

function isFriendInList(f: FriendItem, list: readonly string[]): boolean {
  const idLower = (f.steamId64 || '').toLowerCase();
  const nameLower = (f.name || '').trim().toLowerCase();
  const nickLower = (f.nickname || '').trim().toLowerCase();
  const dispLower = friendDisplayName(f).trim().toLowerCase();
  return list.some((item) => {
    const low = item.toLowerCase();
    return (
      (idLower && low === idLower) ||
      (nameLower && low === nameLower) ||
      (nickLower && low === nickLower) ||
      (dispLower && low === dispLower)
    );
  });
}

function toggleFriendInList(f: FriendItem, list: readonly string[], on: boolean): string[] {
  const idLower = (f.steamId64 || '').toLowerCase();
  const nameLower = (f.name || '').trim().toLowerCase();
  const nickLower = (f.nickname || '').trim().toLowerCase();
  const dispLower = friendDisplayName(f).trim().toLowerCase();
  const next = list.filter((item) => {
    const low = item.toLowerCase();
    return (
      (!idLower || low !== idLower) &&
      (!nameLower || low !== nameLower) &&
      (!nickLower || low !== nickLower) &&
      (!dispLower || low !== dispLower)
    );
  });
  if (on) next.push(f.steamId64 || f.name);
  return next;
}

function makePointsList(ui: WebUi, lines: readonly string[], warn = false): HTMLDivElement {
  const list = ui.h('div', 'un-steam-points');
  for (const line of lines) {
    const row = ui.h('div', 'un-steam-point');
    const dot = ui.h('span', warn ? 'un-steam-point-dot un-steam-point-dot--warn' : 'un-steam-point-dot');
    const body = ui.h('span', null, line);
    row.append(dot, body);
    list.append(row);
  }
  return list;
}

/**
 * 轻量折叠披露区（默认收起，减轻首屏视觉压力；用户可随时展开复阅全部风险项）。
 */
function makeRiskDisclosure(
  ui: WebUi,
  doc: Document,
  summaryText: string,
  points: readonly string[],
  extraNode?: HTMLElement,
): { el: HTMLDetailsElement; setSummary: (text: string) => void } {
  const details = ui.h('details', 'un-steam-fold');
  const summary = ui.h('summary', 'un-steam-fold-summary');
  const label = ui.h('span', 'un-steam-fold-label', summaryText);
  const caret = svgIcon(doc, 'caret-right', 13, 'un-steam-fold-caret');
  summary.append(svgIcon(doc, 'shield-warning', 14, 'un-steam-fold-icon'), label, caret);

  const body = ui.h('div', 'un-steam-fold-body');
  body.append(makePointsList(ui, points, true));
  if (extraNode) body.append(extraNode);

  details.append(summary, body);
  return {
    el: details,
    setSummary(text: string) {
      label.textContent = text;
    },
  };
}

/**
 * 高危操作前置风险确认门（基于宿主 ctx.ui.drawer）。
 *
 * 页面静默态将大段风险说明折叠收起以消除视觉压力；但真正触发高危动作（扫码登录、安装桥接插件）前，
 * 仍强制展示全部风险项并要求显式勾选确认，确保用户绝不会因为折叠而忽略任何风险。
 */
function openRiskGate(
  ctx: WebUiPanelContext,
  loc: ClientLocale,
  opts: {
    title: string;
    intro: string;
    points: readonly string[];
    detailLine?: string;
    ackLabel: string;
    proceedLabel: string;
  },
): Promise<boolean> {
  if (ctx.signal.aborted) return Promise.resolve(false);
  const { ui } = ctx;
  const doc = ctx.root.ownerDocument;

  return new Promise<boolean>((resolve) => {
    let settled = false;
    let drawerHandle: Disposable | null = null;
    let watchHandle: Disposable | null = null;

    const settle = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      watchHandle?.dispose();
      watchHandle = null;
      const d = drawerHandle;
      drawerHandle = null;
      d?.dispose();
      resolve(ok);
    };

    // 浮层挂载于宿主 overlayHost（位于 ctx.root 之外），附带 un-steam-root 保证亮暗变量一致生效
    const body = ui.h('div', 'un-steam-root un-steam-risk-modal');
    const introRow = ui.h('div', 'un-steam-modal-intro');
    introRow.append(svgIcon(doc, 'shield-warning', 16, 'un-steam-fold-icon'), ui.h('span', null, opts.intro));
    body.append(introRow);

    const list = ui.h('ol', 'un-steam-risk-list');
    for (const line of opts.points) {
      const li = ui.h('li', 'un-steam-risk-item');
      li.append(ui.h('span', null, line));
      list.append(li);
    }
    body.append(list);

    if (opts.detailLine) {
      body.append(ui.h('div', 'un-steam-modal-target mono', opts.detailLine));
    }

    const proceedBtn = ui.button('', {
      variant: 'primary',
      size: 'sm',
      onClick: () => {
        if (!ack.checked) return;
        settle(true);
      },
    });
    setButtonWithIcon(proceedBtn, 'check', opts.proceedLabel);
    proceedBtn.disabled = true;

    const cancelBtn = ui.button(loc.t('panel.cancel'), {
      variant: 'plain',
      size: 'sm',
      onClick: () => settle(false),
    });

    const ackWrap = ui.h('div', 'un-steam-modal-ack');
    const ack = ui.checkbox(opts.ackLabel, {
      checked: false,
      onChange: (checked) => {
        proceedBtn.disabled = !checked;
      },
    });
    ackWrap.append(ack.el);

    const actions = ui.rowbar();
    actions.classList.add('un-steam-modal-actions');
    actions.append(cancelBtn, proceedBtn);

    body.append(ackWrap, actions);

    drawerHandle = ui.drawer(opts.title, body);

    ctx.signal.addEventListener('abort', () => settle(false), { once: true });
    // 宿主通过 Esc / 点击遮罩 / 右上角关闭按钮关闭抽屉时会摘除 DOM，此处安全收敛 Promise
    watchHandle = ctx.interval(() => {
      if (!body.isConnected) settle(false);
    }, 250);
  });
}

/* ============================================================================
 * Tab 1: 代理与只读密钥 (`apikey`) — 无需登录 Steam 账号
 * ============================================================================ */

function proxyCard(
  ctx: WebUiPanelContext,
  container: HTMLElement,
  loc: ClientLocale,
  onStateChanged: (state: PanelState) => void,
) {
  const { ui } = ctx;
  const doc = ctx.root.ownerDocument;
  const section = ui.sheet({ title: loc.t('panel.proxy.title'), desc: loc.t('panel.proxy.desc') });

  const statusRow = ui.rowbar();
  let busy = false;
  let testing = false;

  const input = ui.input({
    type: 'text',
    placeholder: loc.t('panel.proxy.placeholder'),
    cls: 'mono',
    onCommit: (val) => {
      if (!busy) void save(val.trim() || 'auto');
    },
  });

  const saveBtn = ui.button('', { variant: 'primary', size: 'sm', onClick: () => void save(input.value.trim() || 'auto') });
  setButtonWithIcon(saveBtn, 'floppy-disk', loc.t('panel.save'));
  const autoBtn = ui.button(loc.t('panel.proxy.auto'), { variant: 'plain', size: 'sm', onClick: () => void save('auto') });
  const directBtn = ui.button(loc.t('panel.proxy.direct'), { variant: 'plain', size: 'sm', onClick: () => void save('direct') });
  const testBtn = ui.button('', { variant: 'plain', size: 'sm', onClick: () => void testProxy() });
  setButtonWithIcon(testBtn, 'wifi-high', loc.t('panel.proxy.test'));

  const actions = ui.rowbar();
  actions.append(saveBtn, autoBtn, directBtn, testBtn);
  const msg = ui.msgline();

  section.body.append(statusRow, ui.field(loc.t('panel.proxy.label'), input), actions, msg);
  container.append(section.el);

  let initialized = false;

  function say(text: string, bad: boolean): void {
    msg.textContent = text;
    msg.classList.toggle('bad', bad);
  }

  function render(proxy?: ProxyState): void {
    if (!proxy) return;
    let pillText = loc.t('panel.proxy.pillDirect');
    let tone: 'mint' | 'sky' | 'slate' = 'slate';
    if (proxy.mode === 'auto') {
      pillText = proxy.effective
        ? loc.t('panel.proxy.pillAutoEff', { eff: proxy.effective })
        : loc.t('panel.proxy.pillAutoDirect');
      tone = proxy.effective ? 'sky' : 'slate';
    } else if (proxy.mode === 'manual') {
      pillText = loc.t('panel.proxy.pillManual', { eff: proxy.effective || proxy.configured });
      tone = proxy.effective ? 'mint' : 'slate';
    }
    statusRow.replaceChildren(makeTonePill(ui, doc, pillText, tone, 'globe'));
    if (!initialized) {
      input.value = proxy.configured || 'auto';
      initialized = true;
    }
  }

  async function save(value: string): Promise<void> {
    if (busy) return;
    busy = true;
    const off = ui.disable(saveBtn, autoBtn, directBtn);
    try {
      const out = await ctx.invoke<PanelState>('proxy-save', [value]);
      if (ctx.signal.aborted) return;
      const bad = errorOf(out);
      if (bad) {
        say(bad, true);
      } else {
        input.value = out?.proxy?.configured ?? value;
        onStateChanged(out);
        say(loc.t('panel.saved'), false);
        void ctx.refresh();
      }
    } catch (err) {
      if (!ctx.signal.aborted) say(err instanceof Error ? err.message : String(err), true);
    } finally {
      off.dispose();
      busy = false;
    }
  }

  async function testProxy(): Promise<void> {
    if (testing) return;
    testing = true;
    const off = ui.disable(testBtn);
    say(loc.t('panel.proxy.testing'), false);
    try {
      const out = await ctx.invoke<ProxyTestResult>('proxy-test', [input.value.trim()]);
      if (ctx.signal.aborted) return;
      const bad = errorOf(out);
      if (bad) {
        say(bad, true);
      } else if (out && out.ok) {
        const ms = out.latencyMs ?? 0;
        say(
          out.proxy
            ? loc.t('panel.proxy.testOkProxy', { ms, proxy: out.proxy })
            : loc.t('panel.proxy.testOkDirect', { ms }),
          false,
        );
      } else {
        say(
          loc.t('panel.proxy.testFail', {
            ms: out?.latencyMs ?? 0,
            err: out?.error || loc.t('panel.proxy.testFailDefault'),
          }),
          true,
        );
      }
    } catch (err) {
      if (!ctx.signal.aborted) say(err instanceof Error ? err.message : String(err), true);
    } finally {
      off.dispose();
      testing = false;
    }
  }

  return { render };
}

function keyCard(
  ctx: WebUiPanelContext,
  container: HTMLElement,
  loc: ClientLocale,
  id: 'steam' | 'itad',
) {
  const { ui } = ctx;
  const doc = ctx.root.ownerDocument;
  const prefix = `panel.key.${id}`;
  const section = ui.sheet({ title: loc.t(`${prefix}.title`), desc: loc.t(`${prefix}.desc`) });

  const statusRow = ui.rowbar();
  const applyLink = ui.h('a', 'un-steam-link');
  applyLink.target = '_blank';
  applyLink.rel = 'noreferrer';
  applyLink.append(svgIcon(doc, 'arrow-square-out', 13, 'un-steam-icon'), doc.createTextNode(loc.t(`${prefix}.apply`)));
  statusRow.append(applyLink);

  let busy = false;
  const input = ui.input({
    type: 'password',
    placeholder: loc.t(`${prefix}.placeholder`),
    cls: 'mono',
    onCommit: () => {
      if (!busy) void save();
    },
  });

  const saveBtn = ui.button('', { variant: 'primary', size: 'sm', onClick: () => void save() });
  setButtonWithIcon(saveBtn, 'floppy-disk', loc.t('panel.save'));
  const clearBtn = ui.button('', { variant: 'danger', size: 'sm', onClick: () => void clear() });
  setButtonWithIcon(clearBtn, 'trash', loc.t('panel.clear'));

  const actions = ui.rowbar();
  actions.append(saveBtn, clearBtn);

  const msg = ui.msgline();
  const note = ui.h('p', 'un-steam-note', loc.t(`${prefix}.note`));

  section.body.append(statusRow, ui.field(loc.t(`${prefix}.fieldLabel`), input), actions, msg, note);
  container.append(section.el);

  function say(text: string, bad: boolean): void {
    msg.textContent = text;
    msg.classList.toggle('bad', bad);
  }

  function render(state?: KeyState): void {
    const configured = Boolean(state && state.configured);
    const label = configured ? `${loc.t('panel.configured')} ${state!.masked}` : loc.t('panel.notConfigured');
    const pill = makeTonePill(ui, doc, label, configured ? 'mint' : 'slate', 'key');
    statusRow.replaceChildren(pill, applyLink);
    if (state && state.applyUrl) applyLink.href = state.applyUrl;
  }

  async function save(): Promise<void> {
    if (busy) return;
    const value = input.value.trim();
    if (!value) {
      say(loc.t('panel.empty'), true);
      input.focus();
      return;
    }
    busy = true;
    const off = ui.disable(saveBtn, clearBtn);
    try {
      const out = await ctx.invoke<PanelState>(id === 'steam' ? 'save' : 'save-itad', [value]);
      if (ctx.signal.aborted) return;
      const bad = errorOf(out);
      if (bad) {
        say(bad, true);
      } else {
        input.value = '';
        render(out[id]);
        say(loc.t('panel.saved'), false);
        void ctx.refresh();
      }
    } catch (err) {
      if (!ctx.signal.aborted) say(err instanceof Error ? err.message : String(err), true);
    } finally {
      off.dispose();
      busy = false;
    }
  }

  async function clear(): Promise<void> {
    if (busy) return;
    busy = true;
    const off = ui.disable(saveBtn, clearBtn);
    try {
      const out = await ctx.invoke<PanelState>(id === 'steam' ? 'clear' : 'clear-itad');
      if (ctx.signal.aborted) return;
      const bad = errorOf(out);
      if (bad) {
        say(bad, true);
      } else {
        render(out[id]);
        say(loc.t('panel.cleared'), false);
        void ctx.refresh();
      }
    } catch (err) {
      if (!ctx.signal.aborted) say(err instanceof Error ? err.message : String(err), true);
    } finally {
      off.dispose();
      busy = false;
    }
  }

  return { render };
}

const proxyKeysPanel = {
  mount(ctx: WebUiPanelContext) {
    const loc = createClientLocale(ctx.language);
    const wrap = ctx.ui.h('div', 'un-steam-root');
    ctx.root.append(wrap);

    const renderAll = (state?: PanelState) => {
      if (!state || errorOf(state)) return;
      loc.applyOverlay(state.localeOverlay);
      proxy.render(state.proxy);
      steamCard.render(state.steam);
      itadCard.render(state.itad);
    };

    const proxy = proxyCard(ctx, wrap, loc, renderAll);
    const steamCard = keyCard(ctx, wrap, loc, 'steam');
    const itadCard = keyCard(ctx, wrap, loc, 'itad');

    let seq = 0;
    const mySeq = ++seq;
    void ctx
      .invoke<PanelState>('status')
      .then((state) => {
        if (!ctx.signal.aborted && mySeq === seq) renderAll(state);
      })
      .catch(() => {});
  },
};

/* ============================================================================
 * Tab 2: 账号登录 (`account`) — 静默折叠减压 + 动作前强制逐项风险确认
 * ============================================================================ */

function authCard(
  ctx: WebUiPanelContext,
  container: HTMLElement,
  loc: ClientLocale,
  onStateChanged: (state: PanelState) => void,
) {
  const { ui } = ctx;
  const doc = ctx.root.ownerDocument;
  const section = ui.sheet({ title: loc.t('panel.auth.title'), desc: loc.t('panel.auth.desc') });

  const riskPoints = () => [
    loc.t('panel.risk.point1'),
    loc.t('panel.risk.point2'),
    loc.t('panel.risk.point3'),
    loc.t('panel.risk.point4'),
  ];

  const bar = ui.h('div', 'un-steam-card-bar');
  const statusWrap = ui.h('div', 'un-steam-bar-left');
  const actionsWrap = ui.h('div', 'un-steam-bar-actions');

  let busy = false;
  const qrStartBtn = ui.button('', { variant: 'primary', size: 'sm', onClick: () => void requestQrWithRiskGate() });
  setButtonWithIcon(qrStartBtn, 'qr-code', loc.t('panel.auth.qrStart'));
  const qrCancelBtn = ui.button('', { variant: 'plain', size: 'sm', onClick: () => void cancelQr() });
  setButtonWithIcon(qrCancelBtn, 'x', loc.t('panel.auth.qrCancel'));
  const reconnectBtn = ui.button('', { variant: 'plain', size: 'sm', onClick: () => void reconnect() });
  setButtonWithIcon(reconnectBtn, 'arrows-clockwise', loc.t('panel.auth.reconnect'));
  const logoutBtn = ui.button('', { variant: 'danger', size: 'sm', onClick: () => void logout() });
  setButtonWithIcon(logoutBtn, 'trash', loc.t('panel.auth.logout'));

  qrCancelBtn.classList.add('un-steam-hidden');
  reconnectBtn.classList.add('un-steam-hidden');
  logoutBtn.classList.add('un-steam-hidden');
  actionsWrap.append(qrStartBtn, qrCancelBtn, reconnectBtn, logoutBtn);
  bar.append(statusWrap, actionsWrap);

  const qrBox = ui.h('div', 'un-steam-qr-box');
  const qrImg = ui.h('img', 'un-steam-qr-img');
  qrImg.alt = 'Steam QR Code';
  const qrHint = ui.msgline();
  qrBox.append(qrImg, qrHint);

  const msg = ui.msgline();
  const riskFold = makeRiskDisclosure(ui, doc, loc.t('panel.risk.foldSummary'), riskPoints());

  section.body.append(bar, qrBox, msg, riskFold.el);
  container.append(section.el);

  let pollHandle: Disposable | null = null;
  let pollSeq = 0;

  function stopPolling(): void {
    if (pollHandle) {
      pollHandle.dispose();
      pollHandle = null;
    }
  }

  function say(text: string, bad: boolean): void {
    msg.textContent = text;
    msg.classList.toggle('bad', bad);
  }

  function render(auth?: AuthState): void {
    if (!auth) return;
    let pill: HTMLElement;
    if (auth.connected) {
      const label = auth.friendsCount
        ? loc.t('panel.auth.connectedWithFriends', { name: auth.personaName || 'Steam', friends: auth.friendsCount })
        : loc.t('panel.auth.connected', { name: auth.personaName || 'Steam' });
      pill = makeTonePill(ui, doc, label, 'mint', 'qr-code');
    } else if (auth.connecting) {
      pill = makeTonePill(ui, doc, loc.t('panel.auth.connecting'), 'sky', 'arrows-clockwise');
    } else if (auth.loggedIn && !auth.cmEnabled) {
      pill = makeTonePill(ui, doc, loc.t('panel.auth.disabled'), 'amber', 'shield-warning');
    } else if (auth.loggedIn) {
      pill = makeTonePill(
        ui,
        doc,
        auth.lastError ? loc.t('panel.auth.attention') : loc.t('panel.auth.connecting'),
        'amber',
        'shield-warning',
      );
    } else {
      pill = makeTonePill(ui, doc, loc.t('panel.auth.offline'), 'slate', 'lock-simple');
    }
    statusWrap.replaceChildren(pill);

    const qr = auth.qr || { status: 'idle' };
    // 后端 QrLoginStatus: 'pending' | 'scanned' | 'timeout' | 'authenticated' | 'error'
    const qrActive = qr.status === 'pending' || qr.status === 'waiting' || qr.status === 'scanned';

    if (qrActive && qr.qrDataUrl) {
      qrImg.src = qr.qrDataUrl;
      qrHint.textContent = qr.status === 'scanned' ? loc.t('panel.auth.scanned') : loc.t('panel.auth.waiting');
      qrHint.classList.remove('bad');
      qrBox.classList.add('is-visible');
      qrCancelBtn.classList.remove('un-steam-hidden');
      say('', false);
    } else {
      qrBox.classList.remove('is-visible');
      qrCancelBtn.classList.add('un-steam-hidden');
      if (auth.connected) {
        say('', false);
      } else if (auth.loggedIn && qr.status === 'authenticated') {
        say(auth.lastError || loc.t('panel.auth.success'), Boolean(auth.lastError));
      } else if (qr.status === 'timeout' || qr.status === 'expired') {
        say(qr.error || loc.t('panel.auth.expired'), true);
      } else if (qr.status === 'error') {
        say(loc.t('panel.auth.error', { msg: qr.error || loc.t('panel.auth.errorDefault') }), true);
      } else if (auth.loggedIn && auth.lastError && !auth.connecting) {
        say(auth.lastError, true);
      } else {
        say('', false);
      }
    }

    const needsPoll = (qrActive && Boolean(qr.qrDataUrl)) || Boolean(auth.connecting);
    if (needsPoll) {
      if (!pollHandle) {
        pollHandle = ctx.interval(() => void pollQr(), 2000);
      }
    } else {
      stopPolling();
    }

    // 已同步态弱化「重新扫码」按钮，减少视觉噪音；未登录态突出主入口「扫码登录」
    qrStartBtn.classList.toggle('primary', !auth.loggedIn);
    setButtonWithIcon(qrStartBtn, 'qr-code', auth.loggedIn ? loc.t('panel.auth.qrRescan') : loc.t('panel.auth.qrStart'));
    qrStartBtn.classList.toggle('un-steam-hidden', qrActive);
    reconnectBtn.classList.toggle('un-steam-hidden', !(auth.loggedIn && auth.cmEnabled && !auth.connected && !qrActive));
    logoutBtn.classList.toggle('un-steam-hidden', !auth.loggedIn);
  }

  async function requestQrWithRiskGate(): Promise<void> {
    if (busy) return;
    const confirmed = await openRiskGate(ctx, loc, {
      title: loc.t('panel.risk.gateTitle'),
      intro: loc.t('panel.risk.gateIntro'),
      points: riskPoints(),
      ackLabel: loc.t('panel.risk.gateAck'),
      proceedLabel: loc.t('panel.risk.gateProceed'),
    });
    if (!confirmed || ctx.signal.aborted) return;
    await startQr();
  }

  async function startQr(): Promise<void> {
    if (busy) return;
    busy = true;
    const off = ui.disable(qrStartBtn);
    say(loc.t('panel.auth.qrGenerating'), false);
    try {
      const out = await ctx.invoke<PanelState>('qr-start');
      if (ctx.signal.aborted) return;
      const bad = errorOf(out);
      if (bad) say(bad, true);
      else onStateChanged(out);
    } catch (err) {
      if (!ctx.signal.aborted) say(err instanceof Error ? err.message : String(err), true);
    } finally {
      off.dispose();
      busy = false;
    }
  }

  async function pollQr(): Promise<void> {
    const seq = ++pollSeq;
    try {
      const out = await ctx.invoke<PanelState>('qr-poll');
      if (ctx.signal.aborted || seq !== pollSeq) return;
      if (out && !errorOf(out)) {
        onStateChanged(out);
        const st = out.auth?.qr?.status;
        if (st === 'authenticated' || out.auth?.connected) {
          void ctx.refresh();
        }
      }
    } catch {
      // 网络波动忽略单次轮询
    }
  }

  async function cancelQr(): Promise<void> {
    stopPolling();
    try {
      const out = await ctx.invoke<PanelState>('qr-cancel');
      if (!ctx.signal.aborted && out && !errorOf(out)) onStateChanged(out);
    } catch {
      // ignore
    }
  }

  async function reconnect(): Promise<void> {
    if (busy) return;
    busy = true;
    const off = ui.disable(reconnectBtn);
    try {
      const out = await ctx.invoke<PanelState>('cm-reconnect');
      if (ctx.signal.aborted) return;
      if (out && !errorOf(out)) onStateChanged(out);
      void ctx.refresh();
    } catch (err) {
      if (!ctx.signal.aborted) say(err instanceof Error ? err.message : String(err), true);
    } finally {
      off.dispose();
      busy = false;
    }
  }

  async function logout(): Promise<void> {
    if (busy) return;
    const ok = await ui.confirm({
      title: loc.t('panel.auth.logoutTitle'),
      body: loc.t('panel.auth.logoutBody'),
      danger: true,
    });
    if (!ok || ctx.signal.aborted) return;
    busy = true;
    stopPolling();
    const off = ui.disable(logoutBtn);
    try {
      const out = await ctx.invoke<PanelState>('auth-logout');
      if (ctx.signal.aborted) return;
      const bad = errorOf(out);
      if (bad) {
        say(bad, true);
      } else {
        onStateChanged(out);
        say(loc.t('panel.cleared'), false);
        void ctx.refresh();
      }
    } catch (err) {
      if (!ctx.signal.aborted) say(err instanceof Error ? err.message : String(err), true);
    } finally {
      off.dispose();
      busy = false;
    }
  }

  return { render };
}

function millenniumBridgeCard(
  ctx: WebUiPanelContext,
  container: HTMLElement,
  loc: ClientLocale,
  onStateChanged: (state: PanelState) => void,
) {
  const { ui } = ctx;
  const doc = ctx.root.ownerDocument;
  const section = ui.sheet({ title: loc.t('panel.bridge.title'), desc: loc.t('panel.bridge.desc') });

  const bridgeRiskPoints = () => [
    loc.t('panel.bridge.point1'),
    loc.t('panel.bridge.point2'),
    loc.t('panel.bridge.point3'),
  ];

  const bar = ui.h('div', 'un-steam-card-bar');
  const statusWrap = ui.h('div', 'un-steam-bar-left');
  const actionsWrap = ui.h('div', 'un-steam-bar-actions');

  let busy = false;
  let lastBridge: BridgeState | undefined;

  const installBtn = ui.button('', { variant: 'primary', size: 'sm', onClick: () => void requestInstallWithRiskGate() });
  setButtonWithIcon(installBtn, 'plugs-connected', loc.t('panel.bridge.installBtn'));
  const checkBtn = makeIconButton(ctx, 'arrows-clockwise', loc.t('panel.bridge.checkBtn'), () => void checkStatus());
  const uninstallBtn = ui.button('', { variant: 'danger', size: 'sm', onClick: () => void uninstall() });
  setButtonWithIcon(uninstallBtn, 'trash', loc.t('panel.bridge.uninstallBtn'));
  installBtn.classList.add('un-steam-hidden');
  uninstallBtn.classList.add('un-steam-hidden');

  actionsWrap.append(installBtn, checkBtn, uninstallBtn);
  bar.append(statusWrap, actionsWrap);

  const notFoundHint = ui.h('div', 'un-steam-note un-steam-hidden', '');
  const msg = ui.msgline();

  // 路径详情与 3 项风险一并收进默认折叠区，常态干净清爽，点击即可查看全量细节
  const detailWrap = ui.h('div', 'un-steam-fold-extra');
  const riskFold = makeRiskDisclosure(
    ui,
    doc,
    loc.t('panel.bridge.foldSummaryNoPath'),
    bridgeRiskPoints(),
    detailWrap,
  );

  section.body.append(bar, notFoundHint, msg, riskFold.el);
  container.append(section.el);

  let pollHandle: Disposable | null = null;
  let pollSeq = 0;

  function stopPolling(): void {
    if (pollHandle) {
      pollHandle.dispose();
      pollHandle = null;
    }
  }

  function say(text: string, bad: boolean): void {
    msg.textContent = text;
    msg.classList.toggle('bad', bad);
  }

  function render(bridge?: BridgeState): void {
    if (!bridge) return;
    lastBridge = bridge;
    const ver = bridge.pluginVersion || bridge.latestVersion;
    let pill: HTMLElement;
    if (bridge.bridgeOnline && bridge.friendsReady) {
      pill = makeTonePill(ui, doc, loc.t('panel.bridge.onlineReady', { ver }), 'mint', 'plugs-connected');
    } else if (bridge.bridgeOnline) {
      pill = makeTonePill(ui, doc, loc.t('panel.bridge.onlineWait'), 'sky', 'plugs-connected');
    } else if (bridge.pluginInstalled && bridge.pluginEnabled) {
      pill = makeTonePill(ui, doc, loc.t('panel.bridge.installedOffline', { ver }), 'amber', 'plugs-connected');
    } else if (bridge.millenniumDetected) {
      pill = makeTonePill(ui, doc, loc.t('panel.bridge.detectedIdle'), 'slate', 'plugs-connected');
    } else {
      pill = makeTonePill(ui, doc, loc.t('panel.bridge.notDetected'), 'slate', 'plugs-connected');
    }

    const leftNodes: HTMLElement[] = [pill];
    if (bridge.bridgeOnline && bridge.selfSteamId64) {
      leftNodes.push(ui.chip(loc.t('panel.bridge.accountChip', { id: bridge.selfSteamId64 }), 'plain'));
    }
    statusWrap.replaceChildren(...leftNodes);

    if (bridge.millenniumDetected) {
      notFoundHint.classList.add('un-steam-hidden');
      riskFold.setSummary(loc.t('panel.bridge.foldSummary'));
      const rows: Array<{ k: string; v: HTMLElement }> = [
        { k: loc.t('panel.bridge.pathLabel'), v: ui.h('span', 'mono', bridge.millenniumPath) },
      ];
      if (bridge.pluginInstalled && bridge.pluginDir) {
        rows.push({ k: loc.t('panel.bridge.pluginLabel'), v: ui.h('span', 'mono', bridge.pluginDir) });
      }
      if (bridge.bridgeOnline && bridge.selfSteamId64) {
        rows.push({ k: loc.t('panel.bridge.accountLabel'), v: ui.h('span', 'mono', bridge.selfSteamId64) });
      }
      detailWrap.replaceChildren(ui.h('hr', 'un-steam-divider'), ui.kv(rows));
    } else {
      riskFold.setSummary(loc.t('panel.bridge.foldSummaryNoPath'));
      detailWrap.replaceChildren();
      notFoundHint.textContent = bridge.steamPath
        ? loc.t('panel.bridge.notFoundWithPath', { steamPath: bridge.steamPath })
        : loc.t('panel.bridge.notFoundNoPath');
      notFoundHint.classList.remove('un-steam-hidden');
    }

    const canInstall = Boolean(bridge.millenniumDetected && (!bridge.pluginInstalled || !bridge.pluginEnabled));
    const canUpdate = Boolean(bridge.millenniumDetected && bridge.pluginInstalled && bridge.needsUpdate);
    if (canUpdate) {
      setButtonWithIcon(installBtn, 'plugs-connected', loc.t('panel.bridge.updateBtn', { ver: bridge.latestVersion }));
      installBtn.classList.remove('un-steam-hidden');
    } else if (canInstall) {
      setButtonWithIcon(installBtn, 'plugs-connected', loc.t('panel.bridge.installBtn'));
      installBtn.classList.remove('un-steam-hidden');
    } else {
      installBtn.classList.add('un-steam-hidden');
    }
    uninstallBtn.classList.toggle('un-steam-hidden', !bridge.pluginInstalled);

    const waitingSteam = Boolean(bridge.pluginInstalled && bridge.pluginEnabled && (!bridge.bridgeOnline || !bridge.friendsReady));
    if (waitingSteam) {
      if (!pollHandle) {
        pollHandle = ctx.interval(() => void pollBridge(), 3000);
      }
    } else {
      stopPolling();
    }
  }

  async function pollBridge(): Promise<void> {
    const seq = ++pollSeq;
    try {
      const out = await ctx.invoke<PanelState>('bridge-status');
      if (!ctx.signal.aborted && seq === pollSeq && out && !errorOf(out)) onStateChanged(out);
    } catch {
      // ignore
    }
  }

  async function checkStatus(): Promise<void> {
    if (busy) return;
    busy = true;
    const off = ui.disable(checkBtn);
    try {
      const out = await ctx.invoke<PanelState>('bridge-status');
      if (ctx.signal.aborted) return;
      const bad = errorOf(out);
      if (bad) say(bad, true);
      else {
        onStateChanged(out);
        say('', false);
      }
    } catch (err) {
      if (!ctx.signal.aborted) say(err instanceof Error ? err.message : String(err), true);
    } finally {
      off.dispose();
      busy = false;
    }
  }

  async function requestInstallWithRiskGate(): Promise<void> {
    if (busy) return;
    const isUpdate = Boolean(lastBridge?.pluginInstalled && lastBridge?.needsUpdate);
    const targetPath = lastBridge?.pluginDir || lastBridge?.millenniumPath || '';
    const confirmed = await openRiskGate(ctx, loc, {
      title: loc.t('panel.bridge.gateTitle'),
      intro: loc.t('panel.bridge.gateIntro'),
      points: bridgeRiskPoints(),
      ...(targetPath ? { detailLine: loc.t('panel.bridge.gateTarget', { path: targetPath }) } : {}),
      ackLabel: loc.t('panel.bridge.gateAck'),
      proceedLabel: isUpdate ? loc.t('panel.bridge.gateProceedUpdate') : loc.t('panel.bridge.gateProceed'),
    });
    if (!confirmed || ctx.signal.aborted) return;
    await install();
  }

  async function install(): Promise<void> {
    if (busy) return;
    busy = true;
    const off = ui.disable(installBtn, checkBtn, uninstallBtn);
    say(loc.t('panel.bridge.installing'), false);
    try {
      const out = await ctx.invoke<PanelState>('bridge-install');
      if (ctx.signal.aborted) return;
      const bad = errorOf(out);
      if (bad) {
        say(bad, true);
      } else {
        onStateChanged(out);
        say(loc.t('panel.bridge.installedMsg'), false);
      }
    } catch (err) {
      if (!ctx.signal.aborted) say(err instanceof Error ? err.message : String(err), true);
    } finally {
      off.dispose();
      busy = false;
    }
  }

  async function uninstall(): Promise<void> {
    if (busy) return;
    const ok = await ui.confirm({
      title: loc.t('panel.bridge.uninstallTitle'),
      body: loc.t('panel.bridge.uninstallBody'),
      danger: true,
    });
    if (!ok || ctx.signal.aborted) return;
    busy = true;
    stopPolling();
    const off = ui.disable(installBtn, checkBtn, uninstallBtn);
    say(loc.t('panel.bridge.uninstalling'), false);
    try {
      const out = await ctx.invoke<PanelState>('bridge-uninstall');
      if (ctx.signal.aborted) return;
      const bad = errorOf(out);
      if (bad) {
        say(bad, true);
      } else {
        onStateChanged(out);
        say(loc.t('panel.bridge.uninstalledMsg'), false);
      }
    } catch (err) {
      if (!ctx.signal.aborted) say(err instanceof Error ? err.message : String(err), true);
    } finally {
      off.dispose();
      busy = false;
    }
  }

  return { render };
}

function privacyOverviewCard(ctx: WebUiPanelContext, container: HTMLElement, loc: ClientLocale) {
  const { ui } = ctx;
  const doc = ctx.root.ownerDocument;
  // 默认折叠，折叠栏右侧直接呈现「工具集 + 私聊模式」紧凑摘要
  const section = ui.foldSheet('steam-account-overview', {
    title: loc.t('panel.privacy.title'),
    desc: loc.t('panel.privacy.desc'),
    defaultOpen: false,
  });
  const wrap = ui.h('div', 'un-steam-kv-wrap');
  section.body.append(wrap);
  container.append(section.el);

  function render(privacy?: PrivacySummary, toolset?: ToolsetSummary): void {
    if (!privacy) return;
    const chatMode = privacy.friendChatMode || 'off';
    if (toolset) {
      section.note.textContent = loc.t('panel.privacy.foldSummary', {
        mode: toolset.mode,
        active: toolset.activeCount,
        total: toolset.totalCount,
        chat: chatMode,
      });
    }
    const rows: Array<{ k: string; v: HTMLElement }> = [];
    if (toolset) {
      rows.push({
        k: loc.t('panel.privacy.toolset'),
        v: makeTonePill(
          ui,
          doc,
          loc.t('panel.privacy.toolsetValue', {
            mode: toolset.mode,
            active: toolset.activeCount,
            total: toolset.totalCount,
          }),
          toolset.mode === 'minimal' ? 'sky' : 'lavender',
          'sliders-horizontal',
        ),
      });
    }
    rows.push(
      { k: loc.t('panel.privacy.cmEnabled'), v: ui.pill(privacy.cmEnabled ? loc.t('panel.on') : loc.t('panel.off'), privacy.cmEnabled ? 'on' : 'off') },
      { k: loc.t('panel.privacy.screenshotReachOut'), v: ui.pill(privacy.screenshotReachOut ? loc.t('panel.on') : loc.t('panel.off'), privacy.screenshotReachOut ? 'on' : 'off') },
      { k: loc.t('panel.privacy.friendsEnabled'), v: ui.pill(privacy.friendsEnabled ? loc.t('panel.on') : loc.t('panel.off'), privacy.friendsEnabled ? 'on' : 'off') },
      {
        k: loc.t('panel.privacy.friendChatMode'),
        v: ui.pill(loc.t(`panel.chatMode.${chatMode}`), chatMode === 'off' ? 'off' : 'on'),
      },
      { k: loc.t('panel.privacy.communityNotify'), v: ui.pill(privacy.communityNotify ? loc.t('panel.on') : loc.t('panel.off'), privacy.communityNotify ? 'on' : 'off') },
    );
    wrap.replaceChildren(ui.kv(rows));
  }

  return { render };
}

const accountPanel = {
  mount(ctx: WebUiPanelContext) {
    const loc = createClientLocale(ctx.language);
    const wrap = ctx.ui.h('div', 'un-steam-root');
    ctx.root.append(wrap);

    const renderAll = (state?: PanelState) => {
      if (!state || errorOf(state)) return;
      loc.applyOverlay(state.localeOverlay);
      auth.render(state.auth);
      bridge.render(state.bridge);
      privacy.render(state.privacy, state.toolset);
    };

    const auth = authCard(ctx, wrap, loc, renderAll);
    const bridge = millenniumBridgeCard(ctx, wrap, loc, renderAll);
    const privacy = privacyOverviewCard(ctx, wrap, loc);

    let seq = 0;
    const mySeq = ++seq;
    void ctx
      .invoke<PanelState>('status')
      .then((state) => {
        if (!ctx.signal.aborted && mySeq === seq) renderAll(state);
      })
      .catch(() => {});
  },
};

/* ============================================================================
 * Tab 3: 搭子与私聊 (`social`) — 克制、冻结排序、实时计数与双角色胶囊切换
 * ============================================================================ */

const PAGE_STEP = 60;

const socialPanel = {
  mount(ctx: WebUiPanelContext) {
    const { ui } = ctx;
    const doc = ctx.root.ownerDocument;
    const loc = createClientLocale(ctx.language);
    const rootWrap = ui.h('div', 'un-steam-root');
    ctx.root.append(rootWrap);

    const gate = ui.sheet({ title: loc.t('panel.social.gateTitle'), desc: loc.t('panel.social.gateDesc') });
    gate.el.classList.add('un-steam-hidden');
    rootWrap.append(gate.el);

    const contentWrap = ui.h('div', 'un-steam-social-wrap');
    rootWrap.append(contentWrap);

    const mainCard = ui.sheet({ title: loc.t('panel.social.title'), desc: loc.t('panel.social.desc') });

    // 1. 顶部轻状态与操作栏（取消冗余大数字卡片与双行重复标签）
    const headBar = ui.h('div', 'un-steam-social-head');
    const contextWrap = ui.h('div', 'un-steam-bar-left');
    const headActions = ui.h('div', 'un-steam-bar-actions');

    const refreshBtn = makeIconButton(ctx, 'arrows-clockwise', loc.t('panel.social.refresh'), () => void refreshFriends());
    const resetBtn = makeIconButton(ctx, 'arrow-counter-clockwise', loc.t('panel.social.reset'), () => revertDraft());
    resetBtn.classList.add('un-steam-hidden');

    const saveBtn = ui.button('', { variant: 'primary', size: 'sm', onClick: () => void saveAll() });
    setButtonWithIcon(saveBtn, 'floppy-disk', loc.t('panel.social.saveAll'));
    saveBtn.disabled = true;

    headActions.append(refreshBtn, resetBtn, saveBtn);
    headBar.append(contextWrap, headActions);

    // 2. 搜索 + 带实时计数的分段筛选器
    const toolsBar = ui.h('div', 'un-steam-social-tools');
    let searchQuery = '';
    let activeFilter: SocialFilter = 'all';
    let displayLimit = PAGE_STEP;

    const searchInput = ui.input({
      type: 'search',
      placeholder: loc.t('panel.social.searchPlaceholder'),
      cls: 'un-steam-search',
      onInput: (val) => {
        searchQuery = val.trim().toLowerCase();
        displayLimit = PAGE_STEP;
        renderList();
      },
    });

    const filterGroup = ui.h('div', 'un-steam-seg');
    filterGroup.setAttribute('role', 'tablist');

    const filterTabs = new Map<SocialFilter, { btn: HTMLButtonElement; countEl: HTMLSpanElement }>();
    const filterDefs: Array<{ id: SocialFilter; key: string }> = [
      { id: 'all', key: 'panel.social.filterAll' },
      { id: 'online', key: 'panel.social.filterOnline' },
      { id: 'squad', key: 'panel.social.filterSquad' },
      { id: 'allow', key: 'panel.social.filterAllow' },
    ];
    for (const def of filterDefs) {
      const btn = ui.h('button', 'un-steam-seg-btn');
      btn.type = 'button';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', def.id === activeFilter ? 'true' : 'false');
      const countEl = ui.h('span', 'un-steam-seg-count un-steam-tabular', '0');
      btn.append(ui.h('span', null, loc.t(def.key)), countEl);
      btn.addEventListener(
        'click',
        () => {
          if (activeFilter === def.id) return;
          activeFilter = def.id;
          displayLimit = PAGE_STEP;
          syncFilterTabs();
          rebuildOrder();
          renderList(false);
        },
        { signal: ctx.signal },
      );
      filterTabs.set(def.id, { btn, countEl });
      filterGroup.append(btn);
    }

    toolsBar.append(searchInput, filterGroup);

    // 3. 列表体与底部信息栏
    const listWrap = ui.h('div', 'un-steam-friend-list');
    listWrap.setAttribute('role', 'list');

    const footBar = ui.h('div', 'un-steam-list-foot');
    const footLeft = ui.h('div', 'un-steam-foot-left');
    const summaryText = ui.h('span', 'un-steam-summary-text', '');
    const moreBtn = ui.button('', {
      variant: 'plain',
      size: 'sm',
      onClick: () => {
        displayLimit += PAGE_STEP;
        renderList(true);
      },
    });
    moreBtn.classList.add('un-steam-link-btn', 'un-steam-hidden');

    const clearViewBtn = ui.button('', {
      variant: 'danger',
      size: 'sm',
      onClick: () => void clearCurrentList(),
    });
    clearViewBtn.classList.add('un-steam-hidden');

    footLeft.append(summaryText, moreBtn);
    const footRight = ui.h('div', 'un-steam-foot-right');
    const msg = ui.msgline();
    footRight.append(msg, clearViewBtn);
    footBar.append(footLeft, footRight);

    mainCard.body.append(headBar, toolsBar, listWrap, footBar);

    // 4. 折叠的手动编辑与批量粘贴区
    const manualFold = ui.foldSheet('steam-social-manual', {
      title: loc.t('panel.social.manualTitle'),
      desc: loc.t('panel.social.manualDesc'),
      defaultOpen: false,
    });
    const squadManualInput = ui.input({
      type: 'text',
      placeholder: loc.t('panel.social.squadPlaceholder'),
      onInput: (val) => {
        draftSquad = parseCsv(val);
        syncAfterEdit(false);
      },
      onCommit: () => void saveAll(),
    });
    const allowManualInput = ui.input({
      type: 'text',
      placeholder: loc.t('panel.social.allowPlaceholder'),
      onInput: (val) => {
        draftAllow = parseCsv(val);
        syncAfterEdit(false);
      },
      onCommit: () => void saveAll(),
    });
    manualFold.body.append(
      ui.field(loc.t('panel.social.squadLabel'), squadManualInput),
      ui.field(loc.t('panel.social.allowLabel'), allowManualInput),
    );

    contentWrap.append(mainCard.el, manualFold.el);

    let allFriends: FriendItem[] = [];
    let orderedKeys: string[] = [];
    let savedSquad: string[] = [];
    let savedAllow: string[] = [];
    let draftSquad: string[] = [];
    let draftAllow: string[] = [];
    let chatMode: 'off' | 'relay' | 'auto' = 'off';
    let bridgeReady = false;
    let isConnected = false;
    let initialized = false;
    let saving = false;
    let refreshing = false;
    let loadSeq = 0;

    function normalizedSet(list: readonly string[]): Set<string> {
      return new Set(list.map((s) => s.trim().toLowerCase()).filter(Boolean));
    }

    function pendingChangeCount(): number {
      const s0 = normalizedSet(savedSquad);
      const s1 = normalizedSet(draftSquad);
      const a0 = normalizedSet(savedAllow);
      const a1 = normalizedSet(draftAllow);
      let diff = 0;
      for (const k of s0) if (!s1.has(k)) diff += 1;
      for (const k of s1) if (!s0.has(k)) diff += 1;
      for (const k of a0) if (!a1.has(k)) diff += 1;
      for (const k of a1) if (!a0.has(k)) diff += 1;
      return diff;
    }

    function isDirty(): boolean {
      return draftSquad.join(', ') !== savedSquad.join(', ') || draftAllow.join(', ') !== savedAllow.join(', ');
    }

    ctx.guardLeave(() => (isDirty() ? loc.t('panel.social.leaveWarn') : null));

    function say(text: string, bad: boolean): void {
      msg.textContent = text;
      msg.classList.toggle('bad', bad);
    }

    /** 构造完整条目集（含手动录入但当前不在好友缓存中的条目，保证永不隐身）。 */
    function mergedEntries(): FriendItem[] {
      const items: FriendItem[] = [...allFriends];
      const extras = new Set<string>();
      for (const raw of [...draftSquad, ...draftAllow]) {
        const low = raw.trim().toLowerCase();
        if (!low || extras.has(low)) continue;
        const matched = allFriends.some((f) => isFriendInList(f, [raw]));
        if (!matched) {
          extras.add(low);
          items.push({
            steamId64: raw.trim(),
            name: raw.trim(),
            state: '',
            manualOnly: true,
          });
        }
      }
      return items;
    }

    function sortTier(f: FriendItem): number {
      const inSquad = isFriendInList(f, draftSquad);
      const inAllow = isFriendInList(f, draftAllow);
      if (f.manualOnly) return 5;
      if (isFriendInGame(f)) return inSquad ? 0 : 1;
      if (isFriendOnline(f)) return inSquad ? 2 : 3;
      if (inSquad || inAllow) return 4;
      return 6;
    }

    /** 仅在加载、刷新、保存或切换筛选页签时重排，勾选过程中冻结行序防止光标下跳行。 */
    function rebuildOrder(): void {
      const entries = mergedEntries();
      entries.sort((a, b) => {
        const diff = sortTier(a) - sortTier(b);
        if (diff !== 0) return diff;
        return friendDisplayName(a).localeCompare(friendDisplayName(b));
      });
      orderedKeys = entries.map(friendKey);
    }

    function syncFilterTabs(): void {
      const entries = mergedEntries();
      const onlineCount = allFriends.filter(isFriendOnline).length;
      const squadCount = entries.filter((f) => isFriendInList(f, draftSquad)).length;
      const allowCount = entries.filter((f) => isFriendInList(f, draftAllow)).length;
      const counts: Record<SocialFilter, number> = {
        all: allFriends.length,
        online: onlineCount,
        squad: squadCount,
        allow: allowCount,
      };
      for (const [id, tab] of filterTabs) {
        tab.btn.setAttribute('aria-selected', id === activeFilter ? 'true' : 'false');
        tab.countEl.textContent = String(counts[id]);
      }
      manualFold.note.textContent = loc.t('panel.social.manualNote', {
        squad: draftSquad.length,
        allow: draftAllow.length,
      });
    }

    function renderContextBar(): void {
      const tone: 'slate' | 'mint' | 'amber' = chatMode === 'auto' ? 'amber' : chatMode === 'relay' ? 'mint' : 'slate';
      const icon: IconId = chatMode === 'auto' ? 'shield-warning' : 'chat-circle-dots';
      const nodes: HTMLElement[] = [makeTonePill(ui, doc, loc.t(`panel.chatModeShort.${chatMode}`), tone, icon)];

      if (chatMode === 'off' && draftAllow.length > 0) {
        nodes.push(ui.h('span', 'un-steam-context-hint', loc.t('panel.social.allowIdleHint')));
      } else if (chatMode !== 'off' && !bridgeReady) {
        nodes.push(ui.h('span', 'un-steam-context-hint', loc.t('panel.social.bridgeHint')));
      }
      contextWrap.replaceChildren(...nodes);
    }

    function syncDirtyUi(): void {
      const dirty = isDirty();
      const changes = pendingChangeCount();
      resetBtn.classList.toggle('un-steam-hidden', !dirty);
      saveBtn.disabled = !dirty || saving;
      setButtonWithIcon(
        saveBtn,
        'floppy-disk',
        dirty && changes > 0 ? loc.t('panel.social.saveCount', { count: changes }) : loc.t('panel.social.saveAll'),
      );
    }

    function syncManualInputs(): void {
      squadManualInput.value = draftSquad.join(', ');
      allowManualInput.value = draftAllow.join(', ');
    }

    function syncAfterEdit(updateInputs: boolean): void {
      if (updateInputs) syncManualInputs();
      syncDirtyUi();
      syncFilterTabs();
      renderContextBar();
      renderList(true);
    }

    function makeRoleToggleButton(
      f: FriendItem,
      role: 'squad' | 'allow',
      active: boolean,
    ): HTMLButtonElement {
      const btn = ui.h('button', 'un-steam-role-btn');
      btn.type = 'button';
      btn.dataset.role = role;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      if (role === 'allow' && chatMode === 'off') btn.dataset.muted = 'true';

      const icon: IconId = active ? 'check' : role === 'squad' ? 'users-three' : 'chat-circle-dots';
      const label = role === 'squad' ? loc.t('panel.social.roleSquad') : loc.t('panel.social.roleAllow');
      btn.title =
        role === 'squad'
          ? loc.t('panel.social.roleSquadHint')
          : chatMode === 'off'
            ? loc.t('panel.social.roleAllowOffHint')
            : loc.t('panel.social.roleAllowHint');
      btn.append(svgIcon(doc, icon, 13, 'un-steam-icon'), doc.createTextNode(label));

      btn.addEventListener(
        'click',
        () => {
          if (role === 'squad') {
            draftSquad = toggleFriendInList(f, draftSquad, !active);
          } else {
            draftAllow = toggleFriendInList(f, draftAllow, !active);
          }
          syncAfterEdit(true);
        },
        { signal: ctx.signal },
      );
      return btn;
    }

    function renderFriendRow(f: FriendItem): HTMLDivElement {
      const inSquad = isFriendInList(f, draftSquad);
      const inAllow = isFriendInList(f, draftAllow);

      const row = ui.h('div', 'un-steam-friend-row');
      row.setAttribute('role', 'listitem');
      if (inSquad || inAllow) row.dataset.selected = 'true';

      const left = ui.h('div', 'un-steam-friend-left');

      // 左侧语义状态圆点（轻盈且一扫即懂，不给 70 个离线好友画粗框胶囊）
      const dotState = f.manualOnly
        ? 'manual'
        : isFriendInGame(f)
          ? 'ingame'
          : isFriendAway(f)
            ? 'away'
            : isFriendOnline(f)
              ? 'online'
              : 'offline';
      const dot = ui.h('span', 'un-steam-dot');
      dot.dataset.state = dotState;
      dot.setAttribute('aria-hidden', 'true');

      const meta = ui.h('div', 'un-steam-friend-meta');
      const titleLine = ui.h('div', 'un-steam-friend-title');
      const primaryName = (f.name || '').trim() || f.steamId64;
      titleLine.append(ui.h('span', 'un-steam-friend-name', primaryName));

      const nick = (f.nickname || '').trim();
      if (nick && nick.toLowerCase() !== primaryName.toLowerCase()) {
        titleLine.append(ui.h('span', 'un-steam-friend-nick', nick));
      } else if (f.manualOnly) {
        titleLine.append(ui.h('span', 'un-steam-friend-tag', loc.t('panel.social.manualTag')));
      }

      const subLine = ui.h('div', 'un-steam-friend-sub');
      if (f.manualOnly) {
        subLine.append(ui.h('span', 'un-steam-sub-text', f.steamId64));
      } else if (isFriendInGame(f)) {
        const gameLabel = f.gameName
          ? loc.t('panel.social.inGame', { game: f.gameName })
          : loc.t('panel.social.nonSteamGame');
        const gamePill = makeTonePill(ui, doc, gameLabel, 'mint', 'game-controller');
        gamePill.classList.add('un-steam-game-pill');
        subLine.append(gamePill);
        if (f.richPresence) {
          const rp = ui.h('span', 'un-steam-state-rp', f.richPresence);
          rp.title = f.richPresence;
          subLine.append(rp);
        }
      } else {
        const stateText = ui.h('span', 'un-steam-sub-text', f.state);
        stateText.dataset.state = dotState;
        subLine.append(stateText);
      }

      meta.append(titleLine, subLine);
      left.append(dot, meta);

      const right = ui.h('div', 'un-steam-role-group');
      right.append(makeRoleToggleButton(f, 'squad', inSquad), makeRoleToggleButton(f, 'allow', inAllow));

      row.append(left, right);
      return row;
    }

    function renderList(preserveScroll = false): void {
      const prevScroll = preserveScroll ? listWrap.scrollTop : 0;
      moreBtn.classList.add('un-steam-hidden');

      const showClearSquad = activeFilter === 'squad' && draftSquad.length > 0;
      const showClearAllow = activeFilter === 'allow' && draftAllow.length > 0;
      clearViewBtn.classList.toggle('un-steam-hidden', !(showClearSquad || showClearAllow));
      if (showClearSquad) setButtonWithIcon(clearViewBtn, 'trash', loc.t('panel.social.clearViewSquad'));
      else if (showClearAllow) setButtonWithIcon(clearViewBtn, 'trash', loc.t('panel.social.clearViewAllow'));

      if (!isConnected) {
        summaryText.textContent = '';
        listWrap.replaceChildren(ui.placeholder(loc.t('panel.auth.connecting')));
        return;
      }

      const allEntries = mergedEntries();
      if (allEntries.length === 0) {
        summaryText.textContent = '';
        listWrap.replaceChildren(ui.placeholder(loc.t('panel.social.friendsEmpty')));
        return;
      }

      const byKey = new Map<string, FriendItem>();
      for (const item of allEntries) byKey.set(friendKey(item), item);

      const ordered: FriendItem[] = [];
      const seen = new Set<string>();
      for (const key of orderedKeys) {
        const hit = byKey.get(key);
        if (hit && !seen.has(key)) {
          ordered.push(hit);
          seen.add(key);
        }
      }
      for (const item of allEntries) {
        const k = friendKey(item);
        if (!seen.has(k)) {
          ordered.push(item);
          seen.add(k);
        }
      }

      const filtered = ordered.filter((f) => {
        if (activeFilter === 'online' && !isFriendOnline(f)) return false;
        if (activeFilter === 'squad' && !isFriendInList(f, draftSquad)) return false;
        if (activeFilter === 'allow' && !isFriendInList(f, draftAllow)) return false;
        if (activeFilter === 'all' && f.manualOnly && !searchQuery) return false;
        if (searchQuery) {
          const gameSearch = f.gameName || (isFriendInGame(f) ? loc.t('panel.social.nonSteamGame') : '');
          const hay = `${f.name || ''} ${f.nickname || ''} ${friendDisplayName(f)} ${gameSearch} ${f.richPresence || ''} ${f.steamId64 || ''}`.toLowerCase();
          if (!hay.includes(searchQuery)) return false;
        }
        return true;
      });

      if (filtered.length === 0) {
        summaryText.textContent = loc.t('panel.social.summary', { shown: 0, total: 0 });
        const emptyText =
          !searchQuery && activeFilter === 'squad'
            ? loc.t('panel.social.emptySquad')
            : !searchQuery && activeFilter === 'allow'
              ? loc.t('panel.social.emptyAllow')
              : loc.t('panel.social.emptyMatch');
        listWrap.replaceChildren(ui.placeholder(emptyText));
        return;
      }

      const visible = filtered.slice(0, displayLimit);
      summaryText.textContent = loc.t('panel.social.summary', {
        shown: visible.length,
        total: filtered.length,
      });

      const frag = doc.createDocumentFragment();
      for (const f of visible) frag.append(renderFriendRow(f));
      listWrap.replaceChildren(frag);

      const remaining = filtered.length - visible.length;
      if (remaining > 0) {
        moreBtn.textContent = loc.t('panel.social.showMore', { left: remaining });
        moreBtn.classList.remove('un-steam-hidden');
      }

      listWrap.scrollTop = preserveScroll ? prevScroll : 0;
    }

    async function clearCurrentList(): Promise<void> {
      const target = activeFilter === 'squad' ? 'squad' : activeFilter === 'allow' ? 'allow' : null;
      if (!target) return;
      const list = target === 'squad' ? draftSquad : draftAllow;
      if (list.length === 0) return;
      if (list.length > 1) {
        const ok = await ui.confirm({
          title: loc.t('panel.social.clearConfirmTitle'),
          body:
            target === 'squad'
              ? loc.t('panel.social.clearConfirmSquad', { count: list.length })
              : loc.t('panel.social.clearConfirmAllow', { count: list.length }),
          danger: true,
        });
        if (!ok || ctx.signal.aborted) return;
      }
      if (target === 'squad') draftSquad = [];
      else draftAllow = [];
      syncAfterEdit(true);
    }

    function revertDraft(): void {
      draftSquad = [...savedSquad];
      draftAllow = [...savedAllow];
      say('', false);
      syncManualInputs();
      syncDirtyUi();
      syncFilterTabs();
      renderContextBar();
      rebuildOrder();
      renderList(false);
    }

    function renderAll(state?: PanelState): void {
      if (!state || errorOf(state)) return;
      loc.applyOverlay(state.localeOverlay);
      isConnected = Boolean(state.auth?.connected);
      const loggedIn = Boolean(state.auth?.loggedIn && state.auth?.cmEnabled);

      gate.el.classList.toggle('un-steam-hidden', loggedIn);
      contentWrap.classList.toggle('un-steam-hidden', !loggedIn);
      if (!loggedIn) return;

      allFriends = Array.isArray(state.squad?.friends) ? state.squad!.friends : [];
      chatMode = state.social?.friendChatMode || 'off';
      bridgeReady = Boolean(state.bridge?.bridgeOnline && state.bridge?.friendsReady);

      const srvSquad = parseCsv(state.squad?.configured || '');
      const srvAllow = parseCsv(state.social?.allowlist || '');
      if (!initialized || !isDirty()) {
        savedSquad = srvSquad;
        savedAllow = srvAllow;
        draftSquad = [...srvSquad];
        draftAllow = [...srvAllow];
        syncManualInputs();
        initialized = true;
      } else {
        savedSquad = srvSquad;
        savedAllow = srvAllow;
      }

      syncDirtyUi();
      syncFilterTabs();
      renderContextBar();
      rebuildOrder();
      renderList(false);
    }

    async function refreshFriends(): Promise<void> {
      if (refreshing) return;
      refreshing = true;
      const seq = ++loadSeq;
      const off = ui.disable(refreshBtn);
      say(loc.t('panel.social.refreshing'), false);
      try {
        const out = await ctx.invoke<PanelState>('friends-refresh');
        if (ctx.signal.aborted || seq !== loadSeq) return;
        const bad = errorOf(out);
        if (bad) {
          say(bad, true);
        } else {
          renderAll(out);
          const count = Array.isArray(out?.squad?.friends) ? out.squad!.friends.length : allFriends.length;
          say(loc.t('panel.social.refreshed', { count }), false);
        }
      } catch (err) {
        if (!ctx.signal.aborted) say(err instanceof Error ? err.message : String(err), true);
      } finally {
        off.dispose();
        refreshing = false;
      }
    }

    async function saveAll(): Promise<void> {
      if (saving || !isDirty()) return;
      saving = true;
      const seq = ++loadSeq;
      const off = ui.disable(saveBtn, resetBtn);
      try {
        const out = await ctx.invoke<PanelState>('social-save', [draftSquad.join(', '), draftAllow.join(', ')]);
        if (ctx.signal.aborted || seq !== loadSeq) return;
        const bad = errorOf(out);
        if (bad) {
          say(bad, true);
        } else {
          savedSquad = [...draftSquad];
          savedAllow = [...draftAllow];
          renderAll(out);
          say(loc.t('panel.saved'), false);
        }
      } catch (err) {
        if (!ctx.signal.aborted) say(err instanceof Error ? err.message : String(err), true);
      } finally {
        off.dispose();
        saving = false;
        syncDirtyUi();
      }
    }

    const initSeq = ++loadSeq;
    void ctx
      .invoke<PanelState>('status')
      .then((state) => {
        if (!ctx.signal.aborted && initSeq === loadSeq) renderAll(state);
      })
      .catch(() => {});
  },
};

export default {
  panels: {
    apikey: proxyKeysPanel,
    account: accountPanel,
    social: socialPanel,
  },
};
