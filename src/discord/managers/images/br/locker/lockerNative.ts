import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { resolveGlowCacheDir } from '#helpers/core/glowAssetPaths.ts';
import { isLocalCosmeticUrl, resolveCosmeticImageFile } from './cosmeticsLocalCatalog.ts';
import { mapConcurrent } from './lockerConcurrency.ts';
import { packedRecord, type LockerPack } from './lockerPacks.ts';
import { LOCKER_FOOTER_H } from './lockerConstants.ts';
import { renderLockerTile } from './lockerTile.ts';
import { createLockerPageScratch, type LockerDisplayCosmetic, type LockerPageScratch } from './types.ts';
import type { LockerFormat } from './lockerFormat.ts';
import type { LockerPerf } from './lockerPerf.ts';

const binary = process.env.GLOW_LOCKER_BINARY ?? '/usr/local/bin/glow-locker';
// Bump when theme assets, font, layout or the cache record change. Each file
// contains one 128x128 RGB tile followed by its sharp YUV420 planes.
export const tileDirectory = resolveGlowCacheDir('locker-tiles', 'v1');
const recordBytes = 128 * 128 * 9 / 2;
const batchSize = 32;

export function hasNativeLocker(): boolean {
  return !!binary && existsSync(binary);
}

export async function tileKey(item: LockerDisplayCosmetic, readOnly = false) {
  const local = item.specialIconPath || (item.iconUrl && isLocalCosmeticUrl(item.iconUrl)
    ? resolveCosmeticImageFile(item.iconUrl) : null);
  const source = local ? await stat(local).catch(() => null) : null;
  // Remote images can change in place. Local ones get a new key on replacement.
  const revision = source ? [source.mtimeMs, source.size] : Math.floor(Date.now() / 86400000);
  const key = createHash('sha256').update(JSON.stringify([
    item.id.toLowerCase(), item.name, item.themeKey, item.iconUrl, item.specialIconPath, revision,
  ])).digest('hex');
  const dir = path.join(tileDirectory, key.slice(0, 2));
  const file = await stat(path.join(dir, key)).catch(() => null);
  if (file?.size === recordBytes) return { key, hit: true };
  if (!readOnly) await mkdir(dir, { recursive: true });
  return { key, hit: false };
}

type Mode = Exclude<LockerFormat, 'auto'> | 'prepare';

export async function renderNativeLocker(
  mode: Mode, items: LockerDisplayCosmetic[], cols: number, footer: Buffer,
  quality: number, perf?: LockerPerf | null, pack?: LockerPack | null,
): Promise<Buffer> {
  const complete = pack?.hits === items.length;
  if (!complete) await mkdir(tileDirectory, { recursive: true });
  const scratch = createLockerPageScratch();
  let hits = 0;
  let missing = 0;
  async function* records() {
    if (mode !== 'prepare') yield footer;
    if (pack && complete) {
      yield pack.records;
      return;
    }
    for (let offset = 0; offset < items.length; offset += batchSize) {
      const batch = items.slice(offset, offset + batchSize);
      const records = await mapConcurrent(batch, 6, async (item, i) => {
        const packed = pack && packedRecord(pack, offset + i);
        if (packed) return packed;
        const { key, hit } = await tileKey(item);
        if (hit) {
          hits++;
          return Buffer.from('H' + key);
        }
        const rgba = await renderLockerTile(item, scratch, true);
        // A temporary download or disk failure must never freeze a blank portrait.
        const ok = hasPortrait(item, scratch);
        if (!ok) missing++;
        if (rgba.length !== 128 * 128 * 4) throw new Error('Invalid locker tile dimensions');
        return Buffer.concat([Buffer.from((ok ? 'M' : 'X') + key), rgba]);
      });
      scratch.portraits.clear();
      yield Buffer.concat(records);
    }
  }

  const args = [mode, String(cols), String(items.length), String(quality)];
  if (pack) args.push(pack.directory, String(footer.length / (LOCKER_FOOTER_H * 3)));
  const worker = spawn(binary, args, {
    cwd: complete ? pack!.directory : tileDirectory, env: {}, stdio: ['pipe', 'pipe', 'ignore'], timeout: 175_000,
  });
  const output: Buffer[] = [];
  let size = 0;
  worker.stdout.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size > 48 * 1024 * 1024) worker.kill();
    else output.push(chunk);
  });
  const done = new Promise<void>((resolve, reject) => {
    worker.once('error', reject);
    worker.once('close', code => {
      if (code === 0 && (size > 0 || mode === 'prepare')) resolve();
      else reject(new Error('Locker codec failed'));
    });
  });
  try {
    await Promise.all([done, pipeline(records(), worker.stdin)]);
    perf?.lap(`native ${mode} (packed ${pack?.hits ?? 0}, cached ${hits}/${items.length}, missing ${missing})`);
    return Buffer.concat(output);
  } finally {
    worker.kill();
  }
}

function hasPortrait(item: LockerDisplayCosmetic, scratch: LockerPageScratch): boolean {
  if (item.specialIconPath) return scratch.portraits.has('local:' + item.specialIconPath);
  return !!item.iconUrl && scratch.portraits.has(item.iconUrl);
}
