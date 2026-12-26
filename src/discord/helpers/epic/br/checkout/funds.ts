import { translate, type SupportedLanguage } from '#helpers/locales/index.ts';
import { rewardsIndex } from '#helpers/epic/stw/questRewards.ts';
import { translateStwQuestName } from '#helpers/epic/stw/shop/stwShopTranslations.ts';
import { resolveFounderEditionFromQuests } from '#managers/images/stw/resources/resourcesParser.ts';
import { availablePassVbucks } from '../seasonPasses/seasonPassClaim.ts';
import type { SeasonPassCatalog } from '../seasonPasses/seasonPassCatalog.ts';

export interface Profile {
  items: Record<string, { templateId?: string; quantity?: number; attributes?: Record<string, unknown> }>;
  stats: { attributes: {
    current_mtx_platform?: string;
    mtx_platform?: string;
    book_level?: number;
    level?: number;
    mission_alert_redemption_record?: { claimData?: { missionAlertId: string }[] };
  } };
}

export interface Missions {
  status: string;
  nextRefresh: string;
  zones: { missions: {
    id: string;
    zone: string;
    power: number;
    missionType: string;
    tileIndex: number;
    alertGuids: string[];
    alertRewards: { itemType: string; quantity: number }[];
  }[] }[];
}

const sharedPlatforms = new Set([
  'epicpc', 'epic', 'psn', 'xbl', 'live', 'android', 'epicandroid',
  'samsung', 'googleplay', 'iosappstore', 'shared',
]);

export function wallet(profile: Profile) {
  const stats = profile.stats.attributes;
  const platform = stats.current_mtx_platform || stats.mtx_platform || 'EpicPC';
  const current = platform.toLowerCase();
  let balance = 0;
  let excluded = 0;
  for (const item of Object.values(profile.items)) {
    const id = item.templateId?.toLowerCase();
    if (!id || !/^currency:mtx(giveaway|purchased|complimentary|purchasebonus)$/.test(id)) continue;
    const source = String(item.attributes?.platform || 'EpicPC').toLowerCase();
    const amount = item.quantity;
    if (typeof amount !== 'number' || !Number.isSafeInteger(amount)) throw new Error('Invalid wallet');
    // Earned currency follows the account. Purchased Switch and Korean PC funds are separate.
    if (id === 'currency:mtxgiveaway' || source === current ||
        (sharedPlatforms.has(source) && sharedPlatforms.has(current))) balance += amount;
    else excluded += amount;
  }
  return { platform, balance, excluded };
}

export interface Opportunity {
  kind: 'daily' | 'claim' | 'alert' | 'pass';
  label: string;
  amount: number | null;
  deadline?: number;
}

export interface Forecast {
  income: Opportunity[];
  problems: ('campaign' | 'founder' | 'alerts' | 'passes')[];
}

export function founder(campaign: Profile): boolean {
  return !!resolveFounderEditionFromQuests(campaign.items);
}

function pendingAlerts(campaign: Profile, missions: Missions, deadline: number): Opportunity[] {
  const claims = campaign.stats.attributes.mission_alert_redemption_record?.claimData ?? [];
  const claimed = new Set(claims.map(c => c.missionAlertId.toLowerCase()));
  const opportunities: Opportunity[] = [];
  const seen = new Set<string>();
  for (const zone of missions.zones) {
    for (const m of zone.missions) {
      // The public API merges all alerts on a tile. A partial redemption
      // cannot be assigned to a specific reward reliably.
      const ids = m.alertGuids.map(id => id.toLowerCase()).filter(Boolean);
      if (!ids.length || seen.has(m.id) || ids.some(id => claimed.has(id) || seen.has(id))) continue;
      const amount = m.alertRewards
        .filter(r => /^accountresource:currency_mtxswap$/i.test(r.itemType))
        .reduce((sum, r) => sum + r.quantity, 0);
      if (!Number.isSafeInteger(amount) || amount <= 0) continue;
      seen.add(m.id);
      ids.forEach(id => seen.add(id));
      opportunities.push({
        kind: 'alert', label: `${m.zone}, ${m.missionType} (PL ${m.power}, #${m.tileIndex})`,
        amount, deadline,
      });
    }
  }
  return opportunities;
}

export function forecast(
  athena: Profile, campaign: Profile | null, missions: Missions | null, passes: SeasonPassCatalog | null,
  lang: SupportedLanguage, now: number, shopDeadline: number | null,
): Forecast {
  const income: Opportunity[] = [];
  const problems: Forecast['problems'] = [];
  const until = shopDeadline ?? Infinity;
  if (!campaign) problems.push('campaign');
  else if (!founder(campaign)) problems.push('founder');
  else {
    const seen = new Set<string>();
    for (const item of Object.values(campaign.items)) {
      const key = item.templateId?.toLowerCase();
      const state = item.attributes?.quest_state;
      if (!key?.startsWith('quest:daily_') || seen.has(key) || (state !== 'Active' && state !== 'Completed')) continue;
      const reward = rewardsIndex.get(key)?.find(r => r.templateId.toLowerCase() === 'accountresource:currency_mtxswap');
      if (!reward || reward.quantity <= 0) continue;
      seen.add(key);
      income.push({ kind: state === 'Completed' ? 'claim' : 'daily',
        label: translateStwQuestName(key, lang), amount: reward.quantity });
    }
    const reset = Date.parse(missions?.nextRefresh ?? '');
    if (missions?.status === 'ok' && reset > now) {
      income.push(...pendingAlerts(campaign, missions, Math.min(reset, until)));
    } else problems.push('alerts');
  }
  if (!passes) problems.push('passes');
  else {
    const stats = athena.stats.attributes;
    for (const reward of availablePassVbucks(passes, athena.items, stats.book_level ?? stats.level ?? 0)) {
      income.push({ kind: 'pass', label: translate('checkout.passPage', lang, { set: reward.set, page: reward.page }), amount: reward.quantity });
    }
  }
  // Prefer rewards that only need claiming, then the expiring alerts.
  const order = { claim: 0, pass: 1, alert: 2, daily: 3 };
  income.sort((a, b) => order[a.kind] - order[b.kind] || (b.amount ?? 0) - (a.amount ?? 0));
  return { income, problems };
}

/** Claim earned rewards first. Pick the fewest additional objectives and
 * prefer an expiring alert when it can cover the gap on its own. */
export function fundingRoute(income: Opportunity[], gap: number): Opportunity[] {
  const route: Opportunity[] = [];
  const play: Opportunity[] = [];
  for (const option of income) {
    if (gap <= 0) break;
    if (option.kind === 'alert' || option.kind === 'daily') play.push(option);
    else {
      route.push(option);
      gap -= option.amount ?? 0;
    }
  }
  while (play.length && gap > 0) {
    const covers = play.findIndex(o => (o.amount ?? 0) >= gap);
    const index = covers >= 0 ? covers : play.reduce((best, o, i) =>
      (o.amount ?? 0) > (play[best].amount ?? 0) ? i : best, 0);
    const [option] = play.splice(index, 1);
    route.push(option);
    gap -= option.amount ?? 0;
  }
  return route;
}
