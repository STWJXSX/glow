import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { resolveGlowCacheDir } from '#helpers/core/glowAssetPaths.ts';
import { toFortniteApiLanguage, type SupportedLanguage } from '#helpers/locales/languages.ts';
import { activeLockerDirectory } from './lockerPacks.ts';
import type { FortniteApiCosmetic } from './cosmeticsApiTypes.ts';

export const catalogRoot = resolveGlowCacheDir('locker-catalog', 'v1');
const loaded = new Map<string, { revision: string; catalog: Map<string, FortniteApiCosmetic> }>();

// The sync worker publishes small, language-specific projections by atomic rename.
// Keep the two most recently used translations, never the source JSON or profiles.
export async function readLockerCatalog(lang: SupportedLanguage) {
  const language = toFortniteApiLanguage(lang);
  const directory = await activeLockerDirectory(language);
  const current = loaded.get(language);
  for (const root of directory ? [directory, catalogRoot] : [catalogRoot]) {
    const filename = path.join(root, language + '.json');
    try {
      const revision = root + ':' + (await stat(filename)).mtimeMs;
      if (current?.revision === revision) {
        loaded.delete(language);
        loaded.set(language, current);
        return current.catalog;
      }
      const rows: FortniteApiCosmetic[] = JSON.parse(await readFile(filename, 'utf8'));
      if (!Array.isArray(rows) || !rows.length) continue;
      const catalog = new Map(rows.map(row => [row.id.toLowerCase(), row]));
      loaded.set(language, { revision, catalog });
      if (loaded.size > 2) loaded.delete(loaded.keys().next().value!);
      return catalog;
    } catch { /* Try the local projection, then the last working catalog. */ }
  }
  return current?.catalog;
}
