import { isLocalCosmeticUrl } from './cosmeticsLocalCatalog.ts';
import { getExclusiveSpecialIconPath, isLockerExclusiveCosmetic, isLockerExclusiveCosmeticId } from './lockerExclusiveIds.ts';
import { resolveThemeKey } from './lockerCosmeticApi.ts';
import { hasNativeLocker, renderNativeLocker } from './lockerNative.ts';
import type { FortniteApiCosmetic } from './cosmeticsApiTypes.ts';
import type { LockerDisplayCosmetic } from './types.ts';

// Catalog data only. Variant-gated OG items can have both normal and exclusive cards.
export function lockerCatalogCards(catalog: Map<string, FortniteApiCosmetic>): LockerDisplayCosmetic[] {
  const items: LockerDisplayCosmetic[] = [];
  for (const cosmetic of catalog.values()) {
    if (!isLocalCosmeticUrl(cosmetic.iconUrl)) continue;
    const { id, name, rarity, series, iconUrl, backendType } = cosmetic;
    if (!backendType.startsWith('Athena') && !backendType.startsWith('VehicleCosmetics_')
      && !backendType.startsWith('Cosmetic')) continue;
    const exclusive = isLockerExclusiveCosmeticId(id);
    const variants = exclusive && !isLockerExclusiveCosmetic(id) ? [true, false] : [exclusive];
    for (const isExclusive of variants) {
      items.push({
        id, name, iconUrl, isExclusive, type: 'outfit',
        themeKey: resolveThemeKey(rarity, series, isExclusive),
        specialIconPath: isExclusive ? getExclusiveSpecialIconPath(id) : null,
      });
    }
  }
  return items;
}

export async function warmLockerTiles(catalog: Map<string, FortniteApiCosmetic>): Promise<number> {
  if (!hasNativeLocker()) return 0;
  const items = lockerCatalogCards(catalog);
  for (let i = 0; i < items.length; i += 512) {
    await renderNativeLocker('prepare', items.slice(i, i + 512), 16, Buffer.alloc(0), 90);
  }
  return items.length;
}
