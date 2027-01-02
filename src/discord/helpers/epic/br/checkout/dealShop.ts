import { createHash } from 'node:crypto';
import { ensureSlurpCatalog, getSlurpCosmeticImage, getSlurpLocalizedName, SLURPDB_PUBLIC_BASE } from '#helpers/core/slurpdbApi.ts';
import { translate, type SupportedLanguage } from '#helpers/locales/index.ts';
import { fetchShopCatalog } from '../shop/remoteShopCatalog.ts';
import { shopRows, shortId } from './catalog.ts';
import { currentShop, shopAccount } from './checkout.ts';
import { findDeals, filterDeals, type DealFilters } from './deals.ts';

export interface Piece { name: string; type: string; image?: string; rarity?: string }
export type DealShop = Awaited<ReturnType<typeof loadDealShop>>;

// Discord custom IDs are limited to 100 characters. Only the public offer travels with the card.
export const shareKey = (id: string) => createHash('sha256').update(id).digest('base64url');

function itemType(id: string, type?: string) {
  const prefix = id.split(':')[0];
  if (prefix.startsWith('vehiclecosmetics_')) return 'car';
  if (prefix === 'cosmeticshoes') return 'shoes';
  if (prefix === 'cosmeticmimosa') return 'sidekick';
  if (prefix === 'sparkssong') return 'jamtrack';
  const key = type?.toLowerCase() || prefix.replace(/^athena/, '');
  const alias: Record<string, string> = { character: 'outfit', dance: 'emote', backbling: 'backpack', itemwrap: 'wrap' };
  return alias[key] ?? key;
}

export async function loadDealShop(language: SupportedLanguage) {
  const [snapshot, numbers, catalog] = await Promise.all([
    currentShop(language), fetchShopCatalog(language), ensureSlurpCatalog().catch(() => null),
  ]);
  const now = Date.now();
  const rows = shopRows(snapshot, numbers, language, now);
  const images = new Map<string, string>();
  for (const entry of snapshot.entries) {
    if (entry.image) {
      try {
        const url = new URL(entry.image, SLURPDB_PUBLIC_BASE);
        if (url.protocol === 'https:') images.set(entry.offerId, url.href);
      } catch { /* optional artwork */ }
    }
  }
  const singles = new Map(rows.filter(r => r.grants.length === 1).map(r => [r.grants[0], r]));
  const pieces = new Map<string, Piece>();
  for (const id of new Set(rows.flatMap(r => r.grants))) {
    const item = catalog?.byId.get(id) ?? catalog?.byShortId.get(shortId(id));
    const single = singles.get(id);
    const type = itemType(id, item?.type);
    const label = item && getSlurpLocalizedName(item, language);
    const name = label && label !== item?.shortId && label !== item?.id ? label : single?.name;
    pieces.set(id, {
      type, name: name || translate('discounts.cosmetic', language),
      rarity: item?.rarity?.toLowerCase(), image: getSlurpCosmeticImage(item) ?? (single && images.get(single.id)),
    });
  }
  const midnight = now - now % 86_400_000 + 86_400_000;
  return { language, rows, images, pieces, expires: Math.min(midnight, ...rows.map(o => o.ends ?? midnight)) };
}

export async function scanDeals(
  shop: DealShop, account: Parameters<typeof shopAccount>[0], filters: DealFilters = {}, sharedId?: string,
) {
  const { prices, owned } = await shopAccount(account);
  if (Date.now() >= shop.expires) throw new Error('Shop rotated');
  const offers = findDeals(shop.rows, prices, owned, sharedId);
  const deals = filterDeals(offers, filters, id => shop.pieces.get(id)!.type);
  const complete = sharedId && shop.rows.find(r => r.id === sharedId)?.grants.every(id => owned.has(id));
  return { deals, fallback: !prices, complete: !!complete };
}
