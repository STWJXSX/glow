/** Pirate Shop state of an account, read from its common_core profile. */

import { composeMCP } from '#helpers/epic/utils/mcp.ts';
import type { Profile } from '#helpers/epic/br/checkout/funds.ts';

export interface PirateAccount { accountId: string; accessToken: string }

export interface PirateStatus {
  /** templateIds of the tokens in the account, as Epic stores them. */
  tokens: string[];
  /** End of the active period in ms; null when the shop is not open. */
  until: number | null;
  /** Every V-Buck in the account, whatever platform it belongs to. */
  vbucks: number;
}

const TOKEN = /^token:delilahshoptoken\d{4}$/i;
export const isPirateToken = (id: unknown): id is string => typeof id === 'string' && TOKEN.test(id);
/** "2027" out of "Token:delilahshoptoken2027". */
export const tokenYear = (id: string) => id.slice(-4);

export function parsePirateStatus(profile: Profile, now = Date.now()): PirateStatus {
  const tokens: string[] = [];
  let vbucks = 0;
  for (const item of Object.values(profile.items)) {
    const id = item.templateId ?? '';
    if (/^currency:mtx/i.test(id)) {
      // An unreadable wallet must stop everything: it is what proves nothing was spent.
      if (!Number.isSafeInteger(item.quantity)) throw new Error('Invalid wallet');
      vbucks += item.quantity!;
    } else if (isPirateToken(id) && (item.quantity ?? 1) > 0) tokens.push(id);
  }
  const purchases = (profile.stats.attributes as Record<string, any>).in_app_purchases;
  const until = Date.parse(purchases?.purchaseProcessingOverride?.delilahShopUntil ?? '');
  return { tokens: tokens.sort(), until: until > now ? until : null, vbucks };
}

export async function loadPirateStatus(account: PirateAccount): Promise<PirateStatus> {
  const response = await composeMCP({
    accountId: account.accountId, accessToken: account.accessToken, profile: 'common_core',
    operation: 'QueryProfile', timeout: 12_000, logError: false,
  });
  const profile = response.profileChanges?.find((change) => change.profile)?.profile;
  if (!profile?.items || !profile.stats?.attributes) throw new Error('Incomplete profile');
  return parsePirateStatus(profile);
}
