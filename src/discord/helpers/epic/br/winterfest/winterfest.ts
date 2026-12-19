/**
 * Winterfest cabin presents (and any reward graph event): read the event item from the
 * athena profile, describe its presents and open them with the MCP operation UnlockRewardNode.
 *
 * Shared by /winterfest (glow) and the autowinterfest automation (core overlay).
 * Profile shape seen on 2026-12-17 (S44, before opening any present):
 *   items[<guid>] = { templateId: "AthenaRewardGraph:s44_winterfest", attributes: {
 *     reward_keys: [{ static_key_template_id: "Token:athena_s44_winterfest_key", keys_granted_today, unlock_keys_used }],
 *     unlock_epoch: "<ISO date>", reward_graph_purchased, player_random_seed } }
 *   items[<guid>] = { templateId: "Token:athena_s44_winterfest_key", quantity: <keys held> }
 * After the first present: attributes.reward_nodes_claimed = ["ERG.Node.A.5", ...]; the key token disappears
 * once spent (it does not stay at quantity 0).
 */

import { composeMCP } from '#helpers/epic/utils/mcp.ts';
import { log } from '#helpers/core/logger.ts';
import {
  isWinterfestGraph,
  rewardGraphName,
  WINTERFEST_KEY_PATTERN,
} from '#helpers/epic/br/winterfest/rewardGraphTypes.ts';
import {
  localizedRewardName, staticEventGraph, staticReward, staticRewardByItem,
} from '#helpers/epic/br/winterfest/s44WinterfestRewards.ts';
import {
  findGraphDefinition,
  loadRewardGraphCatalog,
  type RewardGraphCatalog,
  type RewardGraphDefinition,
} from '#helpers/epic/br/winterfest/rewardGraphCatalog.ts';

/** Which event graph to prefer when the profile holds several (old graphs can linger). */
export const DEFAULT_EVENT_MATCH = /winterfest|wf\d|holiday/i;

export interface EventAccount {
  accountId: string;
  accessToken: string;
  displayName?: string;
}

export interface EventGraphState {
  /** Profile item GUID: the rewardGraphId UnlockRewardNode expects. */
  graphId: string;
  templateId: string;
  claimedNodes: string[];
  /** Keys that can still be spent, when the profile tells (token item or reward_keys); null when unknown. */
  keysAvailable: number | null;
  keyTemplateIds: string[];
  /** When the next key arrives, if the profile says. */
  unlockEpoch: Date | null;
  attributes: Record<string, any>;
}

export type PresentStatus = 'claimed' | 'available' | 'locked';

export interface PresentInfo {
  nodeId: string;
  status: PresentStatus;
  /** Display label: reward names from the catalog, or the node id when unknown. */
  label: string;
  rewardTemplateIds: string[];
  chase: boolean;
  /** Cosmetic type of the main reward ("outfit", "AthenaGlider"...), for its icon. */
  kind: string;
  /** Names of the bonus rewards that come with the main one. */
  extras: string[];
  /** Presents that must be opened first (0 when none). */
  unlocksRequired: number;
  /** Short name of the app emoji with the main reward's icon, when there is one. */
  emoji: string | null;
}

export interface GrantedItem {
  templateId: string;
  quantity: number;
}

export type OpenErrorKind = 'alreadyClaimed' | 'noKeys' | 'locked' | 'noEvent' | 'auth' | 'cannotPlay' | 'other';

export interface OpenResult {
  nodeId: string;
  ok: boolean;
  items: GrantedItem[];
  errorKind?: OpenErrorKind;
  errorCode?: string;
  errorMessage?: string;
  status?: number;
  noResponse?: boolean;
}

// ── Profile ────────────────────────────────────────────────────────────────

/**
 * The athena profile after ClientQuestLogin, like the game does on startup. The login is what grants
 * the event graph and the daily key: accounts that never logged in during the event have neither
 * (verified 2026-12-17), so a plain QueryProfile would report no event.
 */
export async function queryAthena(account: EventAccount): Promise<any> {
  const res = await composeMCP({
    profile: 'athena',
    operation: 'ClientQuestLogin',
    accountId: account.accountId,
    accessToken: account.accessToken,
    body: { streamingAppKey: '' },
    timeout: 30_000,
  });
  let profile = res.profileChanges?.find((change) => change.changeType === 'fullProfileUpdate')?.profile;
  // The login grants the graph and the daily key, but its own snapshot can predate the grant: on an
  // account that never entered the event the graph only showed up on the next read.
  if (!hasRewardGraph(profile)) {
    const fresh = await composeMCP({
      profile: 'athena',
      operation: 'QueryProfile',
      accountId: account.accountId,
      accessToken: account.accessToken,
      timeout: 30_000,
    });
    profile = fresh.profileChanges?.find((change) => change.changeType === 'fullProfileUpdate')?.profile ?? profile;
  }
  if (!profile?.items || typeof profile.items !== 'object') throw new Error('Epic returned no Athena profile');
  return profile;
}

function hasRewardGraph(profile: any): boolean {
  return Object.values<any>(profile?.items ?? {}).some((item) =>
    typeof item?.templateId === 'string' && rewardGraphName(item.templateId) !== null);
}

/** Accounts without the PLAY entitlement (unused bot accounts) get 403 missing_action on any athena call. */
export function isCannotPlayError(error: unknown): boolean {
  const e = error as { errorCode?: string; errorData?: { errorCode?: string } } | null;
  return (e?.errorCode ?? e?.errorData?.errorCode) === 'errors.com.epicgames.common.missing_action';
}

function toNumber(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

/** The event graph item of the profile, or null when no reward event is active for the account. */
export function findEventGraph(profile: any, match: RegExp = DEFAULT_EVENT_MATCH): EventGraphState | null {
  const items: Record<string, any> = profile?.items ?? {};
  const graphs = Object.entries(items).filter(([, item]) =>
    typeof item?.templateId === 'string' && rewardGraphName(item.templateId) !== null);
  if (graphs.length === 0) return null;

  const preferred = graphs.filter(([, item]) => match === DEFAULT_EVENT_MATCH
    ? isWinterfestGraph(item.templateId, (item.attributes?.reward_keys ?? []).map?.((key: any) => key?.static_key_template_id) ?? [])
    : match.test(item.templateId));
  if (preferred.length === 0) return null;
  // Old event graphs can linger next to this year's: keep the one with the latest unlock epoch.
  const epochOf = (item: any) => Date.parse(item?.attributes?.unlock_epoch ?? '') || 0;
  const [graphId, item] = preferred.sort(([, a], [, b]) => epochOf(b) - epochOf(a))[0]!;
  const attributes: Record<string, any> = item.attributes ?? {};

  const rewardKeys: any[] = Array.isArray(attributes.reward_keys) ? attributes.reward_keys : [];
  const keyTemplateIds = rewardKeys
    .map((k) => k?.static_key_template_id)
    .filter((id): id is string => typeof id === 'string' && id.length > 0);

  // Keys held as token items are the most direct count.
  let keysAvailable: number | null = null;
  const wantedKeys = new Set(keyTemplateIds.map((id) => id.toLowerCase()));
  const isKey = (templateId: string) => wantedKeys.size > 0
    ? wantedKeys.has(templateId.toLowerCase())
    : WINTERFEST_KEY_PATTERN.test(templateId);
  for (const other of Object.values(items)) {
    if (typeof other?.templateId !== 'string' || !isKey(other.templateId)) continue;
    keysAvailable = (keysAvailable ?? 0) + (toNumber(other.quantity) ?? 0);
  }
  // The key token item is deleted when its last key is spent (not left at quantity 0).
  if (keysAvailable === null && keyTemplateIds.length > 0) keysAvailable = 0;

  const epoch = typeof attributes.unlock_epoch === 'string' ? new Date(attributes.unlock_epoch) : null;

  return {
    graphId,
    templateId: item.templateId,
    claimedNodes: Array.isArray(attributes.reward_nodes_claimed) ? attributes.reward_nodes_claimed.map(String) : [],
    keysAvailable,
    keyTemplateIds,
    unlockEpoch: epoch && !Number.isNaN(epoch.getTime()) ? epoch : null,
    attributes,
  };
}

/**
 * Whether presents can be opened: the exported catalog lists a Winterfest graph with nodes, or the
 * static fallback knows the node ids of the current one.
 */
export function hasKnownWinterfestNodes(catalog: RewardGraphCatalog | null): boolean {
  return !!catalog?.graphs.some((graph) => graph.nodes.length > 0
    && isWinterfestGraph(graph.templateId, graph.keys.map((key) => key.templateId)))
    || !!staticEventGraph('AthenaRewardGraph:s44_winterfest');
}

// ── Presents ───────────────────────────────────────────────────────────────

/** Natural order for node ids ("ERG.Node.A.2" before "ERG.Node.A.10"). */
function compareNodeIds(a: string, b: string): number {
  return a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });
}

function catalogRewardName(reward: RewardGraphDefinition['nodes'][number]['rewards'][number], lang: string): string | null {
  const english = reward.name || reward.names?.en;
  if (!english) return null;
  const name = localizedRewardName(reward.templateId, english, lang, reward.names);
  return reward.quantity > 1 ? `${name} x${reward.quantity}` : name;
}

/**
 * Every present of the graph with its state. With the exported catalog it knows all presents
 * (including unopened ones) and their unlock rules; without it only the opened ones are known,
 * so unopened presents cannot be listed.
 */
export function describePresents(state: EventGraphState, catalog: RewardGraphCatalog | null, lang = 'en'): PresentInfo[] {
  const claimed = new Set(state.claimedNodes.map((n) => n.toLowerCase()));
  const def = findGraphDefinition(catalog, state.templateId);

  if (!def) {
    // Without the catalog, the static data of a known graph (read from the asset bytes) has every node,
    // its rewards and its opened-presents requirement.
    const fallback = staticEventGraph(state.templateId);
    const known = new Set(fallback?.nodes.map((node) => node.nodeId.toLowerCase()));
    const extra = state.claimedNodes.filter((nodeId) => !known.has(nodeId.toLowerCase()));
    return [
      ...(fallback?.nodes ?? []).map((node) => {
        const [main, ...bonus] = node.rewards;
        const status: PresentStatus = claimed.has(node.nodeId.toLowerCase()) ? 'claimed'
          : claimed.size < node.unlocksRequired ? 'locked' : 'available';
        return {
          nodeId: node.nodeId,
          status,
          label: main ? localizedRewardName(main.templateId, main.name, lang) : node.nodeId,
          rewardTemplateIds: node.rewards.map((r) => r.templateId),
          chase: node.unlocksRequired > 0,
          kind: main?.kind ?? '',
          extras: bonus.map((r) => localizedRewardName(r.templateId, r.name, lang)),
          unlocksRequired: node.unlocksRequired,
          emoji: main?.emoji ?? null,
        };
      }),
      ...extra.map((nodeId) => ({
        nodeId, status: 'claimed' as const, label: nodeId, rewardTemplateIds: [], chase: false,
        kind: '', extras: [], unlocksRequired: 0, emoji: null,
      })),
    ];
  }

  return def.nodes
    .filter((node) => !node.grantedAtGraphDestruction || claimed.has(node.nodeId.toLowerCase()))
    .map((node) => {
      const isClaimed = claimed.has(node.nodeId.toLowerCase());
      const [main, ...bonus] = node.rewards;
      const known = main?.templateId ? staticRewardByItem(main.templateId) : null;
      // ParentNodes are not unlock conditions: on S44 A.3 and A.5 opened with none of their parents opened.
      const needsMoreOpened = node.numNodeUnlocksRequired > claimed.size;
      const needsKeys = state.keysAvailable !== null && state.keyTemplateIds.length <= 1
        && Math.max(node.keyCount, node.minKeyCountToUnlock) > state.keysAvailable;
      const status: PresentStatus = isClaimed ? 'claimed'
        : needsMoreOpened || needsKeys ? 'locked' : 'available';
      return {
        nodeId: node.nodeId,
        status,
        label: (main && catalogRewardName(main, lang)) ?? node.nodeId,
        rewardTemplateIds: node.rewards.map((r) => r.templateId).filter((id): id is string => !!id),
        chase: node.chase,
        kind: known?.kind ?? main?.templateId?.split(':')[0] ?? '',
        extras: bonus.map((r) => catalogRewardName(r, lang)).filter((n): n is string => !!n),
        unlocksRequired: node.numNodeUnlocksRequired,
        emoji: known?.emoji ?? null,
      };
    })
    .sort((a, b) => compareNodeIds(a.nodeId, b.nodeId));
}

/**
 * Order in which to try presents: the user's priority first, then the graph order with the
 * chase (big) present last while something else is open.
 */
export function orderAvailable(presents: PresentInfo[], priority: string[] = []): PresentInfo[] {
  const rank = new Map(priority.map((id, index) => [id.toLowerCase(), index]));
  return presents
    .filter((p) => p.status === 'available')
    .sort((a, b) => {
      const ra = rank.get(a.nodeId.toLowerCase()) ?? Number.MAX_SAFE_INTEGER;
      const rb = rank.get(b.nodeId.toLowerCase()) ?? Number.MAX_SAFE_INTEGER;
      if (ra !== rb) return ra - rb;
      if (a.chase !== b.chase) return a.chase ? 1 : -1;
      return compareNodeIds(a.nodeId, b.nodeId);
    });
}

// ── Opening ────────────────────────────────────────────────────────────────

function classifyError(code: string, message: string): OpenErrorKind {
  const text = `${code} ${message}`.toLowerCase();
  if (/already[_ .-]*(claimed|unlocked)|already (been )?(claimed|opened|unlocked)/.test(text)) return 'alreadyClaimed';
  if (/not_enough|insufficient|no_key/.test(text)) return 'noKeys';
  if (/locked|prereq|not_unlocked|days_from|not_yet/.test(text)) return 'locked';
  if (/item_not_found|not_found|reward_graph/.test(text)) return 'noEvent';
  if (/authorization|token|oauth|auth/.test(text)) return 'auth';
  return 'other';
}

/** Items granted by an MCP response: notifications loot results plus items added to any profile. */
export function extractGrantedItems(res: any): { items: GrantedItem[]; giftBoxIds: string[] } {
  const items: GrantedItem[] = [];
  const giftBoxIds: string[] = [];

  const pushLoot = (loot: any) => {
    for (const entry of loot?.items ?? []) {
      const templateId = entry?.itemType ?? entry?.templateId;
      if (typeof templateId === 'string') items.push({ templateId, quantity: toNumber(entry.quantity) ?? 1 });
    }
  };

  for (const notification of res?.notifications ?? []) {
    pushLoot(notification?.lootResult);
    if (Array.isArray(notification?.items)) pushLoot({ items: notification.items });
  }

  const athenaChanges = res?.profileChanges ?? [];
  const changes = [...athenaChanges, ...(res?.multiUpdate ?? []).flatMap((u: any) => u?.profileChanges ?? [])];
  for (const change of changes) {
    if (change?.changeType !== 'itemAdded' || typeof change.item?.templateId !== 'string') continue;
    if (change.item.templateId.startsWith('GiftBox:')) {
      if (athenaChanges.includes(change) && typeof change.itemId === 'string') giftBoxIds.push(change.itemId);
      continue;
    }
    // Loot results usually list the same items: keep only what they did not.
    if (!items.some((i) => i.templateId.toLowerCase() === change.item.templateId.toLowerCase())) {
      items.push({ templateId: change.item.templateId, quantity: toNumber(change.item.quantity) ?? 1 });
    }
  }

  return { items, giftBoxIds };
}

/** Items present in `after` but not in `before` (by item id), as granted items plus gift box ids. */
function diffProfileItems(before: Record<string, any>, after: Record<string, any>): { items: GrantedItem[]; giftBoxIds: string[] } {
  const items: GrantedItem[] = [];
  const giftBoxIds: string[] = [];
  for (const [id, item] of Object.entries(after)) {
    if (id in before || typeof item?.templateId !== 'string') continue;
    if (item.templateId.startsWith('GiftBox:')) giftBoxIds.push(id);
    else if (!/^(Quest|ChallengeBundle|ChallengeBundleSchedule|Token):/i.test(item.templateId)) {
      items.push({ templateId: item.templateId, quantity: toNumber(item.quantity) ?? 1 });
    }
  }
  return { items, giftBoxIds };
}

/**
 * Opens one present. Never throws for Epic errors: they come back classified in the result.
 * `profileItems` (the athena items right before opening) lets it name the reward when Epic answers
 * with a full profile instead of item changes, which is what UnlockRewardNode does.
 */
export async function openPresent(
  account: EventAccount,
  graphId: string,
  nodeId: string,
  profileItems?: Record<string, any>,
): Promise<OpenResult & { profile?: any }> {
  try {
    const res = await composeMCP({
      profile: 'athena',
      operation: 'UnlockRewardNode',
      accountId: account.accountId,
      accessToken: account.accessToken,
      body: { nodeId, rewardGraphId: graphId, rewardCfg: '' },
      logError: false,
      timeout: 30_000,
    });

    const fullProfile = res.profileChanges?.find((change) => change.changeType === 'fullProfileUpdate')?.profile;
    let { items, giftBoxIds } = extractGrantedItems(res);
    if (fullProfile?.items && profileItems) {
      const diff = diffProfileItems(profileItems, fullProfile.items);
      if (!items.length) items = diff.items;
      giftBoxIds = [...new Set([...giftBoxIds, ...diff.giftBoxIds])];
    }
    if (giftBoxIds.length > 0) {
      // Acknowledge the gift box like the client does; harmless if it fails.
      await composeMCP({
        profile: 'athena',
        operation: 'RemoveGiftBox',
        accountId: account.accountId,
        accessToken: account.accessToken,
        body: { giftBoxItemIds: giftBoxIds },
        logError: false,
        timeout: 30_000,
      }).catch(() => undefined);
    }

    log.epic.info({ accountId: account.accountId, nodeId, items }, '[Winterfest] Present opened');
    return { nodeId, ok: true, items, profile: fullProfile };
  } catch (err: any) {
    const errorCode: string = err?.errorCode ?? err?.errorData?.errorCode ?? 'unknown';
    const errorMessage: string = err?.message ?? '';
    const status = err?.response?.status;
    // Epic answers 500 common.server_error for any node that cannot be opened (locked, already opened
    // or unknown), seen 2026-12-17 while the same call opened other nodes. Treat it as "not this node".
    const unopenable = status === 500 && errorCode === 'errors.com.epicgames.common.server_error';
    const errorKind: OpenErrorKind = status === 401 ? 'auth'
      : unopenable ? 'locked'
      : isCannotPlayError(err) ? 'cannotPlay'
      : !status || status >= 500 || status === 429 || status === 408 ? 'other'
      : classifyError(errorCode, errorMessage);
    // Locked nodes are expected while walking the graph: keep them out of the warning log.
    log.epic[errorKind === 'locked' ? 'debug' : 'warn'](
      { accountId: account.accountId, nodeId, errorCode, errorMessage, errorKind }, '[Winterfest] Present not opened');
    return { nodeId, ok: false, items: [], errorKind, errorCode, errorMessage, status,
      noResponse: !err?.response && !err?.errorData };
  }
}

export interface OpenRunResult {
  state: EventGraphState | null;
  opened: OpenResult[];
  /** Why the run stopped: no event, no keys left, nothing openable, or a hard error. */
  stopReason: 'noEvent' | 'noKeys' | 'nothingAvailable' | 'limit' | 'cannotPlay' | 'error';
}

/**
 * Opens up to `limit` presents for one account, best first. Stops at the first "no keys" answer.
 * Without the exported catalog the unopened node ids are unknown, so nothing can be opened
 * automatically: the run reports `nothingAvailable` (the command can still open a node id by hand).
 */
export async function openAvailablePresents(
  account: EventAccount,
  options: { limit?: number; limitWhenKeysUnknown?: number; priority?: string[]; catalog?: RewardGraphCatalog | null } = {},
): Promise<OpenRunResult> {
  const catalog = options.catalog === undefined ? await loadRewardGraphCatalog() : options.catalog;

  let profile: any;
  try {
    profile = await queryAthena(account);
  } catch (error) {
    if (isCannotPlayError(error)) return { state: null, opened: [], stopReason: 'cannotPlay' };
    throw error;
  }
  const state = findEventGraph(profile);
  if (!state) return { state: null, opened: [], stopReason: 'noEvent' };
  if (state.keysAvailable === 0) return { state, opened: [], stopReason: 'noKeys' };

  const limit = (state.keysAvailable === null ? options.limitWhenKeysUnknown : undefined)
    ?? options.limit ?? Number.MAX_SAFE_INTEGER;
  const opened: OpenResult[] = [];
  const tried = new Set<string>();
  let current = state;

  while (opened.filter((o) => o.ok).length < limit) {
    const next = orderAvailable(describePresents(current, catalog), options.priority)
      .find((p) => !tried.has(p.nodeId));
    if (!next) return { state: current, opened, stopReason: 'nothingAvailable' };
    tried.add(next.nodeId);

    const { profile: after, ...result } = await openPresent(account, current.graphId, next.nodeId, profile?.items);
    if (after?.items) profile = after;
    opened.push(result);
    if (!result.ok) {
      if (result.errorKind === 'noKeys') return { state: current, opened, stopReason: 'noKeys' };
      if (result.errorKind !== 'locked' && result.errorKind !== 'alreadyClaimed') return { state: current, opened, stopReason: 'error' };
      continue; // Try the next known present after a definitive eligibility rejection.
    }
    current = { ...current, claimedNodes: [...current.claimedNodes, next.nodeId] };
    const node = findGraphDefinition(catalog, current.templateId)?.nodes.find((entry) => entry.nodeId === next.nodeId);
    if (current.keysAvailable !== null && current.keyTemplateIds.length <= 1) {
      current.keysAvailable = Math.max(0, current.keysAvailable - (node?.keyCount ?? 1));
      if (current.keysAvailable === 0) return { state: current, opened, stopReason: 'noKeys' };
    }
  }
  return { state: current, opened, stopReason: 'limit' };
}

/** "AthenaCharacter:cid_x" → readable name from the catalog rewards, else the raw id. */
export function grantedLabel(
  item: GrantedItem, catalog: RewardGraphCatalog | null, graphTemplateId: string, lang = 'en',
): string {
  const def = findGraphDefinition(catalog, graphTemplateId);
  const wanted = item.templateId.slice(item.templateId.indexOf(':') + 1).toLowerCase();
  const fromCatalog = def?.nodes.flatMap((n) => n.rewards)
    .find((r) => r.templateId?.slice(r.templateId.indexOf(':') + 1).toLowerCase() === wanted);
  const english = fromCatalog?.name ?? staticReward(staticEventGraph(graphTemplateId), item.templateId)?.name;
  const base = english ? localizedRewardName(item.templateId, english, lang, fromCatalog?.names) : item.templateId;
  return item.quantity > 1 ? `${base} x${item.quantity}` : base;
}
