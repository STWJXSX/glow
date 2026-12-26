import { planBasket, type Offer } from './planner.ts';
import { priceOffers, type EpicCatalog } from './catalog.ts';

export interface Deal {
  offer: Offer;
  price: number;
  missing: string[];
  credited: string[];
  savings: number | null;
  estimated: boolean;
}

export function compareDeals(a: Deal, b: Deal) {
  return a.price - b.price || b.missing.length - a.missing.length
    || (b.savings ?? 0) - (a.savings ?? 0)
    || (a.offer.ends ?? Infinity) - (b.offer.ends ?? Infinity)
    || a.offer.id.localeCompare(b.offer.id);
}

/** A shared offer is repriced even when the viewer gets no personal discount. */
export function findDeals(rows: Offer[], prices: EpicCatalog | null, owned: Set<string>, sharedId?: string) {
  const offers = priceOffers(rows, prices, owned);
  const singles = offers.filter(o => !o.bundle || o.grants.length === 1);
  const deals: Deal[] = [];
  for (const offer of offers) {
    if (sharedId && sharedId !== offer.id) continue;
    const credited = offer.grants.filter(id => owned.has(id) && (offer.discount?.credits.get(id) ?? 0) > 0);
    if (!sharedId && offer.price !== 0 && !credited.length) continue;
    const missing = offer.grants.filter(id => !owned.has(id));
    if (!missing.length) continue;

    const price = planBasket(missing, [offer], owned).total;
    const estimated = !prices || !!offer.publicOnly || !!offer.discount?.estimated;
    if (price === 0 && estimated) continue;
    if (!sharedId && price > 0 && price >= offer.price) continue;

    // Solve for the *remaining* grants only. A skin sold with a backpack is one purchase.
    const separate = planBasket(missing, singles.filter(o => o.id !== offer.id), owned);
    const comparable = !separate.missing.length && !separate.approximate && !separate.publicOnly;
    if (!sharedId && price > 0 && comparable && separate.total <= price) continue;
    deals.push({ offer, price, missing, credited,
      savings: comparable ? Math.max(0, separate.total - price) : null,
      estimated,
    });
  }
  return deals.sort(compareDeals);
}

export interface DealFilters {
  limit?: number;
  type?: string;
}

export function filterDeals(deals: Deal[], filters: DealFilters, typeOf: (id: string) => string) {
  return deals.filter(d => d.price <= (filters.limit ?? Infinity)
    && (!filters.type || d.missing.some(id => typeOf(id) === filters.type)));
}

export interface SeenPrice { id: string; price: number }

/** Remember only current offers, so a later return to the store can trigger a new alert. */
export function newDeals(
  deals: Deal[], previous: SeenPrice[], watched: Set<string>, autoFree: boolean,
) {
  const seen = new Map(previous.map(p => [p.id, p.price]));
  const notify = deals.filter(d => d.price < (seen.get(d.offer.id) ?? Infinity)
    && !(autoFree && d.offer.price === 0)
    && !d.missing.some(id => watched.has(id) || watched.has(id.slice(id.indexOf(':') + 1))));
  const current = deals.map(d => ({ id: d.offer.id, price: d.price }));
  return { notify, current };
}
