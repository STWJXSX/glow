import crypto from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Client } from 'discord.js';
import sharp from 'sharp';
import AppEmoji, { type AppEmojiPool } from '#models/AppEmoji.ts';
import { log } from './logger.ts';

/**
 * Unified Discord Application Emoji service for glow-private.
 *
 * Manages all emojis under Discord's 2,000 Application Emoji quota across 3 pools:
 *  - `core`    (`c_`): Bot UI emojis in `assets/emojis/core/` (~85). Never evicted.
 *  - `fixed`   (`f_`): Bounded STW icon folders (world, resources, ingredients,
 *                      modifiers, generic, llamas, traps, gadgets, rarities,
 *                      difficulties, zones, elements, perks-level, currency, MSK).
 *                      Never evicted (~480).
 *  - `dynamic` (`d_`): On-demand STW catalog icons (heroes, schematics, survivors,
 *                      defenders, hero-perks, cardpacks). Pre-warmed daily for
 *                      mission alerts and uploaded on demand for commands, with
 *                      LRU eviction when approaching 1,900 total emojis.
 */

export interface CachedAppEmoji {
  key: string;
  discordId: string;
  discordName: string;
  animated: boolean;
  pool: AppEmojiPool;
  assetHash: string;
  lastUsedAt: number;
}

interface RemoteDiscordEmoji {
  id: string;
  name: string;
  animated?: boolean;
}

interface AssetSpec {
  key: string;
  pool: AppEmojiPool;
  filePath: string;
  aliases: string[];
}

const DISCORD_API_BASE = 'https://discord.com/api/v10';
const DISCORD_MAX_EMOJI_BYTES = 256 * 1024;
const MAX_APP_EMOJIS_THRESHOLD = 1900;
const HARD_APP_EMOJI_LIMIT = 1995;
const DYNAMIC_PIN_WINDOW_MS = 24 * 60 * 60 * 1000;
const USAGE_FLUSH_INTERVAL_MS = 5 * 60 * 1000;
const MUTATION_PACING_MS = 250;
const SYNC_CONCURRENCY = 2;

const ASSETS_ROOT = path.resolve(process.cwd(), 'assets');
const CORE_EMOJIS_DIR = path.join(ASSETS_ROOT, 'emojis', 'core');
const STW_CATALOG_DIR = path.join(ASSETS_ROOT, 'stw-catalog');
const STW_ICONS_DIR = path.join(ASSETS_ROOT, 'icons', 'stw');

const FIXED_CATALOG_FOLDERS = [
  'world',
  'modifiers',
  'resources',
  'ingredients',
  'generic',
  'llamas',
  'team-perks',
  'difficulties',
  'zones',
  'rarities',
  'elements',
  'perks-level',
  'hero-loadout',
  'hero-class-rarity',
  'building-mats',
  'ammo',
  'gadgets/discord',
] as const;

const FIXED_ICONS_FOLDERS = [
  'currency',
  'traps',
] as const;

const MSK_FIXED_ASSETS: ReadonlyArray<{ alias: string; relPath: string }> = [
  { alias: 'msk_hammer', relPath: 'schematics/icon/SID_Blunt_Hammer_Stormking_SR_Ore_T05.webp' },
  { alias: 'msk_sword', relPath: 'schematics/icon/SID_Edged_Sword_Stormking_SR_Ore_T05.webp' },
  { alias: 'msk_assault', relPath: 'schematics/icon/SID_Assault_Stormking_SR_Ore_T05.webp' },
  { alias: 'msk_launcher', relPath: 'schematics/icon/SID_Explosive_Stormking_SR_Ore_T05.webp' },
  { alias: 'msk_pistol', relPath: 'schematics/icon/SID_Pistol_Stormking_SR_Ore_T05.webp' },
];

const GADGET_SLUG_TO_FILE: Record<string, string> = {
  g_adrenalinerush: 'gadgets/discord/generic_adrenalinerush.png',
  g_botturret: 'gadgets/discord/generic_botturret.png',
  g_hoverturret: 'gadgets/discord/generic_botturret.png',
  g_proximitymines: 'gadgets/discord/generic_proximitymines.png',
  g_slowfield: 'gadgets/discord/generic_slowfield.png',
  g_supplydrop: 'gadgets/discord/supplydrop.png',
  g_teleporter: 'gadgets/discord/teleporter.png',
  g_banner: 'gadgets/discord/perk_c_constructor_base_t01.png',
};

// ── In-memory caches (O(1) synchronous reads) ───────────────────────────────

const byKey = new Map<string, CachedAppEmoji>();
const byShortName = new Map<string, CachedAppEmoji>();
const byDiscordId = new Map<string, CachedAppEmoji>();
const byDiscordName = new Map<string, CachedAppEmoji>();
const unmanagedRemoteById = new Map<string, RemoteDiscordEmoji>();
const dirtyUsageKeys = new Set<string>();

let activeClient: Client | null = null;
let initialized = false;
let remoteTotalCount = 0;
let syncInFlight: Promise<void> | null = null;
let flushTimer: NodeJS.Timeout | null = null;

// Deduplicate concurrent dynamic uploads for the same key
const inFlightDynamic = new Map<string, Promise<CachedAppEmoji | null>>();
// Serialize remote create/delete mutations to keep totalRemoteCount accurate
let mutationChain: Promise<void> = Promise.resolve();

function enqueueMutation<T>(fn: () => Promise<T>): Promise<T> {
  const next = mutationChain.then(fn, fn);
  mutationChain = next.then(() => undefined, () => undefined);
  return next;
}

// ── Normalization & naming ──────────────────────────────────────────────────

function sanitizeSegment(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
}

export function buildDiscordEmojiName(pool: AppEmojiPool, key: string): string {
  const prefix = pool === 'core' ? 'c_' : pool === 'fixed' ? 'f_' : 'd_';
  const normalized = key.toLowerCase();
  const hash = crypto.createHash('sha1').update(normalized).digest('hex').slice(0, 6);
  const stripped = normalized
    .replace(/^(?:core|fixed|dynamic):/, '')
    .replace(/\.(?:webp|png|gif|jpg|jpeg)$/i, '');
  const base = sanitizeSegment(stripped);
  const maxBase = 32 - prefix.length - 1 - hash.length;
  const trimmed = (base || 'icon').slice(0, Math.max(2, maxBase)).replace(/_+$/, '');
  return `${prefix}${trimmed || 'icon'}_${hash}`;
}

export function formatCachedEmoji(entry: Pick<CachedAppEmoji, 'discordName' | 'discordId' | 'animated'>): string {
  return `<${entry.animated ? 'a' : ''}:${entry.discordName}:${entry.discordId}>`;
}

export function normalizeAssetRelPath(filePath: string): string | null {
  if (!filePath) return null;
  let clean = filePath.replace(/\\/g, '/').trim();
  if (!clean) return null;

  const catalogNorm = STW_CATALOG_DIR.replace(/\\/g, '/');
  const iconsNorm = STW_ICONS_DIR.replace(/\\/g, '/');

  if (clean.startsWith(catalogNorm + '/')) {
    clean = clean.slice(catalogNorm.length + 1);
  } else if (clean.startsWith(iconsNorm + '/')) {
    clean = clean.slice(iconsNorm.length + 1);
  } else {
    const idxCat = clean.indexOf('assets/stw-catalog/');
    const idxIcons = clean.indexOf('assets/icons/stw/');
    if (idxCat >= 0) clean = clean.slice(idxCat + 'assets/stw-catalog/'.length);
    else if (idxIcons >= 0) clean = clean.slice(idxIcons + 'assets/icons/stw/'.length);
  }

  clean = clean.replace(/^\/+/, '');
  if (!clean || clean.includes('..')) return null;
  return clean;
}

export function resolveLocalAssetFile(relOrAbsPath: string): string | null {
  if (!relOrAbsPath) return null;
  if (path.isAbsolute(relOrAbsPath) && existsSync(relOrAbsPath)) {
    return relOrAbsPath;
  }

  const rel = normalizeAssetRelPath(relOrAbsPath);
  if (!rel) return null;

  for (const root of [STW_CATALOG_DIR, STW_ICONS_DIR]) {
    const candidate = path.resolve(root, rel);
    if (candidate.startsWith(root) && existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function buildShortAliasesForRelPath(relPath: string, extraAliases: string[] = []): string[] {
  const aliases = new Set<string>(extraAliases.map((a) => a.toLowerCase()));
  const withoutExt = relPath.replace(/\.(?:webp|png|gif|jpg|jpeg)$/i, '');
  const parts = withoutExt.split('/').filter(Boolean).map(sanitizeSegment).filter(Boolean);
  const partsNoIcon = parts.filter((p) => p !== 'icon');

  if (parts.length > 0) {
    aliases.add(parts.join('_'));
    aliases.add(parts[parts.length - 1]!);
  }
  if (partsNoIcon.length > 0) {
    aliases.add(partsNoIcon.join('_'));
  }
  if (partsNoIcon.length >= 2) {
    aliases.add(`${partsNoIcon[0]}_${partsNoIcon[partsNoIcon.length - 1]}`);
  }
  return [...aliases];
}

function registerInMemory(entry: CachedAppEmoji, aliases: string[] = []): void {
  const k = entry.key.toLowerCase();
  byKey.set(k, entry);
  byDiscordId.set(entry.discordId, entry);
  byDiscordName.set(entry.discordName, entry);

  // Derive default short aliases from the key
  const stripped = k.replace(/^(?:core|fixed|dynamic):/, '');
  if (k.startsWith('core:')) {
    byShortName.set(stripped, entry);
  } else {
    for (const alias of buildShortAliasesForRelPath(stripped, aliases)) {
      if (!byShortName.has(alias) || entry.pool !== 'dynamic') {
        byShortName.set(alias, entry);
      }
    }
  }
  for (const alias of aliases) {
    byShortName.set(alias.toLowerCase(), entry);
  }
}

function removeFromMemory(entry: CachedAppEmoji): void {
  byKey.delete(entry.key.toLowerCase());
  byDiscordId.delete(entry.discordId);
  byDiscordName.delete(entry.discordName);
  for (const [alias, current] of byShortName) {
    if (current.key === entry.key) {
      byShortName.delete(alias);
    }
  }
}

function touchUsage(entry: CachedAppEmoji): void {
  const now = Date.now();
  // Avoid excessive dirty writes within the same minute
  if (now - entry.lastUsedAt < 60_000) return;
  entry.lastUsedAt = now;
  dirtyUsageKeys.add(entry.key);
}

async function flushDirtyUsage(): Promise<void> {
  if (dirtyUsageKeys.size === 0) return;
  const keys = [...dirtyUsageKeys];
  dirtyUsageKeys.clear();

  try {
    const ops = keys
      .map((key) => {
        const entry = byKey.get(key);
        if (!entry) return null;
        return {
          updateOne: {
            filter: { key },
            update: { $set: { lastUsedAt: new Date(entry.lastUsedAt) } },
          },
        };
      })
      .filter((op): op is NonNullable<typeof op> => op !== null);

    if (ops.length > 0) {
      await AppEmoji.bulkWrite(ops, { ordered: false });
    }
  } catch (err) {
    log.bot.warn({ err }, '[emojiService] failed to flush lastUsedAt batch');
  }
}

function ensureFlushTimer(): void {
  if (flushTimer) return;
  flushTimer = setInterval(() => {
    void flushDirtyUsage();
  }, USAGE_FLUSH_INTERVAL_MS);
  flushTimer.unref();
}

// ── Image encoding (preserves animated GIFs) ────────────────────────────────

async function encodeImageForDiscord(
  filePath: string,
): Promise<{ dataUri: string; hash: string; animated: boolean }> {
  const raw = readFileSync(filePath);
  const hash = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16);
  const ext = path.extname(filePath).toLowerCase();

  if (ext === '.gif' && raw.byteLength <= DISCORD_MAX_EMOJI_BYTES) {
    return {
      dataUri: `data:image/gif;base64,${raw.toString('base64')}`,
      hash,
      animated: true,
    };
  }

  const pngBuf = await sharp(raw)
    .resize(128, 128, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png({ compressionLevel: 9, palette: true })
    .toBuffer();

  return {
    dataUri: `data:image/png;base64,${pngBuf.toString('base64')}`,
    hash,
    animated: false,
  };
}

// ── Isolated Discord HTTP helpers (never shares discord.js client.rest queue) ─

async function discordEmojiFetch(
  client: Client,
  method: 'GET' | 'POST' | 'DELETE',
  endpoint: string,
  body?: unknown,
): Promise<Response> {
  const token = client.token;
  if (!token) throw new Error('[emojiService] Discord bot token not available');

  const maxAttempts = 4;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const resp = await fetch(`${DISCORD_API_BASE}${endpoint}`, {
      method,
      headers: {
        Authorization: `Bot ${token}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    });

    if (resp.status === 429 && attempt < maxAttempts - 1) {
      const retryHeader = Number(resp.headers.get('retry-after'));
      const waitMs = Number.isFinite(retryHeader) && retryHeader > 0
        ? Math.min(Math.ceil(retryHeader * 1000) + 300, 20_000)
        : 2_000;
      log.bot.debug({ method, endpoint, waitMs, attempt }, '[emojiService] rate limited, waiting');
      await new Promise((r) => setTimeout(r, waitMs));
      continue;
    }
    return resp;
  }
  throw new Error(`[emojiService] ${method} ${endpoint} exhausted retries`);
}

async function listRemoteEmojis(client: Client): Promise<RemoteDiscordEmoji[]> {
  const appId = client.application?.id;
  if (!appId) return [];
  const resp = await discordEmojiFetch(client, 'GET', `/applications/${encodeURIComponent(appId)}/emojis`);
  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    throw new Error(`Failed to list application emojis (${resp.status}): ${text.slice(0, 160)}`);
  }
  const res = (await resp.json()) as { items?: RemoteDiscordEmoji[] };
  const items = Array.isArray(res?.items) ? res.items : [];
  remoteTotalCount = items.length;
  return items;
}

async function createRemoteEmoji(
  client: Client,
  name: string,
  imageDataUri: string,
): Promise<RemoteDiscordEmoji> {
  const appId = client.application?.id;
  if (!appId) throw new Error('Discord application ID not available');
  const resp = await discordEmojiFetch(
    client,
    'POST',
    `/applications/${encodeURIComponent(appId)}/emojis`,
    { name, image: imageDataUri },
  );
  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    throw new Error(`Failed to create emoji ${name} (${resp.status}): ${text.slice(0, 160)}`);
  }
  const created = (await resp.json()) as RemoteDiscordEmoji;
  remoteTotalCount += 1;
  await new Promise((r) => setTimeout(r, MUTATION_PACING_MS));
  return {
    id: String(created.id),
    name: String(created.name),
    animated: Boolean(created.animated),
  };
}

async function deleteRemoteEmoji(client: Client, emojiId: string): Promise<void> {
  const appId = client.application?.id;
  if (!appId) return;
  const resp = await discordEmojiFetch(
    client,
    'DELETE',
    `/applications/${encodeURIComponent(appId)}/emojis/${encodeURIComponent(emojiId)}`,
  );
  if (!resp.ok && resp.status !== 404) {
    const text = await resp.text().catch(() => '');
    throw new Error(`Failed to delete emoji ${emojiId} (${resp.status}): ${text.slice(0, 160)}`);
  }
  remoteTotalCount = Math.max(0, remoteTotalCount - 1);
  await new Promise((r) => setTimeout(r, MUTATION_PACING_MS));
}

// ── Asset discovery for core & fixed pools ──────────────────────────────────

function collectImagesRecursive(dir: string, relPrefix: string): Array<{ rel: string; full: string }> {
  if (!existsSync(dir)) return [];
  const out: Array<{ rel: string; full: string }> = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...collectImagesRecursive(full, rel));
    } else if (/\.(?:webp|png|gif)$/i.test(entry.name)) {
      out.push({ rel, full });
    }
  }
  return out;
}

function collectCoreSpecs(): AssetSpec[] {
  if (!existsSync(CORE_EMOJIS_DIR)) return [];
  const specs: AssetSpec[] = [];
  for (const entry of readdirSync(CORE_EMOJIS_DIR, { withFileTypes: true })) {
    if (!entry.isFile() || !/\.(?:webp|png|gif)$/i.test(entry.name)) continue;
    const baseName = path.basename(entry.name, path.extname(entry.name)).toLowerCase();
    specs.push({
      key: `core:${baseName}`,
      pool: 'core',
      filePath: path.join(CORE_EMOJIS_DIR, entry.name),
      aliases: [baseName],
    });
  }
  return specs;
}

function collectFixedSpecs(): AssetSpec[] {
  const specs = new Map<string, AssetSpec>();

  for (const folder of FIXED_CATALOG_FOLDERS) {
    const dir = path.join(STW_CATALOG_DIR, folder);
    for (const { rel, full } of collectImagesRecursive(dir, folder)) {
      const key = `fixed:${rel.toLowerCase()}`;
      if (!specs.has(key)) {
        specs.set(key, { key, pool: 'fixed', filePath: full, aliases: [] });
      }
    }
  }

  for (const folder of FIXED_ICONS_FOLDERS) {
    const dir = path.join(STW_ICONS_DIR, folder);
    for (const { rel, full } of collectImagesRecursive(dir, folder)) {
      const key = `fixed:${rel.toLowerCase()}`;
      if (!specs.has(key)) {
        specs.set(key, { key, pool: 'fixed', filePath: full, aliases: [] });
      }
    }
  }

  // Register gadget slug aliases onto their fixed discord gadget icons
  for (const [slug, relPath] of Object.entries(GADGET_SLUG_TO_FILE)) {
    const spec = specs.get(`fixed:${relPath.toLowerCase()}`);
    if (spec) spec.aliases.push(slug);
  }

  // Register the 5 Mythic Storm King weapons as fixed
  for (const msk of MSK_FIXED_ASSETS) {
    const full = resolveLocalAssetFile(msk.relPath);
    if (!full) continue;
    const key = `fixed:${msk.relPath.toLowerCase()}`;
    specs.set(key, {
      key,
      pool: 'fixed',
      filePath: full,
      aliases: [msk.alias],
    });
  }

  return [...specs.values()];
}

// ── DB hydration & reconciliation ───────────────────────────────────────────

async function hydrateFromDatabase(): Promise<void> {
  const docs = await AppEmoji.find({}).lean();
  for (const doc of docs) {
    registerInMemory({
      key: doc.key,
      discordId: doc.discordId,
      discordName: doc.discordName,
      animated: Boolean(doc.animated),
      pool: doc.pool,
      assetHash: doc.assetHash,
      lastUsedAt: doc.lastUsedAt ? new Date(doc.lastUsedAt).getTime() : Date.now(),
    });
  }
}

async function upsertEmojiRecord(entry: CachedAppEmoji, aliases: string[] = []): Promise<void> {
  registerInMemory(entry, aliases);
  await AppEmoji.updateOne(
    { key: entry.key },
    {
      $set: {
        discordId: entry.discordId,
        discordName: entry.discordName,
        animated: entry.animated,
        pool: entry.pool,
        assetHash: entry.assetHash,
        lastUsedAt: new Date(entry.lastUsedAt),
      },
      $setOnInsert: {
        createdAt: new Date(),
      },
    },
    { upsert: true },
  );
}

async function evictDynamicIfNeeded(client: Client): Promise<number> {
  let evicted = 0;
  while (remoteTotalCount >= MAX_APP_EMOJIS_THRESHOLD) {
    const pinCutoff = new Date(Date.now() - DYNAMIC_PIN_WINDOW_MS);
    const emergency = remoteTotalCount >= HARD_APP_EMOJI_LIMIT - 5;

    const candidate = await AppEmoji.findOne(
      emergency
        ? { pool: 'dynamic' }
        : { pool: 'dynamic', lastUsedAt: { $lt: pinCutoff } },
    )
      .sort({ lastUsedAt: 1 })
      .lean();

    if (candidate) {
      await deleteRemoteEmoji(client, candidate.discordId);
      await AppEmoji.deleteOne({ key: candidate.key });

      const cached = byKey.get(candidate.key);
      if (cached) removeFromMemory(cached);
      evicted += 1;
      continue;
    }

    // Fallback: reclaim quota from legacy/unmanaged remote emojis (e.g. old emojis-export.json
    // entries without c_/f_/d_ prefixes) so core/fixed/dynamic pools never stall at 2,000.
    const legacyIter = unmanagedRemoteById.values().next();
    if (!legacyIter.done && legacyIter.value) {
      const legacy = legacyIter.value;
      unmanagedRemoteById.delete(legacy.id);
      await deleteRemoteEmoji(client, legacy.id);
      const cached = byDiscordId.get(legacy.id);
      if (cached && cached.key.startsWith('remote:')) {
        removeFromMemory(cached);
      }
      evicted += 1;
      continue;
    }

    break;
  }
  return evicted;
}

async function syncSpecPool(
  client: Client,
  specs: AssetSpec[],
  remoteByName: Map<string, RemoteDiscordEmoji>,
  remoteById: Map<string, RemoteDiscordEmoji>,
): Promise<{ uploaded: number; reused: number; updated: number; failed: number }> {
  let uploaded = 0;
  let reused = 0;
  let updated = 0;
  let failed = 0;

  let index = 0;
  const worker = async () => {
    while (index < specs.length) {
      const spec = specs[index++]!;
      try {
        const expectedName = buildDiscordEmojiName(spec.pool, spec.key);
        const existing = byKey.get(spec.key);
        const remoteMatch = remoteByName.get(expectedName) ?? (existing ? remoteById.get(existing.discordId) : undefined);

        // Quick hash check of raw file
        const raw = readFileSync(spec.filePath);
        const fileHash = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16);

        if (existing && remoteMatch && remoteMatch.id === existing.discordId && existing.assetHash === fileHash) {
          registerInMemory(existing, spec.aliases);
          reused += 1;
          continue;
        }

        // Adopt existing remote emoji with matching deterministic name if hash wasn't tracked yet
        if (!existing && remoteMatch) {
          const entry: CachedAppEmoji = {
            key: spec.key,
            discordId: remoteMatch.id,
            discordName: remoteMatch.name,
            animated: Boolean(remoteMatch.animated),
            pool: spec.pool,
            assetHash: fileHash,
            lastUsedAt: Date.now(),
          };
          await upsertEmojiRecord(entry, spec.aliases);
          reused += 1;
          continue;
        }

        // Need to upload (or replace if assetHash changed)
        const encoded = await encodeImageForDiscord(spec.filePath);
        await enqueueMutation(async () => {
          if (remoteMatch) {
            await deleteRemoteEmoji(client, remoteMatch.id);
            remoteByName.delete(remoteMatch.name);
            remoteById.delete(remoteMatch.id);
          }

          await evictDynamicIfNeeded(client);
          if (remoteTotalCount >= HARD_APP_EMOJI_LIMIT) {
            throw new Error('Application emoji quota full (1995+)');
          }

          const created = await createRemoteEmoji(client, expectedName, encoded.dataUri);
          remoteByName.set(created.name, created);
          remoteById.set(created.id, created);

          const entry: CachedAppEmoji = {
            key: spec.key,
            discordId: created.id,
            discordName: created.name,
            animated: created.animated ?? encoded.animated,
            pool: spec.pool,
            assetHash: encoded.hash,
            lastUsedAt: Date.now(),
          };
          await upsertEmojiRecord(entry, spec.aliases);

          if (remoteMatch) updated += 1;
          else uploaded += 1;
        });
      } catch (err) {
        failed += 1;
        log.bot.warn(
          { key: spec.key, err: err instanceof Error ? err.message : String(err) },
          '[emojiService] sync failed for asset',
        );
      }
    }
  };

  await Promise.all(Array.from({ length: SYNC_CONCURRENCY }, () => worker()));
  return { uploaded, reused, updated, failed };
}

// ── Public lifecycle ────────────────────────────────────────────────────────

/**
 * Initializes the Application Emoji service on bot startup.
 * 1. Hydrates in-memory cache from MongoDB (instant).
 * 2. Lists remote Application Emojis and removes stale DB rows.
 * 3. Synchronizes `core` synchronously (fast), then syncs `fixed` in background
 *    so bot startup is never blocked on first boot.
 */
export async function initEmojiService(client: Client): Promise<void> {
  activeClient = client;
  ensureFlushTimer();

  try {
    await hydrateFromDatabase();
  } catch (err) {
    log.bot.warn({ err }, '[emojiService] could not hydrate AppEmoji from MongoDB');
  }

  let remoteList: RemoteDiscordEmoji[] = [];
  try {
    remoteList = await listRemoteEmojis(client);
  } catch (err) {
    log.bot.warn({ err }, '[emojiService] could not fetch remote application emojis');
    initialized = true;
    return;
  }

  const remoteByName = new Map(remoteList.map((e) => [e.name, e]));
  const remoteById = new Map(remoteList.map((e) => [e.id, e]));

  // Reconcile stale DB entries that no longer exist in Discord
  const staleKeys: string[] = [];
  for (const entry of [...byKey.values()]) {
    if (!remoteById.has(entry.discordId)) {
      removeFromMemory(entry);
      staleKeys.push(entry.key);
    }
  }
  if (staleKeys.length > 0) {
    await AppEmoji.deleteMany({ key: { $in: staleKeys } }).catch(() => undefined);
    log.bot.info({ count: staleKeys.length }, '[emojiService] pruned stale emoji DB records');
  }

  // Also register any already-uploaded remote emojis by their exact Discord name
  // and track unmanaged/legacy entries so quota can be reclaimed automatically if full.
  unmanagedRemoteById.clear();
  for (const rem of remoteList) {
    if (!byDiscordId.has(rem.id)) {
      const isManagedPrefix = rem.name.startsWith('c_') || rem.name.startsWith('f_') || rem.name.startsWith('d_');
      if (!isManagedPrefix) {
        unmanagedRemoteById.set(rem.id, rem);
      }
      const cached: CachedAppEmoji = {
        key: `remote:${rem.name.toLowerCase()}`,
        discordId: rem.id,
        discordName: rem.name,
        animated: Boolean(rem.animated),
        pool: rem.name.startsWith('c_') ? 'core' : rem.name.startsWith('f_') ? 'fixed' : 'dynamic',
        assetHash: '',
        lastUsedAt: Date.now(),
      };
      byDiscordId.set(rem.id, cached);
      byDiscordName.set(rem.name, cached);
      if (!byShortName.has(rem.name.toLowerCase())) {
        byShortName.set(rem.name.toLowerCase(), cached);
      }
    }
  }

  // Sync core emojis immediately (~85 max; <1s once uploaded)
  const coreSpecs = collectCoreSpecs();
  const coreRes = await syncSpecPool(client, coreSpecs, remoteByName, remoteById);
  log.bot.info(
    { ...coreRes, remoteTotal: remoteTotalCount },
    '[emojiService] core pool synced',
  );

  initialized = true;

  // Sync fixed STW pool in background so startup isn't delayed on a fresh app
  const fixedSpecs = collectFixedSpecs();
  syncInFlight = syncSpecPool(client, fixedSpecs, remoteByName, remoteById)
    .then((res) => {
      log.bot.info(
        { ...res, totalSpecs: fixedSpecs.length, remoteTotal: remoteTotalCount },
        '[emojiService] fixed STW pool synced',
      );
    })
    .catch((err) => {
      log.bot.warn({ err }, '[emojiService] fixed STW pool sync error');
    })
    .finally(() => {
      syncInFlight = null;
    });
}

/**
 * Read-only initialization for gateway-less processes (e.g. core workers).
 * Hydrates from MongoDB + REST list without uploading or deleting anything.
 */
export async function initEmojiServiceReadOnly(client: Client): Promise<void> {
  activeClient = client;
  try {
    await hydrateFromDatabase();
  } catch (err) {
    log.bot.warn({ err }, '[emojiService] read-only hydrate failed');
  }
  try {
    const remoteList = await listRemoteEmojis(client);
    for (const rem of remoteList) {
      if (!byDiscordId.has(rem.id)) {
        const cached: CachedAppEmoji = {
          key: `remote:${rem.name.toLowerCase()}`,
          discordId: rem.id,
          discordName: rem.name,
          animated: Boolean(rem.animated),
          pool: rem.name.startsWith('c_') ? 'core' : rem.name.startsWith('f_') ? 'fixed' : 'dynamic',
          assetHash: '',
          lastUsedAt: Date.now(),
        };
        byDiscordId.set(rem.id, cached);
        byDiscordName.set(rem.name, cached);
        if (!byShortName.has(rem.name.toLowerCase())) {
          byShortName.set(rem.name.toLowerCase(), cached);
        }
      }
    }
  } catch (err) {
    log.bot.warn({ err }, '[emojiService] read-only REST list failed');
  }
  initialized = true;
}

// ── Dynamic pool on-demand upload (with LRU eviction & optional timeout) ────

async function uploadSingleDynamic(relPath: string): Promise<CachedAppEmoji | null> {
  const client = activeClient;
  if (!client?.application?.id) return null;

  const rel = normalizeAssetRelPath(relPath);
  if (!rel) return null;

  const fixedKey = `fixed:${rel.toLowerCase()}`;
  const fixedHit = byKey.get(fixedKey);
  if (fixedHit) {
    touchUsage(fixedHit);
    return fixedHit;
  }

  const dynKey = `dynamic:${rel.toLowerCase()}`;
  const existing = byKey.get(dynKey);
  if (existing) {
    touchUsage(existing);
    return existing;
  }

  const inflight = inFlightDynamic.get(dynKey);
  if (inflight) return inflight;

  const task = (async (): Promise<CachedAppEmoji | null> => {
    const filePath = resolveLocalAssetFile(rel);
    if (!filePath) return null;

    const discordName = buildDiscordEmojiName('dynamic', dynKey);
    const alreadyRemote = byDiscordName.get(discordName);
    const encoded = await encodeImageForDiscord(filePath);

    if (alreadyRemote) {
      const entry: CachedAppEmoji = {
        key: dynKey,
        discordId: alreadyRemote.discordId,
        discordName: alreadyRemote.discordName,
        animated: alreadyRemote.animated,
        pool: 'dynamic',
        assetHash: encoded.hash,
        lastUsedAt: Date.now(),
      };
      await upsertEmojiRecord(entry);
      return entry;
    }

    return enqueueMutation(async () => {
      // Re-check inside lock
      const recheck = byKey.get(dynKey);
      if (recheck) {
        touchUsage(recheck);
        return recheck;
      }

      await evictDynamicIfNeeded(client);
      if (remoteTotalCount >= HARD_APP_EMOJI_LIMIT) {
        log.bot.warn({ dynKey, remoteTotalCount }, '[emojiService] quota full, skipping dynamic upload');
        return null;
      }

      const created = await createRemoteEmoji(client, discordName, encoded.dataUri);
      const entry: CachedAppEmoji = {
        key: dynKey,
        discordId: created.id,
        discordName: created.name,
        animated: created.animated ?? encoded.animated,
        pool: 'dynamic',
        assetHash: encoded.hash,
        lastUsedAt: Date.now(),
      };
      await upsertEmojiRecord(entry);
      return entry;
    });
  })()
    .catch((err) => {
      log.bot.warn(
        { relPath, err: err instanceof Error ? err.message : String(err) },
        '[emojiService] dynamic upload failed',
      );
      return null;
    })
    .finally(() => {
      inFlightDynamic.delete(dynKey);
    });

  inFlightDynamic.set(dynKey, task);
  return task;
}

/**
 * Ensures a list of STW asset paths are uploaded in the dynamic (or fixed) pool.
 * If `timeoutMs` is set, returns after `timeoutMs` while remaining uploads finish
 * in the background so interactive commands never stall.
 */
export async function ensureDynamicEmojis(
  assetPaths: Iterable<string | null | undefined>,
  options?: { timeoutMs?: number },
): Promise<{ ready: number; total: number }> {
  const uniqueRel = new Set<string>();
  for (const p of assetPaths) {
    if (!p) continue;
    const rel = normalizeAssetRelPath(p);
    if (rel) uniqueRel.add(rel);
  }
  if (uniqueRel.size === 0) return { ready: 0, total: 0 };

  const promises = [...uniqueRel].map((rel) => uploadSingleDynamic(rel));
  const allPromise = Promise.all(promises);

  if (options?.timeoutMs && options.timeoutMs > 0) {
    const timer = new Promise<'timeout'>((resolve) =>
      setTimeout(() => resolve('timeout'), options.timeoutMs),
    );
    const race = await Promise.race([allPromise, timer]);
    if (race === 'timeout') {
      const readyNow = [...uniqueRel].filter((rel) => Boolean(lookupByAssetPath(rel))).length;
      return { ready: readyNow, total: uniqueRel.size };
    }
    return { ready: race.filter(Boolean).length, total: uniqueRel.size };
  }

  const results = await allPromise;
  return { ready: results.filter(Boolean).length, total: uniqueRel.size };
}

/**
 * Downloads a remote icon URL (e.g. from SlurpDB) and ensures it is uploaded
 * in the dynamic LRU Application Emoji pool. Returns the formatted emoji string
 * (`<:name:id>`) or null on failure/timeout.
 */
export async function ensureDynamicEmojiFromUrl(
  rawKey: string,
  imageUrl: string,
  timeoutMs = 3_500,
): Promise<string | null> {
  const client = activeClient;
  if (!client?.application?.id || !imageUrl) return null;

  const dynKey = `dynamic:url:${rawKey.toLowerCase().replace(/[^a-z0-9_:-]/g, '_')}`;
  const existing = byKey.get(dynKey);
  if (existing) {
    touchUsage(existing);
    return formatCachedEmoji(existing);
  }

  let task = inFlightDynamic.get(dynKey);
  if (!task) {
    task = (async (): Promise<CachedAppEmoji | null> => {
      const discordName = buildDiscordEmojiName('dynamic', dynKey);
      const alreadyRemote = byDiscordName.get(discordName);
      if (alreadyRemote) {
        const entry: CachedAppEmoji = {
          key: dynKey,
          discordId: alreadyRemote.discordId,
          discordName: alreadyRemote.discordName,
          animated: alreadyRemote.animated,
          pool: 'dynamic',
          assetHash: 'url',
          lastUsedAt: Date.now(),
        };
        await upsertEmojiRecord(entry);
        return entry;
      }

      // The bot and the core share the pool, and each one only remembers its own uploads.
      const shared = await AppEmoji.findOne({ key: dynKey }).lean().catch(() => null);
      if (shared) {
        const entry: CachedAppEmoji = {
          key: dynKey,
          discordId: shared.discordId,
          discordName: shared.discordName,
          animated: Boolean(shared.animated),
          pool: 'dynamic',
          assetHash: shared.assetHash,
          lastUsedAt: Date.now(),
        };
        await upsertEmojiRecord(entry);
        return entry;
      }

      const res = await fetch(imageUrl, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) return null;
      const rawBuf = Buffer.from(await res.arrayBuffer());
      if (rawBuf.length === 0) return null;

      const sharpMod = await import('sharp');
      const pngBuf = await sharpMod.default(rawBuf)
        .resize(128, 128, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .png({ compressionLevel: 9 })
        .toBuffer();

      const dataUri = `data:image/png;base64,${pngBuf.toString('base64')}`;

      return enqueueMutation(async () => {
        const recheck = byKey.get(dynKey);
        if (recheck) {
          touchUsage(recheck);
          return recheck;
        }

        await evictDynamicIfNeeded(client);
        if (remoteTotalCount >= HARD_APP_EMOJI_LIMIT) {
          log.bot.warn({ dynKey, remoteTotalCount }, '[emojiService] quota full, skipping dynamic URL upload');
          return null;
        }

        const created = await createRemoteEmoji(client, discordName, dataUri);
        const entry: CachedAppEmoji = {
          key: dynKey,
          discordId: created.id,
          discordName: created.name,
          animated: created.animated ?? false,
          pool: 'dynamic',
          assetHash: 'url',
          lastUsedAt: Date.now(),
        };
        await upsertEmojiRecord(entry);
        return entry;
      });
    })()
      .catch((err) => {
        log.bot.warn(
          { dynKey, imageUrl, err: err instanceof Error ? err.message : String(err) },
          '[emojiService] dynamic URL upload failed',
        );
        return null;
      })
      .finally(() => {
        inFlightDynamic.delete(dynKey);
      });

    inFlightDynamic.set(dynKey, task);
  }

  // Upload keeps going in the background after the timeout; the next call hits the cache.
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); });
  const entry = await Promise.race([task, timeout]).finally(() => clearTimeout(timer));
  return entry ? formatCachedEmoji(entry) : null;
}

// ── Synchronous O(1) lookups ────────────────────────────────────────────────

export function getCoreEmojiEntry(key: string): CachedAppEmoji | null {
  const entry = byKey.get(`core:${key.toLowerCase()}`);
  if (entry) touchUsage(entry);
  return entry ?? null;
}

export function getCoreEmojiString(key: string): string | null {
  const entry = getCoreEmojiEntry(key);
  return entry ? formatCachedEmoji(entry) : null;
}

export function lookupByAssetPath(filePath: string | null | undefined): CachedAppEmoji | null {
  if (!filePath) return null;
  const rel = normalizeAssetRelPath(filePath);
  if (!rel) return null;
  const lower = rel.toLowerCase();
  const entry = byKey.get(`fixed:${lower}`) ?? byKey.get(`dynamic:${lower}`);
  if (entry) touchUsage(entry);
  return entry ?? null;
}

export function getEmojiByAssetPath(filePath: string | null | undefined, fallback = ''): string {
  const entry = lookupByAssetPath(filePath);
  return entry ? formatCachedEmoji(entry) : fallback;
}

export function getEmojiByShortName(name: string, fallback = ''): string {
  if (!name) return fallback;
  const lower = name.toLowerCase();
  const direct =
    byShortName.get(lower) ??
    byKey.get(`core:${lower}`) ??
    byDiscordName.get(name) ??
    byDiscordName.get(lower);
  if (direct) {
    touchUsage(direct);
    return formatCachedEmoji(direct);
  }
  return fallback;
}

export function getEmojiBySuffix(suffix: string, fallback = ''): string {
  if (!suffix) return fallback;
  const lower = suffix.toLowerCase();
  const direct = byShortName.get(lower);
  if (direct) {
    touchUsage(direct);
    return formatCachedEmoji(direct);
  }
  for (const [alias, entry] of byShortName) {
    if (alias.endsWith(lower)) {
      touchUsage(entry);
      return formatCachedEmoji(entry);
    }
  }
  return fallback;
}

export function getEmojiByDiscordId(id: string, fallback = ''): string {
  const entry = byDiscordId.get(id);
  if (entry) {
    touchUsage(entry);
    return formatCachedEmoji(entry);
  }
  return fallback;
}

export function getGadgetEmoji(templateId: string, fallback = ''): string {
  if (!templateId) return fallback;
  const slug = templateId.replace(/^Gadget:/i, '').toLowerCase();
  const key = slug.startsWith('g_') ? slug : `g_${slug}`;
  return getEmojiByShortName(key, fallback);
}

export function isEmojiServiceInitialized(): boolean {
  return initialized;
}

/** Resolves once the initial core + fixed pool sync has finished. */
export async function waitForFixedEmojiSync(): Promise<void> {
  if (syncInFlight) {
    await syncInFlight;
  }
}

export function getEmojiServiceStats(): {
  core: number;
  fixed: number;
  dynamic: number;
  totalCached: number;
  remoteTotal: number;
  syncingFixed: boolean;
} {
  let core = 0;
  let fixed = 0;
  let dynamic = 0;
  for (const e of byKey.values()) {
    if (e.pool === 'core') core += 1;
    else if (e.pool === 'fixed') fixed += 1;
    else dynamic += 1;
  }
  return {
    core,
    fixed,
    dynamic,
    totalCached: core + fixed + dynamic,
    remoteTotal: remoteTotalCount,
    syncingFixed: syncInFlight !== null,
  };
}
