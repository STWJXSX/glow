/**
 * BR Item Shop fetch via SlurpDB public API — per-language with in-memory cache.
 */

import {
  FALLBACK_LANGUAGE,
  toFortniteApiLanguage,
  type FortniteApiLanguage,
  type SupportedLanguage,
} from '#helpers/locales/languages.ts';
import {
  ensureSlurpCatalog,
  fetchSlurpJson,
  getSlurpCosmeticByIdSync,
  getSlurpCosmeticImage,
  getSlurpLocalizedName,
  SLURPDB_INTERNAL_BASE,
  SLURPDB_PUBLIC_BASE,
} from '#helpers/core/slurpdbApi.ts';

export interface BrShopCosmetic {
  cosmeticId: string;
  itemName: string;
  itemType: string;
  itemImage: string | null;
  itemRarity: string;
  finalPrice: number;
  offerId: string;
}

export interface BrShopEntry extends BrShopCosmetic {
  devName?: string;
}

interface SlurpShopEntry {
  offerId: string;
  templateIds?: string[];
  title?: Record<string, string>;
  section?: { id?: string; name?: Record<string, string> };
  isBundle?: boolean;
  kind?: string;
  rarity?: { id?: string };
  price?: { final?: number; regular?: number };
  image?: string | null;
}

function absoluteImageUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  if (/^https?:\/\//i.test(url)) return url;
  return `${SLURPDB_PUBLIC_BASE}${url.startsWith('/') ? '' : '/'}${url}`;
}

function normalizeLang(lang: string): string {
  const raw = (lang || 'en').toLowerCase().trim();
  if (raw === 'pt') return 'pt-br';
  if (raw === 'es-es') return 'es';
  if (raw === 'zh-cn') return 'zh-hans';
  if (raw === 'zh-tw') return 'zh-hant';
  return raw;
}

function entryTitle(entry: SlurpShopEntry, lang: string): string {
  const l = normalizeLang(lang);
  return entry.title?.[l] ?? entry.title?.en ?? 'Unknown Item';
}

function shopUrl(language: FortniteApiLanguage): string {
  return `${SLURPDB_INTERNAL_BASE}/api/v1/shop?lang=${encodeURIComponent(normalizeLang(language))}`;
}

async function fetchShopRaw(language: FortniteApiLanguage): Promise<SlurpShopEntry[]> {
  const lang = normalizeLang(language);
  const res = await fetchSlurpJson<{ data?: { entries?: SlurpShopEntry[] } }>(
    `/api/v1/shop?lang=${encodeURIComponent(lang)}`,
    20_000,
  );
  const entries = res?.data?.entries;
  if (!Array.isArray(entries)) {
    throw new Error('SlurpDB shop API returned invalid entries');
  }
  return entries;
}

const cosmeticMapCache = new Map<FortniteApiLanguage, Map<string, BrShopCosmetic>>();
const freeItemsCache = new Map<FortniteApiLanguage, BrShopEntry[]>();

/** Clear caches (e.g. between cron runs). */
export function clearBrShopCache(): void {
  cosmeticMapCache.clear();
  freeItemsCache.clear();
}

/**
 * cosmeticId → shop row for a user language.
 * Falls back to English when the API request for the requested language fails.
 */
export async function fetchBrShopCosmeticMap(
  lang: SupportedLanguage,
): Promise<Map<string, BrShopCosmetic>> {
  const apiLang = toFortniteApiLanguage(lang);
  if (cosmeticMapCache.has(apiLang)) {
    return cosmeticMapCache.get(apiLang)!;
  }

  try {
    const [entries] = await Promise.all([
      fetchShopRaw(apiLang),
      ensureSlurpCatalog().catch(() => null),
    ]);

    const map = new Map<string, BrShopCosmetic>();
    for (const entry of entries) {
      if (!entry.templateIds?.length || !entry.offerId) continue;
      const finalPrice = entry.price?.final ?? entry.price?.regular ?? 0;
      const offerImage = absoluteImageUrl(entry.image);

      for (const templateId of entry.templateIds) {
        if (!templateId || /^DynamicBundle:/i.test(templateId)) continue;
        const shortId = templateId.includes(':')
          ? templateId.slice(templateId.indexOf(':') + 1)
          : templateId;
        if (!shortId || map.has(shortId)) continue;

        const cosmetic = getSlurpCosmeticByIdSync(templateId) ?? getSlurpCosmeticByIdSync(shortId);
        const itemName = cosmetic
          ? getSlurpLocalizedName(cosmetic, apiLang)
          : entryTitle(entry, apiLang);
        const itemType = cosmetic?.shortDescription || cosmetic?.type || entry.kind || 'Item';
        const itemImage = getSlurpCosmeticImage(cosmetic) ?? offerImage;
        const itemRarity = cosmetic?.rarity || entry.rarity?.id || 'Common';

        map.set(shortId, {
          cosmeticId: shortId,
          offerId: entry.offerId,
          finalPrice,
          itemName,
          itemType,
          itemImage,
          itemRarity,
        });
      }
    }

    cosmeticMapCache.set(apiLang, map);
    return map;
  } catch (err) {
    if (apiLang !== FALLBACK_LANGUAGE) {
      return fetchBrShopCosmeticMap(FALLBACK_LANGUAGE);
    }
    throw err;
  }
}

/** Free BR shop entries for a user language. */
export async function fetchBrFreeShopItems(lang: SupportedLanguage): Promise<BrShopEntry[]> {
  const apiLang = toFortniteApiLanguage(lang);
  if (freeItemsCache.has(apiLang)) {
    return freeItemsCache.get(apiLang)!;
  }

  let entries: SlurpShopEntry[];
  try {
    entries = await fetchShopRaw(apiLang);
  } catch (err) {
    if (apiLang !== FALLBACK_LANGUAGE) {
      return fetchBrFreeShopItems(FALLBACK_LANGUAGE);
    }
    throw err;
  }

  await ensureSlurpCatalog().catch(() => null);

  const freeItems: BrShopEntry[] = [];
  for (const entry of entries) {
    const finalPrice = entry.price?.final ?? entry.price?.regular ?? -1;
    if (finalPrice !== 0 || !entry.templateIds?.length || !entry.offerId) continue;

    const firstTid = entry.templateIds.find((t) => t && !/^DynamicBundle:/i.test(t));
    if (!firstTid) continue;
    const shortId = firstTid.includes(':') ? firstTid.slice(firstTid.indexOf(':') + 1) : firstTid;
    const cosmetic = getSlurpCosmeticByIdSync(firstTid) ?? getSlurpCosmeticByIdSync(shortId);
    const title = entryTitle(entry, apiLang);

    freeItems.push({
      cosmeticId: shortId,
      offerId: entry.offerId,
      finalPrice: 0,
      itemName: cosmetic ? getSlurpLocalizedName(cosmetic, apiLang) : title,
      itemType: cosmetic?.shortDescription || cosmetic?.type || entry.kind || 'Item',
      itemImage: getSlurpCosmeticImage(cosmetic) ?? absoluteImageUrl(entry.image),
      itemRarity: cosmetic?.rarity || entry.rarity?.id || 'Common',
      devName: title,
    });
  }

  freeItemsCache.set(apiLang, freeItems);
  return freeItems;
}

export function getBrShopApiUrl(lang: SupportedLanguage): string {
  return shopUrl(toFortniteApiLanguage(lang));
}
