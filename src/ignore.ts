/**
 * Steam 工具软件忽略名单。
 *
 * 过滤 OBS、Wallpaper Engine、Lossless Scaling 等常驻/工具类软件，
 * 避免被误报成「正在玩游戏」、写进游玩会话或被盲盒抽中。
 */

/** 内置非游戏工具软件的 Steam AppID 集合。 */
export const DEFAULT_IGNORED_APPIDS: ReadonlySet<string> = new Set([
  '431960',  // Wallpaper Engine
  '993090',  // Lossless Scaling
  '1905180', // OBS Studio
  '250820',  // SteamVR
  '228980',  // Steamworks Common Redistributables
  '629520',  // Soundpad
  '388080',  // Borderless Gaming
  '223850',  // 3DMark
  '1325860', // VTube Studio
  '616720',  // Live2DViewerEX
  '431730',  // Aseprite
  '365670',  // Blender
  '400040',  // ShareX
  '367670',  // Controller Companion
  '966610',  // FPS Monitor
  '1068820', // OVR Toolkit
  '382110',  // Virtual Desktop
  '1493710', // Proton Experimental
  '1070560', // Steam Linux Runtime
  '1391110', // Steam Linux Runtime - Soldier
  '1628350', // Steam Linux Runtime - Sniper
]);

/** 内置非游戏工具软件的名称关键词（小写包含匹配）。 */
const DEFAULT_IGNORED_NAMES: readonly string[] = [
  'wallpaper engine',
  'lossless scaling',
  'obs studio',
  'steamvr',
  'steamworks common redistributables',
  'soundpad',
  'borderless gaming',
  'vtube studio',
  'live2dviewerex',
  'fps monitor',
  'ovr toolkit',
  'controller companion',
  'steam linux runtime',
  'proton ',
];

export interface IgnoreRules {
  appids: Set<string>;
  names: string[];
}

/** 解析用户额外填写的忽略名单（逗号/分号/换行分隔，纯数字按 AppID，其余按名称片段）。 */
export function parseIgnoreList(raw: string | undefined): IgnoreRules {
  const appids = new Set<string>(DEFAULT_IGNORED_APPIDS);
  const names = [...DEFAULT_IGNORED_NAMES];
  const text = (raw ?? '').trim();
  if (!text) return { appids, names };
  for (const part of text.split(/[,，;；\r\n]+/)) {
    const item = part.trim();
    if (!item) continue;
    if (/^\d+$/.test(item)) appids.add(item);
    else names.push(item.toLowerCase());
  }
  return { appids, names };
}

/** 判断一款 Steam 应用是否属于忽略名单里的工具软件。 */
export function isIgnoredApp(appid: string | undefined, name: string | undefined, extraRaw?: string): boolean {
  const rules = parseIgnoreList(extraRaw);
  const id = (appid ?? '').trim();
  if (id && rules.appids.has(id)) return true;
  const lower = (name ?? '').trim().toLowerCase();
  if (!lower) return false;
  return rules.names.some((kw) => lower.includes(kw));
}
