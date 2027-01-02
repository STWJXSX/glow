import { SEASON_LEVEL_XP, xpRemainingForNextLevel } from '#helpers/commands/epic/profile/xpProfileHelpers.ts';
import { readBalances, readProgress } from './seasonPassClaim.ts';
import type {
  SeasonPass, SeasonPassCatalog, SeasonPassCategory, SeasonPassOffer, SeasonPassPage,
  SeasonPassRequirement, SeasonPassReward,
} from './seasonPassCatalog.ts';

export interface PassTarget {
  pass: SeasonPass;
  category: SeasonPassCategory;
  page: SeasonPassPage;
  reward: SeasonPassReward;
}

export function passTargets(catalog: SeasonPassCatalog): PassTarget[] {
  return catalog.passes.flatMap(pass => pass.categories.flatMap(category =>
    category.pages.flatMap(page => page.rewards.map(reward => ({ pass, category, page, reward })))));
}

type Items = Parameters<typeof readBalances>[0];
const key = (o: SeasonPassOffer) => o.offerId.toUpperCase();
const countRule = 'SeasonPassRequirement_RewardsOwned';

export interface GoalPlan {
  target: PassTarget;
  state: 'claimed' | 'inactive' | 'pending';
  level: number;
  needsPremium: boolean;
  unverified: boolean;
  events: string[];
  offers: Map<string, SeasonPassOffer>;
}

/** Expand requirements without invoking the claim planner or exchanging any currency. */
export function planReward(target: PassTarget, items: Items, selected: PassTarget[] = [target]): GoalPlan {
  const { pass, reward } = target;
  const preferred = new Set(selected.filter(t => t.pass === pass).map(t => key(t.reward)));
  const progress = readProgress(pass, items);
  const plan: GoalPlan = {
    target, state: !progress ? 'inactive' : progress.claimed.has(key(reward)) ? 'claimed' : 'pending',
    level: 0, needsPremium: false, unverified: false, events: [], offers: new Map(),
  };
  if (!progress || plan.state !== 'pending') return plan;
  const { premium, claimed } = progress;
  const seen = (o: SeasonPassOffer) => claimed.has(key(o)) || plan.offers.has(key(o));
  const expanded = new Set<SeasonPassCategory>();

  function add(offer: SeasonPassOffer) {
    if (seen(offer)) return;
    if (!offer.free && !premium) plan.needsPremium = true;
    if (/^\?+$/.test(offer.name ?? '')) plan.unverified = true;
    if (!Number.isSafeInteger(offer.cost) || offer.cost < 0 || (offer.cost && !offer.currency)) plan.unverified = true;
    plan.offers.set(key(offer), offer);
  }

  function gates(rules: SeasonPassRequirement[], knownCount = false) {
    for (const rule of rules) {
      switch (rule.type) {
        case 'offer': add(rule); break;
        case 'level':
          if (pass.kind === 'battle') plan.level = Math.max(plan.level, rule.level);
          else plan.unverified = true;
          break;
        case 'groupComplete': {
          const group = pass.categories.filter(c => (c.group ?? 'Default') === (rule.group ?? 'Default'));
          if (!group.length) plan.unverified = true;
          for (const c of group) {
            for (const p of c.pages) for (const r of p.rewards) include(c, p, r);
          }
          break;
        }
        case 'timed': plan.events.push(rule.eventFlag); break;
        case 'unknown':
          if (rule.class !== countRule || !knownCount) plan.unverified = true;
          break;
        default: plan.unverified = true;
      }
    }
  }

  // For a count gate, prefer available free rewards. Each chosen prerequisite
  // must satisfy its own count gate before it can count towards the next one.
  function fill(c: SeasonPassCategory, pages: SeasonPassPage[], except: SeasonPassReward, count: number) {
    const others = pages.flatMap(p => p.rewards.filter(r => key(r) !== key(except)).map(r => ({ p, r })));
    const taken = (r: SeasonPassReward) => seen(r) && !visiting.has(key(r));
    let needed = count - others.filter(({ r }) => taken(r)).length;
    while (needed > 0) {
      const next = others.filter(({ p, r }) => {
        if (seen(r)) return false;
        const onPage = p.rewards.filter(taken).length;
        if (r.requiresRestOfPage && onPage < p.rewards.length - 1) return false;
        if (onPage < (r.rewardsNeededOnPage ?? 0)) return false;
        return !r.rewardsNeededInCategory ||
          c.pages.flatMap(page => page.rewards).filter(taken).length >= r.rewardsNeededInCategory;
      }).sort(({ r: a }, { r: b }) =>
        Number(preferred.has(key(b))) - Number(preferred.has(key(a))) ||
        Number(!premium && !a.free) - Number(!premium && !b.free) || a.cost - b.cost)[0];
      if (!next) { plan.unverified = true; break; }
      include(c, next.p, next.r);
      needed = count - others.filter(({ r }) => taken(r)).length;
    }
  }

  const visiting = new Set<string>();
  function include(c: SeasonPassCategory, p: SeasonPassPage, r: SeasonPassReward) {
    if (seen(r)) return;
    visiting.add(key(r));
    add(r);
    if (!expanded.has(c)) {
      expanded.add(c);
      gates(c.requirements);
    }
    const pageCount = r.requiresRestOfPage ? p.rewards.length - 1 : r.rewardsNeededOnPage ?? 0;
    const setCount = r.rewardsNeededInCategory ?? 0;
    gates(r.requirements ?? [], pageCount > 0 || setCount > 0);
    if (pageCount) fill(c, [p], r, pageCount);
    if (setCount) fill(c, c.pages, r, setCount);
    visiting.delete(key(r));
  }
  include(target.category, target.page, reward);
  return plan;
}

/** One budget for all selected goals. Shared unlocks are paid once. */
export function passBudget(goals: GoalPlan[], items: Items) {
  const balances = readBalances(items);
  const costs = new Map<string, number>();
  const paid = new Set<string>();
  for (const goal of goals) {
    for (const [id, offer] of goal.offers) {
      const currency = offer.currency?.toLowerCase();
      const entry = goal.target.pass.templateId + '/' + id;
      if (!currency || !(offer.cost > 0) || paid.has(entry)) continue;
      paid.add(entry);
      costs.set(currency, (costs.get(currency) ?? 0) + offer.cost);
    }
  }
  return [...costs].map(([currency, cost]) => ({
    currency, cost, have: balances.get(currency) ?? 0, missing: Math.max(0, cost - (balances.get(currency) ?? 0)),
  }));
}

export interface LevelGoal { level: number; deadline?: number }

/** Shared XP is never summed across targets. The tightest pace can come from an earlier, lower goal. */
export function levelPlan(current: number, xp: number, goals: LevelGoal[], now: number, rate?: number) {
  const steps = goals.map(({ level, deadline }) => {
    const levels = Math.max(0, level - current);
    const needed = levels ? (levels - 1) * SEASON_LEVEL_XP + xpRemainingForNextLevel(xp) : 0;
    const days = deadline == null ? null : Math.max(0, (deadline - now) / 86_400_000);
    const daily = days && days > 0 ? Math.ceil(needed / days) : null;
    return { level, deadline, needed, daily, expired: days === 0 && needed > 0 };
  });
  const needed = Math.max(0, ...steps.map(s => s.needed));
  const daily = Math.max(0, ...steps.map(s => s.daily ?? 0));
  const limiting = steps.find(s => s.daily === daily && daily > 0);
  return {
    steps, needed, daily, limiting,
    minutes: rate && rate > 0 ? Math.ceil(needed * 60 / rate) : null,
    dailyMinutes: daily && rate && rate > 0 ? Math.ceil(daily * 60 / rate) : null,
  };
}
