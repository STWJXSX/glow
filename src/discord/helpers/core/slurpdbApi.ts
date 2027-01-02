/**
 * SlurpDB Public API client (local Docker `http://web:3000` with `https://glowhaven.site` public assets).
 * Replaces direct `fortnite-api.com` calls across the bot with in-memory ETag-cached catalog lookups.
 */

import axios from 'axios';
import { log } from './logger.ts';

export const SLURPDB_PUBLIC_BASE = (process.env.GLOWHAVEN_PUBLIC_URL || 'https://glowhaven.site').replace(/\/+$/, '');
export const SLURPDB_INTERNAL_BASE = (process.env.WEB_INTERNAL_URL || 'http://web:3000').replace(/\/+$/, '');

const CATALOG_REFRESH_MS = 15 * 60_000;
const DEFAULT_AVATAR_ID = 'CID_890_Athena_Commando_F_ChOneHeadhunter';
const FALLBACK_DEFAULT_AVATAR_URL =
  `${SLURPDB_PUBLIC_BASE}/br/shop/data/exportadores/AthenaCharacter/icons/${DEFAULT_AVATAR_ID}.webp`;
const FALLBACK_SKULL_AVATAR_URL =
  `${SLURPDB_PUBLIC_BASE}/br/shop/data/exportadores/AthenaCharacter/icons/CID_030_Athena_Commando_M_Halloween.webp`;

export interface SlurpCosmeticStyle {
  channel: string;
  names?: Record<string, string>;
  options: Array<{
    tag: string;
    names?: Record<string, string>;
    assets?: { image?: string; icon?: string };
  }>;
}

export interface SlurpCosmetic {
  id: string;
  shortId: string;
  slug?: string;
  type: string;
  exportType?: string;
  names?: Record<string, string>;
  descriptions?: Record<string, string>;
  shortDescription?: string;
  rarity?: string;
  series?: string;
  setId?: string;
  season?: string;
  seasonNumber?: number;
  gender?: string;
  source?: string;
  tags?: string[];
  releaseStatus?: string;
  styles?: SlurpCosmeticStyle[];
  assets?: {
    icon?: string;
    featured?: string;
    smallIcon?: string;
    largeIcon?: string;
    image?: string;
  };
}

interface CatalogCache {
  etag: string | null;
  fetchedAt: number;
  items: SlurpCosmetic[];
  byId: Map<string, SlurpCosmetic>;
  byShortId: Map<string, SlurpCosmetic>;
  byType: Map<string, SlurpCosmetic[]>;
}

let cache: CatalogCache | null = null;
let inFlight: Promise<CatalogCache> | null = null;

function normalizeLang(lang?: string | null): string {
  const raw = (lang || 'en').toLowerCase().trim();
  if (raw === 'pt') return 'pt-br';
  if (raw === 'es-es') return 'es';
  if (raw === 'zh-cn') return 'zh-hans';
  if (raw === 'zh-tw') return 'zh-hant';
  return raw;
}

function normalizeId(raw: string): string {
  return raw.trim().toLowerCase();
}

function extractShortId(raw: string): string {
  const idx = raw.indexOf(':');
  return (idx >= 0 ? raw.slice(idx + 1) : raw).trim().toLowerCase();
}

function absoluteAssetUrl(url: string | null | undefined): string | null {
  if (!url || typeof url !== 'string') return null;
  if (/^https?:\/\//i.test(url)) return url;
  return `${SLURPDB_PUBLIC_BASE}${url.startsWith('/') ? '' : '/'}${url}`;
}

export function getSlurpCosmeticImage(item: SlurpCosmetic | null | undefined): string | null {
  if (!item?.assets) return null;
  return absoluteAssetUrl(
    item.assets.icon
    ?? item.assets.smallIcon
    ?? item.assets.largeIcon
    ?? item.assets.featured
    ?? item.assets.image,
  );
}

export function getSlurpLocalizedName(item: SlurpCosmetic, lang?: string | null): string {
  const l = normalizeLang(lang);
  return item.names?.[l]
    ?? item.names?.en
    ?? item.shortId
    ?? item.id;
}

export function getSlurpLocalizedDescription(item: SlurpCosmetic, lang?: string | null): string {
  const l = normalizeLang(lang);
  return item.descriptions?.[l]
    ?? item.descriptions?.en
    ?? '';
}

function buildIndexes(items: SlurpCosmetic[], etag: string | null): CatalogCache {
  const byId = new Map<string, SlurpCosmetic>();
  const byShortId = new Map<string, SlurpCosmetic>();
  const byType = new Map<string, SlurpCosmetic[]>();

  for (const item of items) {
    if (!item?.id) continue;
    const idKey = normalizeId(item.id);
    byId.set(idKey, item);

    if (item.shortId) {
      const shortKey = normalizeId(item.shortId);
      if (!byShortId.has(shortKey)) byShortId.set(shortKey, item);
    }

    const typeKey = (item.type || 'other').toLowerCase();
    let bucket = byType.get(typeKey);
    if (!bucket) {
      bucket = [];
      byType.set(typeKey, bucket);
    }
    bucket.push(item);
  }

  return { etag, fetchedAt: Date.now(), items, byId, byShortId, byType };
}

async function fetchCatalogFromBase(baseUrl: string, etag: string | null): Promise<{ status: number; etag: string | null; items?: SlurpCosmetic[] }> {
  const res = await axios.get(`${baseUrl}/api/v1/cosmetics`, {
    timeout: 20_000,
    headers: etag ? { 'If-None-Match': etag } : undefined,
    validateStatus: (status) => status === 200 || status === 304,
    maxContentLength: Infinity,
    maxBodyLength: Infinity,
  });

  if (res.status === 304) {
    return { status: 304, etag };
  }

  const data = Array.isArray(res.data?.data) ? (res.data.data as SlurpCosmetic[]) : [];
  const nextEtag = typeof res.headers?.etag === 'string' ? res.headers.etag : null;
  return { status: 200, etag: nextEtag, items: data };
}

export async function ensureSlurpCatalog(forceRefresh = false): Promise<CatalogCache> {
  if (cache && !forceRefresh && Date.now() - cache.fetchedAt < CATALOG_REFRESH_MS) {
    return cache;
  }

  if (inFlight) return inFlight;

  inFlight = (async () => {
    const bases = SLURPDB_INTERNAL_BASE === SLURPDB_PUBLIC_BASE
      ? [SLURPDB_INTERNAL_BASE]
      : [SLURPDB_INTERNAL_BASE, SLURPDB_PUBLIC_BASE];

    let lastError: unknown;
    for (const base of bases) {
      try {
        const result = await fetchCatalogFromBase(base, cache?.etag ?? null);
        if (result.status === 304 && cache) {
          cache.fetchedAt = Date.now();
          return cache;
        }
        if (result.items && result.items.length > 0) {
          cache = buildIndexes(result.items, result.etag);
          log.epic.info({ count: cache.items.length, base }, '[slurpdbApi] Cosmetics catalog loaded');
          return cache;
        }
      } catch (error) {
        lastError = error;
      }
    }

    if (cache) {
      log.epic.warn({ error: (lastError as Error)?.message }, '[slurpdbApi] Catalog refresh failed, using stale cache');
      cache.fetchedAt = Date.now();
      return cache;
    }

    throw lastError ?? new Error('Failed to load SlurpDB cosmetics catalog');
  })();

  try {
    return await inFlight;
  } finally {
    inFlight = null;
  }
}

export function getSlurpCatalogCached(): CatalogCache | null {
  return cache;
}

/** Starts a background (re)load when the in-memory catalog is missing or stale. */
function refreshCatalogInBackground(): void {
  if (inFlight) return;
  if (cache && Date.now() - cache.fetchedAt < CATALOG_REFRESH_MS) return;
  void ensureSlurpCatalog().catch(() => undefined);
}

export function getSlurpCosmeticByIdSync(rawId: string | null | undefined): SlurpCosmetic | null {
  refreshCatalogInBackground();
  if (!rawId || !cache) return null;
  const full = normalizeId(rawId);
  const exact = cache.byId.get(full);
  if (exact) return exact;
  const short = extractShortId(rawId);
  return cache.byShortId.get(short) ?? null;
}

export async function getSlurpCosmeticById(rawId: string | null | undefined): Promise<SlurpCosmetic | null> {
  if (!rawId) return null;
  await ensureSlurpCatalog();
  return getSlurpCosmeticByIdSync(rawId);
}

/**
 * Icon URL for a cosmetic id/templateId, from the in-memory catalog only.
 * Returns null when it is not in the catalog (or the catalog is still loading): Epic ids come
 * lowercased and asset paths are case-sensitive, so guessing a URL gives broken images.
 */
export function getSlurpCosmeticIconUrlSync(
  rawId: string | null | undefined,
  _fallbackExportType = 'AthenaCharacter',
): string | null {
  if (!rawId) return null;
  return getSlurpCosmeticImage(getSlurpCosmeticByIdSync(rawId));
}

export async function getSlurpCosmeticsByType(type: string | string[]): Promise<SlurpCosmetic[]> {
  const c = await ensureSlurpCatalog();
  const types = Array.isArray(type) ? type : [type];
  const out: SlurpCosmetic[] = [];
  for (const t of types) {
    const bucket = c.byType.get(t.toLowerCase());
    if (bucket) out.push(...bucket);
  }
  return out;
}

function fold(text: string): string {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

export async function searchSlurpCosmetics(options: {
  query?: string;
  type?: string | string[];
  lang?: string | null;
  limit?: number;
}): Promise<SlurpCosmetic[]> {
  const c = await ensureSlurpCatalog();
  const limit = Math.max(1, Math.min(options.limit ?? 25, 100));
  const l = normalizeLang(options.lang);
  const q = fold(options.query?.trim() || '');

  const pool = options.type
    ? (Array.isArray(options.type) ? options.type : [options.type])
        .flatMap((t) => c.byType.get(t.toLowerCase()) ?? [])
    : c.items;

  if (!q) {
    return pool.slice(0, limit);
  }

  const exact: SlurpCosmetic[] = [];
  const startsWith: SlurpCosmetic[] = [];
  const includes: SlurpCosmetic[] = [];

  for (const item of pool) {
    const name = fold(item.names?.[l] ?? item.names?.en ?? '');
    const enName = fold(item.names?.en ?? '');
    const shortId = fold(item.shortId ?? '');
    const id = fold(item.id ?? '');

    if (shortId === q || id === q || name === q || enName === q) {
      exact.push(item);
    } else if (name.startsWith(q) || enName.startsWith(q) || shortId.startsWith(q)) {
      startsWith.push(item);
    } else if (name.includes(q) || enName.includes(q) || shortId.includes(q) || id.includes(q)) {
      includes.push(item);
    }

    if (exact.length + startsWith.length >= limit * 2) break;
  }

  return [...exact, ...startsWith, ...includes].slice(0, limit);
}

export function getSlurpDefaultAvatarUrl(): string {
  return getSlurpCosmeticIconUrlSync(DEFAULT_AVATAR_ID, 'AthenaCharacter') ?? FALLBACK_DEFAULT_AVATAR_URL;
}

export function getSlurpSkullAvatarUrl(): string {
  return getSlurpCosmeticIconUrlSync('CID_030_Athena_Commando_M_Halloween', 'AthenaCharacter') ?? FALLBACK_SKULL_AVATAR_URL;
}

/** GET, or POST when there is a `body`. */
export async function fetchSlurpJson<T>(apiPath: string, timeoutMs = 15_000, body?: unknown): Promise<T> {
  const pathWithSlash = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
  const bases = SLURPDB_INTERNAL_BASE === SLURPDB_PUBLIC_BASE
    ? [SLURPDB_INTERNAL_BASE]
    : [SLURPDB_INTERNAL_BASE, SLURPDB_PUBLIC_BASE];

  let lastError: unknown;
  for (const base of bases) {
    try {
      const url = `${base}${pathWithSlash}`;
      const res = body === undefined
        ? await axios.get<T>(url, { timeout: timeoutMs })
        : await axios.post<T>(url, body, { timeout: timeoutMs });
      return res.data;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error(`Failed to fetch ${pathWithSlash} from SlurpDB`);
}

export interface SlurpMapData {
  build: string;
  size: number;
  tilesPath: string;
  image: string;
  poiCount: number;
  layers?: Array<{ id: string; name?: Record<string, string>; icon?: string; total: number }>;
}

export async function getSlurpMap(): Promise<{ imageUrl: string; data: SlurpMapData }> {
  const res = await fetchSlurpJson<{ data?: SlurpMapData }>('/api/v1/map');
  const data = res?.data;
  if (!data?.image) throw new Error('Map image missing from SlurpDB /api/v1/map');
  const imageUrl = absoluteAssetUrl(data.image)!;
  return { imageUrl, data };
}

export function getSlurpVariants(item: SlurpCosmetic, language: string) {
  const lang = normalizeLang(language);
  return (item.styles ?? [])
    .filter(style => style?.channel && Array.isArray(style.options))
    .map(({ channel, names, options }) => ({
      channel,
      type: channel,
      name: names?.[lang] || names?.en || channel,
      options: options.filter(option => option?.tag).map(({ tag, names, assets }) => ({
        tag,
        name: names?.[lang] || names?.en || tag,
        image: absoluteAssetUrl(assets?.image ?? assets?.icon) ?? undefined,
      })),
    }))
    .filter(style => style.options.length > 0);
}

/**
 * Adapts a SlurpDB cosmetic entry to the legacy fortnite-api.com cosmetic shape
 * so existing commands/renderers (locker, checker, /cosmetic) work without rewrites.
 */
export function toFnApiCosmeticShape(item: SlurpCosmetic, lang?: string | null): any {
  const l = normalizeLang(lang);
  const name = getSlurpLocalizedName(item, l);
  const description = getSlurpLocalizedDescription(item, l);
  const icon = getSlurpCosmeticImage(item);
  const rawType = (item.type || 'other').toLowerCase();
  const typeValue = rawType === 'kicks' ? 'shoe' : rawType;
  const rarityVal = (item.rarity || 'common').toLowerCase();
  const rarityDisplay = item.rarity || 'Common';

  return {
    id: item.shortId || item.id,
    name,
    description,
    type: {
      value: typeValue,
      displayValue: item.shortDescription || typeValue,
      backendValue: item.exportType || typeValue,
    },
    rarity: {
      value: rarityVal,
      displayValue: rarityDisplay,
      backendValue: `EFortRarity::${rarityDisplay}`,
    },
    series: item.series
      ? {
          value: item.series,
          backendValue: item.series,
        }
      : undefined,
    set: item.setId
      ? {
          value: item.setId,
          text: item.setId,
          backendValue: item.setId,
        }
      : undefined,
    introduction: item.seasonNumber !== undefined || item.season
      ? {
          chapter: undefined,
          season: item.season ?? (item.seasonNumber !== undefined ? String(item.seasonNumber) : undefined),
          text: item.season ? `Season ${item.season}` : undefined,
          backendValue: item.seasonNumber,
        }
      : undefined,
    images: {
      icon,
      smallIcon: icon,
      featured: absoluteAssetUrl(item.assets?.featured) ?? icon,
      small: icon,
      large: absoluteAssetUrl(item.assets?.largeIcon) ?? icon,
    },
    gameplayTags: item.tags ?? [],
    variants: getSlurpVariants(item, l),
  };
}
