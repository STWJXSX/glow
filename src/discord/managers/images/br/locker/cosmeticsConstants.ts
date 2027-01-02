import path from 'path';
import { resolveGlowCacheDir } from '#helpers/core/glowAssetPaths.ts';

function resolveCosmeticsCacheDir(): string {
  const override = process.env.GLOW_COSMETICS_CACHE_DIR?.trim();
  return override ? path.resolve(override) : resolveGlowCacheDir('cosmetics');
}

export const COSMETIC_SECTIONS = [
  'br',
  'tracks',
  'instruments',
  'cars',
  'lego',
  'legoKits',
  'beans',
] as const;

export type CosmeticSection = (typeof COSMETIC_SECTIONS)[number];

export const COSMETICS_ASSETS_DIR = resolveCosmeticsCacheDir();
export const COSMETICS_CATALOG_DIR = path.join(COSMETICS_ASSETS_DIR, 'catalog');
export const COSMETICS_META_DIR = path.join(COSMETICS_ASSETS_DIR, 'meta');
export const COSMETICS_IMAGES_DIR = path.join(COSMETICS_ASSETS_DIR, 'images');

export const COSMETICS_MANIFEST_FILE = 'cosmetics-manifest.json';
export const COSMETICS_INDEX_FILE = 'cosmetics-index.json';

export const FORTNITE_COSMETICS_URL = `${process.env.WEB_INTERNAL_URL || 'http://web:3000'}/api/v1/cosmetics`;
export const FORTNITE_COSMETICS_NEW_URL = `${process.env.WEB_INTERNAL_URL || 'http://web:3000'}/api/v1/cosmetics`;

/** Daily sync before Epic shop reset (00:00 UTC). */
export const COSMETICS_SYNC_CRON_UTC = '0 21 * * *';

export const LOCAL_COSMETIC_URL_PREFIX = '@cosmetic/';
