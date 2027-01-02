/** Fortnite Crew subscription of an account, read from its common_core profile. */

import { composeMCP } from '#helpers/epic/utils/mcp.ts';
import type { Profile } from '#helpers/epic/br/checkout/funds.ts';

/** Only the ones bought from Epic can be changed with an Epic session. */
export const EPIC_STORE = 'EpicPurchasingService';

export interface CrewStatus {
  /** Epic's id, needed to change it. */
  id: string;
  active: boolean;
  /** End of the paid period, in ms. It is also when it is charged again if it renews. */
  end: number;
  /** null when Epic reports a state we do not know. */
  autoRenew: boolean | null;
  /** Next monthly rewards, in ms. */
  nextRewards: number | null;
  /** Store where it was bought, with Epic's name. */
  store: string;
  /** When Epic last updated all this, in ms. The profile is a copy: a change made on its website shows later. */
  refreshed: number | null;
  /** The renewal payment failed and is being tried again. */
  retrying: boolean;
}

/** Answer of `crew.cancelRenewal`. `pending`: Epic accepted it but the account does not show it yet. */
export type CrewCancelResult = 'done' | 'pending' | 'throttled' | 'failed';

const RENEW: Record<string, boolean> = { AutoRenewEnabled: true, AutoRenewDisabled: false };

/** The subscription that lasts longest, or null if the account never had one. */
export function parseCrewStatus(profile: Profile, now = Date.now()): CrewStatus | null {
  const list = (profile.stats.attributes as Record<string, any>).subscriptions;
  const found = (Array.isArray(list) ? list : []).flatMap((entry: any): CrewStatus[] => {
    const end = Date.parse(entry?.subscriptionEndDate ?? '');
    if (!Number.isFinite(end)) return [];
    const refreshed = Date.parse(entry.lastStatusRefresh ?? '');
    const nextRewards = Date.parse(entry.nextRewardDate ?? '');
    return [{
      id: String(entry.uniqueSubscriptionId ?? ''), active: end > now, end, autoRenew: RENEW[entry.autoRenewState] ?? null,
      nextRewards: Number.isFinite(nextRewards) ? nextRewards : null,
      refreshed: Number.isFinite(refreshed) ? refreshed : null,
      store: String(entry.appStore ?? ''), retrying: entry.isRetryingRenewal === true,
    }];
  });
  return found.sort((a, b) => b.end - a.end)[0] ?? null;
}

export async function loadCrewStatus(account: { accountId: string; accessToken: string }): Promise<CrewStatus | null> {
  const response = await composeMCP({
    accountId: account.accountId, accessToken: account.accessToken, profile: 'common_core',
    operation: 'QueryProfile', timeout: 12_000, logError: false,
  });
  const profile = response.profileChanges?.find((change) => change.profile)?.profile;
  if (!profile?.stats?.attributes) throw new Error('Incomplete profile');
  return parseCrewStatus(profile);
}
