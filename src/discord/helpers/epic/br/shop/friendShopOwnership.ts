/**
 * Which of today's shop offers a friend already owns, via Epic's gift eligibility check
 * (200 = can be gifted → not owned, 403 purchase_not_allowed → owned).
 *
 * Epic rate-limits check_eligibility per source IP (measured 2026-12-18: ~200 burst,
 * ~1.6 req/s refill, shared by every account/OAuth client on that IP). So:
 *   1. the Cloudflare Worker `glow-gift-check` runs the checks from Cloudflare's IP (its own bucket);
 *   2. what the Worker can't answer goes through the stack's WARP sidecar: each of its egress IPs
 *      has its own bucket, and when the current one runs out WARP is reconnected onto the other;
 *   3. the rest falls back to the VPS IP.
 *   Every direct route (WARP IPs, VPS) is throttled by a local mirror of Epic's bucket, so we
 *   never burn a bucket blindly.
 *   4. definitive answers are cached per gifter + friend + shop rotation, so repeats are instant
 *      and a partial answer is completed on the next run. The gifter is part of the key on purpose:
 *      Epic only answers for friends, and the cache must not leak a locker to a non-friend.
 * Jam Tracks and non-giftable offers are never checked.
 */

import axios from 'axios';
import { Endpoints } from '#helpers/core/endpoints.ts';
import { log } from '#helpers/core/logger.ts';
import { warpAgent, warpCurrentIp, warpRotate } from '#helpers/core/net/warpEgress.ts';
import { isJamTrackItem, type ShopCatalog, type ShopCatalogItem } from '#helpers/epic/br/shop/shopCatalog.ts';

export type OfferOwnership = 'owned' | 'not_owned' | 'unknown';

/**
 * Whole-check failures: the answer for every offer would be the same error.
 * `rate_limited`: nothing could be checked (every route throttled) and nothing was cached.
 */
export type FriendShopFatal = 'not_friends' | 'no_profile' | 'auth' | 'blocked' | 'rate_limited';

export interface FriendShopOwnershipResult {
  /** Offers that were eligible to check (giftable, not Jam Tracks), in catalog order. */
  items: ShopCatalogItem[];
  states: Map<string, OfferOwnership>;
  fatal?: FriendShopFatal;
  /** Epic error code behind `fatal: 'blocked'`. */
  fatalCode?: string;
  /** Some offers stayed unknown (rate limit on every route). */
  partial: boolean;
  stats: { cached: number; worker: number; warp: number; vps: number; ms: number };
}

const CODE_OWNED = 'errors.com.epicgames.modules.gamesubcatalog.purchase_not_allowed';
const CODE_NOT_FRIENDS = 'errors.com.epicgames.modules.gamesubcatalog.gift_recipient_is_not_eligible_friend';
const CODE_NO_PROFILE = 'errors.com.epicgames.modules.profiles.profile_not_found';

const WORKER_CHUNK = 45; // Worker free plan: 50 subrequests per invocation
const WORKER_TIMEOUT_MS = 8_000;
const DIRECT_TIMEOUT_MS = 8_000;
const VPS_CONCURRENCY = 25;
const WARP_CONCURRENCY = 40;
/** WARP has 2 egress IPs from this host: one rotation reaches the other, a second rarely helps. */
const WARP_MAX_ROTATIONS = 2;
/** After a mostly-429 answer, skip that route for this long (bucket refills ~1.6/s). */
const ROUTE_COOLDOWN_MS = 30_000;

// Local mirror of Epic's per-IP bucket (kept a bit below the measured ~200 / ~1.6 per second).
const IP_BUCKET_CAPACITY = 180;
const IP_REFILL_PER_SEC = 1.4;

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX_ENTRIES = 1_000;

interface CacheEntry {
  states: Map<string, 'owned' | 'not_owned'>;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<FriendShopOwnershipResult>>();

class IpBucket {
  private tokens = IP_BUCKET_CAPACITY;
  private at = Date.now();

  private refill(): void {
    const now = Date.now();
    this.tokens = Math.min(IP_BUCKET_CAPACITY, this.tokens + ((now - this.at) / 1000) * IP_REFILL_PER_SEC);
    this.at = now;
  }

  available(): number {
    this.refill();
    return Math.floor(this.tokens);
  }

  take(wanted: number): number {
    const granted = Math.max(0, Math.min(wanted, this.available()));
    this.tokens -= granted;
    return granted;
  }

  /** Epic answered 429: its bucket is empty whatever ours says (shared IP, restarts…). */
  drain(): void {
    this.refill();
    this.tokens = 0;
  }
}

let workerCooldownUntil = 0;
let warpCooldownUntil = 0;
let vpsCooldownUntil = 0;
const vpsBucket = new IpBucket();
/** One bucket per WARP egress IP seen. */
const warpBuckets = new Map<string, IpBucket>();

interface RawCheck {
  offerId: string;
  status: number;
  errorCode?: string;
}

type Classified =
  | { kind: 'state'; state: 'owned' | 'not_owned' }
  | { kind: 'fatal'; fatal: FriendShopFatal; code?: string }
  | { kind: 'retry' }
  | { kind: 'unknown'; code?: string };

function classify(raw: RawCheck): Classified {
  if (raw.status === 200) return { kind: 'state', state: 'not_owned' };
  if (raw.errorCode === CODE_OWNED) return { kind: 'state', state: 'owned' };
  if (raw.errorCode === CODE_NOT_FRIENDS) return { kind: 'fatal', fatal: 'not_friends' };
  if (raw.errorCode === CODE_NO_PROFILE) return { kind: 'fatal', fatal: 'no_profile' };
  if (raw.status === 401) return { kind: 'fatal', fatal: 'auth' };
  if (raw.status === 429 || raw.status === 0 || raw.status >= 500) return { kind: 'retry' };
  return { kind: 'unknown', code: raw.errorCode };
}

function shopKeyOf(catalog: ShopCatalog): string {
  return catalog.hash || catalog.date || 'unknown';
}

function cacheKey(gifterId: string, recipientId: string, catalog: ShopCatalog): string {
  return `${gifterId}|${recipientId}|${shopKeyOf(catalog)}`;
}

function getCache(key: string): CacheEntry | null {
  const hit = cache.get(key);
  if (!hit) return null;
  if (hit.expiresAt < Date.now()) {
    cache.delete(key);
    return null;
  }
  return hit;
}

function putCache(key: string, states: Map<string, 'owned' | 'not_owned'>): void {
  if (states.size === 0) return;
  cache.delete(key);
  cache.set(key, { states, expiresAt: Date.now() + CACHE_TTL_MS });
  while (cache.size > CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** Offers worth checking for a friend: giftable, with an offer id, not Jam Tracks. */
export function friendCheckableItems(catalog: ShopCatalog): ShopCatalogItem[] {
  // Bundles are skipped: their items are also sold on their own and get checked that way.
  return catalog.items.filter((item) => item.giftable && item.offerId && !item.isBundle && !isJamTrackItem(item));
}

/** True when every checkable offer for this gifter + friend is already cached (no Epic calls needed). */
export function isFriendShopCached(gifterId: string, recipientId: string, catalog: ShopCatalog): boolean {
  const entry = getCache(cacheKey(gifterId, recipientId, catalog));
  if (!entry) return false;
  return friendCheckableItems(catalog).every((item) => entry.states.has(item.offerId));
}

/** After a successful gift the friend owns the offer — keep the cache honest without a re-check. */
export function markFriendOfferOwned(recipientId: string, catalog: ShopCatalog, offerId: string): void {
  const suffix = `|${recipientId}|${shopKeyOf(catalog)}`;
  for (const [key, entry] of cache) {
    if (key.endsWith(suffix)) entry.states.set(offerId, 'owned');
  }
}

// ── Routes ──────────────────────────────────────────────────

function workerConfig(): { url: string; secret: string } | null {
  const url = process.env.GIFT_CHECK_WORKER_URL?.trim().replace(/\/+$/, '');
  const secret = process.env.GIFT_CHECK_WORKER_SECRET?.trim();
  return url && secret ? { url, secret } : null;
}

async function workerChunk(
  cfg: { url: string; secret: string },
  accessToken: string,
  recipientId: string,
  offers: string[],
): Promise<RawCheck[]> {
  try {
    const res = await axios.post<{ results?: RawCheck[] }>(
      `${cfg.url}/check`,
      { token: accessToken, recipient: recipientId, offers },
      {
        headers: { Authorization: `Bearer ${cfg.secret}` },
        timeout: WORKER_TIMEOUT_MS,
        validateStatus: () => true,
      },
    );
    if (res.status === 200 && Array.isArray(res.data?.results)) return res.data.results;
    log.epic.warn({ status: res.status, data: res.data }, '[FriendShop] Worker answered without results');
  } catch (error: any) {
    log.epic.warn({ error: error?.message ?? error }, '[FriendShop] Worker unreachable');
  }
  // Treat the whole chunk as "retry elsewhere".
  return offers.map((offerId) => ({ offerId, status: 0 }));
}

async function viaWorker(accessToken: string, recipientId: string, offers: string[]): Promise<RawCheck[]> {
  const cfg = workerConfig();
  if (!cfg || offers.length === 0 || Date.now() < workerCooldownUntil) return [];

  const chunks: string[][] = [];
  for (let i = 0; i < offers.length; i += WORKER_CHUNK) chunks.push(offers.slice(i, i + WORKER_CHUNK));
  const results = (await Promise.all(chunks.map((c) => workerChunk(cfg, accessToken, recipientId, c)))).flat();

  const throttled = results.filter((r) => r.status === 429).length;
  if (throttled > results.length / 2) {
    workerCooldownUntil = Date.now() + ROUTE_COOLDOWN_MS;
    log.epic.info({ throttled, total: results.length }, '[FriendShop] Worker route throttled, cooling down');
  }
  return results;
}

async function directCheck(
  accessToken: string,
  recipientId: string,
  offerId: string,
  agent?: ReturnType<typeof warpAgent>,
): Promise<RawCheck> {
  try {
    const res = await axios.get(
      `${Endpoints.BR_GIFT_ELIGIBILITY}/recipient/${recipientId}/offer/${encodeURIComponent(offerId)}`,
      {
        headers: { Authorization: `bearer ${accessToken}` },
        timeout: DIRECT_TIMEOUT_MS,
        validateStatus: () => true,
        ...(agent ? { httpsAgent: agent, proxy: false as const } : {}),
      },
    );
    return { offerId, status: res.status, errorCode: (res.data as any)?.errorCode };
  } catch {
    return { offerId, status: 0 };
  }
}

/** Checks `offers` from one egress IP; stops launching new checks at the first 429. */
async function directBatch(
  accessToken: string,
  recipientId: string,
  offers: string[],
  concurrency: number,
  agent?: ReturnType<typeof warpAgent>,
): Promise<{ results: RawCheck[]; throttled: boolean }> {
  const results: RawCheck[] = [];
  let next = 0;
  let throttled = false;
  const workers = Array.from({ length: Math.min(concurrency, offers.length) }, async () => {
    while (next < offers.length && !throttled) {
      const r = await directCheck(accessToken, recipientId, offers[next++], agent);
      if (r.status === 429) throttled = true;
      results.push(r);
    }
  });
  await Promise.all(workers);
  return { results, throttled };
}

function warpBucket(ip: string): IpBucket {
  let bucket = warpBuckets.get(ip);
  if (!bucket) {
    bucket = new IpBucket();
    warpBuckets.set(ip, bucket);
  }
  return bucket;
}

/** Worth reconnecting: an IP we haven't used yet, or a known one with budget left. */
function warpHasOtherBudget(currentIp: string): boolean {
  if (warpBuckets.size < 2) return true;
  return [...warpBuckets].some(([ip, bucket]) => ip !== currentIp && bucket.available() > 0);
}

async function viaWarp(accessToken: string, recipientId: string, offers: string[]): Promise<RawCheck[]> {
  const agent = warpAgent();
  if (!agent || offers.length === 0 || Date.now() < warpCooldownUntil) return [];
  let ip = await warpCurrentIp();
  if (!ip) return [];

  const answers = new Map<string, RawCheck>();
  let remaining = offers;
  for (let rotations = 0; ; rotations++) {
    const bucket = warpBucket(ip);
    const batch = remaining.slice(0, bucket.take(remaining.length));
    if (batch.length) {
      const { results, throttled } = await directBatch(accessToken, recipientId, batch, WARP_CONCURRENCY, agent);
      for (const r of results) answers.set(r.offerId, r);
      if (throttled) bucket.drain();
      remaining = remaining.filter((offerId) => {
        const r = answers.get(offerId);
        return !r || r.status === 429;
      });
    }
    if (remaining.length === 0) break;

    // This IP is out of budget: move WARP onto the other one if that can still help.
    if (rotations >= WARP_MAX_ROTATIONS || !warpHasOtherBudget(ip)) {
      warpCooldownUntil = Date.now() + ROUTE_COOLDOWN_MS;
      log.epic.info({ ip, remaining: remaining.length }, '[FriendShop] WARP route throttled, cooling down');
      break;
    }
    const next = await warpRotate();
    if (!next) break;
    ip = next;
  }
  return [...answers.values()];
}

async function viaVps(accessToken: string, recipientId: string, offers: string[]): Promise<RawCheck[]> {
  if (offers.length === 0 || Date.now() < vpsCooldownUntil) return [];
  const allowed = offers.slice(0, vpsBucket.take(offers.length));
  if (allowed.length === 0) return [];

  const { results, throttled } = await directBatch(accessToken, recipientId, allowed, VPS_CONCURRENCY);
  if (throttled) {
    vpsBucket.drain();
    vpsCooldownUntil = Date.now() + ROUTE_COOLDOWN_MS;
    log.epic.info('[FriendShop] VPS route throttled by Epic, cooling down');
  }
  return results;
}

// ── Public API ──────────────────────────────────────────────

async function runCheck(
  accessToken: string,
  recipientId: string,
  catalog: ShopCatalog,
  key: string,
): Promise<FriendShopOwnershipResult> {
  const startedAt = Date.now();
  const items = friendCheckableItems(catalog);
  const known = new Map<string, 'owned' | 'not_owned'>(getCache(key)?.states ?? []);
  const cached = items.filter((item) => known.has(item.offerId)).length;
  const stats = { cached, worker: 0, warp: 0, vps: 0, ms: 0 };

  let pending = items.map((item) => item.offerId).filter((offerId) => !known.has(offerId));
  const unknownCodes = new Map<string, number>();
  let fatal: { fatal: FriendShopFatal; code?: string } | undefined;

  const absorb = (results: RawCheck[], route: 'worker' | 'warp' | 'vps'): void => {
    const retry = new Set<string>();
    for (const raw of results) {
      const c = classify(raw);
      if (c.kind === 'state') {
        known.set(raw.offerId, c.state);
        stats[route]++;
      } else if (c.kind === 'fatal') {
        fatal ??= { fatal: c.fatal, code: c.code };
      } else if (c.kind === 'retry') {
        retry.add(raw.offerId);
      } else {
        const code = c.code ?? `http_${raw.status}`;
        unknownCodes.set(code, (unknownCodes.get(code) ?? 0) + 1);
      }
    }
    const answered = new Set(results.map((r) => r.offerId));
    // Offers the route didn't touch (cooldown / no budget) stay pending as well.
    pending = pending.filter((offerId) => retry.has(offerId) || !answered.has(offerId));
  };

  if (pending.length) absorb(await viaWorker(accessToken, recipientId, pending), 'worker');
  if (pending.length && !fatal) absorb(await viaWarp(accessToken, recipientId, pending), 'warp');
  if (pending.length && !fatal) absorb(await viaVps(accessToken, recipientId, pending), 'vps');

  // An unrecognised 403 on (almost) every offer is a recipient-level block (e.g. gifts disabled).
  if (!fatal && known.size === 0 && unknownCodes.size === 1) {
    const [code, count] = [...unknownCodes.entries()][0];
    if (count >= Math.min(5, items.length)) fatal = { fatal: 'blocked', code };
  }

  if (!fatal && known.size === 0 && items.length > 0) fatal = { fatal: 'rate_limited' };

  if (!fatal) putCache(key, known);

  const states = new Map<string, OfferOwnership>();
  for (const item of items) states.set(item.offerId, known.get(item.offerId) ?? 'unknown');
  stats.ms = Date.now() - startedAt;

  const partial = !fatal && [...states.values()].some((s) => s === 'unknown');
  log.epic.info(
    { recipientId, offers: items.length, ...stats, partial, fatal: fatal?.fatal, unknownCodes: Object.fromEntries(unknownCodes) },
    '[FriendShop] Ownership check done',
  );

  return { items, states, partial, stats, ...(fatal ? { fatal: fatal.fatal, fatalCode: fatal.code } : {}) };
}

/**
 * Ownership of every checkable offer in `catalog` for `recipientId`, using the gifter's
 * Epic session. Concurrent calls for the same gifter + friend + shop share one run.
 */
export async function checkFriendShopOwnership(
  gifter: { accountId: string; accessToken: string },
  recipientId: string,
  catalog: ShopCatalog,
): Promise<FriendShopOwnershipResult> {
  const { accountId: gifterId, accessToken } = gifter;
  const key = cacheKey(gifterId, recipientId, catalog);
  let run = inflight.get(key);
  if (!run) {
    run = runCheck(accessToken, recipientId, catalog, key).finally(() => inflight.delete(key));
    inflight.set(key, run);
  }
  return run;
}
