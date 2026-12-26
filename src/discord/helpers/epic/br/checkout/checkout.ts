import axios from 'axios';
import { Endpoints } from '#helpers/core/endpoints.ts';
import { ensureSlurpCatalog, fetchSlurpJson, getSlurpLocalizedName } from '#helpers/core/slurpdbApi.ts';
import { composeMCP } from '#helpers/epic/utils/mcp.ts';
import type { SupportedLanguage } from '#helpers/locales/index.ts';
import { getWatchedCosmeticIds } from '#helpers/commands/br/autobuy/brData.ts';
import Reminder from '#models/Reminder.ts';
import { loadSeasonPassCatalog } from '../seasonPasses/seasonPassCatalog.ts';
import { fetchShopCatalog } from '../shop/remoteShopCatalog.ts';
import { priceOffers, selectTargets, shopRows, type EpicCatalog, type Selection, type ShopSnapshot, type Target } from './catalog.ts';
import { forecast, founder, wallet, type Forecast, type Missions, type Profile } from './funds.ts';
import { planBasket, type Basket } from './planner.ts';

type Account = { accountId: string; accessToken: string };
export interface CheckoutRequest {
  userId: string;
  language: SupportedLanguage;
  source: 'both' | 'reminder' | 'autobuy' | 'manual';
  input: string;
  reserve: number;
  extra: number;
}

export interface CheckoutResult {
  manual: Selection;
  selection: Selection;
  basket: Basket;
  funds?: ReturnType<typeof wallet>;
  gap: number;
  rewards?: Forecast;
  checkedAt: number;
  shopHash?: string;
  extras?: string[];
  nextRotation: number;
  fallback: boolean;
}

// Only public data is shared across users. Expire even an in-flight cache at UTC reset.
function publicFeed<T>(path: string) {
  const cache = new Map<string, { expires: number; pending: Promise<T> }>();
  return (language: SupportedLanguage) => {
    const now = Date.now();
    const hit = cache.get(language);
    if (hit && hit.expires > now) return hit.pending;
    const pending = fetchSlurpJson<{ data: T }>(`${path}lang=${encodeURIComponent(language.toLowerCase())}`, 6000)
      .then(({ data }) => data)
      .catch(error => {
        if (cache.get(language)?.pending === pending) cache.delete(language);
        throw error;
      });
    const midnight = now - now % 86_400_000 + 86_400_000;
    cache.set(language, { expires: Math.min(now + 60_000, midnight), pending });
    return pending;
  };
}

export const currentShop = publicFeed<ShopSnapshot>('/api/v1/shop?');
const alerts = publicFeed<Missions>('/api/v1/stw/missions?reward=currency_mtxswap&');

async function watchlist(request: CheckoutRequest, accountId: string): Promise<Target[]> {
  const { source, userId } = request;
  if (source === 'manual') return [];
  const [reminder, ids] = await Promise.all([
    source === 'autobuy' ? null : Reminder.findOne({ discordId: userId }),
    source === 'reminder' ? [] : getWatchedCosmeticIds(userId, accountId),
  ]);
  const items = reminder?.accounts.get(accountId)?.watchedItems ?? [];
  return [
    ...ids.map(id => ({ id, name: '' })),
    ...items.map(item => ({ id: item.cosmeticId, name: item.cosmeticName })),
  ];
}

async function query(account: Account, profile: 'athena' | 'common_core' | 'campaign'): Promise<Profile> {
  const response = await composeMCP({
    accountId: account.accountId, accessToken: account.accessToken, profile,
    operation: 'QueryProfile', timeout: 12_000, logError: false,
  });
  const result = response.profileChanges?.find(change => change.profile)?.profile;
  if (!result?.items || !result.stats?.attributes || (result.accountId && result.accountId !== account.accountId)) {
    throw new Error('Incomplete profile');
  }
  return result;
}

export async function checkWallet(account: Account) {
  return wallet(await query(account, 'common_core'));
}

export async function changedShop(language: SupportedLanguage, result: CheckoutResult): Promise<boolean> {
  if (Date.now() >= result.nextRotation) return true;
  const shop = await currentShop(language);
  return !!shop.stale || shop.hash !== result.shopHash;
}

async function epicPrices(account: Account): Promise<EpicCatalog | null> {
  const { data } = await axios.get<EpicCatalog>(Endpoints.BR_STORE, {
    headers: { Authorization: `Bearer ${account.accessToken}` }, timeout: 8_000,
  });
  return data?.storefronts?.some(s => s.name.startsWith('BR') && s.catalogEntries?.length) ? data : null;
}

export async function shopAccount(account: Account) {
  const [athena, prices] = await Promise.all([
    query(account, 'athena'), epicPrices(account).catch(() => null),
  ]);
  const owned = new Set<string>();
  for (const item of Object.values(athena.items)) {
    if (item.templateId && (item.quantity ?? 1) > 0) owned.add(item.templateId.toLowerCase());
  }
  return { athena, prices, owned };
}

async function potentialIncome(
  account: Account, athena: Profile, language: SupportedLanguage, deadline: number | null,
) {
  const [stw, passes] = await Promise.all([
    query(account, 'campaign').then(async campaign => ({
      campaign, missions: founder(campaign) ? await alerts(language).catch(() => null) : null,
    })).catch(() => null),
    loadSeasonPassCatalog().catch(() => null),
  ]);
  return forecast(athena, stw?.campaign ?? null, stw?.missions ?? null, passes, language, Date.now(), deadline);
}

export async function checkout(
  request: CheckoutRequest, account: Account, previous?: Selection, updatedWallet?: ReturnType<typeof wallet>,
): Promise<CheckoutResult> {
  const lang = request.language;
  const [shop, numbers, cosmetics, saved] = await Promise.all([
    currentShop(lang), fetchShopCatalog(lang), ensureSlurpCatalog().catch(() => null),
    watchlist(request, account.accountId),
  ]);
  const now = Date.now();
  const rows = shopRows(shop, numbers, lang, now);
  const lookup = (id: string) => {
    const item = cosmetics?.byId.get(id) ?? cosmetics?.byShortId.get(id);
    return item && getSlurpLocalizedName(item, lang);
  };
  // Pin manually requested grants across refreshes. #12 tomorrow can be a different cosmetic.
  const manual = previous ?? selectTargets(rows, [], request.input, lookup);
  const selection = selectTargets(rows, [...saved, ...manual.targets], '', lookup);
  selection.unresolved.push(...manual.unresolved);
  const targets = selection.targets.map(t => t.id);
  const wanted = new Set(targets);
  const candidates = rows.filter(row => row.grants.some(id => wanted.has(id)));
  const midnight = now - now % 86_400_000 + 86_400_000;
  const base = { manual, selection, checkedAt: now, nextRotation: midnight, shopHash: shop.hash };
  if (!candidates.length) {
    return { ...base, basket: planBasket(targets, [], new Set()), gap: 0, fallback: false };
  }

  const [{ athena, prices, owned }, funds] = await Promise.all([
    shopAccount(account), updatedWallet ?? checkWallet(account),
  ]);
  // An owned part can reduce a requested bundle even when it isn't on the wishlist.
  // Include its standalone listing in both pricing and rotation checks.
  const parts = new Set(candidates.filter(row => row.bundle).flatMap(row => row.grants));
  const pricingRows = candidates.concat(rows.filter(row => {
    const [id] = row.grants;
    return !row.bundle && row.grants.length === 1 && parts.has(id) && owned.has(id) && !wanted.has(id);
  }));
  const offers = priceOffers(pricingRows, prices, owned);
  const basket = planBasket(targets, offers, owned, request.extra);
  const gap = basket.total > 0 ? Math.max(0, basket.total + request.reserve - funds.balance) : 0;
  const extras = basket.upgrade?.gains.map(id => lookup(id) || id.slice(id.indexOf(':') + 1));
  const rewards = gap > 0 ? await potentialIncome(account, athena, lang, basket.deadline) : undefined;
  const nextRotation = Math.min(midnight, ...pricingRows.map(row => row.ends ?? midnight));
  if (Date.now() >= nextRotation) throw new Error('Shop rotated during checkout');
  return { ...base, basket, funds, rewards, gap, nextRotation, extras, fallback: prices === null };
}
