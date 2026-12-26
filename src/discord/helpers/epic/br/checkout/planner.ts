/** The basket is a set of cosmetic grants, not a set of storefront rows. */
export interface Offer {
  id: string;
  name: string;
  number?: number;
  grants: string[];
  bundle: boolean;
  price: number;
  ends: number | null;
  /** A dynamic bundle can get cheaper after an earlier step in the same basket. */
  discount?: { floor: number; credits: Map<string, number>; estimated?: boolean };
  publicOnly?: boolean;
}

export interface Step {
  offer: Offer;
  price: number;
}

export interface Plan {
  steps: Step[];
  total: number;
  deadline: number | null;
}

export interface Basket extends Plan {
  owned: string[];
  missing: string[];
  savings: number | null;
  upgrade?: { offer: Offer; replaces: Offer[]; extra: number; gains: string[] };
  approximate: boolean;
  publicOnly: boolean;
}

const empty: Plan = { steps: [], total: 0, deadline: null };

function prefer(a: Plan, b: Plan): boolean {
  if (a.total !== b.total) return a.total < b.total;
  if (a.steps.length !== b.steps.length) return a.steps.length < b.steps.length;
  return (a.deadline ?? 0) > (b.deadline ?? 0);
}

function combine(a: Plan, b: Plan): Plan {
  return {
    steps: a.steps.concat(b.steps),
    total: a.total + b.total,
    deadline: a.deadline && b.deadline ? Math.min(a.deadline, b.deadline) : a.deadline ?? b.deadline,
  };
}

// A watchlist may have dozens of unrelated items. Only rows with shared grants
// can influence one another, including extras that discount a later bundle.
function components(offers: Offer[], owned: Set<string>): Offer[][] {
  const groups = new Map<string, Set<Offer>>();
  for (const offer of offers) {
    const group = new Set([offer]);
    for (const id of offer.grants) {
      if (owned.has(id)) continue;
      for (const neighbor of groups.get(id) ?? []) group.add(neighbor);
    }
    for (const row of group) {
      for (const id of row.grants) if (!owned.has(id)) groups.set(id, group);
    }
  }
  return [...new Set(groups.values())].map(group => [...group]);
}

function solve(rows: Offer[], wanted: Set<string>, owned: Set<string>, budget: { left: number }): Plan {
  const bits = new Map<string, bigint>();
  function bit(id: string) {
    if (!bits.has(id)) bits.set(id, 1n << BigInt(bits.size));
    return bits.get(id)!;
  }
  let goal = 0n;
  let start = 0n;
  const choices = rows.map(offer => {
    let mask = 0n;
    for (const id of offer.grants) {
      mask |= bit(id);
      if (owned.has(id)) start |= bit(id);
      else if (wanted.has(id)) goal |= bit(id);
    }
    const credits = Array.from(offer.discount?.credits ?? [], ([id, amount]) => ({ flag: bit(id), amount }));
    return { offer, mask, credits };
  });

  const memo = new Map<bigint, Plan>();
  const ordered = rows.some(row => row.discount);
  function visit(have: bigint): Plan {
    const need = goal & ~have;
    if (!need) return empty;
    const cached = memo.get(have);
    if (cached) return cached;
    // Without dynamic pricing all orders cost the same. Branch on a single missing grant.
    const next = ordered ? need : need & -need;
    let best: Plan | undefined;
    for (const { offer, mask, credits } of choices) {
      if (!(mask & next)) continue;
      const credit = credits.reduce((sum, c) => sum + (have & c.flag ? c.amount : 0), 0);
      const price = Math.max(offer.discount?.floor ?? 0, offer.price - credit);
      if (best && price > best.total) continue;
      // Bound work for pathological catalogs. Always finish one valid route.
      if (best && budget.left <= 0) break;
      budget.left--;
      const rest = visit(have | mask);
      const candidate = combine({ steps: [{ offer, price }], total: price, deadline: offer.ends }, rest);
      if (!best || prefer(candidate, best)) best = candidate;
    }
    // Every bit in goal comes from a row in choices.
    memo.set(have, best!);
    return best!;
  }
  return visit(start);
}

export function planBasket(
  targets: string[], offers: Offer[], owned: Set<string>, extra = 0,
): Basket {
  const all = new Set(targets);
  const wanted = new Set([...all].filter(id => !owned.has(id)));
  const relevant = offers.filter(row => row.grants.some(id => wanted.has(id)));
  const offered = new Set(relevant.flatMap(row => row.grants));
  const missing = [...wanted].filter(id => !offered.has(id));
  const budget = { left: 40_000 };
  const plans: Plan[] = [];
  let separate: number | null = 0;
  let upgrade: Basket['upgrade'];

  for (const group of components(relevant, owned)) {
    const plan = solve(group, wanted, owned, budget);
    plans.push(plan);
    const singles = group.filter(row => !row.bundle);
    const individual = new Set(singles.flatMap(row => row.grants));
    if (group.some(row => row.grants.some(id => wanted.has(id) && !individual.has(id)))) {
      separate = null;
    } else if (separate !== null) {
      separate += solve(singles, wanted, owned, budget).total;
    }

    // Optional upsell only when a single bundle can replace the whole component.
    // Keep the cheapest plan untouched and show precisely what the extra buys.
    if (!extra) continue;
    const grants = new Set(plan.steps.flatMap(step => step.offer.grants));
    for (const offer of group) {
      if (!offer.bundle || ![...grants].every(id => owned.has(id) || offer.grants.includes(id))) continue;
      const gains = offer.grants.filter(id => !grants.has(id) && !owned.has(id));
      if (!gains.length) continue;
      const delta = solve([offer], wanted, owned, budget).total - plan.total;
      if (delta < 0 || delta > extra) continue;
      if (!upgrade || gains.length > upgrade.gains.length ||
          (gains.length === upgrade.gains.length && delta < upgrade.extra)) {
        upgrade = { offer, replaces: plan.steps.map(step => step.offer), extra: delta, gains };
      }
    }
  }
  // Independent groups may be reordered without losing any personalized discounts.
  const best = plans.sort((a, b) => (a.deadline ?? Infinity) - (b.deadline ?? Infinity)).reduce(combine, empty);
  const approximate = budget.left <= 0;
  const publicOnly = relevant.some(o => o.publicOnly);
  return {
    ...best, missing, owned: [...all].filter(id => owned.has(id)), upgrade, approximate, publicOnly,
    savings: separate === null || approximate || publicOnly ? null : Math.max(0, separate - best.total),
  };
}
