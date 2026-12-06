import type { Language } from 'cortico/core/language.ts';
import { createSteamI18n, steamI18n } from './locales/index.ts';

export type SteamI18n = ReturnType<typeof createSteamI18n>;

export function text(language: Language, i18n: SteamI18n = steamI18n) {
  const d = i18n.resolve(language);
  return {
    moduleLabel: d['module.label'],
    promptDocTitle: d['prompt.title'],
    promptDocDescription: d['prompt.desc'],
    cmAuth: d['status.cmAuth'],
    cmConnected: d['status.cmConnected'],
    cmConnecting: d['status.cmConnecting'],
    cmDisabled: d['status.cmDisabled'],
    cmOffline: d['status.cmOffline'],
    cmOfflineBadge: d['status.cmOfflineBadge'],
    proxy: d['status.proxy'],
    proxyAuto: d['status.proxyAuto'],
    proxyDirect: d['status.proxyDirect'],
    apiKey: d['status.apiKey'],
    apiKeySet: d['status.apiKeySet'],
    apiKeyUnset: d['status.apiKeyUnset'],
    apiKeyUnsetBadge: d['status.apiKeyUnsetBadge'],
    itadKey: d['status.itadKey'],
    itadKeySet: d['status.itadKeySet'],
    itadKeyUnset: d['status.itadKeyUnset'],
    itadKeyUnsetBadge: d['status.itadKeyUnsetBadge'],
    toolset: d['status.toolset'],
    toolsetBadge: (mode: string, active: number, total: number) =>
      i18n.format(d['status.toolsetBadge'], { mode, active, total }),
    panelProxyKeysTitle: d['panel.tab.apikey.title'],
    panelProxyKeysDesc: d['panel.tab.apikey.desc'],
    panelAccountTitle: d['panel.tab.account.title'],
    panelAccountDesc: d['panel.tab.account.desc'],
    panelSocialTitle: d['panel.tab.social.title'],
    panelSocialDesc: d['panel.tab.social.desc'],
    nowVarDescription: d['prompt.var.now'],
    accountVarDescription: d['prompt.var.account'],
    capabilitiesVarDescription: d['prompt.var.capabilities'],
    chatModeVarDescription: d['prompt.var.chatMode'],
    storagePrices: d['storage.prices.label'],
    storagePricesHasData: d['storage.prices.hasData'],
    storagePricesEmpty: d['storage.prices.empty'],
    storagePricesCleared: d['storage.prices.cleared'],
    storagePricesAlreadyEmpty: d['storage.prices.alreadyEmpty'],
    storageSessions: d['storage.sessions.label'],
    storageWatchlist: d['storage.watchlist.label'],
    storageCmCache: d['storage.cm.label'],
    storageCmCount: (count: number) => i18n.format(d['storage.cm.count'], { count }),
    storageCmExists: d['storage.cm.exists'],
    storageCmEmpty: d['storage.cm.empty'],
    storageCmCleared: d['storage.cm.cleared'],
    storageCmAlreadyEmpty: d['storage.cm.alreadyEmpty'],
  };
}
