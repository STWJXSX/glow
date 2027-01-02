/**
 * Estimated shop price of a cosmetic, in V-Bucks. Only what was sold in the item shop has a value:
 * battle pass, promo and quest items cost nothing here. Shop prices barely move within a type and
 * rarity, so the usual one is used; checked against real offers, the total was about 3% off.
 */

import type { SlurpCosmetic } from '#helpers/core/slurpdbApi.ts';

type Prices = Partial<Record<string, number>> & { default: number };

/** By catalog type. Back blings come with their outfit, and the rest is mostly sold in bundles. */
const PRICES: Record<string, Prices> = {
  outfit: { legendary: 2000, epic: 1500, rare: 1200, default: 800 },
  pickaxe: { legendary: 1500, epic: 1200, rare: 800, default: 500 },
  glider: { legendary: 1500, epic: 1200, rare: 800, default: 500 },
  emote: { legendary: 800, epic: 500, rare: 500, default: 200 },
  wrap: { legendary: 500, epic: 500, rare: 500, default: 300 },
  kicks: { default: 800 },
  sidekick: { default: 1200 },
};
const SERIES_EMOTE = 500;

export function estimateShopPrice(item: Pick<SlurpCosmetic, 'type' | 'rarity' | 'series' | 'source'> | null): number {
  const prices = item?.source === 'ItemShop' ? PRICES[item.type.toLowerCase()] : undefined;
  if (!item || !prices) return 0;
  if (prices === PRICES.emote && item.series) return SERIES_EMOTE;
  return prices[item.rarity?.toLowerCase() ?? ''] ?? prices.default;
}
