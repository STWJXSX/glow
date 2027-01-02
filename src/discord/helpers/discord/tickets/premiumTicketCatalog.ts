/** Mirror of web/src/domain/shared/premiumCatalog.ts for tickets (Monthly €4 / Annual €20 / Lifetime €35). */

export type ProductTier = 'premium';
export type BillingPeriod = 'monthly' | 'annual' | 'lifetime';

export const MONTHLY_BASE_PRICE_EUR = 4;
export const ANNUAL_PRICE_EUR = 20;
export const LIFETIME_PRICE_EUR = 35;
export const MONTHLY_DISCOUNT_FROM_MONTH = 12;
export const DAYS_PER_MONTH = 30;
export const DAYS_PER_YEAR = 365;

export const ACTIVE_PLAN_IDS = [
  'premium_monthly',
  'premium_annual',
  'premium_lifetime',
] as const;

export const PLAN_IDS = ACTIVE_PLAN_IDS;

export type PremiumPlanId = (typeof ACTIVE_PLAN_IDS)[number];

export const PLAN_MONTHS: Record<PremiumPlanId, number | null> = {
  premium_monthly: 1,
  premium_annual: 12,
  premium_lifetime: null,
};

export const PLAN_DURATION_DAYS: Record<PremiumPlanId, number | null> = {
  premium_monthly: DAYS_PER_MONTH,
  premium_annual: DAYS_PER_YEAR,
  premium_lifetime: null,
};

export const PLAN_PRICE_EUR: Record<PremiumPlanId, number> = {
  premium_monthly: MONTHLY_BASE_PRICE_EUR,
  premium_annual: ANNUAL_PRICE_EUR,
  premium_lifetime: LIFETIME_PRICE_EUR,
};

export const PLAN_LABELS: Record<string, string> = {
  premium_monthly: 'Premium · Monthly',
  premium_annual: 'Premium · Annual',
  premium_lifetime: 'Premium · Lifetime',
  basic_monthly: 'Basic Monthly (legacy)',
  basic_annual: 'Basic Annual (legacy)',
  pro_monthly: 'Pro Monthly (legacy)',
  pro_annual: 'Pro Annual (legacy)',
  ultimate_monthly: 'Ultimate Monthly (legacy)',
  ultimate_annual: 'Ultimate Annual (legacy)',
  ultimate_lifetime: 'Ultimate Lifetime (legacy)',
  monthly: 'Monthly (legacy)',
  yearly: 'Annual (legacy)',
  immortal: 'Lifetime (legacy)',
};

const LEGACY_ANNUAL_PLANS = new Set(['basic_annual', 'pro_annual', 'ultimate_annual', 'yearly']);

export function isPremiumPlanId(value: string): value is PremiumPlanId {
  return (ACTIVE_PLAN_IDS as readonly string[]).includes(value);
}

export function planToProductTier(_planId: PremiumPlanId | string): ProductTier {
  return 'premium';
}

export function getPlanLabel(planId: string): string {
  return PLAN_LABELS[planId] ?? planId;
}

export function getPlanExpiresAt(planId: PremiumPlanId | string): Date | null {
  if (LEGACY_ANNUAL_PLANS.has(planId)) {
    return new Date(Date.now() + DAYS_PER_YEAR * 24 * 60 * 60 * 1000);
  }
  const resolved = resolvePlanId(planId);
  if (!resolved) return null;
  const days = PLAN_DURATION_DAYS[resolved];
  if (days === null) return null;
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
}

export function resolvePlanId(plan: string): PremiumPlanId | null {
  if (isPremiumPlanId(plan)) return plan;
  const legacy: Record<string, PremiumPlanId> = {
    basic_monthly: 'premium_monthly',
    pro_monthly: 'premium_monthly',
    ultimate_monthly: 'premium_monthly',
    monthly: 'premium_monthly',
    basic_annual: 'premium_annual',
    pro_annual: 'premium_annual',
    ultimate_annual: 'premium_annual',
    yearly: 'premium_annual',
    annual: 'premium_annual',
    ultimate_lifetime: 'premium_lifetime',
    immortal: 'premium_lifetime',
    lifetime: 'premium_lifetime',
  };
  return legacy[plan] ?? null;
}
