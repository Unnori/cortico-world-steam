import { join } from 'node:path';
import { createI18n, validateLocaleParity, type OptionalLocaleMap } from './i18n-kit.ts';
import zhJson from './zh.json' with { type: 'json' };
import enJson from './en.json' with { type: 'json' };

export type SteamLocaleDict = typeof zhJson;

export const ZH_LOCALE: SteamLocaleDict = zhJson;
export const EN_LOCALE: SteamLocaleDict = enJson;

/** 预留给社区 PR 的其余 9 语种内置翻译挂点（缺失键由 Cortico pick() 自动回退）。 */
export const EXTRA_LOCALES: OptionalLocaleMap<SteamLocaleDict> = {};

/** 为指定 dataDir 创建支持 `<dataDir>/steam/locales/<lang>.json` 持久覆写的 i18n 实例。 */
export function createSteamI18n(dataDir?: string) {
  return createI18n<SteamLocaleDict>({
    extensionId: 'cortico-world-steam',
    zh: ZH_LOCALE,
    en: EN_LOCALE,
    extra: EXTRA_LOCALES,
    overrideDir: dataDir ? () => join(dataDir, 'steam', 'locales') : undefined,
  });
}

export const steamI18n = createSteamI18n();
export { validateLocaleParity };
