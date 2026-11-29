/**
 * 愿望单 + 指定游戏史低 / 降价盯梢（`<dataDir>/steam-watchlist.json`）。
 *
 * - 手动盯梢：可对任意游戏设心理价位（元）或盯任意打折/史低
 * - 愿望单同步：登录后经 IWishlistService/GetWishlist/v1 自动纳入愿望单（支持私密愿望单）
 * - 批量询价：合并 Steam 批量 appdetails + ITAD 批量 prices/v3，避免请求风暴；同价位去重不刷屏
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  fetchSteamPricesBatch,
  formatAmount,
  formatMinor,
  itadLookup,
  itadPricesBatch,
  type HistoryLow,
  type SteamPrice,
} from './price.ts';
import { fetchWishlist, type WishlistItem } from './steam-api.ts';

export interface WatchEntry {
  appid: string;
  name: string;
  /** 可选目标价（元，如 99） */
  targetPrice?: number;
  addedAt: number;
}

interface NotifiedRecord {
  final: number;
  discountPercent: number;
  at: number;
}

interface ItadIdCache {
  id: string;
  title: string;
  at: number;
}

interface WatchlistFile {
  version: 1;
  watched: Record<string, WatchEntry>;
  notified: Record<string, NotifiedRecord>;
  itadIds: Record<string, ItadIdCache>;
  lastCheckedAt: number;
}

export interface DealAlert {
  appid: string;
  name: string;
  source: 'watch' | 'wishlist';
  currency: string;
  initialMinor: number;
  finalMinor: number;
  discountPercent: number;
  targetPrice?: number;
  historyLow?: number;
  isHistoricalLow: boolean;
  hitTarget: boolean;
}

export const MAX_WISHLIST_CHECK = 90;
export const MAX_ITAD_BATCH = 30;
export const WISHLIST_MIN_DISCOUNT = 20;
const ITAD_ID_TTL_MS = 30 * 24 * 3600_000;
const NOTIFIED_TTL_MS = 14 * 24 * 3600_000;

export class WatchlistStore {
  private data: WatchlistFile | null = null;

  constructor(private readonly file: string) {}

  static inDir(dataDir: string): WatchlistStore {
    return new WatchlistStore(dataDir ? join(dataDir, 'steam-watchlist.json') : '');
  }

  get path(): string {
    return this.file;
  }

  private load(): WatchlistFile {
    if (this.data) return this.data;
    this.data = { version: 1, watched: {}, notified: {}, itadIds: {}, lastCheckedAt: 0 };
    if (!this.file || !existsSync(this.file)) return this.data;
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<WatchlistFile>;
      if (parsed && parsed.version === 1) {
        this.data = {
          version: 1,
          watched: parsed.watched && typeof parsed.watched === 'object' ? parsed.watched : {},
          notified: parsed.notified && typeof parsed.notified === 'object' ? parsed.notified : {},
          itadIds: parsed.itadIds && typeof parsed.itadIds === 'object' ? parsed.itadIds : {},
          lastCheckedAt: Number(parsed.lastCheckedAt ?? 0),
        };
      }
    } catch {
      // 文件坏了从空表重新建
    }
    return this.data;
  }

  private flush(): void {
    if (!this.file || !this.data) return;
    const now = Date.now();
    for (const [k, v] of Object.entries(this.data.notified)) {
      if (now - v.at > NOTIFIED_TTL_MS) delete this.data.notified[k];
    }
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(this.data)}\n`, 'utf8');
      renameSync(tmp, this.file);
    } catch {
      // 写失败不影响内存态
    }
  }

  listWatched(): WatchEntry[] {
    return Object.values(this.load().watched).sort((a, b) => b.addedAt - a.addedAt);
  }

  addWatch(appid: string, name: string, targetPrice?: number): WatchEntry {
    const data = this.load();
    const entry: WatchEntry = {
      appid,
      name: name || data.watched[appid]?.name || `appid ${appid}`,
      ...(typeof targetPrice === 'number' && Number.isFinite(targetPrice) && targetPrice > 0
        ? { targetPrice: Math.round(targetPrice * 100) / 100 }
        : {}),
      addedAt: Date.now(),
    };
    data.watched[appid] = entry;
    this.flush();
    return entry;
  }

  removeWatch(appid: string): boolean {
    const data = this.load();
    if (!data.watched[appid]) return false;
    delete data.watched[appid];
    this.flush();
    return true;
  }

  isWatched(appid: string): boolean {
    return Boolean(this.load().watched[appid]);
  }

  lastCheckedAt(): number {
    return this.load().lastCheckedAt;
  }

  /**
   * 评估一组价格与史低，挑出达到提醒门槛的降价/史低游戏（纯函数，便于单测）。
   */
  static evaluateDeals(params: {
    targets: Array<{ appid: string; name: string; source: 'watch' | 'wishlist'; targetPrice?: number }>;
    prices: Map<string, SteamPrice>;
    lows: Map<string, HistoryLow>;
  }): DealAlert[] {
    const out: DealAlert[] = [];
    for (const t of params.targets) {
      const price = params.prices.get(t.appid);
      if (!price || price.final <= 0) continue;
      const finalYuan = price.final / 100;
      const low = params.lows.get(t.appid);
      const sameCurrencyLow = low && low.currency === price.currency ? low.all : undefined;
      const isHistoricalLow =
        price.discountPercent > 0 && sameCurrencyLow !== undefined && finalYuan <= sameCurrencyLow + 0.01;
      const hitTarget = typeof t.targetPrice === 'number' && finalYuan <= t.targetPrice + 0.005;
      const onNotableSale = t.source === 'watch' ? price.discountPercent > 0 : price.discountPercent >= WISHLIST_MIN_DISCOUNT;

      if (hitTarget || isHistoricalLow || onNotableSale) {
        out.push({
          appid: t.appid,
          name: t.name || `appid ${t.appid}`,
          source: t.source,
          currency: price.currency,
          initialMinor: price.initial,
          finalMinor: price.final,
          discountPercent: price.discountPercent,
          ...(t.targetPrice !== undefined ? { targetPrice: t.targetPrice } : {}),
          ...(sameCurrencyLow !== undefined ? { historyLow: sameCurrencyLow } : {}),
          isHistoricalLow,
          hitTarget,
        });
      }
    }
    return out.sort((a, b) => {
      const rank = (d: DealAlert) => (d.hitTarget ? 3 : d.isHistoricalLow ? 2 : 1);
      return rank(b) - rank(a) || b.discountPercent - a.discountPercent;
    });
  }

  /**
   * 执行一次愿望单 + 手动盯梢的降价巡检。
   * `onlyFresh = true` 时按 `(appid@country, final, discountPercent)` 去重，只返回未提醒过的新降价。
   */
  async checkDeals(opts: {
    steamId64: string;
    accessToken: string;
    country: string;
    itadKey: string;
    timeoutMs: number;
    onlyFresh: boolean;
    knownNames?: Map<string, string>;
  }): Promise<{
    alerts: DealAlert[];
    wishlistCount: number;
    wishlistTotal: number;
    watchedCount: number;
    itadTotal: number;
    itadChecked: number;
  }> {
    const data = this.load();
    const country = (opts.country || 'CN').toUpperCase();
    const cc = country.toLowerCase();

    const watchedList = this.listWatched();
    let wishlistItems: WishlistItem[] = [];
    let wishlistTotal = 0;
    if (opts.steamId64) {
      const fetched = await fetchWishlist(opts.steamId64, opts.accessToken, opts.timeoutMs);
      if (fetched) {
        wishlistTotal = fetched.length;
        wishlistItems = [...fetched]
          .sort((a, b) => (a.priority || 99999) - (b.priority || 99999) || b.dateAdded - a.dateAdded)
          .slice(0, MAX_WISHLIST_CHECK);
      }
    }

    const targets: Array<{ appid: string; name: string; source: 'watch' | 'wishlist'; targetPrice?: number }> = [];
    const seen = new Set<string>();
    for (const w of watchedList) {
      seen.add(w.appid);
      targets.push({ appid: w.appid, name: w.name, source: 'watch', targetPrice: w.targetPrice });
    }
    for (const item of wishlistItems) {
      if (seen.has(item.appid)) continue;
      seen.add(item.appid);
      const cachedTitle = data.itadIds[item.appid]?.title || opts.knownNames?.get(item.appid) || '';
      targets.push({ appid: item.appid, name: cachedTitle, source: 'wishlist' });
    }

    if (targets.length === 0) {
      data.lastCheckedAt = Date.now();
      this.flush();
      return {
        alerts: [],
        wishlistCount: wishlistItems.length,
        wishlistTotal,
        watchedCount: watchedList.length,
        itadTotal: 0,
        itadChecked: 0,
      };
    }

    const prices = await fetchSteamPricesBatch(
      targets.map((t) => t.appid),
      cc,
      opts.timeoutMs,
    );

    // 只对有折扣或设了目标价的游戏查 ITAD 史低，节省 ITAD 额度与查找时间
    const lowsByApp = new Map<string, HistoryLow>();
    let itadTotal = 0;
    let itadChecked = 0;
    if (opts.itadKey) {
      const needItad = targets.filter((t) => {
        const p = prices.get(t.appid);
        return p && (p.discountPercent > 0 || t.targetPrice !== undefined);
      });
      itadTotal = needItad.length;
      itadChecked = Math.min(needItad.length, MAX_ITAD_BATCH);
      const now = Date.now();
      const appToUuid = new Map<string, string>();
      for (const t of needItad.slice(0, MAX_ITAD_BATCH)) {
        const cached = data.itadIds[t.appid];
        if (cached && cached.id && now - cached.at < ITAD_ID_TTL_MS) {
          appToUuid.set(t.appid, cached.id);
          if (!t.name && cached.title) t.name = cached.title;
        } else {
          const looked = await itadLookup(t.appid, opts.itadKey, opts.timeoutMs);
          if (looked?.id) {
            data.itadIds[t.appid] = { id: looked.id, title: looked.title, at: now };
            appToUuid.set(t.appid, looked.id);
            if (!t.name && looked.title) t.name = looked.title;
          }
        }
      }
      if (appToUuid.size > 0) {
        const byUuid = await itadPricesBatch([...appToUuid.values()], country, opts.itadKey, opts.timeoutMs);
        for (const [appid, uuid] of appToUuid) {
          const hit = byUuid.get(uuid);
          if (hit) lowsByApp.set(appid, hit);
        }
      }
    }

    const allDeals = WatchlistStore.evaluateDeals({ targets, prices, lows: lowsByApp });
    const now = Date.now();
    const alerts: DealAlert[] = [];

    for (const deal of allDeals) {
      const key = `${deal.appid}@${country}`;
      const prev = data.notified[key];
      const alreadyNotified =
        prev && prev.final === deal.finalMinor && prev.discountPercent === deal.discountPercent;
      if (opts.onlyFresh && alreadyNotified) continue;
      alerts.push(deal);
      if (opts.onlyFresh) {
        data.notified[key] = { final: deal.finalMinor, discountPercent: deal.discountPercent, at: now };
      }
    }

    data.lastCheckedAt = now;
    this.flush();
    return {
      alerts,
      wishlistCount: wishlistItems.length,
      wishlistTotal,
      watchedCount: watchedList.length,
      itadTotal,
      itadChecked,
    };
  }

  stat(): string {
    const data = this.load();
    const count = Object.keys(data.watched).length;
    return `手动盯梢 ${count} 款游戏`;
  }

  clear(): string {
    this.data = { version: 1, watched: {}, notified: {}, itadIds: {}, lastCheckedAt: 0 };
    if (this.file && existsSync(this.file)) {
      try {
        rmSync(this.file, { force: true });
      } catch {
        this.flush();
      }
    }
    return '已清空盯梢列表与降价记录';
  }
}

/** 格式化单条降价提醒为紧凑一行文本。 */
export function formatDealLine(deal: DealAlert): string {
  const tags: string[] = [];
  if (deal.hitTarget) tags.push('到目标价');
  if (deal.isHistoricalLow) tags.push('平/新史低');
  else if (deal.discountPercent > 0) tags.push(`-${deal.discountPercent}%`);
  const priceText = formatMinor(deal.finalMinor, deal.currency);
  const lowText = deal.historyLow !== undefined ? `，史低 ${formatAmount(deal.historyLow, deal.currency)}` : '';
  const tagText = tags.length > 0 ? `[${tags.join('·')}] ` : '';
  return `· ${tagText}${deal.name}：${priceText}${lowText}`;
}
