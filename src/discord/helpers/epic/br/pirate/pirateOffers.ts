/** Everything the Pirate Shop covers today and the account does not own yet, without asking twice for the same item. */

import { ensureSlurpCatalog, getSlurpCosmeticByIdSync, getSlurpLocalizedName } from '#helpers/core/slurpdbApi.ts';
import type { SupportedLanguage } from '#helpers/locales/languages.ts';
import { currentShop, shopAccount } from '#helpers/epic/br/checkout/checkout.ts';
import type { EpicCatalog, ShopSnapshot } from '#helpers/epic/br/checkout/catalog.ts';

export const PIRATE_KINDS = ['bundles', 'outfits', 'emotes', 'music', 'others'] as const;
export type PirateKind = (typeof PIRATE_KINDS)[number];

export interface PirateOffer {
  offerId: string;
  name: string;
  kind: PirateKind;
  /** Usual price in V-Bucks. Only shown: it is never sent to Epic. */
  price: number;
  /** Cosmetics it gives. */
  grants: string[];
}

type RawEntry = NonNullable<EpicCatalog['storefronts'][number]['catalogEntries']>[number] & {
  meta?: Record<string, unknown>;
  metaInfo?: { key: string; value: unknown }[];
  requirements?: { requirementType?: string; requiredId?: string }[];
};

const isExcluded = (entry: RawEntry) =>
  [entry.meta?.DelilahShopExcluded, ...(entry.metaInfo ?? []).filter((info) => info.key === 'DelilahShopExcluded').map((info) => info.value)]
    .some((value) => String(value).toLowerCase() === 'true');

const paidWithVbucks = (entry: RawEntry) => (entry.dynamicBundleInfo
  ? entry.dynamicBundleInfo.currencyType === 'MtxCurrency'
  : !!entry.prices?.length && entry.prices.every((price) => price.currencyType === 'MtxCurrency'));

function kindOf(grants: string[], bundle: boolean): PirateKind {
  if (bundle) return 'bundles';
  if (grants.some((id) => id.startsWith('athenacharacter:'))) return 'outfits';
  if (grants[0]!.startsWith('athenadance:')) return 'emotes';
  return grants[0]!.startsWith('sparkssong:') ? 'music' : 'others';
}

/** Bundles first (the biggest ones before), then only what no bundle includes. */
function withoutRepeats(offers: PirateOffer[], owned: ReadonlySet<string>): PirateOffer[] {
  const covered = new Set(owned);
  const byPrice = (a: PirateOffer, b: PirateOffer) => b.price - a.price || a.name.localeCompare(b.name);
  const pick = (list: PirateOffer[]) => list.filter((offer) => {
    if (offer.grants.every((id) => covered.has(id))) return false;
    for (const id of offer.grants) covered.add(id);
    return true;
  });
  const bySize = (a: PirateOffer, b: PirateOffer) => b.grants.length - a.grants.length || byPrice(a, b);
  return [
    ...pick(offers.filter((offer) => offer.kind === 'bundles').sort(bySize)).sort(byPrice),
    ...pick(offers.filter((offer) => offer.kind !== 'bundles').sort(bySize)).sort(byPrice),
  ];
}

/** `skip`: offers Epic already refused, so what they include is asked for on its own. */
export function pirateOffers(
  shop: ShopSnapshot, catalog: EpicCatalog, owned: ReadonlySet<string>, lang: SupportedLanguage,
  { now = Date.now(), skip = new Set() }: { now?: number; skip?: ReadonlySet<string> } = {},
): PirateOffer[] {
  if (shop.stale || shop.date !== new Date(now).toISOString().slice(0, 10)) throw new Error('Shop not current');
  const live = new Map<string, RawEntry>();
  for (const store of catalog.storefronts) {
    if (!/^BR(Daily|Weekly)Storefront$/.test(store.name)) continue;
    for (const entry of store.catalogEntries ?? []) live.set(entry.offerId, entry);
  }
  const offers = new Map<string, PirateOffer>();
  for (const row of shop.entries) {
    const entry = live.get(row.offerId);
    if (!entry || skip.has(row.offerId) || isExcluded(entry) || !paidWithVbucks(entry)) continue;
    if (row.outDate && !(Date.parse(row.outDate) > now)) continue;
    const grants = (row.templateIds ?? []).map((id) => id.toLowerCase()).filter((id) => !/^(dynamicbundle|cosmeticvarianttoken):/.test(id));
    if (!grants.length || grants.every((id) => owned.has(id))) continue;
    if (entry.requirements?.some((rule) => rule.requirementType === 'DenyOnItemOwnership' && owned.has(rule.requiredId?.toLowerCase() ?? ''))) continue;
    const bundle = !!row.isBundle || !!entry.dynamicBundleInfo;
    const cosmetic = bundle ? null : getSlurpCosmeticByIdSync(grants[0]!);
    offers.set(row.offerId, {
      offerId: row.offerId,
      name: row.title?.[lang.toLowerCase()] || (cosmetic && getSlurpLocalizedName(cosmetic, lang)) || row.title?.en || grants[0]!.split(':')[1]!,
      kind: kindOf(grants, bundle),
      price: row.price?.final ?? 0,
      grants,
    });
  }
  return withoutRepeats([...offers.values()], owned);
}

/** Reads the shop and the account. Null when Epic does not give its prices. */
export async function loadPirateOffers(
  account: { accountId: string; accessToken: string }, lang: SupportedLanguage, skip?: ReadonlySet<string>,
): Promise<PirateOffer[] | null> {
  const [shop, { prices, owned }] = await Promise.all([
    currentShop(lang), shopAccount(account), ensureSlurpCatalog().catch(() => null),
  ]);
  return prices && pirateOffers(shop, prices, owned, lang, skip ? { skip } : {});
}
