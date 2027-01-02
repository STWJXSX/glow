/**
 * Event reward graph catalog (Winterfest cabin presents and similar).
 *
 * Exported from the paks by the exporter (`--reward-graphs`), published by the web at
 * `/api/br/reward-graphs` and served to the bot by the core RPC `shop.rewardGraphs`.
 * In the core process this module is shadowed by core/overlay (direct web fetch).
 */

import { callCoreWithTimeout } from '#api/glowCore.ts';
import {
  isRewardGraphCatalog,
  REWARD_GRAPH_CACHE_TTL_MS,
  type RewardGraphCatalog,
} from './rewardGraphTypes.ts';

export * from './rewardGraphTypes.ts';

let cached: { catalog: RewardGraphCatalog; loadedAt: number } | null = null;
/** Last failed lookup: the catalog is missing until the exporter has the mappings, so don't ask again for a while. */
let missedAt = 0;
let inFlight: Promise<RewardGraphCatalog | null> | null = null;
const MISS_TTL_MS = 2 * 60 * 1000;
const RPC_TIMEOUT_MS = 4_000;

/** Catalog from the core (cached 10 min, misses 2 min). Returns null when it is not available: callers work without names. */
export async function loadRewardGraphCatalog(): Promise<RewardGraphCatalog | null> {
  if (cached && Date.now() - cached.loadedAt < REWARD_GRAPH_CACHE_TTL_MS) return cached.catalog;
  if (Date.now() - missedAt < MISS_TTL_MS) return cached?.catalog ?? null;
  if (inFlight) return inFlight;
  inFlight = (async () => {
    try {
      const catalog = await callCoreWithTimeout<RewardGraphCatalog>('shop.rewardGraphs', RPC_TIMEOUT_MS);
      if (!isRewardGraphCatalog(catalog)) throw new Error('no catalog');
      cached = { catalog, loadedAt: Date.now() };
      return catalog;
    } catch {
      missedAt = Date.now();
      return cached?.catalog ?? null;
    }
  })().finally(() => {
    inFlight = null;
  });
  return inFlight;
}
