interface PremiumCheckCache {
  checksDisabled: boolean;
  bypassUntil: number | null;
  graceScanPending: boolean;
  durationLabel: string | null;
}

export const DEFAULT_CACHE: PremiumCheckCache = {
  checksDisabled: false,
  bypassUntil: null,
  graceScanPending: false,
  durationLabel: null,
};

export const premiumCheckCache: PremiumCheckCache = { ...DEFAULT_CACHE };

/** True when premium requirements should be skipped (env, dev, or DB bypass). */
export function isPremiumCheckBypassed(): boolean {
  if (process.env.PREMIUM_CHECK === 'false') return true;
  if (process.env.NODE_ENV === 'development') return true;

  if (!premiumCheckCache.checksDisabled) return false;
  if (premiumCheckCache.bypassUntil === null) return true;
  return Date.now() < premiumCheckCache.bypassUntil;
}
