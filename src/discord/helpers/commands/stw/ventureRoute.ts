import { progressAt, type VentureCatalog, type VentureProfile } from './ventures.ts';

export interface RouteMission {
  id: string;
  theaterId: string;
  tileIndex: number;
  power: number;
  zoneKey: string;
  missionType: string;
  missionTypeKey: string;
  is4Player: boolean;
  hasMiniBoss: boolean;
  alertGuids: string[];
  alertRewards: { itemType: string; quantity: number }[];
  raw: { difficultyInfo: string };
}

export interface Rotation {
  status: string;
  /** Language the API actually answered in. */
  lang?: string;
  nextRefresh: string;
  zones: { missions: RouteMission[] }[];
}

type Quest = VentureCatalog['quests'][string];
type Objective = Quest['objectives'][number];
export type RouteMode = 'quests' | 'xp';

const guid = (id: string) => id.replaceAll('-', '').toLowerCase();
const isXp = (item: string) => item.toLowerCase() === 'accountresource:phoenixxp_reward';

export function estimatePower(catalog: VentureCatalog, event: string, xp: number | null): number | undefined {
  const scale = catalog.power;
  const levels = catalog.seasons[event]?.levels;
  if (!levels || xp === null || !scale?.curve.Keys.length) return;
  let stats = 0;
  for (const l of levels) {
    if (l.totalXp > xp) break;
    if (!l.statGrants) return;
    for (const grant of l.statGrants) {
      if (/^stat:(fortitude|offense|resistance|technology)_phoenix$/i.test(grant.TemplateId)) stats += grant.Quantity;
    }
  }
  const score = stats * scale.fortMultiplier;
  const points = scale.curve.Keys;
  const i = points.findIndex(k => k.Time >= score);
  if (i <= 0) return Math.floor(points[i === 0 ? 0 : points.length - 1].Value);
  const a = points[i - 1], b = points[i];
  return Math.floor(a.Value + (b.Value - a.Value) * (score - a.Time) / (b.Time - a.Time));
}

// Canonical English objective text is shared by every locale. Match the generator,
// never the translated display name or a substring like "storm" for all categories.
const generators: [RegExp, RegExp][] = [
  [/fight the storm category 2/i, /_2gates(?:_|$)/i],
  [/fight the storm category 3/i, /_3gates(?:_|$)/i],
  [/fight the storm category 4/i, /_4gates(?:_|$)/i],
  [/fight the storm mission/i, /_(?:1gates?|cat1fts)(?:_|$)/i],
  [/retrieve the data/i, /_(?:rtd|retrievethedata)(?:_|$)/i],
  [/ride the lightning/i, /_(?:rtl|ltb|ridethelightning|launchtheballoon)(?:_|$)/i],
  [/eliminate and collect/i, /_eliminateandcollect(?:_|$)/i],
  [/destroy the encampments/i, /_(?:dte|destroytheencampments)(?:_|$)/i],
  [/build the radar/i, /_buildtheradargrid(?:_|$)/i],
  [/resupply/i, /_resupply(?:_|$)/i],
  [/evacuate the shelter/i, /_(?:etshelter|ets_c|evacuatetheshelter)(?:_|$)/i],
  [/rescue the survivors/i, /_(?:etsurvivors|evacuatethesurvivors)(?:_|$)/i],
  [/deliver the bomb/i, /_(?:dtb|deliverthebomb)(?:_|$)/i],
  [/survive the night/i, /_survivethenight(?:_|$)/i],
];

export function matchesMission(text: string, m: RouteMission, alert: boolean) {
  if (/^complete mission alerts/i.test(text)) return alert;
  if (/^complete a group mission/i.test(text)) return m.is4Player;
  if (/^complete a mission in /i.test(text)) return true;
  return generators.find(([description]) => description.test(text))?.[1].test(m.missionTypeKey) ?? false;
}

interface Pending {
  quest: Quest;
  objective: Objective;
  count: number;
  text: string;
  chances: number;
}

function pendingGoals(catalog: VentureCatalog, profile: VentureProfile) {
  const goals: Pending[] = [];
  for (const [id, q] of Object.entries(catalog.quests)) {
    const row = profile.quests[id];
    if (q.event !== profile.event || row?.state !== 'Active') continue;
    for (const o of q.objectives) {
      const current = row.counts[o.key.toLowerCase()] ?? 0;
      const text = catalog.locales.en[o.descriptionKey];
      if (text && current < o.count) goals.push({ quest: q, objective: o, count: current, text, chances: 0 });
    }
  }
  return goals;
}

function possible(g: Pending, m: RouteMission) {
  if (g.quest.chain === 'mission' || m.power < (g.objective.uiRating ?? 0)) return false;
  if (/mini.?boss/i.test(g.text)) return m.hasMiniBoss;
  // The endpoint does not include enemy spawns, destructibles or the exact biome.
  return ['locating', 'weapon', 'monster', 'destroy'].includes(g.quest.chain);
}

export function planRoute(catalog: VentureCatalog, profile: VentureProfile, map: Rotation,
  mode: RouteMode, powerOverride: number | undefined, now: number) {
  const season = catalog.seasons[profile.event];
  const expires = Math.min(profile.endsAt, Date.parse(map.nextRefresh));
  if (!season || !catalog.zones || map.status !== 'ok' || !(expires > now)) throw new Error('Invalid rotation');
  const stale = Object.entries(profile.quests).some(([id, q]) => q.state === 'Active' && catalog.quests[id] &&
    catalog.quests[id].event !== profile.event) && !Object.keys(profile.quests).some(id => catalog.quests[id]?.event === profile.event);
  const xp = stale ? null : profile.xp;
  const progress = xp === null ? null : progressAt(season, xp);
  const power = powerOverride ?? estimatePower(catalog, profile.event, xp);
  const claimed = profile.claimedAlerts && new Set(profile.claimedAlerts.map(guid));
  const pending = pendingGoals(catalog, profile);
  const direct = pending.filter(g => g.quest.chain === 'mission');
  const seen = new Set<string>();
  const tiles = map.zones.flatMap(zone => zone.missions).flatMap(m => {
    if (m.zoneKey !== 'Ventures' || (profile.theaterId && guid(profile.theaterId) !== guid(m.theaterId))) return [];
    const zone = catalog.zones?.[m.raw?.difficultyInfo];
    if (!zone || zone.recommended !== m.power || seen.has(m.id)) return [];
    seen.add(m.id);
    if (!power || power < zone.required || power > zone.maximum) return [];
    // Multiple alerts on one tile are aggregated. Never count a partially redeemed bundle.
    const alert = !!claimed && m.alertGuids.length > 0 && m.alertGuids.every(id => id && !claimed.has(guid(id)));
    const bonus = alert ? m.alertRewards.filter(r => isXp(r.itemType) && Number.isSafeInteger(r.quantity) && r.quantity > 0)
      .reduce((sum, r) => sum + r.quantity, 0) : 0;
    const matches = direct.filter(g => m.power >= (g.objective.uiRating ?? 0) && matchesMission(g.text, m, alert));
    for (const goal of matches) goal.chances++;
    const optional = pending.filter(g => possible(g, m));
    return [{ m, bonus, matches, optional }];
  });
  if (!seen.size) throw new Error('Map and Ventures catalog do not match');

  const routes = tiles.map(tile => {
    const { m, matches, optional, bonus } = tile;
    const finishing = [...new Set(matches.map(g => g.quest))].filter(q =>
      pending.filter(g => g.quest === q).every(g => matches.includes(g) && g.count + 1 >= g.objective.count));
    const questXp = finishing.reduce((total, q) => total + q.rewards
      .filter(r => isXp(r.TemplateId)).reduce((sum, r) => sum + r.Quantity, 0), 0);
    const next = finishing.flatMap(q => {
      const n = q.next && catalog.quests[q.next];
      return n && n.event === profile.event && n.chain === q.chain && n.stage > q.stage ? [n] : [];
    });
    const priority = matches.reduce((sum, g) => sum + 1 / g.chances, 0);
    const synergy = optional.filter(g => g.quest.chain !== 'destroy' &&
      (/mini.?boss/i.test(g.text) || /rescue survivors/i.test(g.text) && /etsurvivors|evacuatethesurvivors/i.test(m.missionTypeKey))).length;
    return { ...tile, questXp, totalXp: bonus + questXp, next, priority, synergy };
  }).filter(r => r.matches.length || r.totalXp || r.optional.length)
    .sort((a, b) =>
      (mode === 'xp' ? b.totalXp - a.totalXp : 0) ||
      b.priority - a.priority || b.next.length - a.next.length || b.totalXp - a.totalXp ||
      b.synergy - a.synergy || b.optional.length - a.optional.length ||
      Number(a.m.is4Player) - Number(b.m.is4Player) || a.m.power - b.m.power || a.m.tileIndex - b.m.tileIndex);

  return {
    routes, progress, power, estimated: powerOverride === undefined, expires,
    alertsKnown: claimed !== undefined, blocked: direct.filter(g => !g.chances), pending,
  };
}
