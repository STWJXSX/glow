import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { FORTNITE_API_LANGUAGES, type FortniteApiLanguage } from '#helpers/locales/languages.ts';
import { loadLocalCosmeticCatalog } from './cosmeticsLocalCatalog.ts';
import { catalogRoot } from './lockerCatalog.ts';
import { snapshotDir } from './lockerCatalogSync.ts';
import { activeLockerDirectory } from './lockerPacks.ts';
import { warmLockerTiles } from './lockerWarmup.ts';

// The bot's @types/node version predates node:sqlite (runtime Node 22).
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (filename: string, opts: { readOnly: true }) => {
    prepare(sql: string): { iterate(): Iterable<{ json: string }> };
    close(): void;
  };
};
const version = process.argv[2] ?? '';
const lang = process.argv[3] as FortniteApiLanguage;
if (!/^[a-f0-9]{64}$/.test(version) || !FORTNITE_API_LANGUAGES.includes(lang)) {
  throw new Error('Invalid catalog version or language');
}

// Retain the older source's release dates, portraits, rarity and translations.
// Supplement with new items from the same immutable export used by the API.
const catalog = loadLocalCosmeticCatalog(lang);
const db = new DatabaseSync(path.join(snapshotDir, version, 'index.db'), { readOnly: true });
try {
  for (const row of db.prepare('SELECT json FROM cosmetics').iterate()) {
    const entry = JSON.parse(String(row.json));
    const { shortId: id, exportType: backendType, names, assets } = entry;
    if (!id || !backendType || !/^(Athena|VehicleCosmetics_|Cosmetic)/.test(backendType)) continue;
    const key = id.toLowerCase();
    const prior = catalog.get(key);
    if (prior?.iconUrl) continue;
    const icon = assets?.icon?.split('/br/shop/data/exportadores/')[1]?.split('?')[0];
    if (!icon || !/^[\w-]+\/icons\/[\w.-]+\.webp$/i.test(icon)) continue;
    const iconUrl = '@artifact/' + icon;
    catalog.set(key, prior ? { ...prior, iconUrl } : {
      id, backendType, name: names?.[lang.toLowerCase()] || names?.en || id,
      rarity: (entry.rarity || 'common').toLowerCase(),
      series: entry.series?.toLowerCase() || null,
      added: null, iconUrl, source: backendType.startsWith('VehicleCosmetics_') ? 'cars' : 'br',
    });
  }
} finally {
  db.close();
}
if (!catalog.size) throw new Error('Empty locker catalog');
await mkdir(catalogRoot, { recursive: true });
const target = path.join(catalogRoot, lang + '.json');
const temporary = target + '.' + process.pid;
await writeFile(temporary, JSON.stringify([...catalog.values()]));
await rename(temporary, target);
if ((lang === 'en' || lang === 'es') && !await activeLockerDirectory(lang)) {
  await warmLockerTiles(catalog);
}
