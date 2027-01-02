import type { ShopCatalog } from '../shop/shopCatalog.ts';
import type { Offer } from './planner.ts';

export interface ShopRow {
  offerId: string;
  templateIds: string[];
  title: Record<string, string>;
  isBundle?: boolean;
  image?: string | null;
  price?: { final?: number };
  inDate?: string;
  outDate?: string;
}

export interface ShopSnapshot {
  hash?: string;
  date: string;
  stale?: boolean;
  entries: ShopRow[];
}

interface BundleInfo {
  currencyType?: string;
  floorPrice?: number;
  discountedBasePrice?: number;
  displayType?: string;
  bundleItems?: {
    regularPrice?: number;
    discountedPrice?: number;
    alreadyOwnedPriceReduction?: number;
    item?: { templateId?: string };
  }[];
}

export interface EpicCatalog {
  storefronts: {
    name: string;
    catalogEntries?: {
      offerId: string;
      offerType?: string;
      dynamicBundleInfo?: BundleInfo;
      prices?: { currencyType: string; finalPrice?: number }[];
    }[];
  }[];
}

const validPrice = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const fold = (s: string) => s.trim().normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
export const shortId = (s: string) => s.slice(s.indexOf(':') + 1).toLowerCase();

export function shopRows(shop: ShopSnapshot, numbers: ShopCatalog | null, lang: string, now: number): Offer[] {
  const day = new Date(now).toISOString().slice(0, 10);
  if (!shop?.entries?.length || shop.stale || shop.date !== day) throw new Error('Shop not current');
  // /shop numbers come from a different catalog. Only join by offer id in the same UTC rotation.
  const index = new Map((numbers?.date?.slice(0, 10) === day ? numbers.items : []).map(i => [i.offerId, i]));
  const rows = new Map<string, Offer>();
  for (const entry of shop.entries) {
    const id = entry.offerId;
    if (!id || rows.has(id) || !Array.isArray(entry.templateIds)) continue;
    const ends = entry.outDate ? Date.parse(entry.outDate) : null;
    if (ends !== null && !(ends > now)) continue;
    if (entry.inDate && !(Date.parse(entry.inDate) <= now)) continue;
    const grants = [...new Set(entry.templateIds.filter(t => t && !/^(DynamicBundle|CosmeticVariantToken):/i.test(t))
      .map(t => t.toLowerCase()))];
    if (!grants.length) continue;
    const item = index.get(id);
    rows.set(id, {
      id, grants, ends, number: item?.number,
      name: item?.name || entry.title?.[lang.toLowerCase()] || entry.title?.en || shortId(grants[0]),
      bundle: !!entry.isBundle || entry.templateIds.some(t => /^DynamicBundle:/i.test(t)),
      // Keep rows with unknown prices identifiable, but never quote them as zero.
      price: validPrice(entry.price?.final) ? entry.price.final : -1,
    });
  }
  return [...rows.values()];
}

// Check the public price against the component costs. Epic can credit a different amount for owned pieces.
function pricing(row: Offer, info: BundleInfo): Offer['discount'] {
  if (info.currencyType !== 'MtxCurrency' || !validPrice(info.floorPrice) || !info.bundleItems?.length) return;
  const base = info.discountedBasePrice ?? 0;
  if (!Number.isSafeInteger(base) || base > 0) return;
  const amountOff = info.displayType === 'AmountOff' && base < 0;
  if (base < 0 && !amountOff) return;
  const credits = new Map<string, number>();
  let gross = base;
  for (const part of info.bundleItems) {
    const id = part.item?.templateId?.toLowerCase();
    const cost = amountOff ? part.regularPrice : part.discountedPrice;
    const credit = part.alreadyOwnedPriceReduction ?? cost;
    if (!validPrice(cost) || !validPrice(credit)) return;
    if (!id || !row.grants.includes(id)) {
      if (cost === 0 && credit === 0) continue;
      return;
    }
    if (credits.has(id)) return;
    gross += cost;
    credits.set(id, credit);
  }
  if (credits.size !== row.grants.length || Math.max(info.floorPrice, gross) !== row.price) return;
  return { floor: info.floorPrice, credits };
}

// Never assign the entire cost of a multi-item offer to one of its contents.
// Only items already in the locker can contribute to an estimated discount.
function ownedItemPrices(offers: Offer[], owned: Set<string>) {
  const prices = new Map<string, number>();
  for (const offer of offers) {
    if (offer.bundle || offer.grants.length !== 1) continue;
    const id = offer.grants[0];
    if (owned.has(id)) prices.set(id, Math.min(offer.price, prices.get(id) ?? Infinity));
  }
  return prices;
}

const ESTIMATED_BUNDLE_FLOOR = 100;

export function priceOffers(rows: Offer[], catalog: EpicCatalog | null, owned: Set<string>): Offer[] {
  const live = new Map(catalog?.storefronts?.flatMap(store =>
    (store.catalogEntries ?? []).map(entry => [entry.offerId, entry] as const)));
  const result: Offer[] = [];
  for (const row of rows) {
    const raw = live.get(row.id);
    // Never recover removed offers or replace a fixed Epic price with an estimate.
    if (catalog && !raw) continue;
    if (raw && !raw.dynamicBundleInfo) {
      const price = raw.prices?.find(p => p.currencyType === 'MtxCurrency')?.finalPrice;
      if (validPrice(price)) {
        result.push({ ...row, price });
        continue;
      }
      if (!row.bundle || raw.offerType !== 'DynamicBundle' || raw.prices?.length) continue;
    }
    if (!validPrice(row.price)) continue;
    if (raw?.dynamicBundleInfo?.currencyType && raw.dynamicBundleInfo.currencyType !== 'MtxCurrency') continue;
    const discount = raw?.dynamicBundleInfo && pricing(row, raw.dynamicBundleInfo);
    const partial = row.grants.some(id => owned.has(id));
    result.push({ ...row, discount, publicOnly: !discount && (partial || !!raw) });
  }

  // Resolve singles after filtering by the live catalog, regardless of shop order.
  const singles = ownedItemPrices(result, owned);
  for (const offer of result) {
    if (!offer.bundle || offer.discount || !offer.publicOnly) continue;
    const epicFloor = live.get(offer.id)?.dynamicBundleInfo?.floorPrice;
    const floor = Math.max(ESTIMATED_BUNDLE_FLOOR, validPrice(epicFloor) ? epicFloor : 0);
    if (offer.price <= floor) continue;
    const credits = new Map<string, number>();
    for (const id of offer.grants) {
      const value = singles.get(id);
      if (value) credits.set(id, value);
    }
    if (credits.size) offer.discount = { floor, credits, estimated: true };
  }
  return result;
}

export interface Target { id: string; name: string }
export interface Selection { targets: Target[]; unresolved: string[] }

export function selectTargets(
  rows: Offer[], saved: Target[], input: string, lookup: (id: string) => string | undefined,
): Selection {
  const ids = new Set(rows.flatMap(r => r.grants));
  const names = new Map<string, string>();
  const aliases = new Map<string, string | null>();
  for (const id of ids) {
    const short = shortId(id);
    aliases.set(short, aliases.has(short) ? null : id);
    const name = lookup(id);
    if (name) names.set(id, name);
  }
  const picked = new Map<string, Target>();
  const unresolved: string[] = [];
  function add(raw: string, label?: string) {
    const key = raw.toLowerCase();
    const id = key.includes(':') ? key : aliases.get(key);
    if (id === null) {
      unresolved.push(label || raw);
      return;
    }
    const canonical = id ?? key;
    const name = names.get(canonical) || label || picked.get(canonical)?.name || lookup(key) || shortId(key);
    picked.set(canonical, { id: canonical, name });
  }
  for (const item of saved) add(item.id, item.name);
  for (const part of input.split(/[,;\n]/).map(s => s.trim()).filter(Boolean)) {
    const key = part.toLowerCase();
    if (ids.has(key) || aliases.has(key)) {
      add(key);
      continue;
    }
    const number = /^#?\d+$/.test(key) ? Number(key.replace('#', '')) : null;
    const matches = number !== null ? rows.filter(row => row.number === number)
      : rows.filter(row => fold(row.name) === fold(part));
    if (matches.length === 1) {
      const row = matches[0];
      for (const id of row.grants) add(id, row.grants.length === 1 ? row.name : undefined);
      continue;
    }
    const cosmetics = [...names].filter(([, name]) => fold(name) === fold(part));
    if (!matches.length && cosmetics.length === 1) add(cosmetics[0][0]);
    else unresolved.push(part);
  }
  return { targets: [...picked.values()], unresolved };
}
