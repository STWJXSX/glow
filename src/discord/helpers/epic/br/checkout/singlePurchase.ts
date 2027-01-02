/** Price of one cosmetic of today's shop for an account, and its purchase at exactly that price. */

import { callCoreWithTimeout } from '#api/glowCore.ts';
import type { SupportedLanguage } from '#helpers/locales/index.ts';
import { checkout } from './checkout.ts';

export type Account = { accountId: string; accessToken: string };

export interface Quote {
  offerId: string;
  name: string;
  /** It comes with other things: a bundle, or the outfit of a back bling. */
  bundle: boolean;
  price: number;
  balance: number;
}
/** `unverified`: Epic did not confirm the price for this account, so it is not offered. */
export type QuoteResult = { state: 'ready'; quote: Quote } | { state: 'owned' | 'gone' | 'unverified' };
export type PurchaseResult = 'done' | 'changed' | 'owned' | 'gone' | 'short' | 'unverified' | 'failed';

export async function quoteCosmetic(userId: string, language: SupportedLanguage, cosmeticId: string, account: Account): Promise<QuoteResult> {
  const { selection, basket, funds, fallback } = await checkout(
    { userId, language, source: 'manual', input: cosmeticId, reserve: 0, extra: 0 }, account,
  );
  if (!selection.targets.length || basket.missing.length) return { state: 'gone' };
  if (basket.owned.length === selection.targets.length) return { state: 'owned' };
  const [step] = basket.steps;
  if (fallback || !funds || !step || basket.steps.length !== 1 || step.offer.publicOnly || step.offer.discount?.estimated) {
    return { state: 'unverified' };
  }
  const { id, name, grants } = step.offer;
  return { state: 'ready', quote: { offerId: id, name, bundle: step.offer.bundle || grants.length > 1, price: step.price, balance: funds.balance } };
}

/** One purchase at a time for each account: a second click cannot buy again. */
const buying = new Set<string>();

/** Buys what the user confirmed. If the offer or the price is not the same any more, it buys nothing. */
export async function buyCosmetic(
  userId: string, language: SupportedLanguage, cosmeticId: string, account: Account, confirmed: Quote,
): Promise<PurchaseResult> {
  if (buying.has(account.accountId)) return 'failed';
  buying.add(account.accountId);
  try {
    const now = await quoteCosmetic(userId, language, cosmeticId, account);
    if (now.state !== 'ready') return now.state;
    if (now.quote.offerId !== confirmed.offerId || now.quote.price !== confirmed.price) return 'changed';
    if (now.quote.balance < now.quote.price) return 'short';
    const answer = await callCoreWithTimeout<{ ok: boolean; errorCode?: string }>(
      'buy.purchase', 60_000, account.accountId, account.accessToken, now.quote.offerId, now.quote.price,
    ).catch(() => null);
    if (answer?.ok) return 'done';
    if (answer?.errorCode?.endsWith('not_enough_mtx')) return 'short';
    // Epic may have completed it although the answer got lost: the locker decides.
    const after = await quoteCosmetic(userId, language, cosmeticId, account).catch(() => null);
    return after?.state === 'owned' ? 'done' : 'failed';
  } finally {
    buying.delete(account.accountId);
  }
}
