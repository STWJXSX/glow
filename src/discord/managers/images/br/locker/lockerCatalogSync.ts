import { execFile } from 'node:child_process';
import { readFile, readdir, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { FORTNITE_API_LANGUAGES } from '#helpers/locales/languages.ts';
import { resolveGlowCacheDir } from '#helpers/core/glowAssetPaths.ts';

export const snapshotDir = path.join(process.env.GLOW_ARTIFACTS_ROOT || '/data/artifacts', 'public-api/v1/cosmetics');

export async function activeSnapshot(): Promise<string | null> {
  try {
    const { version } = JSON.parse(await readFile(path.join(snapshotDir, 'active.json'), 'utf8'));
    if (typeof version === 'string' && /^[a-f0-9]{64}$/.test(version)) {
      await stat(path.join(snapshotDir, version, 'index.db'));
      return version;
    }
  } catch { /* No local export. Keep the existing download path. */ }
  return null;
}

async function pruneTiles() {
  const dir = resolveGlowCacheDir('locker-tiles', 'v1');
  const threshold = Date.now() - 45 * 86400000;
  for (const shard of await readdir(dir).catch(() => [])) {
    if (!/^[a-f0-9]{2}$/.test(shard)) continue;
    const bucket = path.join(dir, shard);
    for (const name of await readdir(bucket)) {
      if (!/^[a-f0-9]{64}(\.[A-Za-z0-9]{6})?$/.test(name)) continue;
      const filename = path.join(bucket, name);
      const info = await stat(filename).catch(() => null);
      if (info && Math.max(info.atimeMs, info.mtimeMs) < threshold) {
        await unlink(filename).catch(() => {});
      }
    }
  }
}

export async function syncLockerCatalog(version: string): Promise<number> {
  // Large translation dictionaries are released between languages. The parent
  // bot never opens SQLite or holds all language catalogs during the refresh.
  const worker = fileURLToPath(new URL('./lockerCatalogWorker.ts', import.meta.url));
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['PATH', 'HOME', 'GLOW_ARTIFACTS_ROOT', 'GLOW_CACHE_DIR', 'GLOW_COSMETICS_CACHE_DIR', 'GLOW_LOCKER_PACKS', 'GLOW_LOCKER_BINARY']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  for (const lang of FORTNITE_API_LANGUAGES) {
    await promisify(execFile)(process.execPath, [worker, version, lang], { env, timeout: 900_000 });
  }
  await pruneTiles();
  return FORTNITE_API_LANGUAGES.length;
}
