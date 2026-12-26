import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { LockerDisplayCosmetic } from './types.ts';

// One immutable generation per export. No pack bytes or indices are retained
// by the bot between requests. The existing two-language catalog LRU is reused.
async function activeLockerPack(lang: string) {
  if (process.env.GLOW_LOCKER_PACKS === '0' || (lang !== 'en' && lang !== 'es')) return null;
  const root = path.resolve(process.env.GLOW_ARTIFACTS_ROOT || '/data/artifacts', 'br/locker/v1');
  try {
    const { generation, languages } = JSON.parse(await readFile(path.join(root, 'active.json'), 'utf8'));
    if (typeof generation === 'string' && /^[a-f0-9]{32}$/.test(generation) && languages?.[lang]) {
      return { root: path.join(root, generation), indexHash: languages[lang].indexHash as string | undefined };
    }
  } catch { /* Older deployments have only the local catalog. */ }
  return null;
}

export async function activeLockerDirectory(lang: string) {
  return (await activeLockerPack(lang))?.root ?? null;
}

const stride = 32;
const header = 17;
export interface LockerPack {
  directory: string;
  records: Buffer;
  hits: number;
}

// The exporter sorts the index by a 96-bit identity (id, localized name,
// resolved theme including OG variants). Do not stat individual portraits.
export function lockerPackIdentity(item: LockerDisplayCosmetic) {
  return createHash('sha256').update(JSON.stringify([
    item.id.toLowerCase(), item.name, item.themeKey,
  ])).digest().subarray(0, 12);
}

function find(index: Buffer, item: LockerDisplayCosmetic) {
  const key = lockerPackIdentity(item);
  let lo = 0, hi = index.length / stride;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const pos = mid * stride;
    const order = key.compare(index, pos, pos + 12, 0, 12);
    if (!order) return pos;
    if (order < 0) hi = mid;
    else lo = mid + 1;
  }
  return -1;
}

export async function lookupLockerPack(lang: string, items: LockerDisplayCosmetic[], yuv: boolean): Promise<LockerPack | null> {
  const active = await activeLockerPack(lang);
  if (!active) return null;
  const directory = path.join(active.root, lang);
  const index = await readFile(path.join(directory, 'index.bin')).catch(() => null);
  if (!index?.length || index.length % stride) return null;
  if (active.indexHash && createHash('sha256').update(index).digest('hex') !== active.indexHash) return null;
  const records = Buffer.alloc(items.length * header);
  let hits = 0;
  // Walk backwards so each record knows how far the sequential run
  // extends, even when the previous window ended partway through a frame.
  let next = -1;
  let until = 0;
  const maxGap = items.length >= 96 ? 1024 * 1024 : 256 * 1024;
  for (let i = items.length - 1; i >= 0; i--) {
    const pos = find(index, items[i]);
    if (pos === -1) continue;
    hits++;
    const p = i * header;
    const group = index.readUInt32LE(pos + 12);
    const start = pos + (yuv ? 24 : 16);
    const offset = index.readUInt32LE(start);
    const end = offset + index.readUInt32LE(start + 4);
    if (end > 0xffffffff) return null;
    if (next < 0 || records.readUInt32LE(next + 1) !== group
        || records.readUInt32LE(next + 5) < offset || records.readUInt32LE(next + 5) > end + maxGap) {
      until = end;
    }
    records[p] = 80; // 'P', group, offset, length, end of sequential run.
    records.writeUInt32LE(group, p + 1);
    index.copy(records, p + 5, start, start + 8);
    records.writeUInt32LE(until, p + 13);
    next = p;
  }
  return hits ? { directory, records, hits } : null;
}

export function packedRecord(pack: LockerPack, i: number): Buffer | undefined {
  const start = i * header;
  if (pack.records[start]) return pack.records.subarray(start, start + header);
}
