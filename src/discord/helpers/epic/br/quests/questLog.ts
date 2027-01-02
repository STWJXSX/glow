/**
 * Quests of an account in every mode of Fortnite. Its `athena` profile has the ids and the progress;
 * SlurpDB (`/api/br/quests`) knows the text, the goal, the XP and the tab of each one.
 */

import { composeMCP } from '#helpers/epic/utils/mcp.ts';
import type { Profile } from '#helpers/epic/br/checkout/funds.ts';
import { fetchSlurpJson } from '#helpers/core/slurpdbApi.ts';
import { fetchEosQuestProgress } from '#helpers/epic/br/quests/questProgress.ts';

/** Quests that count in several modes, and the ones without a tab. */
export const SEVERAL_MODES = 'several';
export const NO_TAB = 'other';
/** Battle Royale goes first; the others, in the order of the game. */
const FIRST_MODE = 'qpd_br';

/** Answer of `/api/br/quests`. */
export interface QuestCatalogView {
  modes: Array<{ id: string; name: string }>;
  categories: Array<{ id: string; name: string; refreshHour?: number; endsAt?: string }>;
  quests: Array<{
    id: string;
    text: string;
    mode: string | null;
    category: string | null;
    section: string | null;
    objectives: Array<{ id: string; count: number; text?: string }>;
    need?: number;
    xp: number;
    cosmetics: string[];
    sort: number;
  }>;
  /** End date of each bundle of quests. */
  bundles: Record<string, string>;
}

export interface Quest {
  id: string;
  text: string;
  section: string | null;
  done: boolean;
  value: number;
  goal: number;
  /** What is left of a quest made of several different things. */
  missing: string[];
  xp: number;
  cosmetics: string[];
  /** When it goes away, in ms. */
  end: number | null;
  /** Pinned/tracked in the Fortnite HUD (EOS quest v3). */
  tracked?: boolean;
}
export interface QuestTab {
  id: string;
  /** Empty when Epic gives none. */
  name: string;
  /** When its quests are replaced by new ones, in ms. Only the daily ones. */
  renews: number | null;
  /** Pending first, in the order of the game. */
  quests: Quest[];
}
export interface QuestMode { id: string; name: string; tabs: QuestTab[] }

/** The quests could not be named: SlurpDB did not answer. */
export class QuestCatalogError extends Error {}

type Attributes = Record<string, any>;

const shortId = (templateId: string) => templateId.slice(templateId.indexOf(':') + 1).toLowerCase();

/** Quests of the profile by id, with the id of their bundle. */
export function readQuestItems(profile: Profile): Map<string, { itemId: string; attributes: Attributes; bundle: string | null }> {
  const items = profile.items as Record<string, { templateId: string; attributes?: Attributes } | undefined>;
  const quests = new Map<string, { itemId: string; attributes: Attributes; bundle: string | null }>();
  for (const [itemId, item] of Object.entries(items)) {
    if (!item?.templateId.startsWith('Quest:')) continue;
    const attributes = item.attributes ?? {};
    const bundle = items[attributes.challenge_bundle_id]?.templateId;
    quests.set(shortId(item.templateId), { itemId, attributes, bundle: bundle ? shortId(bundle) : null });
  }
  return quests;
}

function progress(quest: QuestCatalogView['quests'][number], attributes: Attributes) {
  const saved = new Map(Object.entries(attributes).map(([key, value]) => [key.toLowerCase(), Number(value) || 0]));
  const parts = quest.objectives.map(({ id, count, text }) => {
    const goal = Math.max(1, count);
    return { goal, text, value: Math.min(goal, saved.get(`completion_${id.toLowerCase()}`) ?? 0) };
  });
  const need = Math.min(parts.length, quest.need || parts.length);
  // One thing to do, or any of several: the one that is closest.
  if (need <= 1) {
    const best = parts.reduce<{ value: number; goal: number }>((a, b) => (b.value / b.goal > a.value / a.goal ? b : a), parts[0] ?? { value: 0, goal: 1 });
    return { value: best.value, goal: best.goal, missing: [] };
  }
  const left = parts.filter((part) => part.value < part.goal);
  return {
    value: Math.min(need, parts.length - left.length), goal: need,
    missing: need < parts.length ? [] : [...new Set(left.flatMap(({ text }) => (text && text !== quest.text ? [text] : [])))],
  };
}

function nextRenewal(hour: number, now: number): number {
  const at = new Date(now).setUTCHours(hour, 0, 0, 0);
  return at > now ? at : at + 86_400_000;
}

/** Groups the quests as the game does: mode → tab. */
export function buildQuestLog(
  items: ReturnType<typeof readQuestItems>,
  catalog: QuestCatalogView,
  now = Date.now(),
  trackedQuestKeys?: ReadonlySet<string>,
): QuestMode[] {
  const modes = new Map<string, Map<string, Quest[]>>();
  const tabs = new Map(catalog.categories.map((category) => [category.id, category]));
  for (const quest of [...catalog.quests].sort((a, b) => a.sort - b.sort)) {
    const item = items.get(quest.id);
    if (!item) continue;
    const { value, goal, missing } = progress(quest, item.attributes);
    const done = item.attributes.quest_state === 'Claimed' || value >= goal;
    const end = Date.parse((item.bundle && catalog.bundles[item.bundle]) || (quest.category && tabs.get(quest.category)?.endsAt) || '');
    const mode = quest.mode ?? SEVERAL_MODES;
    const tab = quest.category ?? NO_TAB;
    if (!modes.has(mode)) modes.set(mode, new Map());
    const group = modes.get(mode)!;
    if (!group.has(tab)) group.set(tab, []);
    const tracked = Boolean(
      trackedQuestKeys?.size && (
        trackedQuestKeys.has(quest.id.toLowerCase())
        || trackedQuestKeys.has(item.itemId.toLowerCase())
      ),
    );
    group.get(tab)!.push({
      id: quest.id, text: quest.text, section: quest.section, done, value: done ? goal : value, goal, missing: done ? [] : missing,
      xp: quest.xp, cosmetics: quest.cosmetics, end: end > now ? end : null, ...(tracked ? { tracked: true } : {}),
    });
  }
  const order = (list: Array<{ id: string }>, id: string) => (list.findIndex((entry) => entry.id === id) + 1) || Number.MAX_SAFE_INTEGER;
  return [...modes].sort(([a], [b]) => Number(b === FIRST_MODE) - Number(a === FIRST_MODE) || order(catalog.modes, a) - order(catalog.modes, b)).map(([id, groups]) => ({
    id, name: catalog.modes.find((mode) => mode.id === id)?.name ?? '',
    tabs: [...groups].sort(([a], [b]) => order(catalog.categories, a) - order(catalog.categories, b)).map(([tab, quests]) => {
      const info = tabs.get(tab);
      return {
        id: tab, name: info?.name ?? '', renews: info?.refreshHour === undefined ? null : nextRenewal(info.refreshHour, now),
        // Steps of the same quest ("complete 1, 3, 5…") have the same text: the closest one goes first.
        quests: quests.map((quest, index) => ({ quest, first: quests.findIndex((other) => other.text === quest.text && other.section === quest.section), index }))
          .sort((a, b) => Number(a.quest.done) - Number(b.quest.done) || a.first - b.first || a.quest.goal - b.quest.goal || a.index - b.index)
          .map(({ quest }) => quest),
      };
    }),
  }));
}

export async function loadQuestLog(account: { accountId: string; accessToken: string }, lang: string): Promise<QuestMode[]> {
  const [response, eosProgress] = await Promise.all([
    composeMCP({
      accountId: account.accountId, accessToken: account.accessToken, profile: 'athena',
      operation: 'QueryProfile', timeout: 12_000, logError: false,
    }),
    fetchEosQuestProgress(account.accountId, account.accessToken, 8_000),
  ]);
  const profile = response.profileChanges?.find((change) => change.profile)?.profile;
  if (!profile?.items) throw new Error('Incomplete profile');
  const items = readQuestItems(profile);
  if (!items.size) return [];
  const bundles = [...new Set([...items.values()].flatMap(({ bundle }) => bundle ?? []))];
  let catalog: QuestCatalogView;
  try {
    catalog = await fetchSlurpJson('/api/br/quests', 10_000, { lang: lang.toLowerCase(), ids: [...items.keys()], bundles });
  } catch (error) {
    throw new QuestCatalogError((error as Error).message);
  }
  return buildQuestLog(items, catalog, Date.now(), eosProgress?.trackedQuestKeys);
}
